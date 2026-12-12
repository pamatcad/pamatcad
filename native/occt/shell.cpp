#include "bridge_internal.hxx"
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepLib.hxx>
#include <BRep_Tool.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Builder.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <algorithm>
#include <cmath>
#include <memory>

namespace {
struct Wall {
    size_t slot;
    double distances[2];
};
}

extern "C" int pamat_shell(const PamatShape* body, const size_t* openings, size_t count,
    const double* distances, const Wall* walls, size_t wallCount, int rounded, const double* radii,
    PamatShape** output, char* error, size_t size) {
    *output = nullptr;
    return checked([&]{
        BRepBuilderAPI_Copy copy(body->value,true,false);
        const auto source = copy.Shape();
        TopTools_IndexedMapOfShape faces, removed;
        TopExp::MapShapes(source,TopAbs_FACE,faces);
        auto selected = [&](size_t slot) {
            const auto& group = body->named_faces.at(slot);
            if (group.Extent()!=1) throw std::invalid_argument("Shell face is missing or ambiguous");
            return TopoDS::Face(copy.ModifiedShape(group.FindKey(1)));
        };
        for (size_t i=0; i<count; ++i) removed.Add(selected(openings[i]));
        if (removed.Extent()>=faces.Extent()) throw std::invalid_argument("Shell must retain at least one wall");

        // A closed cavity needs two complete bounding solids. With openings,
        // build wall solids capped at the removal faces, one per active side.
        BRepOffset_MakeOffset offset[2];
        TopoDS_Shape sides[2] = {source,source};
        const bool both = distances[0] && distances[1];
        for (int side=0; side<2; ++side) {
            if (!distances[side]) continue;
            const double sign = side ? 1. : -1.;
            auto& op = offset[side];
            const bool arc = rounded && !radii[side];
            op.Initialize(source,sign*distances[side],Precision::Confusion(),BRepOffset_Skin,
                false,false,arc ? GeomAbs_Arc : GeomAbs_Intersection);
            for (const auto& face : removed) op.AddFace(TopoDS::Face(face));
            std::vector<double> thickness(faces.Extent()+1,distances[side]);
            for (size_t i=0; i<wallCount; ++i) {
                auto face = selected(walls[i].slot);
                thickness.at(faces.FindIndex(face)) = walls[i].distances[side];
                op.SetOffsetOnFace(face,sign*walls[i].distances[side]);
            }
            for (int i=1; i<=faces.Extent(); ++i)
                if (!removed.Contains(faces(i))) check_offset_radius(TopoDS::Face(faces(i)),sign*thickness[i],"Shell");
            if (count) op.MakeThickSolid();
            else op.MakeOffsetShape();
            if (!op.IsDone() || op.Shape().IsNull())
                throw std::invalid_argument("Shell cannot offset these walls at this thickness");
            sides[side] = single_solid(op.Shape(),"Shell");
            if (!wallCount) continue;
            TopoDS_Compound retained;
            BRep_Builder builder;
            builder.MakeCompound(retained);
            for (const auto& face : faces) if (!removed.Contains(face)) builder.Add(retained,face);
            const BRepOffset_Analyse analysis(retained,4*std::asin(std::min(1.,
                Precision::Confusion()/(distances[side]*0.5+Precision::Confusion()))));
            // OCCT propagates offsets across connected faces. Do not silently
            // substitute a neighboring wall's value for a requested thickness.
            for (size_t i=0; i<wallCount; ++i) {
                const auto face = selected(walls[i].slot);
                TopoDS_Compound group;
                builder.MakeCompound(group);
                NCollection_Map<TopoDS_Shape,TopTools_ShapeMapHasher> visited;
                if (arc) analysis.AddFaces(face,group,visited,ChFiDS_Tangential,
                    side ? ChFiDS_Convex : ChFiDS_Concave);
                else analysis.AddFaces(face,group,visited,ChFiDS_Tangential);
                TopTools_IndexedMapOfShape connected;
                TopExp::MapShapes(group,TopAbs_FACE,connected);
                for (const auto& f : connected) {
                    const int index = faces.FindIndex(f);
                    if (index && !removed.Contains(f) &&
                        std::abs(thickness[index]-walls[i].distances[side])>Precision::Confusion())
                        throw std::invalid_argument("Shell requires equal thickness on these connected walls");
                }
            }
        }
        std::unique_ptr<BRepAlgoAPI_BooleanOperation> combine;
        TopoDS_Shape raw;
        if (!count) {
            combine = std::make_unique<BRepAlgoAPI_Cut>();
        } else if (both) {
            combine = std::make_unique<BRepAlgoAPI_Fuse>();
        } else {
            raw = sides[distances[0] ? 0 : 1];
        }
        if (combine) {
            NCollection_List<TopoDS_Shape> arguments,tools;
            arguments.Append(sides[1]);
            tools.Append(sides[0]);
            combine->SetArguments(arguments);
            combine->SetTools(tools);
            combine->SetNonDestructive(true);
            combine->Build();
            if (!combine->IsDone() || combine->HasErrors())
                throw std::invalid_argument("Shell could not join the wall boundaries");
            raw = single_solid(combine->Shape(),"Shell");
        }
        ShapeFix_Shape repair(raw);
        const bool needsRepair = !BRepCheck_Analyzer(raw,true).IsValid();
        if (needsRepair) {
            repair.Perform();
            raw = single_solid(repair.Shape(),"Shell");
        }
        ShapeUpgrade_UnifySameDomain unify(raw,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(unify.Shape(),"Shell");
        const double volume = validated_volume(result->value);
        if (!BRepAlgoAPI_Check(result->value,false,true).IsValid() ||
            (!distances[1] && volume>=positive_volume(source)))
            throw std::invalid_argument("Shell would collapse or intersect the body");
        if (!count) {
            TopTools_IndexedMapOfShape shells;
            TopExp::MapShapes(result->value,TopAbs_SHELL,shells);
            const double outer = positive_volume(sides[1]), inner = positive_volume(sides[0]);
            if (shells.Extent()<2 || std::abs(volume-(outer-inner))>outer*1e-6)
                throw std::invalid_argument("Shell could not form a completely enclosed cavity");
        }
        TopTools_IndexedMapOfShape finalFaces;
        TopExp::MapShapes(result->value,TopAbs_FACE,finalFaces);
        result->historical_slots = body->historical_slots;
        const size_t n = body->named_faces.size();
        // Add one generated slot per current input face. Old slots can include
        // deleted or split faces and must not multiply on each subsequent shell.
        result->named_faces.resize(n + body->faces.Extent());
        auto follow = [&](TopTools_IndexedMapOfShape& targets, const TopoDS_Shape& f) {
            auto add = [&](const TopoDS_Shape& dest) {
                if (finalFaces.Contains(dest)) targets.Add(dest);
            };
            auto clean = [&](const TopoDS_Shape& part) {
                TopTools_IndexedMapOfShape repaired;
                TopExp::MapShapes(needsRepair ? repair.Context()->Apply(part) : part,TopAbs_FACE,repaired);
                for (const auto& face : repaired) {
                    add(face);
                    for (const auto& child : unify.History()->Modified(face)) add(child);
                }
            };
            clean(f);
            if (combine) for (const auto& child : combine->Modified(f)) clean(child);
        };
        for (size_t slot=0; slot<n; ++slot) {
            for (const auto& f : body->named_faces[slot]) {
                const int index = body->faces.FindIndex(f);
                if (!index) continue;
                const auto face = copy.ModifiedShape(f);
                if (!both) follow(result->named_faces[slot],face);
                for (int side=0; side<2; ++side) {
                    if (!distances[side]) continue;
                    for (const auto& part : offset[side].Modified(face)) follow(result->named_faces[slot],part);
                    if (both && side) {
                        for (const auto& part : offset[side].Generated(face)) follow(result->named_faces[slot],part);
                    } else if (body->selectable_slots[index] == slot) {
                        for (const auto& part : offset[side].Generated(face)) follow(result->named_faces[n+index-1],part);
                    }
                }
            }
        }
        result->index_faces();
        if (radii[0] || radii[1]) {
            // Map the two skins through the same cleanup as the named faces.
            // A rim or an existing tangent seam is never a wall intersection.
            TopTools_IndexedMapOfShape skin[2];
            for (const auto& face : faces) {
                if (removed.Contains(face)) continue;
                for (int side=0; side<2; ++side) {
                    if (!radii[side]) continue;
                    if (!distances[side]) follow(skin[side],face);
                    else for (const auto& part : offset[side].Generated(face)) follow(skin[side],part);
                }
            }
            TopTools_IndexedDataMapOfShapeListOfShape adjacency;
            TopExp::MapShapesAndUniqueAncestors(result->value,TopAbs_EDGE,TopAbs_FACE,adjacency);
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(result->value,TopAbs_EDGE,edges);
            std::map<size_t,double> selectedRadii;
            bool chosen[2] = {};
            for (int i=1; i<=edges.Extent(); ++i) {
                const auto& edge = TopoDS::Edge(edges(i));
                const auto& owners = adjacency.FindFromKey(edge);
                if (owners.Extent()!=2 || BRep_Tool::Degenerated(edge)) continue;
                const auto& a = TopoDS::Face(owners.First());
                const auto& b = TopoDS::Face(owners.Last());
                for (int side=0; side<2; ++side) {
                    if (!skin[side].Contains(a) || !skin[side].Contains(b)) continue;
                    if (BRep_Tool::Continuity(edge,a,b)!=GeomAbs_C0 ||
                        BRepLib::ContinuityOfFaces(edge,a,b,Precision::Angular())!=GeomAbs_C0) continue;
                    selectedRadii[i-1] = radii[side];
                    chosen[side] = true;
                }
            }
            if (radii[0] && !chosen[0])
                throw std::invalid_argument("Shell has no sharp internal wall intersections to fillet");
            if (radii[1] && !chosen[1])
                throw std::invalid_argument("Shell has no sharp external wall intersections to fillet");
            result = fillet_contours(*result,selectedRadii);
            if (!BRepAlgoAPI_Check(result->value,false,true).IsValid() ||
                (!distances[1] && positive_volume(result->value)>=positive_volume(source)))
                throw std::invalid_argument("Shell fillets would collapse or intersect the body");
            if (!count) {
                TopTools_IndexedMapOfShape shells;
                TopExp::MapShapes(result->value,TopAbs_SHELL,shells);
                if (shells.Extent()<2) throw std::invalid_argument("Shell fillets would open the cavity");
            }
        }
        *output = result.release();
    },error,size);
}
