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
#include <Geom_BSplineSurface.hxx>
#include <BRep_Tool.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <algorithm>
#include <array>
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

// Each piece is one Bezier arc in the section direction. All pieces share
// the same (possibly refined) V basis along the path.
struct CoilArc { int first,last; };
struct CoilSpan { int first,last; Bnd_Box box; };
using CoilRow=std::vector<gp_XYZ>;

// Prove a crossing of a section edge PQ with a ruled wall. Project along
// the normal of PQ and the middle ruling. Throughout the span the projected
// ruling must straddle PQ and lie between its ends in the oblique basis.
// The projected intersection then moves continuously. Opposite signed
// depths at the two ends of the span prove a real intersection inside it.
bool crosses_wall(const gp_XYZ& p,const gp_XYZ& q,const CoilRow* rows,int degree,CoilArc wall,double gap) {
    const auto& middle=rows[degree/2];
    const auto edge=q-p,ruling=middle[wall.last]-middle[wall.first];
    auto depth=edge.Crossed(ruling);
    if(!(depth.Modulus()>gap*std::max(edge.Modulus(),ruling.Modulus())))return false;
    depth.Normalize();
    const auto x=ruling.Crossed(depth).Normalized(),y=depth.Crossed(edge).Normalized();
    const double limit=x.Dot(edge)-gap;
    double first=0.,last=0.;
    for(int v=0;v<=degree;++v){
        const auto a=rows[v][wall.first]-p,b=rows[v][wall.last]-p;
        const double ya=y.Dot(a),yb=y.Dot(b);
        if(!(ya < -gap && yb>gap && x.Dot(a)>gap && x.Dot(a)<limit && x.Dot(b)>gap && x.Dot(b)<limit))return false;
        if(v==0)first=depth.Dot((a*yb-b*ya)/(yb-ya));
        if(v==degree)last=depth.Dot((a*yb-b*ya)/(yb-ya));
    }
    return (first < -gap && last>gap) || (first>gap && last < -gap);
}

// Each span consists of degree+1 Bezier rows. Rotated sections can share
// a world-axis box. Test the direction of travel and wall normals of both
// spans, requiring a gap between the projections of their entire hulls.
bool separated_rectangles(const CoilRow* a,const CoilRow* b,int degree,const std::vector<CoilArc>& arcs,
                          double gap,int& splits_left,int depth=0) {
    auto separated=[&](gp_XYZ axis){
        if(!(axis.Modulus()>0.))return false;
        axis.Normalize();
        if(axis.Dot(b[0][0]-a[0][0])<0.)axis.Reverse();
        double upper=axis.Dot(a[0][0]),lower=axis.Dot(b[0][0]);
        for(int i=0;i<=degree;++i){
            for(const auto& p:a[i])upper=std::max(upper,axis.Dot(p));
            for(const auto& p:b[i])lower=std::min(lower,axis.Dot(p));
            if(lower-upper<=gap)return false;
        }
        return lower-upper>gap;
    };
    for(const auto* span:{a,b}){
        const auto& middle=span[degree/2];
        if(separated(span[degree][0]-span[0][0]))return true;
        for(const auto& edge:arcs){
            const auto travel=span[degree][edge.first]-span[0][edge.first];
            if(separated(travel.Crossed(middle[edge.last]-middle[edge.first])))return true;
        }
    }
    for(const auto& edge:arcs)for(const auto& wall:arcs)for(int v:{0,degree}){
        if(crosses_wall(a[v][edge.first],a[v][edge.last],b,degree,wall,gap) ||
           crosses_wall(b[v][edge.first],b[v][edge.last],a,degree,wall,gap))
            throw std::invalid_argument("Coil section overlaps adjacent turns");
    }

    // Alternate de Casteljau splits, up to 7 bisections per span. Bound
    // total work across all pairs too, e.g. for long runs of near contact.
    if(depth==14 || !splits_left)return false;
    --splits_left;
    std::vector<CoilRow> left(degree+1),right(a,a+degree+1);
    for(int i=0;i<=degree;++i){
        left[i]=right[0];
        for(int j=0;j<degree-i;++j)for(size_t u=0;u<right[j].size();++u)
            right[j][u]=(right[j][u]+right[j+1][u])*0.5;
    }
    const bool clear_left=separated_rectangles(b,left.data(),degree,arcs,gap,splits_left,depth+1);
    const bool clear_right=separated_rectangles(b,right.data(),degree,arcs,gap,splits_left,depth+1);
    return clear_left && clear_right;
}

// Two independently fitted walls can have different poles along their
// common edge. Bound their difference curve over the entire Bezier span.
// Subdivide only inconclusive hulls, never the solid itself.
bool coincident_seam(std::array<gp_XYZ,12> delta,int degree,int depth=0) {
    constexpr double limit=1e-7;
    bool inside=true;
    for(int i=0;i<=degree;++i)inside=inside && delta[i].Modulus()<=limit;
    if(inside)return true;
    if(depth==5 || delta[0].Modulus()>limit || delta[degree].Modulus()>limit)return false;
    std::array<gp_XYZ,12> left{};
    for(int i=0;i<=degree;++i){
        left[i]=delta[0];
        for(int j=0;j<degree-i;++j)delta[j]=(delta[j]+delta[j+1])*0.5;
    }
    return coincident_seam(left,degree,depth+1) && coincident_seam(delta,degree,depth+1);
}

// Certify a block of nearby sections of the actual spline. For any fixed
// section parameter, motion along V lies strictly inside a 45 degree cone
// about d. All chords within one section lie outside that cone. If two
// sections met, following one point back to the earlier section would give
// a nonzero vector in both cones. The same chord test excludes local folds.
bool coil_block(const std::vector<CoilRow>& rows,const std::vector<CoilArc>& arcs,
                int first,int last,const gp_Pln& start,const gp_Pln& end,double margin) {
    gp_XYZ d(0,0,0);
    for(size_t u=0;u<rows.front().size();++u)d+=rows[last][u]-rows[first][u];
    if(!(d.Modulus()>margin))return false;
    d.Normalize();
    for(int v=first;v<last;++v)for(size_t u=0;u<rows[v].size();++u){
        const auto delta=rows[v+1][u]-rows[v][u];
        if(!(delta.Dot(d)>delta.Modulus()*0.71+margin))return false;
    }

    // Both caps must be planar and the adjacent side strips must immediately
    // depart from their planes. Distant strips are excluded by the boxes.
    for(int side=0;side<2;++side){
        const int cap=side?int(rows.size())-1:0;
        if(cap<first || cap>last)continue;
        const auto& plane=side?end:start;
        auto normal=plane.Axis().Direction().XYZ();
        if((normal.Dot(d)>0)==bool(side))normal.Reverse();
        for(int v=first;v<=last;++v)for(const auto& p:rows[v]){
            const double height=(p-plane.Location().XYZ()).Dot(normal);
            if(v==cap ? !(std::abs(height)<=1e-7) : !(height>margin))return false;
        }
    }

    const auto& middle=rows[(first+last)/2];
    for(size_t i=0;i<arcs.size();++i)for(size_t j=i;j<arcs.size();++j){
        const auto a=arcs[i],b=arcs[j];
        // A chord on one rational Bezier arc is a positive combination of
        // ordered pole differences. Between arcs use all cross differences.
        auto across=i==j ? middle[a.last]-middle[a.first] :
            (middle[b.last]-middle[a.last])+(middle[b.first]-middle[a.first]);
        across-=d*across.Dot(d);
        if(!(across.Modulus()>margin))return false;
        across.Normalize();
        for(int u=a.first;u<=a.last;++u){
            // Consecutive differences imply the same bound on their sums.
            const int from=i==j?u+1:b.first;
            const int to=i==j?std::min(u+1,b.last):b.last;
            for(int w=from;w<=to;++w){
                if(i!=j && (u==a.first || u==a.last) && (w==b.first || w==b.last)
                   && (rows.front()[w]-rows.front()[u]).Modulus()<=1e-7)continue; // checked seam
                for(int v=first;v<=last;++v){
                    const auto chord=rows[v][w]-rows[v][u];
                    if(!(chord.Dot(across)>std::abs(chord.Dot(d))+margin))return false;
                }
            }
        }
    }
    return true;
}
}

// Only the untrimmed, single-band output of a built-in Coil can qualify.
// Check the complete fitted surfaces, including fractional turns. Neither
// endpoint sampling nor the clearance on the ideal spine is sufficient.
bool pamat::separated_coil(const TopoDS_Shape& solid,const std::vector<TopTools_IndexedMapOfShape>& faces,
                           bool check_rectangle) {
    if(faces.size()!=3 && faces.size()!=5 && faces.size()!=6)return false;
    if(check_rectangle && faces.size()!=6)return false;
    TopTools_IndexedMapOfShape remaining;
    TopExp::MapShapes(solid,TopAbs_FACE,remaining);
    if(size_t(remaining.Extent())!=faces.size())return false;
    for(const auto& group:faces)
        if(group.Extent()!=1 || !remaining.RemoveKey(group(1)))return false;
    for(TopExp_Explorer it(solid,TopAbs_EDGE);it.More();it.Next())
        if(!(BRep_Tool::Tolerance(TopoDS::Edge(it.Current()))<=1e-5))return false;
    const BRepAdaptor_Surface start(TopoDS::Face(faces[1](1))),end(TopoDS::Face(faces[0](1)));
    if(start.GetType()!=GeomAbs_Plane || end.GetType()!=GeomAbs_Plane)return false;

    std::vector<Handle(Geom_BSplineSurface)> walls;
    std::map<double,int> knots;
    const bool round=faces.size()==3;
    for(size_t i=2;i<faces.size();++i){
        const auto face=TopoDS::Face(faces[i](1));
        auto s=Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(face));
        if(s.IsNull() || s->IsVPeriodic() || s->IsUPeriodic()!=round ||
           s->NbUKnots()!=2 || s->UDegree()!=(round?6:1) || s->NbVPoles()>12000)return false;
        double u0,u1,v0,v1;
        BRepTools::UVBounds(face,u0,u1,v0,v1);
        if(std::abs(u0-s->UKnot(1))>1e-10 || std::abs(u1-s->UKnot(2))>1e-10 ||
           std::abs(v0-s->VKnot(1))>1e-10 || std::abs(v1-s->VKnot(s->NbVKnots()))>1e-10)return false;
        if(!walls.empty() && (s->VDegree()!=walls[0]->VDegree() || s->VKnot(1)!=walls[0]->VKnot(1) ||
           s->VKnot(s->NbVKnots())!=walls[0]->VKnot(walls[0]->NbVKnots())))return false;
        s=Handle(Geom_BSplineSurface)::DownCast(s->Copy());
        if(round){
            s->SetUNotPeriodic();
            for(int k=1;k<8;++k)s->InsertUKnot(u0+(u1-u0)*k/8.,s->UDegree(),0.);
            if(s->NbUPoles()!=8*s->UDegree()+1)return false;
        }
        for(int k=1;k<=s->NbVKnots();++k){
            auto& m=knots[s->VKnot(k)];
            m=std::max(m,s->VMultiplicity(k));
        }
        walls.push_back(s);
    }

    // PipeShell fits each side independently. Knot insertion on copies
    // changes only the basis, never the geometry or the published topology.
    if(knots.size()>1200)return false;
    NCollection_Array1<double> values(1,int(knots.size()));
    NCollection_Array1<int> mult(1,int(knots.size()));
    const int degree=walls.front()->VDegree();
    if(degree>11)return false;
    int k=0;
    for(auto [value,m]:knots){
        values(++k)=value;
        mult(k)=round?m:std::max(m,degree);
    }
    if(mult(1)!=degree+1 || mult(k)!=degree+1)return false;
    std::vector<CoilArc> arcs;
    std::vector<CoilRow> rows;
    double magnitude=1.;
    for(const auto& s:walls){
        if(!round){
            if(s->IsURational() || s->IsVRational())return false;
            s->InsertVKnots(values,mult,0.,false);
        }
        if(s->NbVKnots()!=k)return false;
        for(int j=1;j<=k;++j)if(s->VKnot(j)!=values(j) || s->VMultiplicity(j)!=mult(j))return false;
        if(rows.empty())rows.resize(s->NbVPoles());
        const int base=int(rows.front().size());
        for(int u=0;u<s->NbUPoles()-1;u+=s->UDegree())arcs.push_back({base+u,base+u+s->UDegree()});
        for(int u=1;u<=s->NbUPoles();++u){
            const double weight=s->Weight(u,1);
            if(!(weight>0.))return false;
            for(int v=1;v<=s->NbVPoles();++v){
                // With separable weights the convex combinations along V
                // are common to every U. Allow only rounding in this test.
                if(!(std::abs(s->Weight(u,v)/weight-1.)<1e-11))return false;
                const auto p=s->Pole(u,v).XYZ();
                magnitude=std::max(magnitude,p.Modulus());
                rows[v-1].push_back(p);
            }
        }
    }
    // Verify that each end of each arc joins exactly one other arc.
    for(const auto& arc:arcs)for(int u:{arc.first,arc.last}){
        int matches=0;
        for(const auto& other:arcs)if(&arc!=&other)for(int w:{other.first,other.last}){
            if((rows.front()[u]-rows.front()[w]).Modulus()>1e-7)continue;
            ++matches;
            if(w<=u)continue;
            if(round){
                for(const auto& row:rows)if(!((row[u]-row[w]).Modulus()<=1e-7))return false;
            }else{
                for(int v=0;v+degree<int(rows.size());v+=degree){
                    std::array<gp_XYZ,12> delta{};
                    for(int j=0;j<=degree;++j)delta[j]=rows[v+j][u]-rows[v+j][w];
                    if(!coincident_seam(delta,degree))return false;
                }
            }
        }
        if(matches!=1)return false;
    }
    // Cover weight rounding and coordinate arithmetic in both cone tests.
    const double margin=1e-7+1e-9*magnitude;
    std::vector<CoilSpan> spans;
    for(int j=1,first=0;j<k;first+=mult(++j)){
        CoilSpan span{first,first+degree,{}};
        for(int v=span.first;v<=span.last;++v)for(const auto& p:rows[v])span.box.Add(gp_Pnt(p));
        span.box.Enlarge(1e-5+margin);
        spans.push_back(span);
    }
    // A positive-weight spline stays inside its active control hull. Only
    // overlapping hull boxes need the stronger local injectivity proof.
    int covered=-1;
    int splits_left=1024;
    bool uncertain=false;
    for(size_t i=0;i<spans.size();++i){
        const auto& a=spans[i];
        for(size_t j=spans.size();j-- > i;){
            const auto& b=spans[j];
            if(b.last<=covered)break;
            if(a.box.IsOut(b.box))continue;
            if(coil_block(rows,arcs,a.first,b.last,start.Plane(),end.Plane(),margin)){
                covered=b.last;
                break;
            }
            if(!check_rectangle || j<=i+1)return false;
            const double gap=2.*(1e-5+margin);
            // An inconclusive pair cannot establish clearance. Keep checking
            // for a definite crossing before falling back to the full checker.
            if(!separated_rectangles(&rows[a.first],&rows[b.first],degree,arcs,gap,splits_left)){
                if(!splits_left)return false;
                uncertain=true;
            }
        }
    }
    return !uncertain;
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
