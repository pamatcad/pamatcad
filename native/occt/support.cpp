#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Section.hxx>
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

    TopoDS_Shape solid(){
        sew.Perform();
        if(sew.NbFreeEdges() || sew.NbMultipleEdges() || sew.SewedShape().ShapeType()!=TopAbs_SHELL)
            throw std::invalid_argument("Slot profiles do not form one closed shell. Check wall selection and spacing.");
        auto solid=BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
        if(!BRepLib::OrientClosedSolid(solid))throw std::invalid_argument("Could not orient support");
        TopoDS_Shape shape=solid;
        if(!BRepCheck_Analyzer(shape,true).IsValid()){
            ShapeFix_Shape fix(shape);
            fix.SetPrecision(Precision::Confusion());
            fix.SetMaxTolerance(tol);
            fix.Perform();
            shape=single_solid(fix.Shape(),"Slot support");
        }
        ShapeUpgrade_UnifySameDomain unify(shape,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        return single_solid(unify.Shape(),"Slot support");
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
extern "C" int pamat_clip_support(const PamatShape* source, const double* origin,
        const double* normal, PamatShape** out, char* error, size_t size) {
    return checked([&]{
        const gp_Pnt p(origin[0], origin[1], origin[2]);
        const gp_Dir n(normal[0], normal[1], normal[2]);
        const auto face = BRepBuilderAPI_MakeFace(gp_Pln(p, n)).Face();
        const auto half = BRepPrimAPI_MakeHalfSpace(face, p.Translated(gp_Vec(n))).Solid();
        BRepAlgoAPI_Common common;
        NCollection_List<TopoDS_Shape> arguments, tools;
        arguments.Append(source->value);
        tools.Append(half);
        common.SetArguments(arguments);
        common.SetTools(tools);
        common.SetNonDestructive(true);
        common.Build();
        if (!common.IsDone() || common.HasErrors())
            throw std::invalid_argument("Could not trim the support with the cutoff plane");
        TopTools_IndexedMapOfShape solids;
        TopExp::MapShapes(common.Shape(), TopAbs_SOLID, solids);
        if (solids.IsEmpty())
            throw std::invalid_argument("Cutoff plane removes the entire support");
        if (solids.Extent() != 1)
            throw std::invalid_argument("Cutoff plane leaves disconnected support pieces");
        auto shape = single_solid(common.Shape(), "Support cutoff");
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
        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(unify.Shape(), "Support cutoff");
        result->verified_volume = validated_volume(result->value);
        result->index_faces();
        *out = result.release();
    }, error, size);
}

// Intersect the actual BRep, independently of display tessellation. Keep
// exact cylinders for surfaces of revolution and sample other curved spans
// for the 2D clipping stage at a fixed modelling tolerance.
extern "C" int pamat_support_section(const PamatShape* source,const Frame* frame,double z,
        const size_t* slots,size_t count,
        void (*emit)(void*,const double*,int),void* context,char* error,size_t size){
    return checked([&]{
        TopTools_IndexedMapOfShape selected;
        for(size_t i=0;i<count;i++){
            for(const auto& face:source->named_faces.at(slots[i]))selected.Add(face);
        }
        const gp_Pnt origin=frame->point({0,0},z);
        const gp_Dir axis=frame->axis();
        BRepAlgoAPI_Section section(source->value,gp_Pln(origin,axis),false);
        section.SetNonDestructive(true);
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
                const double data[]={a[0],a[1],b[0],b[1],slope[0],slope[1],center[0],center[1],radius};
                emit(context,data,contact);
            }
        }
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
