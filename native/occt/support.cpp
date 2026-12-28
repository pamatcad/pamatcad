#include "parallel.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Compound.hxx>
#include <IntCurvesFace_ShapeIntersector.hxx>
#include <gp_Lin.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BOPAlgo_ArgumentAnalyzer.hxx>
#include <BRepBndLib.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include "sweep_validation.hxx"
#include <BRepAlgoAPI_Common.hxx>
#include <BRepPrimAPI_MakeHalfSpace.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_BezierSurface.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>
#include <algorithm>
#include <array>
#include <cmath>

namespace {
constexpr double tol = 1.e-6;
// A very small opening angle prevents zero-angle cusps on exposed branch
// ends. OCCT can otherwise leave a gap between the first edge samples.
constexpr double rootSlope = 0.08;
double blend(double t, double slope) {
    return t*t*(3-2*t)+slope*t*(1-t)*(1-t)*(1-2*t);
}
using XY = std::array<double,2>;
using Curve = std::array<gp_Pnt,5>;

// These records match the C layouts in kernel/occt/support.rs.
struct Frame {
    double origin[3], u[3], v[3], normal[3];
    gp_Pnt point(XY p, double z) const {
        return gp_Pnt(origin[0],origin[1],origin[2]).Translated(
            gp_Vec(u[0],u[1],u[2])*p[0] + gp_Vec(v[0],v[1],v[2])*p[1] + gp_Vec(normal[0],normal[1],normal[2])*z);
    }
    gp_Dir axis() const { return gp_Dir(normal[0],normal[1],normal[2]); }
    XY project(gp_Vec d) const {
        return {d.Dot(gp_Vec(u[0],u[1],u[2])),d.Dot(gp_Vec(v[0],v[1],v[2]))};
    }
};
struct Span {
    XY wall, inner, slope;
    int first, end, contact;
    bool has(int level) const {return first<=level && level<end;}
};

TopoDS_Edge line(gp_Pnt a,gp_Pnt b) {
    return BRepBuilderAPI_MakeEdge(a,b).Edge();
}

TopoDS_Edge edge(const Curve& c) {
    bool straight=true;
    NCollection_Array1<gp_Pnt> poles(1,5);
    for(int k=0;k<5;k++){
        poles(k+1)=c[k];
        if(c[k].Distance(gp_Pnt((c.front().XYZ()*(4-k)+c.back().XYZ()*k)/4))>1e-10)
            straight=false;
    }
    if(straight)return line(c.front(),c.back());
    return BRepBuilderAPI_MakeEdge(new Geom_BezierCurve(poles)).Edge();
}

struct Support {
    const Frame& frame;
    double height, reach, fan, pitch, tip, split;
    BRepBuilderAPI_Sewing sew{tol};
    bool circular=false;
    gp_Ax1 axis;
    double angle=0;

    // The connection is a cubic smoothstep. A quartic correction opens
    // the branch root while preserving its midpoint and level tip.
    // The height shear keeps both skins on inclined wall planes.
    gp_Pnt point(const Span& s,double depth,double z) const {
        XY p;
        for(int i=0;i<2;++i)
            p[i]=s.wall[i]+(s.inner[i]-s.wall[i])*depth/(reach+fan)+s.slope[i]*z;
        return frame.point(p,z);
    }
    Curve profile(const Span& s,int level,int side,bool connector,double start,double end) const {
        const double h=height/2;
        const double d=connector?reach:fan;
        const double z0=connector?pitch*level+side*h:side*h;
        const double dz=connector?side*(tip-height)/2:pitch*level;
        const auto pole=[&](double t,double offset){
            double depth=d*(1-t-offset)+(connector?0:reach);
            const double slope=connector?0:rootSlope;
            const double tangent=6*t*(1-t)+slope*(1-t)*(1-7*t+8*t*t);
            double z=z0+dz*(blend(t,slope)+offset*tangent);
            return point(s,depth,z);
        };
        // The two endpoint tangents and midpoint determine all five
        // Bezier poles, also for the trimmed curves at a branch split.
        const double step=(end-start)/4;
        Curve c={pole(start,0),pole(start,step),{},pole(end,-step),pole(end,0)};
        const auto mid=pole((start+end)/2,0);
        c[2]=gp_Pnt((mid.XYZ()*16-c[0].XYZ()-c[4].XYZ()-(c[1].XYZ()+c[3].XYZ())*4)/6);
        return c;
    }

    // The top and bottom curves bound a planar end face. At the root
    // of an additional branch the two curves share their first vertex.
    void close(const Curve& top,const Curve& bottom) {
        BRepBuilderAPI_MakeWire wire;
        wire.Add(edge(top));
        wire.Add(line(top.back(),bottom.back()));
        wire.Add(TopoDS::Edge(edge(bottom).Reversed()));
        if(bottom.front().Distance(top.front())>tol)wire.Add(line(bottom.front(),top.front()));
        sew.Add(BRepBuilderAPI_MakeFace(wire.Wire(),true).Face());
    }

    void panel(const Curve& a,const Curve& b) {
        if(circular){
            sew.Add(BRepPrimAPI_MakeRevol(edge(a),axis,angle).Shape());
            return;
        }
        // Keep planes analytic, including the contact surfaces and tabs.
        gp_Vec n=gp_Vec(a.front(),a.back()).Crossed(gp_Vec(a.front(),b.front()));
        if(n.Magnitude()>1e-12){
            gp_Pln plane(a.front(),gp_Dir(n));
            bool planar=true;
            for(int i=0;i<5;i++)if(plane.Distance(a[i])>1e-8 || plane.Distance(b[i])>1e-8)planar=false;
            if(planar){close(a,b);return;}
        }
        NCollection_Array2<gp_Pnt> poles(1,5,1,2);
        for(int k=0;k<5;k++){
            poles(k+1,1)=a[k];
            poles(k+1,2)=b[k];
        }
        sew.Add(BRepBuilderAPI_MakeFace(new Geom_BezierSurface(poles),tol).Face());
    }

    void tipFace(const Span& a,const Span& b,double depth,double z,double thickness){
        auto upright=[&](const Span& s){
            Curve c;
            for(int k=0;k<5;k++)c[k]=point(s,depth,z+thickness*(k/4.-.5));
            return c;
        };
        panel(upright(a),upright(b));
    }

    void sweep(const Span& previous,const Span& a,const Span& b){
        if(a.first==a.end || (fan==0 && !a.contact)){
            tipFace(a,b,reach+fan,0,height);
            return;
        }
        for(int i=a.first;i<a.end;i++){
            // Adjacent sheets share material until their separation reaches
            // the sheet thickness. Only loft the outside of that union.
            if(fan>0){
                for(int side:{-1,1}){
                    const double start=a.has(i+side)?split:0;
                    panel(profile(a,i,side,false,start,1),profile(b,i,side,false,start,1));
                }
                for(auto s:{&a,&b}){
                    const auto& adjacent=s==&a?previous:b;
                    if(adjacent.has(i))continue;
                    if(i==0){
                        close(profile(*s,0,1,false,0,1),profile(*s,0,-1,false,0,1));
                    }else{
                        const int side=i>0?1:-1;
                        // The inner skin runs along the neighbouring sheet
                        // up to the split and then follows its own profile.
                        const auto outer=profile(*s,i,side,false,0,1);
                        const auto inner=profile(*s,i,-side,false,split,1);
                        const auto root=profile(*s,i-side,side,false,0,split);
                        BRepBuilderAPI_MakeWire wire;
                        wire.Add(edge(outer));
                        wire.Add(line(outer.back(),inner.back()));
                        wire.Add(TopoDS::Edge(edge(inner).Reversed()));
                        wire.Add(TopoDS::Edge(edge(root).Reversed()));
                        sew.Add(BRepBuilderAPI_MakeFace(wire.Wire(),true).Face());
                    }
                }
            }
            if(a.contact){
                for(int side:{-1,1})
                    panel(profile(a,i,side,true,0,1),profile(b,i,side,true,0,1));
                if(!previous.has(i)||!previous.contact)
                    close(profile(a,i,1,true,0,1),profile(a,i,-1,true,0,1));
                if(!b.has(i)||!b.contact)
                    close(profile(b,i,1,true,0,1),profile(b,i,-1,true,0,1));
            }
            tipFace(a,b,a.contact?0:reach,i*pitch,a.contact?tip:height);
        }
    }

    void ring(const Span* spans,size_t count,const double* circle,
              std::array<BRepBuilderAPI_MakeFace,2>& caps,bool hole){
        circular=circle[2]>0;
        if(circular)axis=gp_Ax1(frame.point({circle[0],circle[1]},0),frame.axis());
        std::array<BRepBuilderAPI_MakeWire,2> wires;
        for(size_t j=0;j<count;j++){
            const Span& a=spans[j];
            const Span& b=spans[(j+1)%count];
            if(circular){
                gp_Vec u(axis.Location(),point(a,0,0)),v(axis.Location(),point(b,0,0));
                angle=u.AngleWithRef(v,axis.Direction());
            }
            for(int k=0;k<2;k++){
                const double z=(k-.5)*height;
                const auto p=point(a,reach+fan,z),q=point(b,reach+fan,z);
                if(circular)wires[k].Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(p,p.Rotated(axis,angle/2),q).Value()).Edge());
                else wires[k].Add(line(p,q));
            }
            sweep(spans[(j+count-1)%count],a,b);
        }
        for(int k=0;k<2;k++){
            if(!hole) caps[k]=BRepBuilderAPI_MakeFace(gp_Pln(frame.point({0,0},(k-.5)*height),frame.axis()),wires[k].Wire(),true);
            else caps[k].Add(wires[k].Wire());
        }
    }

    TopoDS_Shape solid(const char* label="Slot support"){
        sew.Perform();
        if(sew.NbFreeEdges() || sew.NbMultipleEdges() || sew.SewedShape().ShapeType()!=TopAbs_SHELL)
            throw std::invalid_argument(std::string(label)+" profiles do not form one closed shell. Check contacts and spacing.");
        auto solid=BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
        if(!BRepLib::OrientClosedSolid(solid))throw std::invalid_argument("Could not orient support");
        TopoDS_Shape shape=solid;
        if(!BRepCheck_Analyzer(shape,true).IsValid()){
            ShapeFix_Shape fix(shape);
            fix.SetPrecision(Precision::Confusion());
            fix.SetMaxTolerance(tol);
            fix.Perform();
            shape=single_solid(fix.Shape(),label);
        }
        ShapeUpgrade_UnifySameDomain unify(shape,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        return single_solid(unify.Shape(),label);
    }
};
}

extern "C" int pamat_support_solid(const Frame* frame,const Span* spans,const size_t* sizes,
        const double* circles,size_t count,const double* dimensions,PamatShape** out,char* error,size_t size){
    return checked([&]{
        Support builder{*frame,dimensions[0],dimensions[1],dimensions[2],dimensions[3],dimensions[4],0};
        if(builder.fan>0){
            double a=0,b=1;
            for(int k=0;k<50;k++){
                double t=(a+b)*.5;
                if(blend(t,rootSlope)*builder.pitch<builder.height)a=t;else b=t;
            }
            builder.split=(a+b)*.5;
        }
        std::array<BRepBuilderAPI_MakeFace,2> caps;
        for(size_t i=0;i<count;i++){
            builder.ring(spans,sizes[i],circles+3*i,caps,i!=0);
            spans+=sizes[i];
        }
        for(auto& cap:caps)builder.sew.Add(cap.Face());
        auto result=std::make_unique<PamatShape>();
        result->value=builder.solid();
        result->verified_volume=validated_volume(result->value);
        result->index_faces();
        *out=result.release();
    },error,size);
}

// The cutter is an infinite half-space, independent of the selected face bounds.
namespace {
TopTools_IndexedMapOfShape supportPieces(const TopoDS_Shape& shape,const gp_Pnt& p,const gp_Dir& n) {
    const auto face = BRepBuilderAPI_MakeFace(gp_Pln(p, n)).Face();
    const auto half = BRepPrimAPI_MakeHalfSpace(face, p.Translated(gp_Vec(n))).Solid();
    BRepAlgoAPI_Common common;
    NCollection_List<TopoDS_Shape> arguments, tools;
    arguments.Append(shape);
    tools.Append(half);
    common.SetArguments(arguments);
    common.SetTools(tools);
    common.SetNonDestructive(true);
    common.SetRunParallel(pamat::parallel_enabled());
    common.Build();
    if (!common.IsDone() || common.HasErrors())
        throw std::invalid_argument("Could not trim the support with the cutoff plane");
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(common.Shape(), TopAbs_SOLID, solids);
    if (solids.IsEmpty())
        throw std::invalid_argument("Cutoff plane removes the entire support");
    return solids;
}

TopoDS_Shape repairPiece(TopoDS_Shape shape) {
    if (!BRepCheck_Analyzer(shape, true).IsValid()) {
        ShapeFix_Shape fix(shape);
        fix.SetPrecision(Precision::Confusion());
        fix.SetMaxTolerance(tol);
        fix.Perform();
        shape = single_solid(fix.Shape(), "Support cutoff");
    }
    ShapeUpgrade_UnifySameDomain unify(shape, true, true, false);
    unify.SetSafeInputMode(true);
    unify.Build();
    return single_solid(unify.Shape(), "Support cutoff");
}
}

extern "C" int pamat_clip_support(const PamatShape* source, const double* origin,
        const double* normal, PamatShape** out, char* error, size_t size) {
    return checked([&]{
        const gp_Pnt p(origin[0], origin[1], origin[2]);
        const gp_Dir n(normal[0], normal[1], normal[2]);
        const auto solids=supportPieces(source->value,p,n);
        if (solids.Extent() != 1)
            throw std::invalid_argument("Cutoff plane leaves disconnected support pieces");
        auto result = std::make_unique<PamatShape>();
        result->value = repairPiece(solids(1));
        result->verified_volume = validated_volume(result->value);
        result->index_faces();
        *out = result.release();
    }, error, size);
}

// Intersect the actual BRep, independently of display tessellation. Keep
// exact cylinders for surfaces of revolution and sample other curved spans
// for the 2D clipping stage at a fixed modelling tolerance.
extern "C" int pamat_support_section(const PamatShape* source,const Frame* frame,const double* heights,size_t levels,
        const size_t* slots,size_t count,
        void (*emit)(void*,size_t,const double*,int),void* context,char* error,size_t size){
    return checked([&]{
        TopTools_IndexedMapOfShape selected;
        for(size_t i=0;i<count;i++){
            for(const auto& face:source->named_faces.at(slots[i]))selected.Add(face);
        }
        using Cut=std::pair<std::array<double,9>,bool>;
        std::vector<std::vector<Cut>> cuts(levels);
        const auto slice=[&](size_t index){
            const gp_Pnt origin=frame->point({0,0},heights[index]);
            const gp_Dir axis=frame->axis();
            BRepAlgoAPI_Section section(source->value,gp_Pln(origin,axis),false);
            section.SetNonDestructive(true);
            section.SetRunParallel(levels==1 && source->faces.Extent()>=32 && pamat::parallel_enabled());
            section.Build();
            if(!section.IsDone())throw std::invalid_argument("Cannot section the selected body");
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(section.Shape(),TopAbs_EDGE,edges);
            for(const auto& e:edges){
                TopoDS_Shape parent;
                const bool known=section.HasAncestorFaceOn1(e,parent);
                const bool contact=count==0 || (known && selected.Contains(parent));
                const BRepAdaptor_Curve curve(TopoDS::Edge(e));
                GCPnts_QuasiUniformDeflection samples(curve,0.005);
                if(!samples.IsDone())throw std::invalid_argument("Cannot sample a wall section");
                XY slope{},center{};
                double radius=0;
                if(known){
                    BRepAdaptor_Surface surface(TopoDS::Face(parent));
                    if(surface.GetType()==GeomAbs_Plane){
                        gp_Vec n(surface.Plane().Axis().Direction());
                        const double h=n.Dot(axis);
                        if(1-h*h>1e-14)slope=frame->project(n*(-h/(1-h*h)));
                    }else if(surface.GetType()==GeomAbs_Cylinder){
                        const auto cylinder=surface.Cylinder();
                        const gp_Vec d(cylinder.Axis().Direction());
                        if(std::abs(d.Dot(axis))>1.e-8)slope=frame->project(d/d.Dot(axis));
                        if(curve.GetType()==GeomAbs_Circle){
                            const auto circle=curve.Circle();
                            center=frame->project(gp_Vec(origin,circle.Location()));
                            radius=circle.Radius();
                        }
                    }
                }
                for(int j=2;j<=samples.NbPoints();j++){
                    const auto a=frame->project(gp_Vec(origin,samples.Value(j-1)));
                    const auto b=frame->project(gp_Vec(origin,samples.Value(j)));
                    cuts[index].push_back({{a[0],a[1],b[0],b[1],slope[0],slope[1],center[0],center[1],radius},contact});
                }
            }
        };
        pamat::parallel_ranges(levels,1,[&](size_t begin,size_t end){
            for(size_t i=begin;i<end;++i)slice(i);
        });
        for(size_t i=0;i<levels;++i)
            for(const auto& [data,contact]:cuts[i])emit(context,i,data.data(),contact);
    },error,size);
}

// Sample each knot interval separately so every pick survives subdivision.
extern "C" int pamat_support_outline(const XY* points, size_t count,
        void (*emit)(void*,double,double), void* context, char* error, size_t size) {
    return checked([&]{
        const int n=static_cast<int>(count);
        occ::handle<NCollection_HArray1<gp_Pnt>> picks=new NCollection_HArray1<gp_Pnt>(1,n);
        occ::handle<NCollection_HArray1<double>> knots=new NCollection_HArray1<double>(1,n+1);
        knots->SetValue(1,0.);
        for(int i=0;i<n;++i){
            const auto& p=points[i];
            const auto& q=points[(i+1)%n];
            picks->SetValue(i+1,gp_Pnt(p[0],p[1],0));
            knots->SetValue(i+2,knots->Value(i+1)+std::hypot(q[0]-p[0],q[1]-p[1]));
        }
        // Limit overshoot at sharp turns, especially for sparsely sampled slots.
        NCollection_Array1<gp_Vec> tangents(1,n);
        occ::handle<NCollection_HArray1<bool>> flags=new NCollection_HArray1<bool>(1,n);
        for(int i=1;i<=n;++i){
            const auto& p=picks->Value(i);
            const auto in=gp_Vec(picks->Value(i==1?n:i-1),p).Normalized();
            const auto out=gp_Vec(p,picks->Value(i==n?1:i+1)).Normalized();
            if((in+out).Magnitude()<tol)throw std::invalid_argument("Slot outline doubles back");
            const double speed=std::clamp((in.Dot(out)-0.25)*2.,0.001,1.);
            tangents(i)=(in+out).Normalized()*speed;
            flags->SetValue(i,true);
        }
        GeomAPI_Interpolate fit(picks,knots,true,1e-8);
        fit.Load(tangents,flags,false);
        fit.Perform();
        if(!fit.IsDone())throw std::invalid_argument("Cannot fit the slot outline");
        GeomAdaptor_Curve curve(fit.Curve());
        for(int i=1;i<=n;++i){
            GCPnts_QuasiUniformDeflection samples(curve,0.05,knots->Value(i),knots->Value(i+1));
            if(!samples.IsDone())throw std::invalid_argument("Cannot sample the slot outline");
            // Non-uniform knot spacing can put many samples on a nearly
            // straight span, too close to the corner for an inward offset.
            const auto first=samples.Value(1);
            const gp_Vec chord(first,samples.Value(samples.NbPoints()));
            bool straight=true;
            for(int j=2;j<samples.NbPoints();++j){
                if(gp_Vec(first,samples.Value(j)).Crossed(chord).Magnitude()>0.05*chord.Magnitude()){
                    straight=false;
                    break;
                }
            }
            emit(context,first.X(),first.Y());
            if(!straight)for(int j=2;j<samples.NbPoints();++j){
                const auto p=samples.Value(j);
                emit(context,p.X(),p.Y());
            }
        }
    },error,size);
}

// An open guide has no slot interior. Its sections run from the foot or the
// outer spine, through a shared sheet, towards the selected contact surfaces.
namespace {
using XYZ = std::array<double,3>;
using Triangle = std::array<XYZ,3>;
using Pair = std::array<gp_Pnt,2>;
using Rails = std::array<Curve,2>;
gp_Pnt xyz(const XYZ& p){return {p[0],p[1],p[2]};}

struct Hit {
    double distance=1e100;
    gp_Vec normal;
};
struct Contacts {
    IntCurvesFace_ShapeIntersector faces;
    const PamatShape* source;
    const Triangle* mesh;
    const size_t* selected;
    size_t count;
    Contacts(const PamatShape* source,const Triangle* triangles,const size_t* slots,size_t n)
        :source(source),mesh(source?nullptr:triangles),selected(slots),count(n){
        if(!source)return;
        BRep_Builder builder;
        TopoDS_Compound compound;
        builder.MakeCompound(compound);
        TopTools_IndexedMapOfShape unique;
        for(size_t i=0;i<n;++i)
            for(const auto& f:source->named_faces.at(slots[i]))unique.Add(f);
        for(const auto& f:unique)builder.Add(compound,f);
        faces.Load(compound,tol);
    }

    // Signed line/triangle parameter in world millimetres.
    static Hit intersect(const Triangle& tri,gp_Pnt p,gp_Vec dir){
        const auto a=xyz(tri[0]);
        const gp_Vec u(a,xyz(tri[1])),v(a,xyz(tri[2])),q(a,p);
        const auto n=u.Crossed(v);
        const double det=n.Dot(dir);
        if(std::abs(det)<1e-12)return {};
        const double x=q.Crossed(v).Dot(dir)/det,y=u.Crossed(q).Dot(dir)/det;
        if(x< -tol || y< -tol || x+y>1+tol)return {};
        return {-q.Dot(n)/det,n.Normalized()};
    }
    Hit nearest(gp_Pnt p,gp_Vec dir){
        Hit best;
        if(mesh){
            for(size_t i=0;i<count;++i){
                auto h=intersect(mesh[selected[i]],p,dir);
                if(std::abs(h.distance)<std::abs(best.distance))best=h;
            }
        }else{
            faces.Perform(gp_Lin(p,gp_Dir(dir)),-1.e9,1.e9);
            if(faces.IsDone())for(int i=1;i<=faces.NbPnt();++i){
                const double t=faces.WParameter(i);
                if(std::abs(t)>=std::abs(best.distance))continue;
                const auto& face=faces.Face(i);
                gp_Pnt hit;
                gp_Vec u,v;
                BRepAdaptor_Surface(face).D1(faces.UParameter(i),faces.VParameter(i),hit,u,v);
                auto normal=u.Crossed(v);
                if(normal.Magnitude()<1.e-12)continue;
                if(face.Orientation()==TopAbs_REVERSED)normal.Reverse();
                best={t,normal.Normalized()};
            }
        }
        return best;
    }
};

Curve rail(gp_Pnt a,gp_Pnt b,double smooth=0,double slope=0){
    // Quartic Hermite profile, with optional easing at the two ends.
    Curve c;
    const gp_Vec delta(a,b);
    for(int k=0;k<5;k++){
        const double t=k/4.;
        const double eased=k==1?slope/4:k==3?1-slope/4:t;
        c[k]=a.Translated(delta*(t+smooth*(eased-t)));
    }
    return c;
}
struct Station {
    gp_Pnt wall;
    gp_Vec out,across;
    double z;
    Pair section(double depth,double width,double offset=0)const{
        auto center=wall.Translated(out*depth+across*offset);
        return {center.Translated(across*(-width/2)),center.Translated(across*(width/2))};
    }
};
struct PathSupport {
    const Frame& base;
    Contacts& contacts;
    double thickness,reach,tip,tab,spacing,extension,endWidth;
    bool flip;
    double pitch;
    int count;
    bool parallel;
    Support shell;
    std::vector<gp_Pnt> guide;
    std::vector<gp_Vec> widths;
    std::vector<double> lengths;
    gp_Vec up;
    double root,top,length;
    bool trim=false;
    bool side()const{return endWidth>0;}
    double height(gp_Pnt p)const{return gp_Vec(base.point({0,0},0),p).Dot(up);}
    PathSupport(const Frame& f,Contacts& c,const double* d)
        :base(f),contacts(c),thickness(d[0]),reach(d[1]),tip(d[2]),tab(d[3]),spacing(d[4]),
        extension(d[5]),endWidth(d[6]),flip(d[7]!=0),pitch(d[8]),count(int(d[9])),
        parallel(d[10]!=0),shell{f,0,0,0,0,0,0},up(f.axis()){}

    void fit(const XYZ* points,int n){
        occ::handle<NCollection_HArray1<gp_Pnt>> picks=new NCollection_HArray1<gp_Pnt>(1,n);
        const bool reverse=side() && height(xyz(points[0]))>height(xyz(points[n-1]));
        for(int i=1;i<=n;++i)picks->SetValue(i,xyz(points[reverse?n-i:i-1]));
        GeomAPI_Interpolate fit(picks,false,1.e-8);
        fit.Perform();
        if(!fit.IsDone())throw std::invalid_argument("Cannot fit the contact path");
        GeomAdaptor_Curve curve(fit.Curve());
        GCPnts_QuasiUniformDeflection samples(curve,0.015);
        if(!samples.IsDone())throw std::invalid_argument("Cannot sample the contact path");
        // The base clips the finished shape. It must not shorten every
        // branch just because one pick lies near the plane.
        root=reach+pitch*1.5;
        if(side())root=std::min(root,reach+(extension-reach)*.9);
        for(int i=1;i<=samples.NbPoints();++i){
            const auto p=samples.Value(i);
            if(!guide.empty()){
                const gp_Vec delta(guide.back(),p);
                if(delta.Magnitude()<tol)continue;
                if(side()?delta.Dot(up)<tol:delta.Crossed(up).Magnitude()<tol)
                    throw std::invalid_argument(side()?"Pick a path rising along the wall":"Pick a path with a continuous base projection");
            }
            // Derive width from the fitted curve before introducing any
            // extra cuts. Chords through closely spaced split points can
            // otherwise turn a smooth path into overlapping sections.
            gp_Vec width;
            if(!side()){
                width=up.Crossed(curve.DN(samples.Parameter(i),1));
                if(width.Magnitude()<tol)throw std::invalid_argument("Pick a path with a continuous base projection");
                width.Normalize();
            }
            // Split exactly where the straight web runs out or the side
            // profile reaches the base. Keep the two slopes independent.
            if(!guide.empty()){
                const double level=side()?0:root+extension;
                const double a=height(guide.back())-level,b=height(p)-level;
                if((a>tol && b< -tol) || (a< -tol && b>tol)){
                    const auto cut=guide.back().Translated(gp_Vec(guide.back(),p)*(a/(a-b)));
                    lengths.push_back(lengths.back()+cut.Distance(guide.back()));
                    guide.push_back(cut);
                    const double t=a/(a-b);
                    widths.push_back(widths.back()*(1-t)+width*t);
                }
            }
            lengths.push_back(guide.empty()?0:lengths.back()+p.Distance(guide.back()));
            guide.push_back(p);
            widths.push_back(width);
            if(height(p)<(side()?0:root+extension)-tol)trim=true;
        }
        if(guide.size()<2)throw std::invalid_argument("Pick a longer contact path");
        top=height(guide.back());
        length=lengths.back();
        if(side() && top<=tol)throw std::invalid_argument("No wall above the base plane");
    }

    Station at(double s,Contacts& query)const{
        const size_t i=std::clamp<size_t>(std::upper_bound(lengths.begin(),lengths.end(),s)-lengths.begin(),1,guide.size()-1);
        const double t=(s-lengths[i-1])/(lengths[i]-lengths[i-1]);
        auto p=guide[i-1].Translated(gp_Vec(guide[i-1],guide[i])*t);
        gp_Vec out=-up,across;
        if(side()){
            auto h=query.nearest(p,gp_Vec(base.u[0],base.u[1],base.u[2]));
            auto k=query.nearest(p,gp_Vec(base.v[0],base.v[1],base.v[2]));
            if(std::abs(k.distance)<std::abs(h.distance))h=k;
            out=h.normal-up*h.normal.Dot(up);
            if(out.Magnitude()<tol)throw std::invalid_argument("Select the wall along the contact path");
            out.Normalize();
            if(flip)out.Reverse();
            across=up.Crossed(out);
        }else{
            across=widths[i-1]*(1-t)+widths[i]*t;
            if(across.Magnitude()<tol)throw std::invalid_argument("Contact path doubles back");
            across.Normalize();
        }
        auto h=query.nearest(p,out);
        if(std::abs(h.distance)>reach*.5)throw std::invalid_argument("Pick points along the selected contact surfaces");
        if(!query.mesh && h.normal.Dot(out)<=tol)
            throw std::invalid_argument("Support intersects the source solid. Check direction and base plane");
        p.Translate(out*h.distance);

        return {p,out,across,height(p)};
    }
    void cap(const Pair& a,const Pair& b){
        shell.panel(rail(a[0],a[1]),rail(b[0],b[1]));
    }
    void skin(const Rails& a,const Rails& b,bool first,bool last){
        for(int j:{0,1})shell.panel(a[j],b[j]);
        if(first)shell.panel(a[0],a[1]);
        if(last)shell.panel(b[0],b[1]);
    }
    Rails join(const Pair& a,const Pair& b){
        return {rail(a[0],b[0]),rail(a[1],b[1])};
    }
    Rails transition(const Pair& a,const Pair& b,gp_Vec axis,double depth,double slope){
        Rails profiles;
        for(int j:{0,1}){
            const auto lateral=b[j].Translated(axis*(-depth));
            profiles[j]=rail(a[j],lateral,1,slope);
            for(int k=0;k<5;k++)profiles[j][k].Translate(axis*(depth*k/4.));
        }
        return profiles;
    }
    void trunk(Station a,Station b,bool first,bool last){
        auto inner=[&](Station s){return s.section(root,thickness);};
        if(!side()){
            // Extend a full 45-degree foot below the plane where the
            // contact is low. Never fold the web back through its branches.
            // Avoid a cap partly coincident with the Boolean cutter. The
            // small overrun is removed with the rest of the hidden foot.
            const double overrun=trim?0.01:0;
            auto shoulderDepth=[&](Station s){
                if(extension==0)return std::max(s.z+overrun,root+0.01);
                return s.z>root+extension+tol?s.z-extension:root;
            };
            auto shoulder=[&](Station s){return s.section(shoulderDepth(s),thickness);};
            auto foot=[&](Station s){
                const double flare=extension>0?extension+overrun:0;
                return s.section(shoulderDepth(s)+flare,thickness+2*flare);
            };
            if(shoulderDepth(a)+extension>a.z+tol || shoulderDepth(b)+extension>b.z+tol)trim=true;
            const bool webA=shoulderDepth(a)>root+tol,webB=shoulderDepth(b)>root+tol;
            if(webA && webB){
                skin(join(inner(a),shoulder(a)),join(inner(b),shoulder(b)),first,last);
            }else if(webA || webB){
                // One end of the web collapses to the shoulder. Closing a
                // triangle avoids a zero-length edge in the sewn shell.
                const Station start=webA?b:a,end=webA?a:b;
                for(int j:{0,1})shell.close(rail(inner(start)[j],inner(end)[j]),
                    rail(inner(start)[j],shoulder(end)[j]));
                if((webA && first)||(webB && last))cap(inner(end),shoulder(end));
            }
            if(extension>0)skin(join(shoulder(a),foot(a)),join(shoulder(b),foot(b)),first,last);
            cap(foot(a),foot(b));
            return;
        }
        // Extrapolate only the central buttress below the lowest contact.
        if(first && a.z>tol){
            Station bottom=a;
            bottom.wall.Translate(up*(-a.z));
            bottom.z=0;
            trunk(bottom,a,true,false);
            cap(inner(bottom),inner(a));
            first=false;
        }
        const auto start=inner(a),finish=inner(b);
        const double narrow=root+std::min(thickness*.2,(extension-root)*.8);
        // Exact cubic smoothstep along height, restricted to this span.
        auto outer=[&](Station s,int j,double dz){
            const double t=std::max(0.,s.z/top);
            const double factor=1-blend(t,0)-6*t*(1-t)*dz/top;
            const double depth=narrow+(extension-narrow)*factor;
            const double width=thickness+(endWidth-thickness)*factor;
            return s.section(depth,width)[j];
        };
        Rails edges;
        for(int j:{0,1}){
            const double dz=(b.z-a.z)/3;
            auto p=outer(a,j,0),q=outer(b,j,0);
            const gp_Vec run(a.wall,b.wall);
            auto u=outer(a,j,dz).Translated(run/3),v=outer(b,j,-dz).Translated(-run/3);
            // Elevate cubic to quartic for the common panel builder.
            edges[j]={p,gp_Pnt((p.XYZ()+u.XYZ()*3)/4),gp_Pnt((u.XYZ()+v.XYZ())/2),
                gp_Pnt((v.XYZ()*3+q.XYZ())/4),q};
            shell.panel(rail(start[j],finish[j]),edges[j]);
        }
        shell.panel(edges[0],edges[1]);
        if(first)cap(start,{edges[0][0],edges[1][0]});
        if(last)cap(finish,{edges[0][4],edges[1][4]});
    }

    Rails connection(Station s,double offset){
        auto end=s.section(0,tip,offset);
        for(auto& p:end){
            auto hit=contacts.nearest(p,s.out);
            if(std::abs(hit.distance)>reach*.9)
                throw std::invalid_argument("Branch tips extend beyond the selected surface. Reduce branch spacing or count, move the path inward, or select adjacent faces.");
            p.Translate(s.out*hit.distance);
        }
        return transition(s.section(reach,thickness,offset),end,s.out,-reach,0);
    }
    void attach(Station a,Station b,double offset,bool first,bool last){
        auto left=connection(a,offset),right=connection(b,offset);
        // Endpoints alone can straddle a gap in a painted region. Check
        // inside the contact strip, including between the two tip edges.
        const auto run=gp_Vec(a.wall,b.wall);
        const double samples=std::ceil(run.Magnitude()/thickness);
        if(samples>10000)throw std::invalid_argument("Reduce the contact length or increase thickness");
        const int steps=std::max(2,int(samples));
        const auto p=a.section(0,0,offset)[0],q=b.section(0,0,offset)[0];
        // Mesh ray tests only read the selected triangles. A solid query
        // reuses a mutable face intersector and stays on the caller here.
        const size_t grain=contacts.mesh && contacts.count>=512 ? 2 : steps;
        pamat::parallel_ranges(steps-1,grain,[&](size_t begin,size_t end){
            for(size_t i=begin;i<end;i++){
                const double t=double(i+1)/steps;
                const auto dir=a.out*(1-t)+b.out*t;
                if(dir.Magnitude()<tol || std::abs(contacts.nearest(p.Translated(gp_Vec(p,q)*t),dir.Normalized()).distance)>reach*.9)
                    throw std::invalid_argument("Select continuous contact surfaces along each tip");
            }
        });
        skin(left,right,first,last);
        cap({left[0][4],left[1][4]},{right[0][4],right[1][4]});
    }
    void across(){
        std::vector<double> cuts=lengths;
        if(tab){
            if(length/spacing>10000)throw std::invalid_argument("Increase tab spacing");
            int n=std::max(1,int(std::floor((length-tab)/spacing))+1);
            for(int i=0;i<n;++i){
                const double center=length/2+(i-(n-1)*.5)*spacing;
                for(double s:{center-tab/2,center+tab/2})if(s>tol && s<length-tol)cuts.push_back(s);
            }
        }
        std::sort(cuts.begin(),cuts.end());
        cuts.erase(std::unique(cuts.begin(),cuts.end(),[](double a,double b){return b-a<tol;}),cuts.end());
        if(cuts.size()*count>50000)throw std::invalid_argument("Reduce the number of contacts");
        const auto connected=[&](size_t i){
            if(!i || i>=cuts.size())return false;
            if(!tab)return true;
            const int n=std::max(1,int(std::floor((length-tab)/spacing))+1);
            const double d=(cuts[i]+cuts[i-1]-length+(n-1)*spacing)*.5;
            const int k=std::clamp(int(std::round(d/spacing)),0,n-1);
            return std::abs(d-k*spacing)<tab/2;
        };
        // Resolve independent contact stations before the ordered sewing pass.
        // Defer a failed station until its turn so earlier span errors win.
        const size_t grain=contacts.mesh && contacts.count>=512 ? 1 : 8;
        std::vector<Station> stations;
        std::vector<std::exception_ptr> failures;
        if(cuts.size()>=2*grain && pamat::parallel_enabled()){
            stations.resize(cuts.size());
            failures.resize(cuts.size());
            pamat::parallel_ranges(cuts.size(),grain,[&](size_t begin,size_t end){
                Contacts query(contacts.source,contacts.mesh,contacts.selected,contacts.count);
                for(size_t i=begin;i<end;++i){
                    try { stations[i]=at(cuts[i],query); }
                    catch(...) { failures[i]=std::current_exception(); break; }
                }
            });
        }
        const auto station=[&](size_t i){
            if(stations.empty())return at(cuts[i],contacts);
            if(failures[i])std::rethrow_exception(failures[i]);
            return stations[i];
        };
        auto a=station(0);
        for(size_t i=1;i<cuts.size();++i){
            const bool first=i==1,last=i+1==cuts.size();
            auto b=station(i);
            trunk(a,b,first,last);
            for(int j=0;j<count;++j){
                const double index=j-(count-1)*.5,offset=index*pitch;
                if(count>1){
                    // Partition the root across its thickness. Adjacent skins
                    // meet at a common edge and open with a finite angle.
                    auto fork=[&](Station s){
                        return transition(s.section(root,thickness/count,index*thickness/count),
                            s.section(reach,thickness,offset),s.out,reach-root,rootSlope);
                    };
                    skin(fork(a),fork(b),first,last);
                }
                if(connected(i))attach(a,b,offset,!connected(i-1),!connected(i+1));
                else cap(a.section(reach,thickness,offset),b.section(reach,thickness,offset));
            }
            a=b;
        }
    }

    void along(){
        const double width=tab?tab:thickness;
        const double group=(count-1)*pitch+width;
        const double repeat=group+(tab?spacing-tab:pitch-width);
        if(width>pitch || group>length+tol)
            throw std::invalid_argument("Reduce branch count, width or spacing to fit the path");
        if(length/repeat*count>10000)throw std::invalid_argument("Increase branch spacing");
        const int groups=1+int(std::floor((length-group)/repeat));
        const bool sharedTips=width==pitch;
        const double step=std::min({pitch*.8,thickness,group/count});
        // Every finger owns a short interval on the trunk and fans out to
        // a wider pitch on the guide. Split the trunk at those intervals.
        double cursor=0;
        auto fillGap=[&](double stop){
            while(stop-cursor>tol){
                auto knot=std::upper_bound(lengths.begin(),lengths.end(),cursor+tol);
                double next=knot==lengths.end() || *knot>=stop-tol ? stop:*knot;
                auto a=at(cursor,contacts),b=at(next,contacts);
                trunk(a,b,cursor<tol,next>length-tol);
                cap(a.section(root,thickness),b.section(root,thickness));
                cursor=next;
            }
        };
        for(int i=0;i<groups;++i){
            double center=length/2+(i-(groups-1)*.5)*repeat;
            for(int j=0;j<count;++j){
                const double index=j-(count-1)*.5;
                const double start=center+index*step-step*.4,stop=start+step*.8;
                fillGap(start);
                // Carry every bend through both ends of a finger. A single
                // chord across a bent root would leave a hole in the shell.
                const double target=center+index*pitch-width/2;
                std::vector<double> fractions{0,1};
                for(auto [lo,span]:{std::pair{start,stop-start},std::pair{target,width}}){
                    auto knot=std::upper_bound(lengths.begin(),lengths.end(),lo+tol);
                    for(;knot!=lengths.end() && *knot<lo+span-tol;++knot)
                        fractions.push_back((*knot-lo)/span);
                }
                std::sort(fractions.begin(),fractions.end());
                // Merge by physical distance, not just by parameter. Both
                // rails must have a usable edge at every subdivision.
                const double minStep=tol*10/std::min(width,stop-start);
                fractions.erase(std::unique(fractions.begin(),fractions.end(),[&](double a,double b){
                    return b-a<minStep;
                }),fractions.end());
                fractions.back()=1;
                auto fork=[&](Station src,Station dst){
                    return transition(src.section(root,thickness),dst.section(reach,thickness),
                        src.out,reach-root,rootSlope);
                };
                for(size_t k=1;k<fractions.size();++k){
                    const double u=fractions[k-1],v=fractions[k];
                    const double x=start+(stop-start)*u,y=start+(stop-start)*v;
                    const bool first=k==1,last=k+1==fractions.size();
                    const auto left=at(x,contacts),right=at(y,contacts);
                    // Use precisely the same sections for the trunk and fork.
                    // Subdividing them independently leaves unmatched seams.
                    trunk(left,right,x<tol,y>length-tol);
                    cursor=y;
                    auto a=at(target+width*u,contacts),b=at(target+width*v,contacts);
                    skin(fork(left,a),fork(right,b),first,last);
                    // Touching tabs share an interior boundary. Capping it
                    // twice would leave two coincident walls inside the solid.
                    attach(a,b,0,first && (!sharedTips || j==0),last && (!sharedTips || j==count-1));
                }
            }
        }
        fillGap(length);
    }
};

void checkMeshClearance(const TopoDS_Shape& solid,const Triangle* mesh,size_t count){
    // A wide triangle can cross the entire sheet without any of its
    // vertices lying inside. Check the support edges against it as well.
    Bnd_Box bounds;
    BRepBndLib::Add(solid,bounds,false);
    std::vector<std::pair<gp_Pnt,gp_Pnt>> segments;
    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(solid,TopAbs_EDGE,edges);
    for(const auto& edge:edges){
        BRepAdaptor_Curve curve(TopoDS::Edge(edge));
        GCPnts_QuasiUniformDeflection samples(curve,.01);
        if(!samples.IsDone())throw std::invalid_argument("Cannot check support clearance");
        for(int i=2;i<=samples.NbPoints();++i)
            segments.emplace_back(samples.Value(i-1),samples.Value(i));
    }
    pamat::parallel_ranges(count,256,[&](size_t begin,size_t end){
        BRepClass3d_SolidClassifier classifier(solid);
        for(size_t i=begin;i<end;i++){
            const auto& tri=mesh[i];
            Bnd_Box box;
            for(auto& p:tri)box.Add(xyz(p));
            if(bounds.IsOut(box))continue;
            for(auto& p:tri)if(!bounds.IsOut(xyz(p))){
                classifier.Perform(xyz(p),tol);
                if(classifier.State()==TopAbs_IN)throw std::invalid_argument("Support intersects the source mesh");
            }
            for(const auto& [a,b]:segments){
                Bnd_Box segment; segment.Add(a); segment.Add(b);
                if(box.IsOut(segment))continue;
                gp_Vec ray(a,b);
                const double len=ray.Magnitude();
                if(len<tol)continue;
                double distance=Contacts::intersect(tri,a,ray/len).distance;
                if(distance>tol && distance<len-tol)
                    throw std::invalid_argument("Support crosses the source mesh");
            }
        }
    });
}

TopoDS_Shape checkClearance(TopoDS_Shape solid,const PamatShape* source,const Triangle* mesh,size_t triangles){
    pamat::SweepValidationBudget budget;
    BOPAlgo_ArgumentAnalyzer check;
    check.SetShape1(solid);
    check.SetRunParallel(pamat::parallel_enabled());
    check.SelfInterMode()=true;
    check.StopOnFirstFaulty()=true;
    try { check.Perform(); }
    catch(...) { budget.Verify(); throw; }
    budget.Verify();
    if(check.HasFaulty())throw std::invalid_argument("Support intersects itself. Reduce the width or spread");
    if(!source){
        checkMeshClearance(solid,mesh,triangles);
        return solid;
    }
    // Trim small chord errors at curved contacts, but never silently carve
    // a path through another part of the source.
    BRepAlgoAPI_Cut cut;
    NCollection_List<TopoDS_Shape> objects,tools;
    objects.Append(solid);
    tools.Append(source->value);
    cut.SetArguments(objects);
    cut.SetTools(tools);
    cut.SetNonDestructive(true);
    cut.SetRunParallel(pamat::parallel_enabled());
    try { cut.Build(); }
    catch(...) { budget.Verify(); throw; }
    budget.Verify();
    if(!cut.IsDone() || cut.HasErrors())throw std::invalid_argument("Cannot check support clearance");
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(cut.Shape(),TopAbs_SOLID,solids);
    if(solids.Extent()!=1 || positive_volume(solids(1))<positive_volume(solid)*.999)
        throw std::invalid_argument("Support intersects the source solid");
    if(!cut.HasModified() && !cut.HasDeleted())return solid;
    ShapeUpgrade_UnifySameDomain unify(solids(1),true,true,false);
    unify.SetSafeInputMode(true);
    unify.Build();
    return single_solid(unify.Shape(),"Path support");
}
}

extern "C" int pamat_path_support(const PamatShape* source,const size_t* selected,size_t selectedCount,
        const Triangle* mesh,size_t triangles,const Frame* base,const XYZ* points,size_t n,
        const double* settings,void (*emit)(void*,const XYZ*),void* context,
        void (*piece)(void*,PamatShape*),void* pieces,char* error,size_t size){
    return checked([&]{
        Contacts contacts(source,mesh,selected,selectedCount);
        PathSupport support(*base,contacts,settings);
        support.fit(points,n);
        if(support.parallel)support.along();else support.across();
        const auto shape=support.shell.solid("Path support");
        auto publish=[&](const TopoDS_Shape& part){
            auto result=std::make_unique<PamatShape>();
            result->value=checkClearance(part,source,mesh,triangles);
            result->verified_volume=validated_volume(result->value);
            result->index_faces();
            piece(pieces,result.release());
        };
        if(support.trim){
            const auto solids=supportPieces(shape,base->point({0,0},0),base->axis());
            for(const auto& part:solids)publish(repairPiece(part));
        }else publish(shape);
        for(double distance:support.lengths){
            const auto s=support.at(distance,contacts);
            const XYZ sample[]={{s.wall.X(),s.wall.Y(),s.wall.Z()},
                {s.out.X(),s.out.Y(),s.out.Z()},{s.across.X(),s.across.Y(),s.across.Z()}};
            emit(context,sample);
        }
    },error,size);
}
