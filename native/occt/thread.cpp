#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <TopoDS_Wire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepTools.hxx>
#include <Bnd_Box.hxx>
#include <Geom_BSplineSurface.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <algorithm>
#include <cmath>
#include <array>

namespace {
constexpr double pi=3.14159265358979323846;
struct RoundWall {
    gp_Ax2 axes;
    double radius,length,slope;
    bool bore;
    RoundWall(const PamatShape& body,size_t slot){
        const auto& group=body.named_faces.at(slot);
        if(group.Extent()!=1)throw std::invalid_argument("Ambiguous thread wall");
        auto face=TopoDS::Face(group.FindKey(1));
        BRepAdaptor_Surface s(face);
        double a,b,c,d;BRepTools::UVBounds(face,a,b,c,d);
        if(s.GetType()!=GeomAbs_Cylinder&&s.GetType()!=GeomAbs_Cone)
            throw std::invalid_argument("Select a cylindrical or conical face");
        if(std::abs(b-a-2*pi)>1e-6)throw std::invalid_argument("Thread requires a full round wall");
        auto axis=s.GetType()==GeomAbs_Cylinder?s.Cylinder().Axis():s.Cone().Axis();
        gp_Vec z(axis.Direction());
        auto project=[&](gp_Pnt p){return axis.Location().Translated(z*gp_Vec(axis.Location(),p).Dot(z));};
        auto p=s.Value(a,c),q=s.Value(a,d);
        auto first=project(p),last=project(q);
        radius=p.Distance(first);length=first.Distance(last);
        if(length<=1e-6||radius<1e-6||q.Distance(last)<1e-6)throw std::invalid_argument("Degenerate thread wall");
        slope=(q.Distance(last)-radius)/length;
        axes=gp_Ax2(first,gp_Vec(first,last),gp_Vec(first,p));
        gp_Vec u,v;gp_Pnt mid;s.D1((a+b)/2,(c+d)/2,mid,u,v);
        bore=(u.Crossed(v).Dot(gp_Vec(project(mid),mid))<0)!=(face.Orientation()==TopAbs_REVERSED);
        // Never build a sleeve across a window or an oblique rim.
        TopExp_Explorer wires(face,TopAbs_WIRE);
        if(wires.More())wires.Next();
        if(wires.More())throw std::invalid_argument("Thread requires an uninterrupted wall");
        for(TopExp_Explorer it(face,TopAbs_EDGE);it.More();it.Next()){
            BRepAdaptor_Curve edge(TopoDS::Edge(it.Current()));
            if(edge.GetType()!=GeomAbs_Line&&edge.GetType()!=GeomAbs_Circle)
                throw std::invalid_argument("Thread requires uninterrupted round ends");
        }
    }
};

// The section is a sequence of lines and circular arcs. A rational quadratic
// across an arc preserves tangency. Along the turn, match derivatives through
// order six at both ends of each quarter turn (degree 13 Hermite).
struct Pole { double z,r,dz,dr; };
struct Jacket {
    gp_Ax2 frame;
    double pitch,lead,slope,hand,phase;
    int starts;
    bool bore,groove;
    BRepBuilderAPI_Sewing sew{1e-6};
    std::vector<std::pair<TopoDS_Face,std::string>> names;
    size_t profilePanels=0;
    gp_Pnt control(Pole p,int quarter,int k,bool back) const {
        const double t=quarter/4., angle=phase+hand*2*pi*t;
        const double step=back?-0.25:0.25, omega=step*hand*2*pi;
        double radius=p.r+p.dr*t;
        double x=0,y=0,factor=1;
        for(int j=0;j<=k;j++){
            double a=angle+j*pi/2;
            x+=factor*(radius*std::cos(a)+j*p.dr/(hand*2*pi)*std::sin(a));
            y+=factor*(radius*std::sin(a)-j*p.dr/(hand*2*pi)*std::cos(a));
            factor*=omega*(k-j)/((13-j)*(j+1));
        }
        const double z=p.z+p.dz*(t+step*k/13.);
        return frame.Location().Translated(gp_Vec(frame.XDirection())*x+gp_Vec(frame.YDirection())*y+gp_Vec(frame.Direction())*z);
    }
    occ::handle<Geom_BSplineSurface> panel(Pole a,Pole b,const std::string& name,Pole mid={},double weight=0,bool backing=false){
        const int rows=weight>0?3:2;
        NCollection_Array2<gp_Pnt> poles(1,53,1,rows);
        NCollection_Array2<double> weights(1,53,1,rows);
        for(int j=1;j<=rows;j++){
            const auto v=j==1?a:j==rows?b:mid;
            for(int q=0;q<4;q++)for(int i=0;i<=13;i++){
                poles(1+13*q+i,j)=control(v,q+(i>6),i>6?13-i:i,i>6);
                weights(1+13*q+i,j)=j==2&&rows==3?weight:1.;
            }
        }
        NCollection_Array1<double> u(1,5),v(1,2);
        NCollection_Array1<int> mu(1,5),mv(1,2);
        for(int i=1;i<=5;i++){u(i)=i-1;mu(i)=i==1||i==5?14:13;}
        v(1)=0;v(2)=1;mv(1)=mv(2)=rows;
        occ::handle<Geom_BSplineSurface> surface=new Geom_BSplineSurface(poles,weights,u,v,mu,mv,13,rows-1);
        for(int i=4;i>=2;i--)surface->RemoveUKnot(i,7,1e-9);
        if(backing){
            // A full turn spans exactly one lead on the backing cylinder.
            // Opposite corners (0,0) and (4,1) coincide in 3D, so trimming
            // can join the wrong edges. Give each half its own closed wire.
            for(int half=0;half<2;half++){
                const double u0=2.*half;
                auto face=BRepBuilderAPI_MakeFace(surface,u0,u0+2.,0.,1.,1e-7).Face();
                sew.Add(face);
                names.emplace_back(face,name+"/"+std::to_string(half));
            }
            return surface;
        }
        auto face=BRepBuilderAPI_MakeFace(surface,1e-7).Face();
        sew.Add(face);names.emplace_back(face,name);return surface;
    }
    Pole moving(double z,double r)const{return {z,r+slope*z,lead,slope*lead};}
    TopoDS_Solid build(const double* profile,size_t count,double span,double backing){
        const int runs=int(std::ceil(span/lead))+2;
        const double start=-lead-profile[0],end=start+runs*lead;
        BRepBuilderAPI_MakeWire entry,exit;
        for(int turn=0;turn<runs;turn++)for(int h=0;h<starts;h++){
            const double offset=start+turn*lead+h*pitch;
            for(size_t i=1;i<count;i++){
                auto p=profile+4*(i-1),q=p+4;
                auto a=moving(offset+p[0],p[1]),b=moving(offset+q[0],q[1]);
                double weight=0;
                if(q[2]!=q[0]||q[3]!=q[1]){
                    double x=q[2]-p[0],y=q[3]-p[1],u=q[0]-q[2],v=q[1]-q[3];
                    weight=std::sqrt(std::max(0.,(1.+(x*u+y*v)/(std::hypot(x,y)*std::hypot(u,v)))/2.));
                }
                std::string role;
                if(groove)role=weight>0?(i==2?"left-groove":"right-groove"):(i==1?"left-land":"right-land");
                else if(weight==0&&std::abs(q[1]-p[1])<1e-10)role=i==1?"left-root":i+1==count?"right-root":"crest";
                else if(weight==0)role=(q[1]>p[1])!=bore?"left-flank":"right-flank";
                else if(std::abs(q[3]-p[1])<1e-10)role=(q[1]>p[1])!=bore?"left-root-fillet":"right-crest-fillet";
                else if(std::abs(q[3]-q[1])<1e-10)role=(q[1]>p[1])!=bore?"left-crest-fillet":"right-root-fillet";
                else role="tip-fillet";
                std::string key="start/"+std::to_string(h)+"/turn/"+std::to_string(turn)+"/"+role;
                auto patch=panel(a,b,key,moving(offset+q[2],q[3]),weight);
                if(!turn)entry.Add(BRepBuilderAPI_MakeEdge(patch->UIso(0)).Edge());
                if(turn==runs-1)exit.Add(BRepBuilderAPI_MakeEdge(patch->UIso(4)).Edge());
            }
        }
        profilePanels=names.size();
        // Bridge the first and last helices to the back wall. Close only
        // the exposed one-lead cross section at each end of the screw.
        auto first=moving(start+profile[0],profile[1]),last=moving(end+profile[0],profile[1]);
        auto back=[&](double z)->Pole{return {z,backing,lead,0};};
        auto cap=[&](BRepBuilderAPI_MakeWire& wire,Pole p){
            auto a=back(p.z);
            auto P=control(p,0,0,false),Q=control(p,4,0,false);
            auto A=control(a,0,0,false),B=control(a,4,0,false);
            wire.Add(BRepBuilderAPI_MakeEdge(Q,B).Edge());
            wire.Add(BRepBuilderAPI_MakeEdge(B,A).Edge());
            wire.Add(BRepBuilderAPI_MakeEdge(A,P).Edge());
            sew.Add(BRepBuilderAPI_MakeFace(wire.Wire(),true).Face());
        };
        cap(entry,first);cap(exit,last);
        panel(back(first.z),first,"entry");panel(last,back(last.z),"exit");
        for(int j=0;j<runs;j++)
            panel(back(first.z+(j+1)*lead),back(first.z+j*lead),"back/"+std::to_string(j),{},0.,true);
        sew.Perform();
        auto shell=sew.SewedShape();
        if(shell.ShapeType()!=TopAbs_SHELL||sew.NbFreeEdges()!=0)throw std::invalid_argument("Thread profile did not enclose a sleeve");
        auto solid=BRepBuilderAPI_MakeSolid(TopoDS::Shell(shell)).Solid();
        if(!BRepLib::OrientClosedSolid(solid))throw std::invalid_argument("Thread sleeve could not be oriented");
        return solid;
    }
};
TopoDS_Shape drum(gp_Ax2 axis,double z,double h,double r,double end){
    axis.Translate(gp_Vec(axis.Direction())*z);
    if(std::min(r,end)<=0||h<=0)throw std::invalid_argument("Thread termination reaches the axis");
    if(std::abs(r-end)<1e-9)return BRepPrimAPI_MakeCylinder(axis,r,h).Shape();
    return BRepPrimAPI_MakeCone(axis,r,end,h).Shape();
}
}
extern "C" int pamat_thread_face(const PamatShape* body,size_t slot,double* info,char* error,size_t size){
    return checked([&]{RoundWall face(*body,slot);
        info[0]=face.radius;info[1]=face.length;info[2]=face.bore;info[3]=face.slope;
        for(int i=0;i<3;i++){
            info[4+i]=face.axes.Location().Coord(i+1);
            info[7+i]=face.axes.XDirection().Coord(i+1);
            info[10+i]=face.axes.YDirection().Coord(i+1);
            info[13+i]=face.axes.Direction().Coord(i+1);
        }
    },error,size);
}
extern "C" int pamat_thread(const PamatShape* body,size_t slot,const double* cfg,const double* profile,size_t count,
    PamatShape** out,char* error,size_t size){
    return checked([&]{
        RoundWall wall(*body,slot);
        if(cfg[6]){
            wall.axes.Translate(gp_Vec(wall.axes.Direction())*wall.length);
            wall.axes=gp_Ax2(wall.axes.Location(),wall.axes.Direction().Reversed(),wall.axes.XDirection());
            wall.radius+=wall.length*wall.slope;wall.slope=-wall.slope;
        }
        const double start=cfg[0],length=cfg[1],p=cfg[2],slope=cfg[7];
        int starts=int(cfg[3]);
        auto axis=wall.axes;axis.Translate(gp_Vec(axis.Direction())*start);
        double r=wall.radius+wall.slope*start,far=r+wall.slope*length;
        const double low=cfg[8],high=cfg[9],sign=wall.bore?-1.:1.;
        const double crest=wall.bore?low:high,root=wall.bore?high:low;
        double outer=std::max({r,far,high,high+slope*length})+p;
        double inner=std::min({r,far,low,low+slope*length})*0.65;
        const double backing=wall.bore?inner:outer;
        Jacket cut{axis,p,p*starts,slope,cfg[5],cfg[4],starts,wall.bore,cfg[16]!=0};
        auto cutter=cut.build(profile,count,length,backing);
        TopoDS_Shape stock=body->value;
        auto result=std::make_unique<PamatShape>();
        result->named_faces=body->named_faces;result->historical_slots=body->historical_slots;
        auto modify=[&](BRepAlgoAPI_BooleanOperation& op,const TopoDS_Shape& tool){
            NCollection_List<TopoDS_Shape> args,tools;args.Append(stock);tools.Append(tool);
            op.SetArguments(args);op.SetTools(tools);op.SetNonDestructive(true);op.Build();
            if(!op.IsDone()||op.HasErrors())throw std::invalid_argument("Thread Boolean failed");
            op.SimplifyResult(true,true);
            stock=single_solid(op.Shape(),"Thread");
            TopTools_IndexedMapOfShape finalFaces;TopExp::MapShapes(stock,TopAbs_FACE,finalFaces);
            for(auto& group:result->named_faces){
                TopTools_IndexedMapOfShape next;
                for(const auto& src:group){
                    if(finalFaces.Contains(src))next.Add(src);
                    for(auto& child:op.Modified(src))if(finalFaces.Contains(child))next.Add(child);
                }
                group=next;
            }
        };
        // Add stock only in the working band. The small machining allowance
        // keeps a helical crest from lying precisely on a cylindrical blank.
        const double margin=std::min(p*0.045,inner*0.1);
        if(std::min((r-crest)*sign,(far-crest-slope*length)*sign)<margin/2){
            double near=crest+margin*sign,last=near+slope*length;
            auto shell=wall.bore?drum(axis,0,length,r+margin,far+margin):drum(axis,0,length,near,last);
            auto core=wall.bore?drum(axis,0,length,near,last):drum(axis,0,length,r-margin,far-margin);
            BRepAlgoAPI_Cut ring(shell,core);
            if(!ring.IsDone()||ring.Shape().IsNull())throw std::invalid_argument("Cannot adapt thread diameter");
            BRepAlgoAPI_Fuse fuse;modify(fuse,ring.Shape());
        }
        Bnd_Box box;
        gp_Trsf local;local.SetTransformation(gp_Ax3(axis));
        BRepBndLib::AddOptimal(BRepBuilderAPI_Transform(stock,local,true).Shape(),box,false,false);
        const bool freeStart=box.CornerMin().Z()>=-1e-6,freeEnd=box.CornerMax().Z()<=length+1e-6;
        double from=freeStart?-p*0.17:0,to=length+(freeEnd?p*0.17:0);
        auto limit=drum(axis,from,to-from,outer+p,outer+p);
        BRepAlgoAPI_Common trim(cutter,limit);
        if(!trim.IsDone()||trim.HasErrors()||trim.Shape().IsNull())throw std::invalid_argument("Cannot trim thread length");
        // An empty compound is non-null and would silently leave the blank.
        const auto trimmed=single_solid(trim.Shape(),"Thread cutter trim");
        validated_volume(trimmed);
        const auto firstProfile=result->named_faces.size();
        // Each generated patch descends from the selected wall slot. Never
        // use the first patch as its own parent in the saved face map.
        for(const auto& [face,name]:cut.names){
            auto& group=result->named_faces.emplace_back();
            const auto source=cut.sew.IsModified(face)?cut.sew.Modified(face):face;
            for(auto& part:trim.Modified(source))if(part.ShapeType()==TopAbs_FACE)group.Add(part);
            if(group.IsEmpty()&&!trim.IsDeleted(source))group.Add(source);
            result->generated_parts.emplace(result->named_faces.size()-1,std::make_pair(slot,name));
        }
        BRepAlgoAPI_Cut remove;modify(remove,trimmed);
        for(int end=0;end<2;end++){
            const double* params=cfg+10+3*end;
            int mode=int(params[0]);
            if(!mode||(mode==1&&!(end?freeEnd:freeStart)))continue;
            double depth=params[1],base=end?length-depth:0;
            double top=crest+slope*(end?length:0),bottom=root+slope*(end?length:0);
            if(mode==4){
                // Restore stock below the runout ramp so that the depth of
                // the groove falls to zero at the end of the working span.
                double tip=top+sign*margin*0.1;
                double floor=root+slope*(end?base:depth)-sign*margin;
                double inside=wall.bore?std::max(bottom,floor)+margin:std::min(bottom,floor)-margin;
                auto cone=drum(axis,base,depth,end?floor:tip,end?tip:floor);
                auto hub=drum(axis,base,depth,inside,inside);
                BRepAlgoAPI_Cut ring(wall.bore?hub:cone,wall.bore?cone:hub);
                BRepAlgoAPI_Fuse fade;modify(fade,ring.Shape());
                continue;
            }
            if(mode==3){
                // Revolve a quarter circle tangent to the end and the crest.
                auto at=[&](double z,double radius){
                    return axis.Location().Translated(gp_Vec(axis.Direction())*(end?length-z:z)+gp_Vec(axis.XDirection())*radius);
                };
                double rim=top+sign*margin*0.1;
                auto a=at(0,rim-sign*depth),b=at(depth,rim);
                auto m=at(depth*(1-std::sqrt(0.5)),rim-sign*depth*(1-std::sqrt(0.5)));
                auto c=at(depth,backing),d=at(0,backing);
                if(rim-sign*depth<=0)throw std::invalid_argument("End radius reaches the axis");
                BRepBuilderAPI_MakeWire wire;
                wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(a,m,b).Value()).Edge());
                wire.Add(BRepBuilderAPI_MakeEdge(b,c).Edge());
                wire.Add(BRepBuilderAPI_MakeEdge(c,d).Edge());
                wire.Add(BRepBuilderAPI_MakeEdge(d,a).Edge());
                auto round=BRepPrimAPI_MakeRevol(BRepBuilderAPI_MakeFace(wire.Wire(),true).Face(),axis.Axis()).Shape();
                BRepAlgoAPI_Cut bevel;modify(bevel,round);
                continue;
            }
            double a=mode==5?bottom-sign*p*0.1:top-sign*depth*std::tan(params[2]);
            double b=mode==5?a:top+sign*margin;
            auto envelope=drum(axis,base,depth,end?b:a,end?a:b);
            BRepAlgoAPI_Cut bevel;
            if(wall.bore)modify(bevel,envelope);
            else {BRepAlgoAPI_Cut band(drum(axis,base,depth,outer,outer),envelope);modify(bevel,band.Shape());}
        }
        const auto profileBegin=result->named_faces.begin()+firstProfile;
        if(std::none_of(profileBegin,profileBegin+cut.profilePanels,[](const auto& group){return !group.IsEmpty();}))
            throw std::invalid_argument("Thread cut left no helical profile faces");
        if(!BRepCheck_Analyzer(stock,true).IsValid())throw std::invalid_argument("Invalid threaded solid");
        result->value=stock;result->verified_volume=validated_volume(stock);result->index_faces();
        *out=result.release();
    },error,size);
}
