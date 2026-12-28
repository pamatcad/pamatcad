#include <BRepCheck_Analyzer.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <GeomConvert.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <BRepFill.hxx>
#include "parallel.hxx"
#include <TopoDS_Wire.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BSplineCurve.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepLib.hxx>
#include <TopoDS_Shell.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>

namespace {
TopoDS_Shape combine(const TopoDS_Shape& part, const TopoDS_Shape& tool, BOPAlgo_Operation operation) {
    std::unique_ptr<BRepAlgoAPI_BooleanOperation> op;
    if (operation==BOPAlgo_COMMON) op = std::make_unique<BRepAlgoAPI_Common>();
    else if (operation==BOPAlgo_FUSE) op = std::make_unique<BRepAlgoAPI_Fuse>();
    else op = std::make_unique<BRepAlgoAPI_Cut>();
    op->SetNonDestructive(true);
    op->SetArguments({part});
    op->SetTools({tool});
    op->Build();
    if (!op->IsDone() || op->HasErrors()) throw std::invalid_argument("Sheet intersection failed");
    return op->Shape();
}

TopoDS_Shape block(gp_Pnt p, gp_Vec u, gp_Vec v, gp_Vec h) {
    BRepBuilderAPI_MakePolygon wire(p,p.Translated(u),p.Translated(u+v),p.Translated(v),true);
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wire.Wire()),h).Shape();
}

TopoDS_Shape translate(const TopoDS_Shape& shape, gp_Vec v) {
    gp_Trsf move;
    move.SetTranslation(v);
    return BRepBuilderAPI_Transform(shape,move,true).Shape();
}

// The tangent line is on the midplane. Out points away from the fixed panel.
TopoDS_Shape flange(gp_Pnt p, gp_Vec span, gp_Vec out, gp_Vec up,
                    double radius, double thickness, double angle, double leg) {
    const auto center = p.Translated(up*(radius+thickness/2));
    auto radial = [&](double a) { return out*std::sin(a)-up*std::cos(a); };
    auto point = [&](double r, double a) { return center.Translated(radial(a)*r); };
    const auto tip = (out*std::cos(angle)+up*std::sin(angle))*leg;
    BRepBuilderAPI_MakeWire wire;
    auto arc = [&](double r, double a, double b) {
        wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(point(r,a),point(r,(a+b)/2),point(r,b)).Value()));
    };
    auto line = [&](gp_Pnt a, gp_Pnt b) { wire.Add(BRepBuilderAPI_MakeEdge(a,b)); };
    double outer=radius+thickness;
    arc(radius,0,angle);
    auto inside=point(radius,angle), outside=point(outer,angle);
    if(leg>0) line(inside,inside.Translated(tip));
    line(inside.Translated(tip),outside.Translated(tip));
    if(leg>0) line(outside.Translated(tip),outside);
    arc(outer,angle,0);
    line(point(outer,0),point(radius,0));
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wire.Wire()),span).Shape();
}

// A bend is a strip between four curves: two radii at each end.
// Quadratic rational spans describe exact circular arcs. The same axial
// control points trim both skins and the corresponding developed strip.
TopoDS_Shape variable_bend(gp_Pnt p, gp_Vec span, gp_Vec out, gp_Vec up,
                       double r, double t, double angle, double allowance,
                       const double* start, const double* end, bool flat, const double* fold_shift = nullptr) {
    constexpr int spans = 8, count = 2*spans+1;
    const auto center = p.Translated(up*(r+t/2));
    const auto axis = span.Normalized();
    const double weight = std::cos(angle/(2*spans));
    NCollection_Array1<double> u(1,spans+1), v(1,2);
    NCollection_Array1<int> mu(1,spans+1), mv(1,2);
    for (int i=0; i<=spans; ++i) {
        u(i+1) = double(i)/spans;
        mu(i+1) = i==0 || i==spans ? 3 : 2;
    }
    v(1)=0.; v(2)=1.; mv(1)=mv(2)=2;
    auto reach = [&](const double* m, int i) {
        const double shoulder = std::max(0.,m[1]-m[3]*std::sin(angle));
        const auto limit = [&](int k) {
            const double a = angle*k/(2*spans);
            return shoulder + m[3]*std::sin(a)/(k%2 ? weight : 1.);
        };
        if (shoulder < 1e-8 || i >= spans) return limit(i);
        // Keep the base end tangent to the circular relief. Average adjacent
        // controls at knots for a smooth transition onto the bisector.
        const auto control = [&](int k) {
            // Delay the transition for deeper cuts so the developing edge
            // clears the circular opening before it approaches the seam.
            const double distance = allowance*(k-1)/(2*spans);
            const double finish = allowance*(spans-2)/(2*spans);
            if (distance >= finish) return limit(k);
            if (distance <= shoulder) return 0.;
            const double f = (distance-shoulder)/(finish-shoulder);
            return limit(k)*f*f*(3.-2.*f);
        };
        if (!i) return 0.;
        return i%2 ? control(i) : (control(i-1)+control(i+1))/2.;
    };
    gp_Pnt rails[4][count];
    for (int i=0; i<count; ++i) {
        const double fraction = double(i)/(count-1);
        const double a = angle*fraction;
        const auto radial = flat ? -up : (out*std::sin(a)-up*std::cos(a))/(i%2 ? weight : 1.);
        const auto origin = flat ? center.Translated(out*(allowance*fraction)) : center;
        for (int skin=0; skin<2; ++skin) {
            const auto base = origin.Translated(radial*(r+skin*t));
            // The sketch line is the developed centerline. Opposite tangents
            // shift by equal and opposite distances on each straight edge.
            const double a0 = fold_shift ? fold_shift[0]*(2*fraction-1) : reach(start,i);
            const double a1 = fold_shift ? fold_shift[1]*(2*fraction-1) : reach(end,i);
            rails[skin][i] = base.Translated(-axis*a0);
            rails[skin+2][i] = base.Translated(span+axis*a1);
        }
    }
    if (flat) {
        // Keep the blank skins planar so the entire perimeter survives face merging.
        auto side = [&](int rail) {
            NCollection_Array1<gp_Pnt> poles(1,count);
            NCollection_Array1<double> weights(1,count);
            for (int i=0; i<count; ++i) {
                poles(i+1) = rails[rail][i];
                weights(i+1) = i%2 ? weight : 1.;
            }
            return BRepBuilderAPI_MakeEdge(new Geom_BSplineCurve(poles,weights,u,mu,2)).Edge();
        };
        BRepBuilderAPI_MakeWire wire;
        wire.Add(side(0));
        wire.Add(BRepBuilderAPI_MakeEdge(rails[0][count-1],rails[2][count-1]));
        wire.Add(side(2));
        wire.Add(BRepBuilderAPI_MakeEdge(rails[2][0],rails[0][0]));
        return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wire.Wire(),true),-up*t).Shape();
    }
    BRepBuilderAPI_Sewing sew(1.e-6);
    auto panel = [&](int first, int last) {
        NCollection_Array2<gp_Pnt> poles(1,count,1,2);
        NCollection_Array2<double> weights(1,count,1,2);
        for (int i=0; i<count; ++i) {
            poles(i+1,1)=rails[first][i];
            poles(i+1,2)=rails[last][i];
            weights(i+1,1)=weights(i+1,2)=i%2 ? weight : 1.;
        }
        occ::handle<Geom_BSplineSurface> surface =
            new Geom_BSplineSurface(poles,weights,u,v,mu,mv,2,1);
        sew.Add(BRepBuilderAPI_MakeFace(surface,1.e-7).Face());
    };
    panel(0,1); panel(1,3); panel(3,2); panel(2,0);
    for (int i : {0,count-1}) {
        BRepBuilderAPI_MakePolygon cap(rails[0][i],rails[1][i],rails[3][i],rails[2][i],true);
        sew.Add(BRepBuilderAPI_MakeFace(cap.Wire()).Face());
    }
    sew.Perform();
    if (sew.NbFreeEdges() || sew.NbMultipleEdges() || sew.SewedShape().ShapeType()!=TopAbs_SHELL)
        throw std::invalid_argument("Could not join bend faces");
    auto solid = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
    if (!BRepLib::OrientClosedSolid(solid)) throw std::invalid_argument("Open bend");
    return solid;
}

TopoDS_Shape finish(const TopoDS_Shape& source) {
    ShapeUpgrade_UnifySameDomain merge(source,true,true,false);
    merge.Build();
    auto result=single_solid(merge.Shape(),"Sheet metal");
    validated_volume(result);
    return result;
}
}

// Rust passes this record by reference. Do not retain its vectors.
struct SheetChange {
    double origin[3], span[3], outward[3], normal[3];
    double thickness, radius, angle, leg, allowance, flat, fold;
    double trim, left, right, relief_width, relief_depth, round, trim_start, trim_end;
    double miter_start[4], miter_end[4], corner_extension, miter_stage, fold_shift[2], partial[2], parent;
};
static_assert(sizeof(SheetChange)==42*sizeof(double));

// Map the trimmed profile to two coaxial cylinders. Axial distance and
// developed arc length are affine in UV, including rational sketch curves.
static TopoDS_Shape wrapped_profile(const TopoDS_Face& face,gp_Pnt p,gp_Vec out,gp_Vec up,
                                    double r,double t,double radiansPerLength) {
    const auto axis=out.Crossed(up);
    gp_Ax3 frame(p.Translated(up*(r+t/2)),axis,-up);
    const double extra=std::min(r,t)*0.01;
    occ::handle<Geom_CylindricalSurface> skins[2]={
        new Geom_CylindricalSurface(frame,r-extra),
        new Geom_CylindricalSurface(frame,r+t+extra)};
    BRepBuilderAPI_Sewing sew(1.e-5);
    BRepBuilderAPI_MakeWire rims[2];
    for(BRepTools_WireExplorer e(BRepTools::OuterWire(face));e.More();e.Next()){
        double a,b;
        auto curve=BRep_Tool::Curve(e.Current(),a,b);
        auto spline=GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(curve,a,b));
        if(spline->IsPeriodic())spline->SetNotPeriodic();
        if(e.Current().Orientation()==TopAbs_REVERSED)spline->Reverse();
        NCollection_Array1<gp_Pnt2d> poles(1,spline->NbPoles());
        NCollection_Array1<double> weights(1,spline->NbPoles());
        for(int i=1;i<=poles.Upper();++i){
            gp_Vec delta(p,spline->Pole(i));
            poles(i)=gp_Pnt2d(delta.Dot(out)*radiansPerLength,delta.Dot(axis));
            weights(i)=spline->Weight(i);
        }
        occ::handle<Geom2d_BSplineCurve> path=new Geom2d_BSplineCurve(poles,weights,
            spline->Knots(),spline->Multiplicities(),spline->Degree());
        TopoDS_Edge edges[2];
        for(int j=0;j<2;++j){
            edges[j]=BRepBuilderAPI_MakeEdge(path,skins[j]).Edge();
            if(!BRepLib::BuildCurve3d(edges[j],1.e-7))throw std::invalid_argument("Cannot wrap cut boundary");
            rims[j].Add(edges[j]);
        }
        sew.Add(BRepFill::Face(edges[0],edges[1]));
    }
    for(int j=0;j<2;++j)sew.Add(BRepBuilderAPI_MakeFace(skins[j],rims[j].Wire(),true).Face());
    sew.Perform();
    if(sew.NbFreeEdges() || sew.NbMultipleEdges() || sew.SewedShape().ShapeType()!=TopAbs_SHELL)
        throw std::invalid_argument("Cannot close refolded cutout");
    auto solid=BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
    if(!BRepLib::OrientClosedSolid(solid))throw std::invalid_argument("Open refolded cutout");
    validated_volume(solid);
    return solid;
}

static TopoDS_Shape cut_developed(TopoDS_Shape part,TopoDS_Shape profile,gp_Vec normal,double t,
                                const SheetChange* panels,size_t count) {
    const double extra=t*0.01;
    auto prism=[&](const TopoDS_Shape& face){
        return BRepPrimAPI_MakePrism(translate(face,-normal*(t/2+extra)),normal*(t+2*extra)).Shape();
    };
    Bnd_Box bounds;
    BRepBndLib::Add(profile,bounds);
    // Conservative projection of the original tool box. Clipping can only
    // shrink this bound, so untouched panels need no Boolean operations.
    const auto lo=bounds.CornerMin(), hi=bounds.CornerMax();
    const auto center=lo.Translated(gp_Vec(lo,hi)*0.5);
    const auto extent=gp_Vec(lo,hi)*0.5;
    BRepBndLib::Add(part,bounds);
    const auto reach=std::sqrt(bounds.SquareExtent())*3;
    for(size_t i=0;i<count && TopExp_Explorer(profile,TopAbs_FACE).More();++i){
        const auto& d=panels[i];
        gp_Pnt p(d.origin[0],d.origin[1],d.origin[2]);
        gp_Vec span(d.span[0],d.span[1],d.span[2]),out(d.outward[0],d.outward[1],d.outward[2]),up(d.normal[0],d.normal[1],d.normal[2]);
        const auto along=span.Normalized();
        const auto left=d.partial[0]?0.:d.fold?reach:std::max({0.,d.miter_start[0],d.miter_start[1],d.miter_start[2]});
        const auto right=d.partial[1]?0.:d.fold?reach:std::max({0.,d.miter_end[0],d.miter_end[1],d.miter_end[2]});
        auto range=[&](gp_Vec u){
            const auto middle=gp_Vec(p,center).Dot(u);
            const auto half=std::abs(u.X()*extent.X())+std::abs(u.Y()*extent.Y())+std::abs(u.Z()*extent.Z())+1.e-6;
            return std::pair<double,double>(middle-half,middle+half);
        };
        const auto across=range(out), axial=range(along);
        if(across.second<0 || axial.second < -left || axial.first>span.Magnitude()+right)continue;
        auto region=[&](double start,double length){
            return block(p.Translated(-along*left+out*start-up*t),span+along*(left+right),out*length,up*(2*t));
        };
        auto carry=[&](TopoDS_Shape shape){
            for(size_t j=size_t(d.parent);j;j=size_t(panels[j-1].parent)){
                const auto& parent=panels[j-1];
                gp_Pnt base(parent.origin[0],parent.origin[1],parent.origin[2]);
                gp_Vec u(parent.outward[0],parent.outward[1],parent.outward[2]);
                gp_Vec v(parent.normal[0],parent.normal[1],parent.normal[2]);
                gp_Trsf turn;
                turn.SetRotation(gp_Ax1(base.Translated(v*(parent.radius+t/2)),u.Crossed(v)),parent.angle);
                shape=BRepBuilderAPI_Transform(translate(shape,-u*parent.allowance),turn,true).Shape();
            }
            return shape;
        };
        if(across.first>d.allowance && axial.first>=-left && axial.second<=span.Magnitude()+right){
            gp_Trsf turn;
            turn.SetRotation(gp_Ax1(p.Translated(up*(d.radius+t/2)),out.Crossed(up)),d.angle);
            auto cutter=BRepBuilderAPI_Transform(translate(prism(profile),-out*d.allowance),turn,true).Shape();
            return combine(part,carry(cutter),BOPAlgo_CUT);
        }
        const auto zone=region(0,d.allowance);
        const auto strip=combine(profile,zone,BOPAlgo_COMMON);
        for(TopExp_Explorer f(strip,TopAbs_FACE);f.More();f.Next()){
            const auto face=TopoDS::Face(f.Current());
            for(TopExp_Explorer w(face,TopAbs_WIRE);w.More();w.Next())
                if(!w.Current().IsSame(BRepTools::OuterWire(face)))throw std::invalid_argument("Nested contours inside a bend");
            part=combine(part,carry(wrapped_profile(face,p,out,up,d.radius,t,d.angle/d.allowance)),BOPAlgo_CUT);
        }
        auto moving=combine(profile,region(d.allowance,reach),BOPAlgo_COMMON);
        if(TopExp_Explorer(moving,TopAbs_FACE).More()){
            gp_Trsf turn;
            turn.SetRotation(gp_Ax1(p.Translated(up*(d.radius+t/2)),out.Crossed(up)),d.angle);
            auto cutter=BRepBuilderAPI_Transform(translate(prism(moving),-out*d.allowance),turn,true).Shape();
            part=combine(part,carry(cutter),BOPAlgo_CUT);
        }
        profile=combine(profile,region(0,reach+d.allowance),BOPAlgo_CUT);
    }
    if(TopExp_Explorer(profile,TopAbs_FACE).More())part=combine(part,prism(profile),BOPAlgo_CUT);
    return part;
}

// A planar cutting face. Dimensions are in the developed sheet frame.
extern "C" int pamat_sheet_profile(const PamatShape* source, const double* a, int kind,
        double width,double height,double radius,PamatShape** output,char* error,size_t size) {
    return checked([&]{
        auto result=std::make_unique<PamatShape>();
        if(source){
            TopExp_Explorer faces(source->value,TopAbs_FACE);
            if(!faces.More())throw std::invalid_argument("Select a closed region");
            const auto face=TopoDS::Face(faces.Current());
            BRepOffsetAPI_MakeOffset offset(face,GeomAbs_Intersection);
            offset.Perform(width);
            if(!offset.IsDone())throw std::invalid_argument("Cannot offset profile");
            TopExp_Explorer wires(offset.Shape(),TopAbs_WIRE);
            if(!wires.More())throw std::invalid_argument("Offset collapsed profile");
            BRepBuilderAPI_MakeFace make(TopoDS::Wire(wires.Current()),true);
            for(wires.Next();wires.More();wires.Next())make.Add(TopoDS::Wire(wires.Current()));
            result->value=make.Face();
            if(!BRepCheck_Analyzer(result->value).IsValid())throw std::invalid_argument("Offset splits or collapses the region");
        } else {
            gp_Pnt p(a[0],a[1],a[2]);
            gp_Vec u(a[3],a[4],a[5]),v(a[6],a[7],a[8]);
            auto at=[&](double x,double y){return p.Translated(u*x+v*y);};
            BRepBuilderAPI_MakeWire wire;
            auto line=[&](gp_Pnt x,gp_Pnt y){if(x.Distance(y)>1.e-8)wire.Add(BRepBuilderAPI_MakeEdge(x,y));};
            auto arc=[&](gp_Pnt x,gp_Pnt m,gp_Pnt y){wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(x,m,y).Value()));};
            const double x=width/2,y=height/2;
            if(!(x>1.e-6 && y>1.e-6))throw std::invalid_argument("Positive opening dimensions required");
            if(kind==0){
                wire.Add(BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(p,u.Crossed(v)),x)));
            } else if(kind==4){
                auto vertex=[&](int i){return at(x*std::cos(i*M_PI/3),x*std::sin(i*M_PI/3));};
                for(int i=0;i<6;++i)line(vertex(i),vertex(i+1));
            } else if(kind==5){
                if(!(radius>1.e-6 && radius<x && height>x+radius))throw std::invalid_argument("Keyhole needs a narrower neck and more height");
                double start=y-x-std::sqrt(x*x-radius*radius),end=-y+radius;
                if(start<=end)throw std::invalid_argument("Increase keyhole height");
                arc(at(radius,start),at(0,y),at(-radius,start));
                line(at(-radius,start),at(-radius,end));
                arc(at(-radius,end),at(0,-y),at(radius,end));
                line(at(radius,end),at(radius,start));
            } else {
                const double r=kind==1?0:kind==3?std::min(x,y):radius;
                if(r<0 || r>std::min(x,y))throw std::invalid_argument("Corner radius exceeds half the short side");
                for(int i=0;i<4;i++){
                    double sx=i==0||i==3?1:-1, sy=i<2?1:-1;
                    auto b=at(sx*x,sy*(y-r)),c=at(sx*(x-r),sy*y);
                    if(i%2)std::swap(b,c);
                    if(r>0)arc(b,at(sx*(x-r+r/std::sqrt(2.)),sy*(y-r+r/std::sqrt(2.))),c);
                    line(c,i%2?at(sx*x,-sy*(y-r)):at(-sx*(x-r),sy*y));
                }
            }
            result->value=BRepBuilderAPI_MakeFace(wire.Wire(),true).Face();
        }
        result->index_faces();
        *output=result.release();
    },error,size);
}

extern "C" int pamat_sheet_change(const PamatShape* input, const PamatShape* tool,
    const SheetChange* data,const SheetChange* bends,size_t bendCount, double* collision, PamatShape** output, char* error, size_t size) {
    return checked([&]{
        gp_Pnt p(data->origin[0],data->origin[1],data->origin[2]);
        gp_Vec span(data->span[0],data->span[1],data->span[2]), out(data->outward[0],data->outward[1],data->outward[2]), up(data->normal[0],data->normal[1],data->normal[2]);
        const double t=data->thickness, r=data->radius, angle=data->angle, leg=data->leg, allowance=data->allowance;
        const bool flat=data->flat!=0, fold=data->fold!=0;
        auto part=input->value;
        auto conflict=[&](const TopoDS_Shape& overlap,const char* message){
            Bnd_Box box;
            BRepBndLib::AddOptimal(overlap,box,false,false);
            if(!box.IsVoid())box.Get(collision[0],collision[1],collision[2],collision[3],collision[4],collision[5]);
            throw std::invalid_argument(message);
        };
        const double eps=1.e-6;
        const auto width=data->relief_width, depth=data->relief_depth;
        if (fold && width>eps) {
            // The slot runs outside the narrower tab, from its shoulder to
            // the specified depth beyond the stationary tangent.
            const auto along=span.Normalized();
            for (int i=0;i<2;++i) {
                if (!(i ? data->trim_end : data->trim_start)) continue;
                const auto across=along*(i ? width : -width);
                const auto rEnd=data->round ? width/2 : 0.;
                const auto origin=p.Translated(span*i-up*t-out*(depth-rEnd));
                auto slot=block(origin,across,out*(allowance+depth-rEnd+(data->partial[i]?0.:eps)),up*(2*t));
                if (rEnd>0.) {
                    auto tip=BRepPrimAPI_MakeCylinder(gp_Ax2(origin.Translated(across/2),up),rEnd,t*2).Shape();
                    slot=combine(slot,tip,BOPAlgo_FUSE);
                }
                const double length=(i ? data->trim_end : data->trim_start)+depth;
                const double expected=(length*width-(2-M_PI/2)*rEnd*rEnd)*t;
                const auto removed=combine(part,slot,BOPAlgo_COMMON);
                if (std::abs(positive_volume(removed)-expected)>std::max(1.e-6,expected*1.e-8))
                    throw std::invalid_argument("Relief reaches another boundary or opening");
                if (data->partial[i]) {
                    Bnd_Box box;
                    BRepBndLib::Add(part,box);
                    const auto reach=std::sqrt(box.SquareExtent())*2;
                    slot=block(origin,across,out*reach,up*(2*t));
                    if (rEnd>0.) {
                        auto tip=BRepPrimAPI_MakeCylinder(gp_Ax2(origin.Translated(across/2),up),rEnd,t*2).Shape();
                        slot=combine(slot,tip,BOPAlgo_FUSE);
                    }
                }
                part=combine(part,slot,BOPAlgo_CUT);
            }
        }
        if(tool && bendCount) {
            part=cut_developed(part,translate(tool->value,up*leg),up,t,bends,bendCount);
        } else if(tool) {
            auto cutter=BRepPrimAPI_MakePrism(translate(tool->value,up*(data->leg-t/2-eps)),up*(t+2*eps)).Shape();
            const auto before=positive_volume(part);
            part=combine(part,cutter,BOPAlgo_CUT);
            if(before-positive_volume(part)<eps*eps) throw std::invalid_argument("Cutout misses sheet");
        } else if (fold && !flat) {
            Bnd_Box bounds;
            BRepBndLib::Add(part,bounds);
            const auto reach=std::sqrt(bounds.SquareExtent())*2+allowance;
            const auto axis=span.Normalized()*reach;
            auto half=[&](gp_Pnt at, gp_Vec dir) {
                return block(at.Translated(-axis-up*reach),axis*2,dir*reach,up*(2*reach));
            };
            // Isolate the strip as well as both panels. Comparing total volumes
            // would include integration error from unrelated trimmed spline faces.
            // Stop the strip at each relieved edge so the fixed shoulders
            // survive. The moving panel still extends across the full stock.
            const auto first=data->trim_start ? gp_Vec(0,0,0) : -axis;
            const auto last=data->trim_end ? span : axis;
            const auto strip=block(p.Translated(first-up*reach),last-first,out*allowance,up*(2*reach));
            const auto bendEnd=p.Translated(out*allowance);
            const bool shoulders=data->trim_start || data->trim_end;
            const bool partial=data->partial[0] || data->partial[1];
            auto tab=block(bendEnd.Translated(first-up*reach),last-first,out*reach,up*(2*reach));
            const TopoDS_Shape cutters[] = {
                partial ? tab : half(shoulders ? bendEnd : p,out),partial ? tab : half(bendEnd,-out),strip
            };
            TopoDS_Shape panels[3];
            pamat::parallel_ranges(3,1,[&](size_t begin,size_t end) {
                for (size_t i=begin;i<end;++i)
                    panels[i]=combine(part,cutters[i],(i==0 || (i==1 && !partial)) ? BOPAlgo_CUT : BOPAlgo_COMMON);
            });
            const double expected=span.Magnitude()*allowance*t;
            if (std::abs(positive_volume(panels[2])-expected)>std::max(1.e-6,expected*1.e-8))
                throw std::invalid_argument("The bend strip must contain continuous material");
            part=shoulders ? combine(panels[0],strip,BOPAlgo_CUT) : panels[0];
            const auto& moving=panels[1];
            auto center=p.Translated(up*(r+t/2));
            gp_Trsf rotate;
            rotate.SetRotation(gp_Ax1(center,out.Crossed(up)),angle);
            auto wall=BRepBuilderAPI_Transform(translate(moving,-out*allowance),rotate,true).Shape();
            const auto shift=data->fold_shift;
            auto bend=std::max(std::abs(shift[0]),std::abs(shift[1])) < 1.e-9
                ? flange(p,span,out,up,r,t,angle,0.)
                : variable_bend(p,span,out,up,r,t,angle,allowance,nullptr,nullptr,false,shift);
            validated_volume(bend);
            for (const auto& addition : {bend,wall}) {
                const auto overlap=combine(part,addition,BOPAlgo_COMMON);
                if (TopExp_Explorer(overlap,TopAbs_SOLID).More())
                    conflict(overlap,"Bend collides with existing material");
                part=combine(part,addition,BOPAlgo_FUSE);
            }
        } else if (!fold) {
            const double trim=data->trim, left=data->left, right=data->right;
            auto axis=span.Normalized();
            const bool preparing = data->miter_stage == 1;
            const bool building = data->miter_stage == 2;
            if (preparing) {
                // Inset the base along each selected edge. Adjacent strips share
                // the segment from the original vertex to the tangent intersection.
                const auto a = p.Translated(-up*t);
                const auto b = a.Translated(span);
                const double l = data->trim_start ? left : 0.;
                const double h = data->trim_end ? right : 0.;
                const auto first = a.Translated(axis*(data->miter_start[0]-l));
                const auto last = b.Translated(axis*(h-data->miter_end[0]));
                if (trim > eps) {
                    BRepBuilderAPI_MakePolygon strip(first, last, b.Translated(axis*h+out*trim),
                        a.Translated(-axis*l+out*trim), true);
                    auto cutter = BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(strip.Wire()),up*(2*t)).Shape();
                    part = combine(part,cutter,BOPAlgo_CUT);
                }
                // The oriented outer contour visits each shared vertex once as a start.
                if (data->trim_start && data->corner_extension > eps) {
                    auto cutter = BRepPrimAPI_MakeCylinder(gp_Ax2(first,up),data->corner_extension,2*t).Shape();
                    part = combine(part,cutter,BOPAlgo_CUT);
                }
            } else if (!building && trim>eps) {
                part=combine(part,block(p.Translated(-axis*eps-up*t),span+axis*(2*eps),out*(trim+eps),up*(2*t)),BOPAlgo_CUT);
            }
            if(!building && width>eps) {
                auto relief=[&](gp_Pnt start){
                    auto origin=start.Translated(-up*t-out*depth);
                    auto slot=block(origin,axis*width,out*(trim+depth+eps),up*(2*t));
                    if(data->round!=0) {
                        auto cylinder=BRepPrimAPI_MakeCylinder(gp_Ax2(origin.Translated(axis*(width/2)),up),width/2,t*2).Shape();
                        slot=combine(slot,cylinder,BOPAlgo_FUSE);
                    }
                    part=combine(part,slot,BOPAlgo_CUT);
                };
                if(left>eps && !(preparing && data->trim_start)) relief(p.Translated(-axis*width));
                if(right>eps && !(preparing && data->trim_end)) relief(p.Translated(span));
            }
            if (!preparing) {
                TopoDS_Shape addition;
                if (building) {
                    addition = variable_bend(p,span,out,up,r,t,angle,allowance,
                                          data->miter_start,data->miter_end,flat);
                    // Carry the same mitered leg outline into the developed blank.
                    const auto radial = flat ? -up : out*std::sin(angle)-up*std::cos(angle);
                    const auto travel = flat ? out : out*std::cos(angle)+up*std::sin(angle);
                    const auto root = flat ? p.Translated(out*allowance+up*(t/2))
                                           : p.Translated(up*(r+t/2)+radial*r);
                    const auto tip = root.Translated(travel*leg);
                    BRepBuilderAPI_MakePolygon wall(
                        root.Translated(-axis*data->miter_start[1]),
                        root.Translated(span+axis*data->miter_end[1]),
                        tip.Translated(span+axis*data->miter_end[2]),
                        tip.Translated(-axis*data->miter_start[2]), true);
                    auto solid = BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wall.Wire()),radial*t).Shape();
                    addition = single_solid(combine(addition,solid,BOPAlgo_FUSE),"Mitered flange");
                }
                if (building) {
                    // Integrating trimmed spline faces before and after the fuse
                    // can give different volumes even for a face-only contact.
                    validated_volume(addition);
                    const auto overlap=combine(part,addition,BOPAlgo_COMMON);
                    if (TopExp_Explorer(overlap,TopAbs_SOLID).More())
                        conflict(overlap,flat?"Developed flange overlaps sheet material":"Flange overlaps existing material");
                    part=combine(part,addition,BOPAlgo_FUSE);
                } else {
                    addition = flat ? block(p.Translated(-up*(t/2)),span,out*(allowance+leg),up*t)
                                    : flange(p,span,out,up,r,t,angle,leg);
                    const auto previous=part;
                    auto expected=positive_volume(part)+validated_volume(addition);
                    part=combine(part,addition,BOPAlgo_FUSE);
                    if(std::abs(positive_volume(part)-expected)>std::max(1.e-6,expected*1.e-8))
                        conflict(combine(previous,addition,BOPAlgo_COMMON),flat?"Developed flange overlaps sheet material":"Flange overlaps existing material");
                }
            }
        }
        auto result=std::make_unique<PamatShape>();
        result->value=finish(part);
        result->index_faces();
        *output=result.release();
    },error,size);
}

extern "C" int pamat_sheet_contours(const PamatShape* input, const double* axes, double tolerance,
    void (*receive)(void*,int,double,double,double), void* context, char* error,size_t size) {
    return checked([&]{
        const gp_Pnt origin(axes[0],axes[1],axes[2]);
        const gp_Vec u(axes[3],axes[4],axes[5]),v(axes[6],axes[7],axes[8]),n(axes[9],axes[10],axes[11]);
        auto emit=[&](int kind,gp_Pnt point,double radius=0.) {
            gp_Vec offset(origin,point);
            receive(context,kind,offset.Dot(u),offset.Dot(v),radius);
        };
        for(TopExp_Explorer it(input->value,TopAbs_FACE);it.More();it.Next()) {
            auto face=TopoDS::Face(it.Current());
            BRepAdaptor_Surface surface(face);
            if(surface.GetType()!=GeomAbs_Plane || surface.Plane().Distance(origin)>1.e-6 ||
                std::abs(n.Dot(surface.Plane().Axis().Direction()))<0.99999999) continue;
            const auto outer=BRepTools::OuterWire(face);
            auto trace=[&](const TopoDS_Wire& wire) {
                bool first=true;
                for(BRepTools_WireExplorer e(wire,face);e.More();e.Next()) {
                    BRepAdaptor_Curve curve(e.Current());
                    if(curve.GetType()==GeomAbs_Circle && std::abs(curve.LastParameter()-curve.FirstParameter()-2*M_PI)<1.e-9) {
                        emit(wire.IsSame(outer)?3:2,curve.Circle().Location(),curve.Circle().Radius());
                        return;
                    }
                    GCPnts_QuasiUniformDeflection samples(curve,tolerance);
                    if(!samples.IsDone()) throw std::invalid_argument("Cannot sample flat contour");
                    for(int i=1;i<samples.NbPoints();++i) {
                        int j=e.Current().Orientation()==TopAbs_REVERSED ? samples.NbPoints()+1-i : i;

                        if(i==1 && curve.GetType()==GeomAbs_Line && wire.IsSame(outer)) {
                            emit(4,samples.Value(j));
                            emit(5,samples.Value(e.Current().Orientation()==TopAbs_REVERSED ? 1 : samples.NbPoints()));
                        }
                        emit(first?1:0,samples.Value(j));
                        first=false;
                    }
                }
            };
            trace(outer);
            for(TopExp_Explorer w(face,TopAbs_WIRE);w.More();w.Next())
                if(!w.Current().IsSame(outer)) trace(TopoDS::Wire(w.Current()));
            return;
        }
        throw std::invalid_argument("Missing flat sheet face");
    },error,size);
}
