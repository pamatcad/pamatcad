#include "bridge_internal.hxx"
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
TopoDS_Shape combine(const TopoDS_Shape& part, const TopoDS_Shape& tool, bool add) {
    std::unique_ptr<BRepAlgoAPI_BooleanOperation> op;
    if (add) op = std::make_unique<BRepAlgoAPI_Fuse>();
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
TopoDS_Shape miter_bend(gp_Pnt p, gp_Vec span, gp_Vec out, gp_Vec up,
                       double r, double t, double angle, double allowance,
                       const double* start, const double* end, bool flat) {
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
            rails[skin][i] = base.Translated(-axis*reach(start,i));
            rails[skin+2][i] = base.Translated(span+axis*reach(end,i));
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
        throw std::invalid_argument("Could not join mitered bend faces");
    auto solid = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
    if (!BRepLib::OrientClosedSolid(solid)) throw std::invalid_argument("Open mitered bend");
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
    double miter_start[4], miter_end[4], corner_extension, miter_stage;
};
static_assert(sizeof(SheetChange)==37*sizeof(double));

extern "C" int pamat_sheet_change(const PamatShape* input, const PamatShape* tool,
    const SheetChange* data, PamatShape** output, char* error, size_t size) {
    return checked([&]{
        gp_Pnt p(data->origin[0],data->origin[1],data->origin[2]);
        gp_Vec span(data->span[0],data->span[1],data->span[2]), out(data->outward[0],data->outward[1],data->outward[2]), up(data->normal[0],data->normal[1],data->normal[2]);
        const double t=data->thickness, r=data->radius, angle=data->angle, leg=data->leg, allowance=data->allowance;
        const bool flat=data->flat!=0, fold=data->fold!=0;
        auto part=input->value;
        const double eps=1.e-6;
        if(tool) {
            auto cutter=BRepPrimAPI_MakePrism(translate(tool->value,up*(data->leg-t/2-eps)),up*(t+2*eps)).Shape();
            const auto before=positive_volume(part);
            part=combine(part,cutter,false);
            if(before-positive_volume(part)<eps*eps) throw std::invalid_argument("Cutout misses sheet");
        } else if (fold) {
            Bnd_Box bounds;
            BRepBndLib::Add(part,bounds);
            const auto reach=std::sqrt(bounds.SquareExtent())*2+allowance;
            const auto axis=span.Normalized()*reach;
            auto half=[&](gp_Pnt at, gp_Vec dir) {
                return block(at.Translated(-axis-up*reach),axis*2,dir*reach,up*(2*reach));
            };
            auto moving=combine(part,half(p.Translated(out*allowance),-out),false);
            part=combine(part,half(p,out),false);
            auto center=p.Translated(up*(r+t/2));
            gp_Trsf rotate;
            rotate.SetRotation(gp_Ax1(center,out.Crossed(up)),angle);
            auto expected=positive_volume(part)+positive_volume(moving);
            auto wall=BRepBuilderAPI_Transform(translate(moving,-out*allowance),rotate,true).Shape();
            auto bend=flange(p,span,out,up,r,t,angle,0.);
            expected+=validated_volume(bend);
            part=combine(combine(part,bend,true),wall,true);
            if(std::abs(positive_volume(part)-expected)>std::max(1.e-6,expected*1.e-8))
                throw std::invalid_argument("Bend collides with existing material");
        } else {
            const double trim=data->trim, left=data->left, right=data->right, width=data->relief_width, depth=data->relief_depth;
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
                    part = combine(part,cutter,false);
                }
                // The oriented outer contour visits each shared vertex once as a start.
                if (data->trim_start && data->corner_extension > eps) {
                    auto cutter = BRepPrimAPI_MakeCylinder(gp_Ax2(first,up),data->corner_extension,2*t).Shape();
                    part = combine(part,cutter,false);
                }
            } else if (!building && trim>eps) {
                part=combine(part,block(p.Translated(-axis*eps-up*t),span+axis*(2*eps),out*(trim+eps),up*(2*t)),false);
            }
            if(!building && width>eps) {
                auto relief=[&](gp_Pnt start){
                    auto origin=start.Translated(-up*t-out*depth);
                    auto slot=block(origin,axis*width,out*(trim+depth+eps),up*(2*t));
                    if(data->round!=0) {
                        auto cylinder=BRepPrimAPI_MakeCylinder(gp_Ax2(origin.Translated(axis*(width/2)),up),width/2,t*2).Shape();
                        slot=combine(slot,cylinder,true);
                    }
                    part=combine(part,slot,false);
                };
                if(left>eps && !(preparing && data->trim_start)) relief(p.Translated(-axis*width));
                if(right>eps && !(preparing && data->trim_end)) relief(p.Translated(span));
            }
            if (!preparing) {
                TopoDS_Shape addition;
                if (building) {
                    addition = miter_bend(p,span,out,up,r,t,angle,allowance,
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
                    addition = single_solid(combine(addition,solid,true),"Mitered flange");
                }
                if (building) {
                    // Integrating trimmed spline faces before and after the fuse
                    // can give different volumes even for a face-only contact.
                    validated_volume(addition);
                    BRepAlgoAPI_Common overlap;
                    overlap.SetNonDestructive(true);
                    overlap.SetArguments({part});
                    overlap.SetTools({addition});
                    overlap.Build();
                    if (!overlap.IsDone() || overlap.HasErrors())
                        throw std::invalid_argument("Could not check miter clearance");
                    if (TopExp_Explorer(overlap.Shape(),TopAbs_SOLID).More())
                        throw std::invalid_argument("Flange overlaps existing material");
                    part=combine(part,addition,true);
                } else {
                    addition = flat ? block(p.Translated(-up*(t/2)),span,out*(allowance+leg),up*t)
                                    : flange(p,span,out,up,r,t,angle,leg);
                    auto expected=positive_volume(part)+validated_volume(addition);
                    part=combine(part,addition,true);
                    if(std::abs(positive_volume(part)-expected)>std::max(1.e-6,expected*1.e-8))
                        throw std::invalid_argument("Flange overlaps existing material");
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
