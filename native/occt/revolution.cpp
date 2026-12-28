#include "bridge_internal.hxx"
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Tool.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <GeomConvert.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <gp_Lin.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <GProp_GProps.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <Precision.hxx>
#include <gp_Ax1.hxx>
#include <gp_Trsf.hxx>
#include <cmath>
#include <limits>
#include <memory>

namespace {
constexpr double tau = 6.2831853071795864769;
TopoDS_Face profile_face(const PamatShape* profile) {
    if (!profile || profile->value.ShapeType() != TopAbs_FACE) throw std::invalid_argument("Revolve needs a closed planar profile");
    return TopoDS::Face(profile->value);
}
gp_Ax1 axis_from(const double* p, const double* d) { return gp_Ax1(gp_Pnt(p[0],p[1],p[2]),gp_Dir(d[0],d[1],d[2])); }
TopoDS_Shape limit_shape(const PamatShape* body, size_t slot) {
    if (!body) throw std::invalid_argument("Select a limiting body or face");
    if (slot == std::numeric_limits<size_t>::max()) return body->value;
    const auto& faces=body->named_faces.at(slot);
    if(faces.Extent()!=1) throw std::invalid_argument("The limiting face is missing or ambiguous");
    return faces.FindKey(1);
}
bool touches(const TopoDS_Shape& shape,const TopoDS_Shape& limit) {
    BRepExtrema_DistShapeShape distance(shape,limit);
    if(!distance.IsDone()) throw std::invalid_argument("Could not determine contact with the limiting object");
    return distance.InnerSolution() || distance.Value() <= Precision::Confusion() * 0.25;
}
std::optional<gp_Lin> edge_line(const TopoDS_Edge& edge) {
    BRepAdaptor_Curve curve(edge);
    if (curve.GetType() == GeomAbs_Line) return curve.Line();
    // A ruled taper produces straight Bezier side edges. Check the entire
    // trimmed control polygon, since the endpoints alone also fit a curved arc.
    if (curve.GetType() == GeomAbs_BezierCurve || curve.GetType() == GeomAbs_BSplineCurve) {
        double a, b;
        auto source = BRep_Tool::Curve(edge, a, b);
        auto spline = GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(source, a, b, true, false));
        gp_Vec span(spline->StartPoint(), spline->EndPoint());
        if (span.Magnitude() > Precision::Confusion()) {
            gp_Lin line(spline->StartPoint(), gp_Dir(span));
            for (int i = 1; i <= spline->NbPoles(); ++i)
                if (line.Distance(spline->Pole(i)) > Precision::Confusion())
                    return std::nullopt;
            return line;
        }
    }
    return std::nullopt;
}
TopoDS_Shape sweep(const TopoDS_Shape& section, const gp_Ax1& axis, double angle) {
    BRepPrimAPI_MakeRevol op(section,axis,angle,true);
    if(!op.IsDone() || op.Shape().IsNull()) throw std::invalid_argument("This profile cannot be revolved around the selected axis");
    return op.Shape();
}
}
extern "C" int pamat_planar_profile(const PamatShape* body, size_t slot, PamatShape** output,
                                     char* error, size_t error_size) {
    return checked([&] {
        auto result = std::make_unique<PamatShape>();
        result->value = TopoDS::Face(limit_shape(body, slot));
        *output = result.release();
    }, error, error_size);
}
// Supply the actual trimmed edges for both limit detection and surface creation.
extern "C" int pamat_revolve_boundary(const PamatShape* body, size_t slot,
    void (*sink)(void*, PamatShape*), void* context, char* error, size_t error_size) {
    return checked([&] {
        auto face = slot == SIZE_MAX ? profile_face(body) : TopoDS::Face(limit_shape(body, slot));
        for (TopExp_Explorer it(face, TopAbs_WIRE); it.More(); it.Next()) {
            for (BRepTools_WireExplorer edges(TopoDS::Wire(it.Current()), face); edges.More(); edges.Next()) {
                const auto& edge = edges.Current();
                if (BRep_Tool::Degenerated(edge) || BRep_Tool::IsClosed(edge, face)) continue;
                auto result = std::make_unique<PamatShape>();
                result->value = edge;
                sink(context, result.release());
            }
        }
    }, error, error_size);
}
extern "C" int pamat_revolve_contact(const PamatShape* profile,const double* origin,const double* direction,
    const PamatShape* limit,size_t slot,double* angle,char* error,size_t error_size) {
    return checked([&]{
        const auto& section=profile->value;
        const auto axis=axis_from(origin,direction); const auto target=limit_shape(limit,slot);
        if(touches(section,target)) throw std::invalid_argument("The profile already touches or intersects the limiting object");
        // An edge on the axis stays fixed and contributes no swept face.
        if (section.ShapeType() == TopAbs_EDGE) {
            const auto line = edge_line(TopoDS::Edge(section));
            if (line && axis.Direction().IsParallel(line->Direction(), Precision::Angular()) &&
                line->Distance(axis.Location()) <= Precision::Confusion()) {
                *angle = std::numeric_limits<double>::infinity();
                return;
            }
        }
        if(!touches(sweep(section,axis,tau),target)) { *angle=std::numeric_limits<double>::infinity(); return; }
        // Contact with a growing sweep is monotone. Bisection cannot skip
        // thin bodies or a tangency, unlike sampling successive cap positions.
        double lo=0.,hi=tau;
        for(int i=0;i<44;++i){ double mid=(lo+hi)*.5;
            if(mid<1e-10) break;
            if(touches(sweep(section,axis,mid),target)) hi=mid; else lo=mid;
        }
        if(hi<1e-9) throw std::invalid_argument("The limiting object leaves no positive revolve angle");
        *angle=hi;
    },error,error_size);
}
extern "C" int pamat_revolve(const PamatShape* profile,const double* origin,const double* direction,
    double first,double second,int double_sided,PamatShape** output,char* error,size_t error_size) {
    if(output)*output=nullptr;
    return checked([&]{
        auto face=profile_face(profile); const auto axis=axis_from(origin,direction); const double total=first+second;
        if(total<=0 || total>tau+1e-12) throw std::invalid_argument("Revolve sweep must be greater than zero and at most 360 degrees");
        TopTools_IndexedMapOfShape source_edges;TopExp::MapShapes(face,TopAbs_EDGE,source_edges);
        std::vector<TopoDS_Shape> edges;
        if(second!=0){
            gp_Trsf rotate;rotate.SetRotation(axis,-second);
            BRepBuilderAPI_Transform transform(face,rotate,true);
            for(const auto& edge:source_edges) edges.push_back(transform.ModifiedShape(edge));
            face=TopoDS::Face(transform.Shape());
        } else for(const auto& edge:source_edges) edges.push_back(edge);
        BRepPrimAPI_MakeRevol op(face,axis,std::min(total,tau),true);
        if(!op.IsDone()||op.Shape().IsNull()) throw std::invalid_argument("This profile cannot be revolved around the selected axis");
        auto result=std::make_unique<PamatShape>();result->value=op.Shape();
        if(!BRepCheck_Analyzer(result->value).IsValid()) throw std::invalid_argument("Revolve would produce invalid or self-intersecting geometry");
        // Validated simple profiles stay on one side of an in-plane axis and
        // sweep at most one turn, so each profile's interior cannot self-overlap.
        // Pairwise volume checks below reject overlap between different profiles.
        validated_volume(result->value);
        result->named_faces.resize(2);
        if(total<tau-1e-12){
            result->named_faces[0].Add(op.LastShape()); result->named_faces[1].Add(op.FirstShape());
        }
        for(int side=0;side<(double_sided?2:1);++side)for(const auto& edge:edges){
            auto& slot=result->named_faces.emplace_back();
            for(const auto& generated:op.Generated(edge))if(generated.ShapeType()==TopAbs_FACE)slot.Add(generated);
        }
        ShapeUpgrade_UnifySameDomain simplify(result->value, true, true, true);
        simplify.SetSafeInputMode(true);
        simplify.AllowInternalEdges(false);
        simplify.Build();
        if (!simplify.Shape().IsNull() && BRepCheck_Analyzer(simplify.Shape()).IsValid()) {
            TopTools_IndexedMapOfShape faces;
            TopExp::MapShapes(simplify.Shape(), TopAbs_FACE, faces);
            for (auto& slot : result->named_faces) {
                TopTools_IndexedMapOfShape updated;
                for (const auto& face : slot) {
                    if (faces.Contains(face)) updated.Add(face);
                    for (const auto& descendant : simplify.History()->Modified(face))
                        if (faces.Contains(descendant)) updated.Add(descendant);
                }
                slot = std::move(updated);
            }
            result->value = simplify.Shape();
        }
        result->index_faces();*output=result.release();
    },error,error_size);
}
extern "C" int pamat_revolve_overlap(const PamatShape* a,const PamatShape* b,char* error,size_t error_size) {
    return checked([&]{
        BRepAlgoAPI_Common common;common.SetNonDestructive(true);NCollection_List<TopoDS_Shape> args,tools;
        args.Append(a->value);tools.Append(b->value);common.SetArguments(args);common.SetTools(tools);common.Build();
        if(!common.IsDone()||common.HasErrors())throw std::invalid_argument("Could not verify revolved profiles for overlap");
        GProp_GProps props;BRepGProp::VolumeProperties(common.Shape(),props);
        if(std::abs(props.Mass())>1e-12)throw std::invalid_argument("Revolved profiles overlap each other; select non-overlapping profiles");
    },error,error_size);
}
extern "C" int pamat_revolve_edge_axis(const PamatShape* body,size_t edge_id,const size_t* slots,size_t count,
    double* geometry,void(*sink)(void*,size_t),void* context,char* error,size_t error_size) {
    return checked([&]{
        const auto selected=TopoDS::Edge(construction_subshape(body,false,edge_id,slots,count));
        const auto line = edge_line(selected);
        if (!line) throw std::invalid_argument("Revolve axis must be a straight edge");
        for (int i = 1; i <= 3; ++i) {
            geometry[i - 1] = line->Location().Coord(i);
            geometry[i + 2] = line->Direction().Coord(i);
        }
        for(int i=1;i<=body->faces.Extent();++i){TopTools_IndexedMapOfShape boundary;TopExp::MapShapes(body->faces.FindKey(i),TopAbs_EDGE,boundary);
            if(boundary.Contains(selected))sink(context,body->selectable_slots[i]);}
    },error,error_size);
}
