#include "bridge_internal.hxx"
#include "pattern_glue.hxx"
#include <BOPAlgo_CellsBuilder.hxx>
#include <BOPTools_AlgoTools3D.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <ElSLib.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <IntTools_Context.hxx>
#include <TopoDS.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <BRepTools_History.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <BRepBndLib.hxx>
#include <Bnd_Box.hxx>
#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <limits>
#include <memory>
#include <set>
#include <stdexcept>

namespace {
struct CellGroup {
    std::vector<size_t> targets, tools;
    std::set<int> result_cells;
};

struct InputCells {
    const PamatShape* shape;
    std::set<int> cells;
};
}

struct PamatPartition {
    BOPAlgo_CellsBuilder builder;
    std::vector<InputCells> inputs; // Targets followed by tools.
    size_t target_count;
    int mode;
    std::vector<CellGroup> groups;

    PamatPartition(const PamatShape* const* targets, size_t nt, const PamatShape* const* tools,
                   size_t np, int requested) : target_count(nt), mode(requested == PAMAT_PATTERN_JOIN ? PAMAT_JOIN : requested) {
        NCollection_List<TopoDS_Shape> arguments;
        size_t face_count = 0;
        for (size_t i = 0; i < nt + np; ++i) {
            const auto* shape = i < nt ? targets[i] : tools[i - nt];
            face_count += shape->faces.Extent();
            inputs.push_back({shape, {}});
            arguments.Append(shape->value);
        }
        builder.SetArguments(arguments);
        builder.SetRunParallel((nt + np >= 6 || face_count >= 32) && pamat::parallel_enabled());
        builder.SetNonDestructive(true);
        builder.SetToFillHistory(true);
        if (requested == PAMAT_PATTERN_JOIN && nt == 1 && np > 1 &&
            pattern_contact_only(*targets[0], tools, np))
            builder.SetGlue(BOPAlgo_GlueShift);
        builder.Perform();
        if (builder.HasErrors()) throw std::runtime_error("Could not partition the Boolean inputs");

        TopTools_IndexedMapOfShape cells;
        TopExp::MapShapes(builder.GetAllParts(), TopAbs_SOLID, cells);
        for (auto& input : inputs) {
            // Images holds the solid cells of a split input. An unsplit input is its own cell.
            const auto add = [&](const TopoDS_Shape& cell) {
                const int index = cells.FindIndex(cell);
                if (!index) throw std::runtime_error("Boolean input has no matching solid cell");
                input.cells.insert(index);
            };
            if (const auto* images = builder.Images().Seek(input.shape->value)) {
                for (const auto& cell : *images) add(cell);
            } else {
                add(input.shape->value);
            }
            if (input.cells.empty()) throw std::runtime_error("Boolean input contains no solid cells");
        }
        if (mode == PAMAT_AUTO) {
            mode = PAMAT_CUT;
            group_cuts();
            if (groups.empty()) {
                mode = PAMAT_JOIN;
                group_joins(cells);
                if (std::none_of(groups.begin(), groups.end(), [](const auto& g) { return !g.targets.empty(); })) {
                    mode = PAMAT_NEW_BODY;
                    groups.clear();
                }
            }
        } else if (mode == PAMAT_JOIN) group_joins(cells);
        else group_cuts();
    }

    void group_cuts() {
        for (size_t t = 0; t < target_count; ++t) {
            CellGroup group{{t}, {}, mode == PAMAT_INTERSECT ? std::set<int>{} : inputs[t].cells};
            for (size_t i = target_count; i < inputs.size(); ++i) {
                bool intersects = false;
                for (int cell : inputs[i].cells) {
                    if (inputs[t].cells.count(cell)) {
                        if (mode == PAMAT_INTERSECT) group.result_cells.insert(cell);
                        else group.result_cells.erase(cell);
                        intersects = true;
                    }
                }
                if (intersects) group.tools.push_back(i - target_count);
            }
            if (!group.tools.empty()) groups.push_back(std::move(group));
        }
    }

    void group_joins(const TopTools_IndexedMapOfShape& cells) {
        // A tool participates through shared material or a shared face. Pre-existing
        // contact between two targets alone must not merge unrelated scene bodies.
        TopTools_IndexedMapOfShape faces;
        std::map<int, std::vector<size_t>> owners;
        for (size_t i = 0; i < inputs.size(); ++i) {
            for (int cell : inputs[i].cells) {
                for (TopExp_Explorer face(cells.FindKey(cell), TopAbs_FACE); face.More(); face.Next()) {
                    auto& list = owners[faces.Add(face.Current())];
                    if (list.empty() || list.back() != i) list.push_back(i);
                }
            }
        }
        std::vector<size_t> parent(inputs.size());
        for (size_t i = 0; i < inputs.size(); ++i) parent[i] = i;
        auto root = [&](size_t i) {
            while (parent[i] != i) {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            return i;
        };
        for (const auto& entry : owners) {
            const auto& list = entry.second;
            if (list.back() < target_count) continue;
            const size_t group = root(list.front());
            for (auto i : list) parent[root(i)] = group;
        }
        std::map<size_t, CellGroup> connected;
        for (size_t i = 0; i < inputs.size(); ++i) {
            auto& group = connected[root(i)];
            if (i < target_count) group.targets.push_back(i);
            else group.tools.push_back(i - target_count);
            group.result_cells.insert(inputs[i].cells.begin(), inputs[i].cells.end());
        }
        for (auto& entry : connected) {
            if (!entry.second.tools.empty()) groups.push_back(std::move(entry.second));
        }
    }
};

extern "C" int pamat_partition(const PamatShape* const* targets, size_t nt, const PamatShape* const* tools,
                               size_t np, int mode, PamatPartition** output, size_t* count, int* resolved_mode,
                               char* error, size_t error_size) {
    *output = nullptr;
    return checked([&] {
        auto partition = std::make_unique<PamatPartition>(targets, nt, tools, np, mode);
        *count = partition->groups.size();
        *resolved_mode = partition->mode;
        *output = partition.release();
    }, error, error_size);
}

extern "C" PamatCellGroup pamat_partition_group(const PamatPartition* partition, size_t index) {
    const auto& g = partition->groups[index];
    return {g.targets.data(), g.targets.size(), g.tools.data(), g.tools.size()};
}

// A joined seed can conceal a disconnected earlier feature or one which adds
// no material. Only use it when the original ordered joins are known to work.
extern "C" int pamat_pattern_join_order(const PamatPartition* p, const PamatShape* first,
                                       const PamatShape* seed) {
    try {
        std::map<int, size_t> owners;
        for (const auto& input : p->inputs)
            for (int cell : input.cells) ++owners[cell];
        // One independent copy preserves the material added by every seed step.
        const auto independent = [&](const InputCells& input) {
            return std::all_of(input.cells.begin(), input.cells.end(), [&](int c) { return owners.at(c) == 1; });
        };
        if (std::none_of(p->inputs.begin() + 1, p->inputs.end(), independent)) return 0;

        // An interior point on two opposing coplanar faces proves face contact.
        // Test the first feature at every placement, before any later tool can bridge a gap.
        struct Patch { gp_Pnt point; gp_Dir normal; };
        std::vector<Patch> patches;
        occ::handle<IntTools_Context> context = new IntTools_Context;
        for (const auto& shape : first->faces) {
            const auto& face = TopoDS::Face(shape);
            BRepAdaptor_Surface surface(face);
            if (surface.GetType() != GeomAbs_Plane) continue;
            gp_Pnt point;
            gp_Pnt2d uv;
            if (BOPTools_AlgoTools3D::PointInFace(face, point, uv, context) != 0) continue;
            auto normal = surface.Plane().Axis().Direction();
            if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
            patches.push_back({point, normal});
        }
        std::vector<std::pair<TopoDS_Face, gp_Pln>> planes;
        for (const auto& shape : p->inputs.front().shape->faces) {
            const auto& face = TopoDS::Face(shape);
            BRepAdaptor_Surface surface(face);
            if (surface.GetType() == GeomAbs_Plane) planes.emplace_back(face, surface.Plane());
        }
        for (size_t i = 1; i < p->inputs.size(); ++i) {
            const gp_Trsf move = (p->inputs[i].shape->value.Location() * seed->value.Location().Inverted()).Transformation();
            bool attached = false;
            for (const auto& patch : patches) {
                const auto point = patch.point.Transformed(move);
                const auto normal = patch.normal.Transformed(move);
                for (const auto& [face, plane] : planes) {
                    auto outward = plane.Axis().Direction();
                    if (face.Orientation() == TopAbs_REVERSED) outward.Reverse();
                    if (normal.IsOpposite(outward, Precision::Angular()) &&
                        plane.Distance(point) <= Precision::Confusion() &&
                        BRepClass_FaceClassifier(face, point, Precision::Confusion()).State() == TopAbs_IN) {
                        attached = true;
                        break;
                    }
                }
                if (attached) break;
            }
            if (!attached) return 0;
        }
        return 1;
    } catch (const Standard_Failure&) {
        return 0;
    }
}

template<class Builder>
static void append_faces(PamatShape& result, const PamatShape& input,
                         Builder& builder, const occ::handle<BRepTools_History>& unified,
                         const TopTools_IndexedMapOfShape& faces) {
    const size_t start = result.named_faces.size();
    for (const auto& [slot, origin] : input.generated_parts)
        result.generated_parts.emplace(start + slot, std::make_pair(start + origin.first, origin.second));
    for (size_t id = 0; id < input.named_faces.size(); ++id) {
        const auto& slot = input.named_faces[id];
        if (input.historical_slots.count(id)) result.historical_slots.insert(result.named_faces.size());
        auto& output = result.named_faces.emplace_back();
        auto keep = [&](const TopoDS_Shape& face) {
            const int index = faces.FindIndex(face);
            if (index) output.Add(faces.FindKey(index));
        };
        auto follow = [&](const TopoDS_Shape& face) {
            if (!unified.IsNull()) {
                for (const auto& descendant : unified->Modified(face)) keep(descendant);
            }
            keep(face);
        };
        for (const auto& face : slot) {
            follow(face);
            for (const auto& descendant : builder.Modified(face)) follow(descendant);
        }
    }
}

static void emit_fragments(std::vector<std::unique_ptr<PamatShape>>& results,
                           const std::vector<double>& volumes,
                           void (*sink)(void*, PamatShape*), void* context) {
    // Ignore integration roundoff when equal-volume fragments need a geometric tie-break.
    const double quantum = std::max(1e-9, *std::max_element(volumes.begin(), volumes.end()) * 1e-12);
    std::vector<std::pair<std::array<double, 10>, size_t>> order;
    for (size_t i = 0; i < results.size(); ++i) {
        auto& result = *results[i];
        for (size_t slot = 0; slot < result.named_faces.size(); ++slot)
            result.historical_slots.insert(slot);
        result.index_faces();
        GProp_GProps props;
        BRepGProp::VolumeProperties(result.value, props);
        const auto center = props.CentreOfMass();
        Bnd_Box bounds;
        BRepBndLib::AddOptimal(result.value, bounds, false, false);
        std::array<double, 10> key{-std::round(volumes[i] / quantum), center.X(), center.Y(), center.Z()};
        bounds.Get(key[4], key[5], key[6], key[7], key[8], key[9]);
        order.emplace_back(key, i);
    }
    std::sort(order.begin(), order.end());
    for (const auto& entry : order) sink(context, results[entry.second].release());
}

extern "C" int pamat_partition_result(PamatPartition* p, size_t index, size_t survivor,
                                      void (*sink)(void*, PamatShape*), void* context,
                                      int* changed, char* error, size_t error_size) {
    return checked([&] {
        const auto& g = p->groups.at(index);
        // A disconnected pattern group consists entirely of copies and has no target.
        *changed = g.targets.empty() || g.result_cells != p->inputs.at(survivor).cells;
        if (g.result_cells.empty() || (!*changed && g.targets.size() == 1)) return;
 
        NCollection_List<TopoDS_Shape> avoid;
        if (p->mode == PAMAT_CUT) {
            for (auto i : g.tools) avoid.Append(p->inputs[p->target_count + i].shape->value);
        }
        auto& builder = p->builder;
        builder.RemoveAllFromResult();
        auto add = [&](size_t i) {
            NCollection_List<TopoDS_Shape> take;
            take.Append(p->inputs[i].shape->value);
            builder.AddToResult(take, avoid, 1);
        };
        if (p->mode == PAMAT_JOIN && g.targets.size() + g.tools.size() == p->inputs.size()) {
            builder.AddAllToResult(1, false);
        } else if (p->mode == PAMAT_INTERSECT) {
            for (auto target : g.targets) for (auto tool : g.tools) {
                NCollection_List<TopoDS_Shape> take;
                take.Append(p->inputs[target].shape->value);
                take.Append(p->inputs[p->target_count + tool].shape->value);
                builder.AddToResult(take, avoid, 1);
            }
        } else {
            for (auto i : g.targets) add(i);
            if (p->mode == PAMAT_JOIN)
                for (auto i : g.tools) add(p->target_count + i);
        }
        builder.RemoveInternalBoundaries();
        if (builder.HasErrors()) throw std::runtime_error("Boolean result assembly failed");
        TopExp_Explorer solids(builder.Shape(), TopAbs_SOLID);
        if (!solids.More()) throw std::runtime_error("Expected a surviving Boolean solid");
        std::vector<std::unique_ptr<PamatShape>> results;
        std::vector<double> volumes;
        for (; solids.More(); solids.Next()) {
            auto result = std::make_unique<PamatShape>();
            result->value = solids.Current();
            ShapeUpgrade_UnifySameDomain simplify(result->value, true, true, true);
            simplify.SetLinearTolerance(builder.FuzzyValue());
            simplify.SetAngularTolerance(Precision::Angular());
            simplify.SetSafeInputMode(true);
            simplify.AllowInternalEdges(false);
            simplify.Build();
            result->value = simplify.Shape();
            // Independently solved sketches can leave tiny turns at a join.
            // Relax angles only for planes and lines, preserving curved boundaries.
            constexpr double straight_angle_tolerance = 1e-7; // radians
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(result->value, TopAbs_EDGE, edges);
            double result_volume;
            for (bool merge_planes : {true, false}) {
                ShapeUpgrade_UnifySameDomain straighten(result->value, true, merge_planes, false);
                straighten.SetLinearTolerance(Precision::Confusion());
                straighten.SetAngularTolerance(straight_angle_tolerance);
                straighten.SetSafeInputMode(true);
                straighten.AllowInternalEdges(false);
                TopTools_IndexedMapOfShape planes;
                if (merge_planes) {
                    for (TopExp_Explorer it(result->value, TopAbs_FACE); it.More(); it.Next()) {
                        const auto& face = TopoDS::Face(it.Current());
                        if (BRepAdaptor_Surface(face, false).GetType() == GeomAbs_Plane)
                            planes.Add(face);
                        else for (TopExp_Explorer edge(face, TopAbs_EDGE); edge.More(); edge.Next())
                            straighten.KeepShape(edge.Current());
                    }
                }
                for (const auto& shape : edges) {
                    const auto edge = TopoDS::Edge(shape);
                    if (!BRep_Tool::Degenerated(edge) &&
                        BRepAdaptor_Curve(edge).GetType() == GeomAbs_Line) continue;
                    for (TopExp_Explorer vertex(edge, TopAbs_VERTEX); vertex.More(); vertex.Next())
                        straighten.KeepShape(vertex.Current());
                }
                try {
                    straighten.Build();
                    // OCCT bounds line deflection, but its plane test can accept
                    // intersecting planes. Bound each original patch against the
                    // final plane, including chains of several small turns.
                    for (const auto& source : planes) {
                        for (const auto& target : straighten.History()->Modified(source)) {
                            const auto plane = BRepAdaptor_Surface(TopoDS::Face(target), false).Plane();
                            const BRepAdaptor_Surface patch(TopoDS::Face(source));
                            // Signed distance is affine over the planar UV box.
                            for (double u : {patch.FirstUParameter(), patch.LastUParameter()})
                                for (double v : {patch.FirstVParameter(), patch.LastVParameter()})
                                    if (plane.Distance(patch.Value(u, v)) > Precision::Confusion())
                                        throw std::runtime_error("Planar merge exceeds linear tolerance");
                        }
                    }
                    result_volume = validated_volume(straighten.Shape());
                    simplify.History()->Merge(straighten.History());
                    result->value = straighten.Shape();
                    break;
                } catch (const Standard_Failure&) {
                    if (!merge_planes) throw;
                    continue;
                } catch (const std::runtime_error&) {
                    // Retry edge-only cleanup before falling back to the strict pass.
                    if (merge_planes) continue;
                }
                result_volume = validated_volume(result->value);
            }
            volumes.push_back(result_volume);
            TopTools_IndexedMapOfShape faces;
            TopExp::MapShapes(result->value, TopAbs_FACE, faces);
            auto append = [&](size_t i) {
                append_faces(*result, *p->inputs[i].shape, builder, simplify.History(), faces);
            };
            if (!g.targets.empty()) append(survivor);
            for (auto i : g.targets) if (i != survivor) append(i);
            for (auto i : g.tools) append(p->target_count + i);
            results.push_back(std::move(result));
        }
        if (results.size() == 1) {
            results.front()->index_faces();
            sink(context, results.front().release());
            return;
        }
        if (p->mode == PAMAT_JOIN) throw std::runtime_error("Join did not form one solid");
        emit_fragments(results, volumes, sink, context);
    }, error, error_size);
}

extern "C" void pamat_partition_free(PamatPartition* partition) { delete partition; }

namespace {
TopoDS_Face split_plane(const gp_Pln& plane, const Bnd_Box& bounds) {
    double x0, y0, z0, x1, y1, z1;
    bounds.Get(x0, y0, z0, x1, y1, z1);
    const double inf = std::numeric_limits<double>::infinity();
    double umin = inf, umax = -inf, vmin = inf, vmax = -inf;
    for (double x : {x0, x1}) for (double y : {y0, y1}) for (double z : {z0, z1}) {
        double u, v;
        ElSLib::Parameters(plane, gp_Pnt(x, y, z), u, v);
        umin = std::min(umin, u);
        umax = std::max(umax, u);
        vmin = std::min(vmin, v);
        vmax = std::max(vmax, v);
    }
    // Finite tools can intersect each other, and the margin keeps their edges
    // outside the target even when it touches one of its bounding planes.
    const double margin = std::max(std::sqrt(bounds.SquareExtent()) * 0.01, 10. * Precision::Confusion());
    return BRepBuilderAPI_MakeFace(plane, umin - margin, umax + margin, vmin - margin, vmax + margin).Face();
}

double split_volume(const TopoDS_Shape& solid) {
    GProp_GProps properties;
    const double error = BRepGProp::VolumePropertiesGK(solid, properties, 1e-9, true, true);
    const double volume = properties.Mass();
    if (error < 0. || !std::isfinite(volume) || volume <= 0.)
        throw std::runtime_error("Could not measure the Split Body solid");
    return volume;
}

TopoDS_Face extend_split_face(const TopoDS_Face& face, double reach, bool transverse) {
    // OCCT may raise the degree of a B-spline in place when extending it.
    // Extend an independent copy so the selected cutter remains intact.
    const auto copy = TopoDS::Face(BRepBuilderAPI_Copy(face, true, false).Shape());
    const BRepAdaptor_Surface surface(copy);
    auto basis = BRep_Tool::Surface(copy);
    double umin, umax, vmin, vmax;
    BRepTools::UVBounds(copy, umin, umax, vmin, vmax);
    const double tolerance = BRep_Tool::Tolerance(copy);
    if (!transverse && surface.GetType() == GeomAbs_SurfaceOfExtrusion) {
        // The extrusion parameter is a distance. Extend in that direction
        // exactly, retaining the original curved profile.
        double u0, u1, v0, v1;
        basis->Bounds(u0, u1, v0, v1);
        if (!Precision::IsInfinite(u0) && !Precision::IsInfinite(u1)) {
            umin = u0;
            umax = u1;
        }
        return BRepBuilderAPI_MakeFace(basis, umin, umax, vmin - reach, vmax + reach, tolerance).Face();
    }

    TopoDS_Face extended;
    if (!transverse) {
        BRepLib::ExtendFace(copy, reach, true, true, true, true, extended);
        if (!extended.IsSame(copy)) return extended;
    }
    if (Precision::IsInfinite(umin) || Precision::IsInfinite(umax) ||
        Precision::IsInfinite(vmin) || Precision::IsInfinite(vmax)) return face;

    // Some ruled or swept surfaces have no bounded base. Give OCCT a finite
    // rectangular patch to extend while keeping the original surface inside it.
    occ::handle<Geom_Surface> patch = new Geom_RectangularTrimmedSurface(basis, umin, umax, vmin, vmax);
    const auto bounded = BRepBuilderAPI_MakeFace(patch, tolerance).Face();
    BRepLib::ExtendFace(bounded, reach, true, true, !transverse, !transverse, extended);
    return extended;
}

TopTools_IndexedMapOfShape separating_faces(BRepAlgoAPI_Splitter& splitter, const TopoDS_Face& tool,
    const TopTools_IndexedDataMapOfShapeListOfShape& owners) {
    TopTools_IndexedMapOfShape separators;
    const auto collect = [&](const TopoDS_Shape& face) {
        if (const auto* solids = owners.Seek(face); solids && solids->Extent() > 1) separators.Add(face);
    };
    collect(tool);
    for (const auto& face : splitter.Modified(tool)) collect(face);
    return separators;
}
}

extern "C" int pamat_split_body(const PamatShape* target, const PamatSplitTool* tools, size_t count,
    void (*sink)(void*, PamatShape*), void* context, char* error, size_t error_size) {
    return checked([&] {
        std::vector<TopoDS_Face> faces;
        std::vector<size_t> curved;
        Bnd_Box target_bounds;
        BRepBndLib::AddOptimal(target->value, target_bounds, false, false);
        for (size_t i = 0; i < count; ++i) {
            const auto& tool = tools[i];
            if (!tool.body) {
                const auto& p = tool.origin;
                const auto& n = tool.normal;
                faces.push_back(split_plane(gp_Pln(gp_Pnt(p[0], p[1], p[2]), gp_Dir(n[0], n[1], n[2])), target_bounds));
                continue;
            }
            const auto& slot = tool.body->named_faces.at(tool.slot);
            if (slot.Extent() != 1) throw std::invalid_argument("Cutting face is ambiguous");
            const auto& face = TopoDS::Face(slot.FindKey(1));
            const BRepAdaptor_Surface surface(face);
            if (surface.GetType() == GeomAbs_Plane) {
                faces.push_back(split_plane(surface.Plane(), target_bounds));
            } else {
                faces.push_back(face);
                curved.push_back(i);
            }
        }

        const auto build = [&](const std::vector<TopoDS_Face>& sheets) {
            auto splitter = std::make_unique<BRepAlgoAPI_Splitter>();
            NCollection_List<TopoDS_Shape> objects, cutters;
            objects.Append(target->value);
            for (const auto& face : sheets) cutters.Append(face);
            splitter->SetArguments(objects);
            splitter->SetTools(cutters);
            splitter->SetRunParallel((sheets.size() >= 4 || target->faces.Extent() >= 32) && pamat::parallel_enabled());
            splitter->SetNonDestructive(true);
            splitter->SetToFillHistory(true);
            splitter->Build();
            return splitter;
        };
        std::unique_ptr<BRepAlgoAPI_Splitter> splitter;
        TopTools_IndexedDataMapOfShapeListOfShape owners;
        const auto rebuild = [&] {
            splitter = build(faces);
            owners.Clear();
            if (splitter->IsDone() && !splitter->HasErrors())
                TopExp::MapShapesAndUniqueAncestors(splitter->Shape(), TopAbs_FACE, TopAbs_SOLID, owners);
        };
        rebuild();
        const auto crosses_target = [&](const TopoDS_Face& face) {
            if (separating_faces(*splitter, face, owners).IsEmpty()) return false;
            if (count == 1) return true;
            // A second cutter can cap a short face inside the body. Assess
            // that face against the original target before skipping extension.
            const auto one = build({face});
            if (!one->IsDone() || one->HasErrors()) return false;
            TopTools_IndexedMapOfShape solids;
            TopExp::MapShapes(one->Shape(), TopAbs_SOLID, solids);
            return solids.Extent() > 1;
        };
        for (bool transverse : {false, true}) {
            bool extended = false;
            for (size_t i : curved) {
                if (transverse && BRepAdaptor_Surface(faces[i]).GetType() != GeomAbs_SurfaceOfExtrusion) continue;
                if (crosses_target(faces[i])) continue;
                Bnd_Box bounds = target_bounds;
                BRepBndLib::AddOptimal(faces[i], bounds, false, false);
                const double reach = std::sqrt(bounds.SquareExtent());
                try {
                    auto face = extend_split_face(faces[i], reach, transverse);
                    if (!face.IsNull() && !face.IsSame(faces[i])) {
                        faces[i] = std::move(face);
                        extended = true;
                    }
                } catch (const Standard_Failure&) {
                    throw std::invalid_argument("Could not extend a curved cutting face through the target");
                }
            }
            if (extended) rebuild();
        }
        if (!splitter->IsDone() || splitter->HasErrors())
            throw std::invalid_argument("Could not split the target with the selected cutting tools");
        TopTools_IndexedMapOfShape solids;
        TopExp::MapShapes(splitter->Shape(), TopAbs_SOLID, solids);
        if (solids.Extent() < 2)
            throw std::invalid_argument("Cutting tools do not divide the target into separate solids");

        PamatShape cut_faces;
        for (const auto& face : faces)
            cut_faces.named_faces.push_back(separating_faces(*splitter, face, owners));
        for (size_t i : curved) {
            if (cut_faces.named_faces[i].IsEmpty())
                throw std::invalid_argument("A curved cutting face does not divide the target after extension");
        }

        std::vector<std::unique_ptr<PamatShape>> results;
        std::vector<double> volumes;
        double total = 0.;
        for (const auto& solid : solids) {
            auto result = std::make_unique<PamatShape>();
            auto shape = solid;
            occ::handle<BRepTools_History> repair;
            try {
                validated_volume(shape);
            } catch (const std::runtime_error&) {
                ShapeFix_Shape fix(shape);
                fix.SetPrecision(Precision::Confusion());
                fix.SetMaxTolerance(Precision::Confusion());
                fix.Perform();
                shape = single_solid(fix.Shape(), "Split Body");
                repair = fix.Context()->History();
            }
            ShapeUpgrade_UnifySameDomain simplify(shape, true, true, false);
            simplify.SetSafeInputMode(true);
            simplify.AllowInternalEdges(false);
            simplify.Build();
            result->value = single_solid(simplify.Shape(), "Split Body");
            validated_volume(result->value);
            const double volume = split_volume(result->value);
            total += volume;
            volumes.push_back(volume);
            if (repair.IsNull()) repair = simplify.History();
            else repair->Merge(simplify.History());
            TopTools_IndexedMapOfShape result_faces;
            TopExp::MapShapes(result->value, TopAbs_FACE, result_faces);
            append_faces(*result, *target, *splitter, repair, result_faces);
            append_faces(*result, cut_faces, *splitter, repair, result_faces);
            results.push_back(std::move(result));
        }
        const double original = split_volume(target->value);
        if (std::abs(total - original) > original * 1e-7)
            throw std::runtime_error("Split Body output does not conserve the target volume (expected " +
                std::to_string(original) + ", got " + std::to_string(total) + " mm³)");
        emit_fragments(results, volumes, sink, context);
    }, error, error_size);
}
