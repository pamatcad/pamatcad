#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepOffset_Analyse.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <algorithm>
#include <cmath>
#include <memory>

// OCCT can wrap an inward cylindrical offset through its axis and return a
// valid cylinder on the other side. Reject that collapsed offset before build.
void check_offset_radius(const TopoDS_Face& face, double distance, const char* operation) {
    BRepAdaptor_Surface s(face);
    const auto kind = s.GetType();
    if (kind != GeomAbs_Cylinder && kind != GeomAbs_Sphere) return;
    gp_Pnt p;
    gp_Vec du, dv;
    s.D1((s.FirstUParameter()+s.LastUParameter())/2, (s.FirstVParameter()+s.LastVParameter())/2, p, du, dv);
    gp_Vec normal = du.Crossed(dv);
    if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
    const gp_Pnt center = kind == GeomAbs_Cylinder ? s.Cylinder().Location() : s.Sphere().Location();
    const double radius = kind == GeomAbs_Cylinder ? s.Cylinder().Radius() : s.Sphere().Radius();
    if (radius + (normal.Dot(gp_Vec(center,p)) > 0 ? distance : -distance) <= Precision::Confusion())
        throw std::invalid_argument(std::string(operation) + " would collapse the selected radius");
}

extern "C" int pamat_offset_face(const PamatShape* body, const size_t* slots, size_t count,
    double distance, PamatShape** output, char* error, size_t size) {
    *output = nullptr;
    return checked([&]{
        BRepBuilderAPI_Copy copy(body->value,true,false);
        TopTools_IndexedMapOfShape copiedFaces;
        TopExp::MapShapes(copy.Shape(),TopAbs_FACE,copiedFaces);
        // MakeOffset propagates the first offset in hash order across each
        // tangent group. Match its angular tolerance and give the group one value.
        const double tol = std::max(Precision::Confusion(),BRep_Tool::MaxTolerance(copy.Shape(),TopAbs_VERTEX));
        const double angle = 4*std::asin(std::min(1.,tol/(std::abs(distance)*0.5+Precision::Confusion())));
        const BRepOffset_Analyse analysis(copy.Shape(),angle);
        NCollection_Map<TopoDS_Shape,TopTools_ShapeMapHasher> moving;
        TopoDS_Compound connected;
        BRep_Builder().MakeCompound(connected);
        for (size_t i=0; i<count; ++i) {
            const auto& group = body->named_faces.at(slots[i]);
            if (group.Extent()!=1) throw std::invalid_argument("Offset Face selection is missing or ambiguous");
            const auto face = TopoDS::Face(copy.ModifiedShape(group.FindKey(1)));
            if (moving.Add(face)) analysis.AddFaces(face,connected,moving,ChFiDS_Tangential);
        }
        BRepOffset_MakeOffset offset;
        offset.Initialize(copy.Shape(),distance,Precision::Confusion(),BRepOffset_Skin,false,false,GeomAbs_Intersection);
        for (const auto& shape : copiedFaces) {
            const auto face = TopoDS::Face(shape);
            const bool move = moving.Contains(face);
            if (move) check_offset_radius(face,distance,"Offset Face");
            offset.SetOffsetOnFace(face,move ? distance : 0.);
        }
        offset.MakeOffsetShape();
        if (!offset.IsDone() || offset.Shape().IsNull())
            throw std::invalid_argument("Offset Face could not extend and trim the neighboring faces at this distance");
        auto solid = single_solid(offset.Shape(),"Offset Face");
        ShapeFix_Shape repair(solid);
        const bool needsRepair = !BRepCheck_Analyzer(solid,true).IsValid();
        if (needsRepair) {
            repair.Perform();
            solid = single_solid(repair.Shape(),"Offset Face");
        }
        ShapeUpgrade_UnifySameDomain unify(solid,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(unify.Shape(),"Offset Face");
        double volume = validated_volume(result->value);
        if ((volume - positive_volume(body->value))*distance <= 0 ||
            !BRepAlgoAPI_Check(result->value,false,true).IsValid())
            throw std::invalid_argument("Offset Face would collapse or intersect the body");
        TopTools_IndexedMapOfShape finalFaces, accounted;
        TopExp::MapShapes(result->value,TopAbs_FACE,finalFaces);
        result->historical_slots = body->historical_slots;
        for (const auto& sources : body->named_faces) {
            auto& descendants = result->named_faces.emplace_back();
            auto add = [&](const TopoDS_Shape& f) {
                if (finalFaces.Contains(f)) { descendants.Add(f); accounted.Add(f); }
            };
            auto follow = [&](const TopoDS_Shape& f) {
                TopTools_IndexedMapOfShape repaired;
                TopExp::MapShapes(needsRepair ? repair.Context()->Apply(f) : f,TopAbs_FACE,repaired);
                for (const auto& part : repaired) {
                    add(part);
                    for (const auto& child : unify.History()->Modified(part)) add(child);
                }
            };
            for (const auto& source : sources) {
                const auto f = copy.ModifiedShape(source);
                follow(f);
                for (const auto& child : offset.Generated(f)) follow(child);
                for (const auto& child : offset.Modified(f)) follow(child);
            }
        }
        if (accounted.Extent()!=finalFaces.Extent())
            throw std::invalid_argument("Offset Face could not preserve the resulting face references");
        result->index_faces();
        *output = result.release();
    },error,size);
}
