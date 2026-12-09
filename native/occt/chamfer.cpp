#include "bridge_internal.hxx"
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <Precision.hxx>
#include <TopExp_Explorer.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>

namespace {
struct ChamferOrigin {
    TopTools_IndexedMapOfShape faces;
    std::vector<size_t> supports;
    bool corner;
};

template <typename Map>
void remap_faces(TopTools_IndexedMapOfShape& faces, const TopTools_IndexedMapOfShape& current, Map descendants) {
    TopTools_IndexedMapOfShape mapped;
    for (const auto& face : faces) {
        const int index = current.FindIndex(face);
        if (index) mapped.Add(current(index));
        descendants(face, [&](const TopoDS_Shape& next) {
            const int index = current.FindIndex(next);
            if (index) mapped.Add(current(index));
        });
    }
    faces = std::move(mapped);
}
}

extern "C" int pamat_chamfer(const PamatShape* body, const size_t* ids, const size_t* sides, size_t count,
    int mode, double first, double second, PamatShape** output,
    void (*generated)(void*, size_t, int, const size_t*, size_t), void* context,
    char* error, size_t error_size) {
    *output = nullptr;
    return checked([&] {
        BRepBuilderAPI_Copy copy(body->value, true, false);
        BRepFilletAPI_MakeChamfer builder(copy.Shape());
        if (mode == 3) builder.SetMode(ChFiDS_ConstThroatChamfer);
        if (mode == 4) builder.SetMode(ChFiDS_ConstThroatWithPenetrationChamfer);
        const bool asymmetric = mode == 1 || mode == 2 || mode == 4;
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(body->value, TopAbs_EDGE, edges);
        for (size_t i = 0; i < count; ++i) {
            if (ids[i] >= static_cast<size_t>(edges.Extent()))
                throw std::invalid_argument("Chamfer edge is unavailable");
            const auto edge = TopoDS::Edge(copy.ModifiedShape(edges(static_cast<int>(ids[i] + 1))));
            if (builder.Contour(edge)) {
                if (asymmetric)
                    throw std::invalid_argument("Select one seed edge and reference face per tangent contour");
                continue;
            }
            if (asymmetric) {
                const auto& group = body->named_faces.at(sides[i]);
                if (group.Extent() != 1) throw std::invalid_argument("Chamfer reference face is ambiguous");
                const auto face = TopoDS::Face(copy.ModifiedShape(group.FindKey(1)));
                if (mode == 2) builder.AddDA(first, second, edge, face);
                else builder.Add(first, second, edge, face);
            } else {
                builder.Add(first, edge);
            }
            if (!builder.Contour(edge)) throw std::invalid_argument("Could not start a chamfer on the selected edge");
        }
        builder.Build();
        if (!builder.IsDone()) throw std::invalid_argument("Chamfer could not be built with these dimensions");

        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(builder.Shape(), "Chamfer");
        result->historical_slots = body->historical_slots;
        TopTools_IndexedMapOfShape current;
        TopExp::MapShapes(result->value, TopAbs_FACE, current);
        result->named_faces = body->named_faces;
        for (auto& group : result->named_faces) {
            TopTools_IndexedMapOfShape copied;
            for (const auto& face : group) copied.Add(copy.ModifiedShape(face));
            group = std::move(copied);
            remap_faces(group, current, [&](const TopoDS_Shape& face, auto add) {
                for (const auto& child : builder.Modified(face)) add(child);
            });
        }
        std::vector<ChamferOrigin> origins;
        for (auto type : {TopAbs_EDGE, TopAbs_VERTEX}) {
            TopTools_IndexedDataMapOfShapeListOfShape ancestors;
            TopExp::MapShapesAndUniqueAncestors(body->value, type, TopAbs_FACE, ancestors);
            for (int i = 1; i <= ancestors.Extent(); ++i) {
                ChamferOrigin origin;
                origin.corner = type == TopAbs_VERTEX;
                for (const auto& child : builder.Generated(copy.ModifiedShape(ancestors.FindKey(i)))) {
                    if (child.ShapeType() == TopAbs_FACE && current.Contains(child)) origin.faces.Add(child);
                }
                if (origin.faces.IsEmpty()) continue;
                for (const auto& face : ancestors.FindFromIndex(i)) {
                    const int index = body->faces.FindIndex(face);
                    if (index) origin.supports.push_back(body->selectable_slots[index]);
                }
                origins.push_back(std::move(origin));
            }
        }
        const auto follow = [&](const TopoDS_Shape& shape, auto descendants) {
            current.Clear();
            TopExp::MapShapes(shape, TopAbs_FACE, current);
            for (auto& group : result->named_faces) remap_faces(group, current, descendants);
            for (auto& origin : origins) remap_faces(origin.faces, current, descendants);
            result->value = shape;
        };
        const auto simplify = [&] {
            ShapeUpgrade_UnifySameDomain unify(result->value, true, true, false);
            unify.SetSafeInputMode(true);
            unify.AllowInternalEdges(false);
            unify.SetLinearTolerance(Precision::Confusion());
            unify.SetAngularTolerance(Precision::Angular());
            unify.Build();
            follow(single_solid(unify.Shape(), "Chamfer"), [&](const TopoDS_Shape& face, auto add) {
                for (const auto& child : unify.History()->Modified(face)) add(child);
            });
        };
        // Repair only if the unified output requires it.
        simplify();
        try {
            validated_volume(result->value);
        } catch (const std::runtime_error&) {
            ShapeFix_Shape fix(result->value);
            fix.SetPrecision(Precision::Confusion());
            fix.SetMaxTolerance(Precision::Confusion());
            fix.Perform();
            follow(fix.Shape(), [&](const TopoDS_Shape& face, auto add) {
                const auto repaired = fix.Context()->Apply(face);
                for (TopExp_Explorer it(repaired, TopAbs_FACE); it.More(); it.Next()) add(it.Current());
            });
            simplify();
            validated_volume(result->value);
        }
        result->index_faces();
        for (const auto& origin : origins) {
            for (const auto& face : origin.faces) {
                const int index = result->faces.FindIndex(face);
                generated(context, result->selectable_slots[index], origin.corner,
                    origin.supports.data(), origin.supports.size());
            }
        }
        *output = result.release();
    }, error, error_size);
}
