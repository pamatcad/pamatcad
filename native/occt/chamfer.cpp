#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Tool.hxx>
#include <BRep_Builder.hxx>
#include <ElSLib.hxx>
#include <GProp_GProps.hxx>
#include <gp_Pln.hxx>
#include <gp_Lin.hxx>
#include <algorithm>
#include <cmath>
#include <optional>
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
struct ChamferShape {
    TopoDS_Shape shape;
    std::vector<TopTools_IndexedMapOfShape> named;
    std::vector<ChamferOrigin> origins;
};

template <typename Map>
void follow(ChamferShape& geometry, const TopoDS_Shape& shape, Map descendants) {
    TopTools_IndexedMapOfShape current;
    TopExp::MapShapes(shape, TopAbs_FACE, current);
    for (auto& group : geometry.named) remap_faces(group, current, descendants);
    for (auto& origin : geometry.origins) remap_faces(origin.faces, current, descendants);
    geometry.shape = shape;
}

void follow(ChamferShape& geometry, BRepBuilderAPI_MakeShape& operation) {
    follow(geometry, operation.Shape(), [&](const TopoDS_Shape& face, auto add) {
        for (const auto& child : operation.Modified(face)) add(child);
    });
}

void combine(ChamferShape& base, ChamferShape tool, bool remove) {
    BRepAlgoAPI_Cut cut;
    BRepAlgoAPI_Fuse fuse;
    BRepAlgoAPI_BooleanOperation& operation = remove
        ? static_cast<BRepAlgoAPI_BooleanOperation&>(cut) : static_cast<BRepAlgoAPI_BooleanOperation&>(fuse);
    TopTools_ListOfShape arguments, tools;
    arguments.Append(base.shape);
    tools.Append(tool.shape);
    operation.SetArguments(arguments);
    operation.SetTools(tools);
    operation.SetNonDestructive(true);
    operation.Build();
    if (!operation.IsDone() || operation.HasErrors())
        throw std::invalid_argument("Could not combine the selected chamfer geometry");
    follow(base, operation);
    follow(tool, operation);
    for (size_t i = 0; i < base.named.size(); ++i)
        for (const auto& face : tool.named[i]) base.named[i].Add(face);
    for (auto& origin : tool.origins) if (!origin.faces.IsEmpty()) base.origins.push_back(std::move(origin));
}

std::vector<size_t> supporting_slots(const PamatShape& body, const TopTools_ListOfShape& faces) {
    std::vector<size_t> slots;
    for (const auto& face : faces) {
        const int index = body.faces.FindIndex(face);
        if (index) slots.push_back(body.selectable_slots[index]);
    }
    return slots;
}

// Setbacks are measured on the reference support and then on the opposite support.
std::pair<double, double> right_angle_setbacks(int mode, double first, double second) {
    if (mode == 1) return {first, second};
    if (mode == 2) return {first, first * std::tan(second)};
    if (mode == 4) {
        const double difference = (second - first) * (second + first);
        return {std::sqrt(difference), difference / first};
    }
    const double setback = mode == 3 ? first * std::sqrt(2.) : first;
    return {setback, setback};
}

std::optional<ChamferShape> fillet_arc_cut(const PamatShape& body, const TopoDS_Edge& edge,
    const TopTools_ListOfShape& faces, std::pair<double, double> setbacks,
    const TopoDS_Shape& reference, bool past_apex_only = false) {
    BRepAdaptor_Curve curve(edge);
    if (curve.GetType() != GeomAbs_Circle || faces.Extent() != 2) return {};
    const auto circle = curve.Circle();
    const double radius = circle.Radius();

    BRepAdaptor_Surface first(TopoDS::Face(faces.First())), second(TopoDS::Face(faces.Last()));
    const auto& plane = first.GetType() == GeomAbs_Plane ? first : second;
    const auto& cylinder = (&plane == &first) ? second : first;
    if (plane.GetType() != GeomAbs_Plane || cylinder.GetType() != GeomAbs_Cylinder) return {};
    if (!reference.IsNull() && reference.IsSame(cylinder.Face())) std::swap(setbacks.first, setbacks.second);
    const auto [radial, axial] = setbacks;
    if (past_apex_only && radial - radius <= Precision::Confusion()) return {};
    const auto cap = plane.Plane();
    auto outward = cap.Position().XDirection().Crossed(cap.Position().YDirection());
    if (plane.Face().Orientation() == TopAbs_REVERSED) outward.Reverse();
    const auto wall = cylinder.Cylinder();
    const auto center = circle.Location();
    if (!outward.IsParallel(wall.Axis().Direction(), Precision::Angular()) ||
        !outward.IsParallel(circle.Axis().Direction(), Precision::Angular()) ||
        cap.Distance(center) > Precision::Confusion() ||
        gp_Lin(wall.Axis()).Distance(center) > Precision::Confusion() ||
        std::abs(wall.Radius() - radius) > Precision::Confusion()) return {};

    const double start = curve.FirstParameter(), end = curve.LastParameter();
    const auto middle = curve.Value((start + end) / 2);
    double u, v;
    ElSLib::Parameters(wall, middle, u, v);
    gp_Pnt point;
    gp_Vec du, dv;
    cylinder.D1(u, v, point, du, dv);
    auto normal = du.Crossed(dv);
    if (cylinder.Face().Orientation() == TopAbs_REVERSED) normal.Reverse();
    if (normal.Dot(gp_Vec(center, middle)) <= 0.) return {};
    const double depth = outward.Dot(wall.Axis().Direction()) > 0.
        ? v - cylinder.FirstVParameter() : cylinder.LastVParameter() - v;
    if (axial > depth + Precision::Confusion()) {
        if (past_apex_only) throw std::invalid_argument("Constant throat would reach the far end of the selected fillet");
        return {};
    }

    gp_Vec tangent;
    curve.D1(start, point, tangent);
    const bool forward = gp_Vec(center, point).Crossed(tangent).Dot(gp_Vec(outward)) > 0.;
    const gp_Ax2 frame(center.Translated(-axial * gp_Vec(outward)), outward,
                       gp_Dir(gp_Vec(center, forward ? point : curve.Value(end))));
    const double angle = end - start;
    // At the apex the retained radius reaches zero. Beyond it the entire
    // sector is removed, with the same slope as on the adjacent straight edge.
    const double retained_radius = std::max(0., radius - radial);
    const double cone_height = axial * std::min(1., radius / radial);
    BRepPrimAPI_MakeCylinder sector(frame, radius, axial, angle);
    BRepPrimAPI_MakeCone cone(frame, radius, retained_radius, cone_height, angle);
    const auto slots = supporting_slots(body, faces);
    using FaceGroups = std::vector<TopTools_IndexedMapOfShape>;
    ChamferShape tool{sector.Shape(), FaceGroups(body.named_faces.size()), {}};
    ChamferShape retained{cone.Shape(), FaceGroups(body.named_faces.size()), {}};
    ChamferOrigin bevel{{}, slots, false};
    bevel.faces.Add(cone.Face());
    retained.origins.push_back(std::move(bevel));
    if (angle < 2. * std::acos(-1.) - Precision::Angular()) {
        TopTools_IndexedDataMapOfShapeListOfShape vertex_faces;
        TopExp::MapShapesAndUniqueAncestors(body.value, TopAbs_VERTEX, TopAbs_FACE, vertex_faces);
        auto start_vertex = TopExp::FirstVertex(edge);
        auto end_vertex = TopExp::LastVertex(edge);
        const auto start_pos = curve.Value(forward ? start : end);
        if (BRep_Tool::Pnt(start_vertex).Distance(start_pos) > BRep_Tool::Pnt(end_vertex).Distance(start_pos))
            std::swap(start_vertex, end_vertex);
        ChamferOrigin start_stop{{}, supporting_slots(body, vertex_faces.FindFromKey(start_vertex)), true};
        start_stop.faces.Add(sector.Cylinder().StartFace());
        tool.origins.push_back(std::move(start_stop));
        ChamferOrigin end_stop{{}, supporting_slots(body, vertex_faces.FindFromKey(end_vertex)), true};
        end_stop.faces.Add(sector.Cylinder().EndFace());
        tool.origins.push_back(std::move(end_stop));
    }
    combine(tool, std::move(retained), true);
    return tool;
}

std::optional<ChamferShape> straight_at_fillet(const PamatShape& body, const TopoDS_Edge& edge,
    const TopTools_ListOfShape& faces, BRepFilletAPI_MakeChamfer& contour, const TopoDS_Edge& pick,
    const TopTools_IndexedMapOfShape& selected, std::pair<double, double> setbacks,
    const TopoDS_Shape& reference) {
    BRepAdaptor_Curve line(edge);
    if (line.GetType() != GeomAbs_Line || faces.Extent() != 2) return {};
    BRepAdaptor_Surface first(TopoDS::Face(faces.First())), second(TopoDS::Face(faces.Last()));
    if (first.GetType() != GeomAbs_Plane || second.GetType() != GeomAbs_Plane) return {};

    const int count = contour.NbEdges(1);
    int index = 1;
    for (; index <= count && !pick.IsSame(contour.Edge(1, index)); ++index) {}
    if (index > count || count < 2) return {};
    const int previous = (index + count - 2) % count + 1, next = index % count + 1;
    const bool closed = contour.Closed(1);
    const auto adjacent_arc = [&](int neighbor) {
        const auto& adjacent = contour.Edge(1, neighbor);
        return (!reference.IsNull() || !selected.Contains(adjacent)) &&
            BRepAdaptor_Curve(adjacent).GetType() == GeomAbs_Circle;
    };
    if (!((closed || index > 1) && adjacent_arc(previous)) &&
        !((closed || index < count) && adjacent_arc(next))) return {};

    const auto inward = [](const BRepAdaptor_Surface& surface) {
        const auto axes = surface.Plane().Position();
        auto normal = axes.XDirection().Crossed(axes.YDirection());
        if (surface.Face().Orientation() != TopAbs_REVERSED) normal.Reverse();
        return gp_Vec(normal);
    };
    const auto a = inward(first), b = inward(second);
    if (std::abs(a.Dot(b)) > Precision::Angular()) return {};
    if (!reference.IsNull() && reference.IsSame(second.Face())) std::swap(setbacks.first, setbacks.second);
    const auto [on_first, on_second] = setbacks;

    const auto start = line.Value(line.FirstParameter()), end = line.Value(line.LastParameter());
    const gp_Vec sweep(start, end);
    BRepBuilderAPI_MakePolygon section;
    section.Add(start);
    section.Add(start.Translated(on_second * a));
    section.Add(start.Translated(on_first * b));
    const auto diagonal = section.Edge();
    section.Close();
    const auto face = BRepBuilderAPI_MakeFace(section.Wire()).Face();
    BRepPrimAPI_MakePrism prism(face, sweep);

    // Apply this exact prism only when the original solid contains its section
    // throughout the edge. This also excludes concave or obstructed corners.
    TopTools_ListOfShape arguments, tools;
    arguments.Append(body.value);
    tools.Append(prism.Shape());
    BRepAlgoAPI_Common common;
    common.SetArguments(arguments);
    common.SetTools(tools);
    common.SetNonDestructive(true);
    common.Build();
    if (!common.IsDone() || common.HasErrors()) return {};
    GProp_GProps interior;
    BRepGProp::VolumeProperties(common.Shape(), interior);
    const double area = on_first * on_second / 2.;
    if (std::abs(interior.Mass() - area * sweep.Magnitude()) > area * Precision::Confusion()) return {};

    ChamferShape tool{prism.Shape(), std::vector<TopTools_IndexedMapOfShape>(body.named_faces.size()), {}};
    ChamferOrigin bevel{{}, supporting_slots(body, faces), false};
    for (const auto& facet : prism.Generated(diagonal)) bevel.faces.Add(facet);
    tool.origins.push_back(std::move(bevel));
    TopTools_IndexedDataMapOfShapeListOfShape vertex_faces;
    TopExp::MapShapesAndUniqueAncestors(body.value, TopAbs_VERTEX, TopAbs_FACE, vertex_faces);
    ChamferOrigin first_stop{{}, supporting_slots(body, vertex_faces.FindFromKey(TopExp::FirstVertex(edge))), true};
    first_stop.faces.Add(prism.FirstShape());
    tool.origins.push_back(std::move(first_stop));
    ChamferOrigin last_stop{{}, supporting_slots(body, vertex_faces.FindFromKey(TopExp::LastVertex(edge))), true};
    last_stop.faces.Add(prism.LastShape());
    tool.origins.push_back(std::move(last_stop));
    return tool;
}

ChamferShape built_chamfer(const PamatShape& body, BRepBuilderAPI_Copy& copy,
                          BRepFilletAPI_MakeChamfer& builder, ChamferShape geometry) {
    builder.Build();
    if (!builder.IsDone()) throw std::invalid_argument("Chamfer could not be built with these dimensions");
    follow(geometry, single_solid(builder.Shape(), "Chamfer"), [&](const TopoDS_Shape& face, auto add) {
        for (const auto& child : builder.Modified(face)) add(child);
    });
    TopTools_IndexedMapOfShape current;
    TopExp::MapShapes(geometry.shape, TopAbs_FACE, current);
    for (auto type : {TopAbs_EDGE, TopAbs_VERTEX}) {
        TopTools_IndexedDataMapOfShapeListOfShape ancestors;
        TopExp::MapShapesAndUniqueAncestors(body.value, type, TopAbs_FACE, ancestors);
        for (int i = 1; i <= ancestors.Extent(); ++i) {
            ChamferOrigin origin;
            origin.corner = type == TopAbs_VERTEX;
            for (const auto& child : builder.Generated(copy.ModifiedShape(ancestors.FindKey(i)))) {
                if (child.ShapeType() == TopAbs_FACE && current.Contains(child)) origin.faces.Add(child);
            }
            if (origin.faces.IsEmpty()) continue;
            origin.supports = supporting_slots(body, ancestors.FindFromIndex(i));
            geometry.origins.push_back(std::move(origin));
        }
    }
    return geometry;
}

double edge_length_in(const TopoDS_Edge& edge, const TopoDS_Shape& cell) {
    BRepAlgoAPI_Common common;
    TopTools_ListOfShape edges, volumes;
    edges.Append(edge);
    volumes.Append(cell);
    common.SetArguments(edges);
    common.SetTools(volumes);
    common.SetNonDestructive(true);
    common.Build();
    if (!common.IsDone() || common.HasErrors())
        throw std::invalid_argument("Could not classify a chamfer endpoint");
    GProp_GProps length;
    BRepGProp::LinearProperties(common.Shape(), length);
    return length.Mass();
}

// Like Fillet's sharp stops, split the material change only at the boundaries
// between selected and unselected edges, then retain the cells on the picks.
void restrict_chamfer(ChamferShape& delta, const PamatShape& body, BRepBuilderAPI_Copy& copy,
                      BRepFilletAPI_MakeChamfer& builder, const TopTools_IndexedMapOfShape& selected) {
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(delta.shape, TopAbs_SOLID, solids);
    if (solids.IsEmpty()) return;
    const int contour = 1;
    const int count = builder.NbEdges(contour);
    const bool closed = builder.Closed(contour);
    TopTools_ListOfShape planes;
    TopTools_IndexedDataMapOfShapeListOfShape vertices;
    TopExp::MapShapesAndUniqueAncestors(body.value, TopAbs_VERTEX, TopAbs_FACE, vertices);
    TopTools_IndexedMapOfShape stop_vertices;
    for (int i = 1; i <= count; ++i) {
        const auto& edge = builder.Edge(contour, i);
        if (!selected.Contains(edge)) continue;
        for (bool start : {true, false}) {
            if (!closed && (start ? i == 1 : i == count)) continue;
            const int neighbor = start ? (i + count - 2) % count + 1 : i % count + 1;
            if (selected.Contains(builder.Edge(contour, neighbor))) continue;
            const auto vertex = start ? TopExp::FirstVertex(edge, true) : TopExp::LastVertex(edge, true);
            if (stop_vertices.Contains(vertex)) continue;
            stop_vertices.Add(vertex);
            BRepAdaptor_Curve curve(edge);
            gp_Pnt point;
            gp_Vec tangent;
            const bool reversed = edge.Orientation() == TopAbs_REVERSED;
            curve.D1(start != reversed ? curve.FirstParameter() : curve.LastParameter(), point, tangent);
            const auto plane = BRepBuilderAPI_MakeFace(gp_Pln(point, gp_Dir(tangent))).Face();
            planes.Append(plane);
            for (int v = 1; v <= vertices.Extent(); ++v) {
                if (!copy.ModifiedShape(vertices.FindKey(v)).IsSame(vertex)) continue;
                ChamferOrigin stop{{}, supporting_slots(body, vertices.FindFromIndex(v)), true};
                stop.faces.Add(plane);
                delta.origins.push_back(std::move(stop));
                break;
            }
        }
    }
    if (planes.IsEmpty()) return;
    TopTools_ListOfShape arguments;
    arguments.Append(delta.shape);
    BRepAlgoAPI_Splitter split;
    split.SetArguments(arguments);
    split.SetTools(planes);
    split.SetNonDestructive(true);
    split.Build();
    if (!split.IsDone() || split.HasErrors())
        throw std::invalid_argument("Could not split the chamfer at the selected endpoints");
    follow(delta, split);
    solids.Clear();
    TopExp::MapShapes(delta.shape, TopAbs_SOLID, solids);
    BRep_Builder compound_builder;
    TopoDS_Compound kept;
    compound_builder.MakeCompound(kept);
    bool has_kept = false;
    for (const auto& cell : solids) {
        bool wanted = false;
        bool unwanted = false;
        for (int i = 1; i <= count; ++i) {
            const auto& edge = builder.Edge(contour, i);
            if (edge_length_in(edge, cell) <= Precision::Confusion()) continue;
            if (selected.Contains(edge)) wanted = true;
            else unwanted = true;
        }
        if (wanted && unwanted)
            throw std::invalid_argument("Chamfer endpoint would alter an unselected edge");
        if (wanted) {
            compound_builder.Add(kept, cell);
            has_kept = true;
        }
    }
    if (!has_kept) throw std::invalid_argument("Could not isolate the chamfer on the selected edges");
    follow(delta, kept, [](const TopoDS_Shape&, auto) {});
}
}

extern "C" int pamat_chamfer(const PamatShape* body, const size_t* ids, const size_t* sides, size_t count,
    int mode, double first, double second, int selected_only, PamatShape** output,
    void (*generated)(void*, size_t, int, const size_t*, size_t), void* context,
    char* error, size_t error_size) {
    *output = nullptr;
    return checked([&] {
        BRepBuilderAPI_Copy copy(body->value, true, false);
        ChamferShape base{body->value, body->named_faces, {}};
        follow(base, copy);
        const bool asymmetric = mode == 1 || mode == 2 || mode == 4;
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(body->value, TopAbs_EDGE, edges);
        std::vector<TopoDS_Edge> picks;
        for (size_t i = 0; i < count; ++i) {
            if (ids[i] >= static_cast<size_t>(edges.Extent()))
                throw std::invalid_argument("Chamfer edge is unavailable");
            picks.push_back(TopoDS::Edge(copy.ModifiedShape(edges(static_cast<int>(ids[i] + 1)))));
        }
        const auto mode_for = [&](BRepFilletAPI_MakeChamfer& builder) {
            if (mode == 3) builder.SetMode(ChFiDS_ConstThroatChamfer);
            if (mode == 4) builder.SetMode(ChFiDS_ConstThroatWithPenetrationChamfer);
        };
        const auto add = [&](BRepFilletAPI_MakeChamfer& builder, size_t i) {
            const auto& edge = picks[i];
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
        };
        BRepFilletAPI_MakeChamfer builder(base.shape);
        mode_for(builder);
        const auto setbacks = right_angle_setbacks(mode, first, second);
        const bool exact_section = selected_only &&
            (mode == 3 || (asymmetric && std::isfinite(setbacks.first) && std::isfinite(setbacks.second) &&
                setbacks.first > Precision::Confusion() && setbacks.second > Precision::Confusion() &&
                (mode != 2 || second < std::acos(-1.) / 2. - Precision::Angular())));
        std::vector<ChamferShape> apex_cuts;
        TopTools_IndexedDataMapOfShapeListOfShape edge_faces;
        if (exact_section)
            TopExp::MapShapesAndUniqueAncestors(body->value, TopAbs_EDGE, TopAbs_FACE, edge_faces);
        std::vector<std::vector<size_t>> contours;
        for (size_t i = 0; i < count; ++i) {
            if (exact_section && mode == 3) {
                const auto edge = TopoDS::Edge(edges(static_cast<int>(ids[i] + 1)));
                if (auto cutter = fillet_arc_cut(*body, edge, edge_faces.FindFromKey(edge), setbacks, {}, true)) {
                    apex_cuts.push_back(std::move(*cutter));
                    continue;
                }
            }
            int contour = builder.Contour(picks[i]);
            if (contour && asymmetric && !selected_only)
                throw std::invalid_argument("Select one seed edge and reference face per tangent contour");
            if (!contour) {
                add(builder, i);
                contour = builder.Contour(picks[i]);
            }
            contours.resize(builder.NbContours());
            contours[contour - 1].push_back(i);
        }

        ChamferShape geometry;
        std::vector<size_t> complete;
        std::vector<std::vector<size_t>> limited;
        if (selected_only) for (size_t i = 0; i < contours.size(); ++i) {
            const auto& group = contours[i];
            const bool shared_side = !asymmetric || std::all_of(group.begin(), group.end(),
                [&](size_t pick) { return sides[pick] == sides[group.front()]; });
            if (shared_side && static_cast<int>(group.size()) == builder.NbEdges(static_cast<int>(i + 1)))
                complete.push_back(group.front());
            else if (shared_side)
                limited.push_back(group);
            else for (const auto pick : group) limited.push_back({pick});
        }
        if (limited.empty() && apex_cuts.empty()) {
            geometry = built_chamfer(*body, copy, builder, base);
        } else {
            geometry = base;
            if (!complete.empty()) {
                BRepFilletAPI_MakeChamfer full(base.shape);
                mode_for(full);
                for (const auto seed : complete) add(full, seed);
                geometry = built_chamfer(*body, copy, full, base);
            }
            for (const auto& group : limited) {
                BRepFilletAPI_MakeChamfer strip(base.shape);
                mode_for(strip);
                add(strip, group.front());
                TopTools_IndexedMapOfShape selected;
                for (const auto pick : group) selected.Add(picks[pick]);
                if (mode == 3) {
                    TopTools_IndexedMapOfShape remaining;
                    for (const auto pick : group) {
                        const auto edge = TopoDS::Edge(edges(static_cast<int>(ids[pick] + 1)));
                        if (auto cutter = straight_at_fillet(*body, edge, edge_faces.FindFromKey(edge),
                                strip, picks[pick], selected, setbacks, {})) {
                            combine(geometry, std::move(*cutter), true);
                        } else {
                            remaining.Add(picks[pick]);
                        }
                    }
                    selected = std::move(remaining);
                    if (selected.IsEmpty()) continue;
                } else if (exact_section) {
                    std::vector<ChamferShape> cutters;
                    for (const auto pick : group) {
                        const auto edge = TopoDS::Edge(edges(static_cast<int>(ids[pick] + 1)));
                        const auto& supports = edge_faces.FindFromKey(edge);
                        const auto& reference = body->named_faces.at(sides[pick]).FindKey(1);
                        auto cutter = straight_at_fillet(*body, edge, supports, strip, picks[pick], selected, setbacks, reference);
                        if (!cutter) cutter = fillet_arc_cut(*body, edge, supports, setbacks, reference);
                        if (!cutter) break;
                        cutters.push_back(std::move(*cutter));
                    }
                    if (cutters.size() == group.size()) {
                        for (auto& cutter : cutters) combine(geometry, std::move(cutter), true);
                        continue;
                    }
                }
                const auto contoured = built_chamfer(*body, copy, strip, base);
                auto removed = base;
                combine(removed, contoured, true);
                auto added = contoured;
                combine(added, base, true);
                const auto apply_delta = [&](ChamferShape delta, bool cut) {
                    if (!TopExp_Explorer(delta.shape, TopAbs_SOLID).More()) return false;
                    restrict_chamfer(delta, *body, copy, strip, selected);
                    combine(geometry, std::move(delta), cut);
                    return true;
                };
                const bool cut = apply_delta(std::move(removed), true);
                const bool fill = apply_delta(std::move(added), false);
                if (!cut && !fill) throw std::invalid_argument("Chamfer produced no material change");
            }
        }
        for (auto& cutter : apex_cuts) combine(geometry, std::move(cutter), true);

        auto result = std::make_unique<PamatShape>();
        result->historical_slots = body->historical_slots;
        const auto remap = [&](const TopoDS_Shape& shape, auto descendants) {
            follow(geometry, shape, descendants);
        };
        const auto simplify = [&] {
            ShapeUpgrade_UnifySameDomain unify(geometry.shape, true, true, false);
            unify.SetSafeInputMode(true);
            unify.AllowInternalEdges(false);
            unify.SetLinearTolerance(Precision::Confusion());
            unify.SetAngularTolerance(Precision::Angular());
            unify.Build();
            remap(single_solid(unify.Shape(), "Chamfer"), [&](const TopoDS_Shape& face, auto add) {
                for (const auto& child : unify.History()->Modified(face)) add(child);
            });
        };
        // Repair only if the unified output requires it.
        simplify();
        try {
            validated_volume(geometry.shape);
        } catch (const std::runtime_error&) {
            ShapeFix_Shape fix(geometry.shape);
            fix.SetPrecision(Precision::Confusion());
            fix.SetMaxTolerance(Precision::Confusion());
            fix.Perform();
            remap(fix.Shape(), [&](const TopoDS_Shape& face, auto add) {
                const auto repaired = fix.Context()->Apply(face);
                for (TopExp_Explorer it(repaired, TopAbs_FACE); it.More(); it.Next()) add(it.Current());
            });
            simplify();
            validated_volume(geometry.shape);
        }
        result->value = geometry.shape;
        result->named_faces = std::move(geometry.named);
        result->index_faces();
        for (const auto& origin : geometry.origins) {
            for (const auto& face : origin.faces) {
                const int index = result->faces.FindIndex(face);
                generated(context, result->selectable_slots[index], origin.corner,
                    origin.supports.data(), origin.supports.size());
            }
        }
        *output = result.release();
    }, error, error_size);
}
