#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRep_Builder.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepBndLib.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <BRepTools.hxx>
#include <Bnd_Box.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRep_Tool.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopTools_ListOfShape.hxx>
#include <algorithm>
#include <cmath>
#include <exception>
#include <memory>

namespace {
using ShapeGroups = std::vector<TopTools_IndexedMapOfShape>;

// Every group is rooted in the original body's topology, even when two Boolean
// branches contribute descendants. No coordinate matching or new source IDs.
struct FilletBuild {
    TopoDS_Shape shape;
    ShapeGroups faces, sources, blends;
};

static FilletBuild follow(const FilletBuild& input, BRepBuilderAPI_MakeShape& operation) {
    FilletBuild result;
    result.shape = operation.Shape();
    TopTools_IndexedMapOfShape members;
    TopExp::MapShapes(result.shape, members);
    const auto groups = [&](const ShapeGroups& from) {
        ShapeGroups to(from.size());
        for (size_t i = 0; i < from.size(); ++i) for (const auto& source : from[i]) {
            const auto keep = [&](const TopoDS_Shape& candidate) {
                const int index = members.FindIndex(candidate);
                if (index) to[i].Add(members(index));
            };
            keep(source);
            for (const auto& changed : operation.Modified(source)) keep(changed);
        }
        return to;
    };
    result.faces = groups(input.faces);
    result.sources = groups(input.sources);
    result.blends = groups(input.blends);
    return result;
}

static FilletBuild copied(const FilletBuild& input) {
    // Fillet algorithms may adjust tolerances; never share mutable input geometry.
    BRepBuilderAPI_Copy copy(input.shape, true, false);
    return follow(input, copy);
}

static void require_solid(FilletBuild& result) {
    TopTools_IndexedMapOfShape solids, all_faces, solid_faces;
    TopExp::MapShapes(result.shape, TopAbs_SOLID, solids);
    if (solids.Extent() != 1) throw std::invalid_argument("Fillet did not produce one valid solid");
    TopExp::MapShapes(result.shape, TopAbs_FACE, all_faces);
    TopExp::MapShapes(solids(1), TopAbs_FACE, solid_faces);
    if (all_faces.Extent() != solid_faces.Extent())
        throw std::invalid_argument("Fillet left disconnected faces");
    validated_volume(solids(1));
    result.shape = solids(1);
}

static FilletBuild combine(const FilletBuild& left, const FilletBuild& right, bool cut);

static FilletBuild round_edges(const FilletBuild& input, const std::vector<size_t>& ids, double radius) {
    const auto base = copied(input);
    BRepFilletAPI_MakeFillet fillet(base.shape);
    TopTools_IndexedMapOfShape selected;
    for (const auto id : ids) {
        if (base.sources.at(id).Extent() != 1)
            throw std::invalid_argument("Fillet edge has no unique successor after removing holes");
        const auto edge = TopoDS::Edge(base.sources[id](1));
        selected.Add(edge);
        if (!fillet.Contour(edge)) fillet.Add(radius, edge);
        if (!fillet.Contour(edge)) throw std::invalid_argument("Could not start a fillet on the selected edge");
    }
    // OCCT grows tangent contours even when only one edge was added. Split the
    // removed material only where selected and unselected edges meet. Split a
    // contour once, then subtract its selected cells together.
    std::vector<int> partial;
    std::vector<size_t> complete;
    const auto source_id = [&](const TopoDS_Shape& shape) {
        for (size_t i = 0; i < base.sources.size(); ++i)
            if (base.sources[i].Contains(shape)) return i;
        throw std::invalid_argument("Fillet contour lost its original edge or vertex");
    };
    for (int c = 1; c <= fillet.NbContours(); ++c) {
        bool all = true;
        for (int e = 1; e <= fillet.NbEdges(c); ++e) all &= selected.Contains(fillet.Edge(c, e));
        if (!all) partial.push_back(c);
        else for (int e = 1; e <= fillet.NbEdges(c); ++e) complete.push_back(source_id(fillet.Edge(c, e)));
    }
    if (!partial.empty()) {
        auto result = complete.empty() ? base : round_edges(base, complete, radius);
        for (const int contour : partial) {
            std::vector<size_t> chain;
            for (int e = 1; e <= fillet.NbEdges(contour); ++e) chain.push_back(source_id(fillet.Edge(contour, e)));
            const auto rounded = round_edges(base, chain, radius);
            const auto added = combine(rounded, base, true);
            TopTools_IndexedMapOfShape added_solids;
            TopExp::MapShapes(added.shape, TopAbs_SOLID, added_solids);
            if (!added_solids.IsEmpty()) throw std::invalid_argument("Sharp stops on this concave tangent contour are not supported");
            const auto removed = combine(base, rounded, true);
            const bool closed = fillet.FirstVertex(contour).IsSame(fillet.LastVertex(contour));
            TopTools_ListOfShape arguments, planes;
            arguments.Append(removed.shape);
            auto split_input = removed;
            std::vector<std::pair<size_t, size_t>> endpoints;
            for (int e = 1; e <= fillet.NbEdges(contour); ++e) {
                const auto edge = fillet.Edge(contour, e);
                if (!selected.Contains(edge)) continue;
                BRepAdaptor_Curve curve(edge);
                const bool reversed = edge.Orientation() == TopAbs_REVERSED;
                for (const bool start : {true, false}) {
                    const int neighbor = start ? (e == 1 ? fillet.NbEdges(contour) : e - 1) :
                        (e == fillet.NbEdges(contour) ? 1 : e + 1);
                    if ((!closed && (start ? e == 1 : e == fillet.NbEdges(contour))) ||
                        selected.Contains(fillet.Edge(contour, neighbor))) continue;
                    auto vertex = start ? TopExp::FirstVertex(edge, true) : TopExp::LastVertex(edge, true);
                    gp_Pnt point; gp_Vec tangent;
                    curve.D1(start != reversed ? curve.FirstParameter() : curve.LastParameter(), point, tangent);
                    const gp_Pln plane(point, gp_Dir(tangent));
                    if (!start) {
                        gp_Pnt first; gp_Vec direction;
                        curve.D1(reversed ? curve.LastParameter() : curve.FirstParameter(), first, direction);
                        // The earlier sequential cuts attributed coincident end
                        // planes to the first endpoint. Keep that provenance so
                        // batching does not rename existing cap references.
                        if (plane.Axis().Direction().IsParallel(gp_Dir(direction), Precision::Angular()) &&
                            plane.Distance(first) <= Precision::Confusion()) vertex = TopExp::FirstVertex(edge, true);
                    }
                    const auto face = BRepBuilderAPI_MakeFace(plane).Face();
                    planes.Append(face);
                    const auto vertex_id = source_id(vertex);
                    split_input.blends[vertex_id].Add(face);
                    endpoints.emplace_back(vertex_id, source_id(edge));
                }
            }
            BRepAlgoAPI_Splitter split;
            split.SetArguments(arguments); split.SetTools(planes); split.SetNonDestructive(true);
            split.Build();
            if (!split.IsDone() || split.HasErrors()) throw std::invalid_argument("Could not split the selected fillet at its endpoints");
            auto pieces = follow(split_input, split);
            TopTools_IndexedMapOfShape solids, chosen;
            TopExp::MapShapes(pieces.shape, TopAbs_SOLID, solids);
            for (const auto& solid : solids) {
                TopTools_IndexedMapOfShape faces;
                TopExp::MapShapes(solid, TopAbs_FACE, faces);
                bool wanted = false, unwanted = false;
                for (const auto id : chain) for (const auto& face : pieces.blends[id]) if (faces.Contains(face)) {
                    if (selected.Contains(base.sources[id](1))) wanted = true;
                    else unwanted = true;
                }
                if (wanted && unwanted) throw std::invalid_argument("Sharp stop would round an unselected edge");
                if (wanted) chosen.Add(solid);
            }
            if (chosen.IsEmpty()) throw std::invalid_argument("Could not isolate a sharp stop on the selected edges");
            BRep_Builder builder;
            TopoDS_Compound cells;
            builder.MakeCompound(cells);
            for (const auto& solid : chosen) builder.Add(cells, solid);
            pieces.shape = cells;
            TopTools_IndexedMapOfShape members;
            TopExp::MapShapes(pieces.shape, members);
            for (auto* groups : {&pieces.faces, &pieces.sources, &pieces.blends}) for (auto& group : *groups) {
                TopTools_IndexedMapOfShape kept;
                for (const auto& shape : group) if (members.Contains(shape)) kept.Add(shape);
                group = kept;
            }
            // Coincident planes can cut separate contour pieces. Attribute each
            // stop only to the strip incident to its original endpoint vertex.
            for (const auto& [vertex, edge] : endpoints) {
                TopTools_IndexedMapOfShape strip_edges, caps;
                for (const auto& face : pieces.blends[edge]) TopExp::MapShapes(face, TopAbs_EDGE, strip_edges);
                for (const auto& face : pieces.blends[vertex]) {
                    TopTools_IndexedMapOfShape boundary;
                    TopExp::MapShapes(face, TopAbs_EDGE, boundary);
                    for (const auto& edge : boundary) if (strip_edges.Contains(edge)) { caps.Add(face); break; }
                }
                pieces.blends[vertex] = caps;
            }
            const auto area = [](const TopTools_IndexedMapOfShape& faces) {
                double sum = 0;
                for (const auto& face : faces) { GProp_GProps p; BRepGProp::SurfaceProperties(face, p); sum += p.Mass(); }
                return sum;
            };
            for (const auto id : chain) if (selected.Contains(base.sources[id](1))) {
                const double expected = area(removed.blends[id]);
                if (expected <= 0 || std::abs(area(pieces.blends[id]) - expected) > std::max(1e-9, expected * 1e-8))
                    throw std::invalid_argument("Endpoint planes would trim the selected fillet");
            }
            result = combine(result, pieces, true);
        }
        require_solid(result);
        return result;
    }
    fillet.Build();
    if (!fillet.IsDone()) {
        if (fillet.NbFaultyVertices()) throw std::invalid_argument("Could not join fillets at a corner; try a smaller radius");
        throw std::invalid_argument("Could not fillet the selected edges at this radius");
    }
    auto result = follow(base, fillet);
    require_solid(result);
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(result.shape, TopAbs_FACE, faces);
    for (size_t i = 0; i < base.sources.size(); ++i) for (const auto& source : base.sources[i])
        for (const auto& face : fillet.Generated(source)) {
            const int index = faces.FindIndex(face);
            if (index) result.blends[i].Add(faces(index));
        }
    return result;
}

static FilletBuild combine(const FilletBuild& left, const FilletBuild& right, bool cut) {
    std::unique_ptr<BRepAlgoAPI_BooleanOperation> operation;
    if (cut) operation = std::make_unique<BRepAlgoAPI_Cut>();
    else operation = std::make_unique<BRepAlgoAPI_Common>();
    TopTools_ListOfShape arguments, tools;
    arguments.Append(left.shape); tools.Append(right.shape);
    operation->SetArguments(arguments); operation->SetTools(tools);
    operation->SetNonDestructive(true);
    operation->Build();
    if (!operation->IsDone() || operation->HasErrors()) throw std::invalid_argument("Could not trim the intersecting fillets");
    operation->SimplifyResult(true, true);
    auto result = follow(left, *operation);
    const auto other = follow(right, *operation);
    const auto merge = [](ShapeGroups& into, const ShapeGroups& from) {
        for (size_t i = 0; i < into.size(); ++i)
            for (const auto& shape : from[i]) into[i].Add(shape);
    };
    merge(result.faces, other.faces); merge(result.sources, other.sources); merge(result.blends, other.blends);
    return result;
}

static std::vector<TopoDS_Face> supports(const TopoDS_Shape& shape, const TopoDS_Shape& source) {
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    std::vector<TopoDS_Face> result;
    for (const auto& face : faces) {
        TopTools_IndexedMapOfShape boundary;
        TopExp::MapShapes(face, source.ShapeType(), boundary);
        if (boundary.Contains(source)) result.push_back(TopoDS::Face(face));
    }
    return result;
}

// A cutout is identified by its inner cap wire and extruded side faces, not by
// the profile's curve types. The other end must also be an inner cap wire.
struct Cutouts {
    TopTools_IndexedMapOfShape walls, rims;
    gp_Ax3 frame;
    double height = 0;
};

static Cutouts through_cutouts(const TopoDS_Shape& body) {
    Cutouts result;
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(body, TopAbs_FACE, faces);
    for (const auto& shape : faces) {
        const auto cap = TopoDS::Face(shape);
        BRepAdaptor_Surface surface(cap);
        if (surface.GetType() != GeomAbs_Plane) continue;
        auto normal = surface.Plane().Axis().Direction();
        if (cap.Orientation() == TopAbs_REVERSED) normal.Reverse();
        const auto outside = BRepTools::OuterWire(cap);
        for (TopExp_Explorer it(cap, TopAbs_WIRE); it.More(); it.Next()) {
            if (it.Current().IsSame(outside)) continue;
            TopTools_IndexedMapOfShape rims, walls;
            TopExp::MapShapes(it.Current(), TopAbs_EDGE, rims);
            bool valid = true;
            for (const auto& edge : rims) {
                const auto adjacent = supports(body, edge);
                if (adjacent.size() != 2) { valid = false; break; }
                for (const auto& face : adjacent) if (!face.IsSame(cap)) walls.Add(face);
            }
            if (!valid || walls.IsEmpty() || result.walls.Contains(walls(1))) continue;
            TopoDS_Face other;
            for (const auto& wall : walls) {
                BRepAdaptor_Surface side(TopoDS::Face(wall));
                // Planes, cylinders and surfaces of extrusion cover straight
                // extrusion profiles; ruled/tapered/freeform walls are excluded.
                if (!(side.GetType() == GeomAbs_Plane && side.Plane().Axis().Direction().IsNormal(normal, Precision::Angular())) &&
                    !(side.GetType() == GeomAbs_Cylinder && side.Cylinder().Axis().Direction().IsParallel(normal, Precision::Angular())) &&
                    !(side.GetType() == GeomAbs_SurfaceOfExtrusion && side.Direction().IsParallel(normal, Precision::Angular()))) { valid = false; break; }
                TopTools_IndexedMapOfShape boundary;
                TopExp::MapShapes(wall, TopAbs_EDGE, boundary);
                bool reaches_other = false;
                for (const auto& edge : boundary) {
                    if (rims.Contains(edge) || BRep_Tool::IsClosed(TopoDS::Edge(edge), TopoDS::Face(wall))) continue;
                    for (const auto& neighbor : supports(body, edge)) {
                        if (neighbor.IsSame(cap) || walls.Contains(neighbor)) continue;
                        BRepAdaptor_Surface end(neighbor);
                        if (end.GetType() != GeomAbs_Plane) { valid = false; break; }
                        auto n = end.Plane().Axis().Direction();
                        if (neighbor.Orientation() == TopAbs_REVERSED) n.Reverse();
                        if (!n.IsOpposite(normal, Precision::Angular()) || (!other.IsNull() && !other.IsSame(neighbor))) { valid = false; break; }
                        TopTools_IndexedMapOfShape outer_edges;
                        TopExp::MapShapes(BRepTools::OuterWire(neighbor), TopAbs_EDGE, outer_edges);
                        if (outer_edges.Contains(edge)) { valid = false; break; }
                        other = neighbor; reaches_other = true;
                    }
                    if (!valid) break;
                }
                if (!valid || !reaches_other) { valid = false; break; }
            }
            if (!valid || other.IsNull()) continue;
            const double height = -gp_Vec(surface.Plane().Location(), BRepAdaptor_Surface(other).Plane().Location()).Dot(gp_Vec(normal));
            if (height <= Precision::Confusion()) continue;
            if (!result.walls.IsEmpty() && (!normal.IsParallel(result.frame.Direction(), Precision::Angular()) ||
                std::abs(height - result.height) > Precision::Confusion())) continue;
            if (result.walls.IsEmpty()) {
                result.frame = gp_Ax3(surface.Plane().Location(), normal, surface.Plane().XAxis().Direction());
                result.height = height;
            }
            for (const auto& wall : walls) {
                result.walls.Add(wall);
                TopTools_IndexedMapOfShape boundary;
                TopExp::MapShapes(wall, TopAbs_EDGE, boundary);
                for (const auto& edge : boundary) for (const auto& neighbor : supports(body, edge))
                    if (neighbor.IsSame(cap) || neighbor.IsSame(other)) result.rims.Add(edge);
            }
        }
    }
    return result;
}

static bool convex_planar_edge(const TopoDS_Shape& body, const TopoDS_Edge& edge) {
    const auto adjacent = supports(body, edge);
    if (adjacent.size() != 2) return false;
    std::vector<gp_Vec> normals;
    for (const auto& face : adjacent) {
        BRepAdaptor_Surface surface(face);
        if (surface.GetType() != GeomAbs_Plane) return false;
        gp_Vec normal(surface.Plane().Axis().Direction());
        if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
        normals.push_back(normal);
    }
    auto across = normals[0] - normals[1];
    if (across.SquareMagnitude() < Precision::SquareConfusion()) return false;
    across.Normalize();
    BRepAdaptor_Curve curve(edge);
    const auto middle = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2);
    const double step = 64 * std::max(Precision::Confusion(), BRep_Tool::Tolerance(edge));
    // Across a convex edge both mixed inside/outside offsets lie outside the
    // material. Concave edges would add material and cannot be intersected.
    for (const double sign : {-1., 1.}) {
        BRepClass3d_SolidClassifier check(body, middle.Translated(across.Multiplied(sign * step)), Precision::Confusion());
        if (check.State() != TopAbs_OUT) return false;
    }
    return true;
}

static FilletBuild fallback(const PamatShape& original_body, const FilletBuild& original_input,
                            const std::vector<size_t>& ids, double radius) {
    const auto original_cutouts = through_cutouts(original_body.value);
    if (original_cutouts.walls.IsEmpty()) throw std::invalid_argument("No supported through-cutout intersection");
    // Work in the cap's frame so Boolean contact calculations do not depend on
    // the sketch's world orientation. This is a rigid transform, not a tolerance
    // change or a perturbation of the profile/radius.
    gp_Trsf placement;
    placement.SetTransformation(original_cutouts.frame);
    BRepBuilderAPI_Transform orient(original_input.shape, placement, true);
    const auto input = follow(original_input, orient);
    PamatShape body;
    body.value = input.shape; body.named_faces = input.faces;
    body.historical_slots = original_body.historical_slots; body.index_faces();
    const auto restore = [&](const FilletBuild& built) {
        BRepBuilderAPI_Transform back(built.shape, placement.Inverted(), true);
        auto result = follow(built, back);
        require_solid(result);
        return result;
    };
    const auto cutouts = through_cutouts(body.value);
    if (cutouts.walls.IsEmpty()) throw std::invalid_argument("No supported through-cutout intersection");
    std::vector<size_t> outer, inner, wall_slots;
    for (const auto& wall : cutouts.walls) wall_slots.push_back(body.selectable_slots[body.faces.FindIndex(wall)]);
    for (const auto id : ids) {
        const auto edge = TopoDS::Edge(input.sources[id](1));
        if (cutouts.rims.Contains(edge)) inner.push_back(id);
        else if (convex_planar_edge(body.value, edge)) outer.push_back(id);
        else throw std::invalid_argument("Intersecting fillets require convex outer edges and straight through-cutout rims");
    }
    const auto original = copied(input);
    BRepAlgoAPI_Defeaturing remove;
    remove.SetShape(original.shape); remove.SetToFillHistory(true);
    for (const auto slot : wall_slots) for (const auto& face : original.faces[slot]) remove.AddFaceToRemove(face);
    remove.Build();
    if (!remove.IsDone() || remove.HasWarnings()) throw std::invalid_argument("Could not temporarily fill the intersecting cutouts");
    auto filled = follow(original, remove);
    require_solid(filled);
    // Retain the actual cutout volumes and history, including arbitrary profile
    // edges. Both branches use the same supporting geometry and exact radius.
    const auto tools = combine(filled, original, true);
    TopTools_IndexedMapOfShape tool_solids;
    TopExp::MapShapes(tools.shape, TopAbs_SOLID, tool_solids);
    if (tool_solids.IsEmpty()) throw std::invalid_argument("Could not preserve the original cutouts");
    auto outside = original;
    if (!outer.empty()) {
        outside = round_edges(filled, outer, radius);
        // The rounded carrier already excludes the cutouts. Restore them here
        // only when there are no rim rounds to intersect below.
        if (inner.empty()) outside = combine(outside, tools, true);
        require_solid(outside);
    }
    if (inner.empty()) return restore(outside);

    gp_Trsf local;
    local.SetTransformation(cutouts.frame);
    BRepBuilderAPI_Transform transformed(original.shape, local, true);
    Bnd_Box bounds;
    BRepBndLib::AddOptimal(transformed.Shape(), bounds, false, false);
    double x0, y0, z0, x1, y1, z1;
    bounds.Get(x0, y0, z0, x1, y1, z1);
    if (std::abs(z0 + cutouts.height) > Precision::Confusion() || std::abs(z1) > Precision::Confusion())
        throw std::invalid_argument("Temporary fillet support requires opposing outer caps");
    gp_Pnt start(x0 - 2 * radius, y0 - 2 * radius, -cutouts.height);
    start.Transform(local.Inverted());
    FilletBuild blank;
    blank.shape = BRepPrimAPI_MakeBox(gp_Ax2(start, cutouts.frame.Direction(), cutouts.frame.XDirection()),
        x1 - x0 + 4 * radius, y1 - y0 + 4 * radius, cutouts.height).Shape();
    blank.faces.resize(input.faces.size()); blank.sources.resize(input.sources.size()); blank.blends.resize(input.blends.size());
    auto carrier = combine(blank, tools, true);
    require_solid(carrier);
    const auto rounded = round_edges(carrier, inner, radius);
    auto result = combine(outside, rounded, false);
    require_solid(result);
    return restore(result);
}
}

extern "C" int pamat_fillet_edge(const PamatShape* body, size_t id, const size_t* slots, size_t count,
    size_t* resolved, void (*sink)(void*, size_t), void* context, char* error, size_t error_size) {
    return checked([&] {
        const auto edge = TopoDS::Edge(construction_subshape(body, false, id, slots, count));
        const auto adjacent = supports(body->value, edge);
        if (BRep_Tool::Degenerated(edge) || adjacent.size() != 2 ||
            BRep_Tool::Continuity(edge, adjacent[0], adjacent[1]) != GeomAbs_C0)
            throw std::invalid_argument("Select a sharp edge shared by two faces");
        for (const auto& face : adjacent) sink(context, body->selectable_slots[body->faces.FindIndex(face)]);
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(body->value, TopAbs_EDGE, edges);
        *resolved = edges.FindIndex(edge) - 1;
    }, error, error_size);
}

extern "C" int pamat_fillet(const PamatShape* body, const size_t* ids, size_t count, double radius,
    PamatShape** output, void (*generated)(void*, size_t, int, const size_t*, size_t), void* context,
    char* error, size_t error_size) {
    return checked([&] {
        if (!count || !std::isfinite(radius) || radius <= 0)
            throw std::invalid_argument("Fillet needs selected edges and a positive radius");
        FilletBuild input;
        input.shape = body->value; input.faces = body->named_faces;
        TopTools_IndexedMapOfShape edges, vertices;
        TopExp::MapShapes(body->value, TopAbs_EDGE, edges); TopExp::MapShapes(body->value, TopAbs_VERTEX, vertices);
        for (const auto* shapes : {&edges, &vertices}) for (const auto& shape : *shapes) {
            input.sources.emplace_back(); input.sources.back().Add(shape);
        }
        input.blends.resize(input.sources.size());
        std::vector<size_t> selected(ids, ids + count);
        for (const auto id : selected) if (id >= static_cast<size_t>(edges.Extent()))
            throw std::invalid_argument("Fillet edge is unavailable");
        FilletBuild built;
        std::exception_ptr failure;
        try { built = round_edges(input, selected, radius); }
        catch (const Standard_Failure&) { failure = std::current_exception(); }
        catch (const std::runtime_error&) { failure = std::current_exception(); }
        catch (const std::invalid_argument&) { failure = std::current_exception(); }
        if (failure) {
            try { built = fallback(*body, input, selected, radius); }
            catch (const Standard_Failure&) { std::rethrow_exception(failure); }
            catch (const std::runtime_error&) { std::rethrow_exception(failure); }
            catch (const std::invalid_argument&) { std::rethrow_exception(failure); }
        }
        auto result = std::make_unique<PamatShape>();
        result->value = built.shape; result->named_faces = std::move(built.faces);
        result->historical_slots = body->historical_slots;
        result->index_faces();
        for (size_t i = 0; i < input.sources.size(); ++i) {
            if (built.blends[i].IsEmpty()) continue;
            std::vector<size_t> source_slots;
            for (const auto& face : supports(body->value, input.sources[i](1)))
                source_slots.push_back(body->selectable_slots[body->faces.FindIndex(face)]);
            for (const auto& face : built.blends[i]) {
                const int index = result->faces.FindIndex(face);
                if (index) generated(context, result->selectable_slots[index], i >= static_cast<size_t>(edges.Extent()),
                                     source_slots.data(), source_slots.size());
            }
        }
        *output = result.release();
    }, error, error_size);
}
