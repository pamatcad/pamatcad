#include "bridge_internal.hxx"
#include <TopoDS_Wire.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomConvert_CompCurveToBSplineCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TopoDS.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <algorithm>
#include <BRepBndLib.hxx>
#include <Bnd_Box.hxx>
#include <cmath>

namespace {
TopoDS_Face section(const PamatShape& s,size_t slot) {
    if(slot==SIZE_MAX)return TopoDS::Face(s.value);
    const auto& group=s.named_faces.at(slot);
    if(group.Extent()!=1)throw std::invalid_argument("Ambiguous profile face");
    return TopoDS::Face(group.FindKey(1));
}
gp_Pnt point(const double* p){return {p[0],p[1],p[2]};}
gp_Vec vector(const double* p){return {p[0],p[1],p[2]};}
}

// Each station stores turn, pitch and integrated height. Pitch is linear in
// turns, so distance is quadratic between stations. Display samples are taken
// from the finished edge, never used to reconstruct it.
extern "C" int pamat_helix(const double* frame,const double* stations,size_t count,
    const PamatShape* ref,size_t slot,double* samples,size_t n,PamatShape** out,char* error,size_t size) {
    return checked([&]{
        const auto origin=point(frame);
        const auto x=vector(frame+3),y=vector(frame+6),z=vector(frame+9);
        const double r=frame[12],end=frame[13],sign=frame[14],angle=frame[15];
        const double turns=stations[3*count-3],height=stations[3*count-1];
        const double tau=2*std::acos(-1.);
        double rotation=angle;
        std::vector<TopoDS_Edge> edges;
        std::vector<double> fractions{0};
        if(ref){
            auto face=section(*ref,slot);
            auto wire=BRepTools::OuterWire(face);
            if(!wire.Closed())throw std::invalid_argument("Helix requires a closed contour");
            for(BRepTools_WireExplorer it(wire);it.More();it.Next()){
                const auto edge=it.Current();
                edges.push_back(edge);
                fractions.push_back(fractions.back()+GCPnts_AbscissaPoint::Length(BRepAdaptor_Curve(edge)));
            }
            if(fractions.back()<1e-7 || edges.size()*std::ceil(turns)>4096)
                throw std::invalid_argument("Empty or excessively complex Helix contour");
            auto normal=BRepAdaptor_Surface(face).Plane().Axis().Direction();
            if(face.Orientation()==TopAbs_REVERSED)normal.Reverse();
            if(sign*gp_Vec(normal).Dot(z)<0){
                std::reverse(edges.begin(),edges.end());
                for(auto& edge:edges)edge.Reverse();
                const double total=fractions.back();
                std::reverse(fractions.begin(),fractions.end());
                for(auto& f:fractions)f=total-f;
            }
            for(auto& f:fractions)f/=fractions.back();
            if(frame[16]){
                BRepAdaptor_Curve first(edges.front());
                const auto p=first.Value(edges.front().Orientation()==TopAbs_REVERSED?first.LastParameter():first.FirstParameter());
                gp_Vec radial(origin,p);
                rotation-=std::atan2(radial.Dot(y),radial.Dot(x));
            }
        }
        std::vector<double> cuts{0,turns};
        for(size_t i=1;i+1<count;i++)cuts.push_back(stations[3*i]);
        if(ref)for(int turn=0;turn<turns;turn++)for(double f:fractions)if(turn+f<turns)cuts.push_back(turn+f);
        std::sort(cuts.begin(),cuts.end());
        cuts.erase(std::unique(cuts.begin(),cuts.end(),[](double a,double b){return b-a<1e-10;}),cuts.end());
        GeomConvert_CompCurveToBSplineCurve joined;
        size_t station=0;
        for(size_t part=1;part<cuts.size();part++){
            double a=cuts[part-1],b=cuts[part],mid=(a+b)/2;
            while(station+2<count && mid>stations[3*station+3])++station;
            auto s=stations+3*station;
            double m=(s[4]-s[1])/(s[3]-s[0]);
            int turn=int(mid);
            size_t idx=std::upper_bound(fractions.begin(),fractions.end(),mid-turn)-fractions.begin()-1;
            BRepAdaptor_Curve curve;
            if(ref)curve.Initialize(edges.at(idx));
            auto position=[&](double t){
                const double dt=t-s[0],rise=s[2]+dt*(s[1]+m*dt/2);
                const double scale=r+(end-r)*rise/height;
                gp_Vec lateral;
                if(ref){
                    double f=std::clamp((t-turn-fractions[idx])/(fractions[idx+1]-fractions[idx]),0.,1.);
                    if(edges[idx].Orientation()==TopAbs_REVERSED)f=1-f;
                    double u=curve.FirstParameter();
                    if(f>=1)u=curve.LastParameter();
                    else if(f>0)u=GCPnts_AbscissaPoint(curve,GCPnts_AbscissaPoint::Length(curve)*f,u).Parameter();
                    lateral=gp_Vec(origin,curve.Value(u));
                    lateral-=z*lateral.Dot(z);
                    lateral.Rotate(gp_Ax1(origin,z),rotation);
                } else {
                    double phi=angle+sign*tau*t;
                    lateral=x*std::cos(phi)+y*std::sin(phi);
                }
                return origin.Translated(lateral*scale+z*rise);
            };
            // Interpolate on the model curve independently of viewport detail.
            int steps=std::max(ref?32:8,int(std::ceil((b-a)*160)));
            occ::handle<NCollection_HArray1<gp_Pnt>> pts=new NCollection_HArray1<gp_Pnt>(1,steps+1);
            occ::handle<NCollection_HArray1<double>> params=new NCollection_HArray1<double>(1,steps+1);
            for(int i=0;i<=steps;i++){
                double t=a+(b-a)*i/steps;pts->SetValue(i+1,position(t));params->SetValue(i+1,t);
            }
            GeomAPI_Interpolate fit(pts,params,false,1e-10);
            const double eps=(b-a)/steps*1e-4;
            fit.Load(gp_Vec(position(a),position(a+eps))/eps,gp_Vec(position(b-eps),position(b))/eps,false);
            fit.Perform();
            if(!fit.IsDone() || !joined.Add(fit.Curve(),1e-7,true,true,0))
                throw std::invalid_argument("Helix could not join contour spans");
        }
        auto spline=joined.BSplineCurve();
        auto result=std::make_unique<PamatShape>();
        result->value=BRepBuilderAPI_MakeEdge(spline).Edge();
        for(size_t i=0;i<n;++i){
            auto p=spline->Value(spline->FirstParameter()+(spline->LastParameter()-spline->FirstParameter())*i/(n-1));
            for(int j=0;j<3;j++)samples[3*i+j]=p.Coord(j+1);
        }
        *out=result.release();
    },error,size);
}

extern "C" int pamat_coil_section(const PamatShape* path,const double* cfg,const PamatShape* profile,
    size_t slot,double* guide,PamatShape** out,char* error,size_t size){
    return checked([&]{
        BRepAdaptor_Curve curve(TopoDS::Edge(path->value));
        gp_Pnt start;gp_Vec tangent;
        curve.D1(curve.FirstParameter(),start,tangent);
        const auto axis=vector(cfg+3);
        auto u=gp_Vec(point(cfg),start);u-=axis*u.Dot(axis);
        if(u.Magnitude()<1e-7)u=tangent.Crossed(axis);
        u.Normalize();
        gp_Dir normal=cfg[6]?gp_Dir(u.Crossed(axis)):gp_Dir(tangent);
        gp_Ax2 axes(start,normal,u);
        axes.Rotate(gp_Ax1(start,normal),cfg[7]);
        const gp_Vec x(axes.XDirection()),y(axes.YDirection());
        double w=cfg[8],h=cfg[9],top=cfg[10];
        TopoDS_Face face;
        if(profile){
            auto source=section(*profile,slot);
            GProp_GProps props;BRepGProp::SurfaceProperties(source,props);
            gp_Ax3 from=BRepAdaptor_Surface(source).Plane().Position();
            from.SetLocation(props.CentreOfMass());
            gp_Trsf move;move.SetDisplacement(from,gp_Ax3(axes));
            face=TopoDS::Face(BRepBuilderAPI_Transform(source,move,true).Shape());
        } else if(h==0){
            BRepBuilderAPI_MakeWire wire(BRepBuilderAPI_MakeEdge(gp_Circ(axes,w/2)).Edge());
            face=BRepBuilderAPI_MakeFace(wire.Wire(),true);
        } else {
            auto corner=[&](double a,double b){return start.Translated(x*(a/2)+y*(b/2));};
            BRepBuilderAPI_MakePolygon p;
            p.Add(corner(-w,-h));p.Add(corner(w,-h));p.Add(corner(top,h));
            if(top>0)p.Add(corner(-top,h));
            p.Close();face=BRepBuilderAPI_MakeFace(p.Wire(),true);
        }
        if(cfg[11]!=0){
            gp_Trsf align;align.SetTransformation(gp_Ax3(start,axis,u));
            Bnd_Box box;BRepBndLib::AddOptimal(BRepBuilderAPI_Transform(face,align,true).Shape(),box,false,false);
            gp_Trsf shift;shift.SetTranslation(u*(-(cfg[11]>0?box.CornerMin().X():box.CornerMax().X())));
            face=TopoDS::Face(BRepBuilderAPI_Transform(face,shift,true).Shape());
            axes.Transform(shift);
        }
        const auto finish=curve.Value(curve.LastParameter());
        for(int i=0;i<3;i++){
            guide[i]=start.Coord(i+1);
            guide[3+i]=finish.Coord(i+1);
            guide[6+i]=axes.Location().Coord(i+1);
            guide[9+i]=axes.XDirection().Coord(i+1);
            guide[12+i]=axes.YDirection().Coord(i+1);
            guide[15+i]=axes.Direction().Coord(i+1);
        }
        auto result=std::make_unique<PamatShape>();result->value=face;*out=result.release();
    },error,size);
}
