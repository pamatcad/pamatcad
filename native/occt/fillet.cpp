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
#include <GCPnts_AbscissaPoint.hxx>
#include <BRepTools.hxx>
#include <Bnd_Box.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <ShapeFix_Shape.hxx>
#include <BRep_Tool.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepTools_History.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <ShapeFix_FixSmallFace.hxx>
#include <ShapeAnalysis_CheckSmallFace.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopTools_ListOfShape.hxx>
#include <algorithm>
#include <cmath>
#include <exception>
#include <memory>
#include <set>
#include "fillet_law.hxx"

namespace {
using ShapeGroups = std::vector<TopTools_IndexedMapOfShape>;

// Every group is rooted in the original body's topology, even when two Boolean
// branches contribute descendants. No coordinate matching or new source IDs.
struct FilletBuild {
    TopoDS_Shape shape;
    ShapeGroups faces, sources, blends;
};

template <typename Modified>
static FilletBuild follow(const FilletBuild& input, const TopoDS_Shape& shape, Modified modified) {
    FilletBuild result;
    result.shape = shape;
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
            for (const auto& changed : modified(source)) keep(changed);
        }
        return to;
    };
    result.faces = groups(input.faces);
    result.sources = groups(input.sources);
    result.blends = groups(input.blends);
    return result;
}

static FilletBuild follow(const FilletBuild& input, BRepBuilderAPI_MakeShape& operation) {
    return follow(input, operation.Shape(), [&](const TopoDS_Shape& source) -> const TopTools_ListOfShape& {
        return operation.Modified(source);
    });
}

static FilletBuild copied(const FilletBuild& input) {
    // Fillet algorithms may adjust tolerances; never share mutable input geometry.
    BRepBuilderAPI_Copy copy(input.shape, true, false);
    return follow(input, copy);
}

static void require_solid(FilletBuild& result, bool validate_geometry = true) {
    auto solid = single_solid(result.shape, "Fillet");
    if (validate_geometry) validated_volume(solid);
    result.shape = std::move(solid);
}

static FilletBuild combine(const FilletBuild& left, const FilletBuild& right, bool cut);
static std::vector<TopoDS_Face> supports(const TopoDS_Shape& body, const TopoDS_Shape& source);

struct ChainEdge { size_t id; bool reversed; double length; };
struct RadiusChain { std::vector<ChainEdge> edges; bool closed; };

static size_t fillet_source(const FilletBuild& input, const TopoDS_Shape& shape) {
    for (size_t i = 0; i < input.sources.size(); ++i) if (input.sources[i].Contains(shape)) return i;
    throw std::invalid_argument("Fillet contour lost its original topology");
}

static double edge_length(const TopoDS_Edge& edge) {
    BRepAdaptor_Curve curve(edge);
    return GCPnts_AbscissaPoint::Length(curve);
}

static std::vector<RadiusChain> radius_chains(const PamatShape& body, const FilletBuild& input,
    std::vector<size_t> ids, const char* const* names, size_t name_count, bool every_edge) {
    const auto key = [&](const TopoDS_Shape& shape) {
        std::vector<std::string> keys;
        for (const auto& face : supports(body.value, shape)) {
            const auto slot = body.selectable_slots[body.faces.FindIndex(face)];
            if (slot >= name_count || !names[slot][0]) throw std::invalid_argument("Fillet chain lost its supporting face identity");
            keys.emplace_back(names[slot]);
        }
        std::sort(keys.begin(), keys.end());
        std::string result;
        for (const auto& k : keys) result += k + "\n";
        return result;
    };
    std::sort(ids.begin(), ids.end(), [&](size_t a, size_t b) { return key(input.sources[a](1)) < key(input.sources[b](1)); });
    BRepFilletAPI_MakeFillet layout(input.shape);
    std::set<size_t> selected(ids.begin(), ids.end());
    for (const auto id : ids) layout.Add(TopoDS::Edge(input.sources[id](1)));
    std::vector<RadiusChain> result;
    for (int c = 1; c <= layout.NbContours(); ++c) {
        const int count = layout.NbEdges(c);
        const bool closed = layout.Closed(c);
        std::vector<ChainEdge> contour;
        for (int e = 1; e <= count; ++e) {
            const auto edge = layout.Edge(c, e);
            contour.push_back({fillet_source(input, edge), edge.Orientation() == TopAbs_REVERSED, edge_length(edge)});
        }
        const bool all = std::all_of(contour.begin(), contour.end(), [&](const auto& e) { return selected.count(e.id); });
        if (all) result.push_back({contour, closed});
        else for (int start = 0; start < count; ++start) {
            if (!selected.count(contour[start].id) || ((closed || start > 0) && selected.count(contour[(start+count-1)%count].id))) continue;
            RadiusChain chain{{}, false};
            for (int e = start; e < start+count && (closed || e < count) && selected.count(contour[e%count].id); ++e) chain.edges.push_back(contour[e%count]);
            result.push_back(std::move(chain));
        }
    }
    if (every_edge) {
        std::vector<RadiusChain> individual;
        for (const auto& chain : result) for (const auto& edge : chain.edges) {
            const auto shape = TopoDS::Edge(input.sources[edge.id](1));
            individual.push_back({{edge}, TopExp::FirstVertex(shape).IsSame(TopExp::LastVertex(shape))});
        }
        result = std::move(individual);
    }
    const auto vertex_key = [&](const ChainEdge& item, bool start) {
        auto edge = TopoDS::Edge(input.sources[item.id](1));
        edge.Orientation(item.reversed ? TopAbs_REVERSED : TopAbs_FORWARD);
        return key(start ? TopExp::FirstVertex(edge, true) : TopExp::LastVertex(edge, true));
    };
    for (auto& chain : result) {
        if (chain.closed && chain.edges.size() > 1) {
            const auto first = std::min_element(chain.edges.begin(), chain.edges.end(), [&](const auto& a, const auto& b) { return vertex_key(a, true) < vertex_key(b, true); });
            std::rotate(chain.edges.begin(), first, chain.edges.end());
        }
        const bool reverse = chain.closed ? (chain.edges.size() == 1 ? chain.edges[0].reversed :
            key(input.sources[chain.edges.front().id](1)) > key(input.sources[chain.edges.back().id](1))) :
            vertex_key(chain.edges.front(), true) > vertex_key(chain.edges.back(), false);
        if (reverse) { std::reverse(chain.edges.begin(), chain.edges.end()); for (auto& e : chain.edges) e.reversed = !e.reversed; }
    }
    return result;
}

static EdgeProfiles radius_profiles(const std::vector<RadiusChain>& chains, const std::map<size_t, double>& radii,
    int mode, const std::vector<double>& points, double smoothing, bool reverse, double transition) {
    EdgeProfiles result;
    for (const auto& chain : chains) {
        double length = 0;
        for (const auto& e : chain.edges) length += e.length;
        RadiusProfile profile;
        if (mode >= 2) {
            if (chain.closed && points[1] != points.back()) throw std::invalid_argument("A closed tangent chain needs equal start and end radii");
            profile = radius_interpolation(points, length, mode == 2 ? 0 : smoothing, chain.closed);
            if (reverse) {
                std::reverse(profile.begin(), profile.end());
                for (auto& p : profile) { const double a = p.first; p.first = length-p.last; p.last = length-a; std::reverse(p.poles.begin(), p.poles.end()); }
            }
        } else {
            double offset = 0;
            for (size_t i = 0; i < chain.edges.size(); ++i) {
                const auto& e = chain.edges[i]; const double r = radii.at(e.id);
                const double previous = radii.at(chain.edges[(i+chain.edges.size()-1)%chain.edges.size()].id);
                const double next = radii.at(chain.edges[(i+1)%chain.edges.size()].id);
                const double a = transition > 0 && (i > 0 || chain.closed) && previous != r ? transition/2 : 0;
                const double b = transition > 0 && (i+1 < chain.edges.size() || chain.closed) && next != r ? transition/2 : 0;
                if (a+b > e.length + Precision::Confusion()) throw std::invalid_argument("Transition regions overlap or exceed an edge; enter a smaller transition size");
                if (a > 0) profile.push_back(radius_slice({offset-a, offset+a, {previous,previous,previous,r,r,r}}, offset, offset+a));
                if (e.length-a-b > 1e-10) profile.push_back(radius_linear(offset+a, offset+e.length-b, r, r));
                if (b > 0) profile.push_back(radius_slice({offset+e.length-b, offset+e.length+b, {r,r,r,next,next,next}}, offset+e.length-b, offset+e.length));
                offset += e.length;
            }
        }
        double offset = 0;
        for (const auto& e : chain.edges) {
            auto& target = result[e.id];
            for (const auto& p : profile) {
                const double a = std::max(offset, p.first), b = std::min(offset+e.length, p.last);
                if (b-a <= 1e-10) continue;
                auto piece = radius_slice(p, a, b);
                piece.first -= offset; piece.last -= offset;
                if (e.reversed) { const double start = piece.first; piece.first = e.length-piece.last; piece.last = e.length-start; std::reverse(piece.poles.begin(), piece.poles.end()); }
                target.push_back(piece);
            }
            std::sort(target.begin(), target.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
            offset += e.length;
        }
    }
    return result;
}

static RadiusProfile contour_profile(const FilletBuild& input, const ChFiDS_Spine& spine, const EdgeProfiles& profiles) {
    RadiusProfile result;
    double offset = 0;
    for (int i = 1; i <= spine.NbEdges(); ++i) {
        const auto edge = spine.Edges(i);
        auto pieces = profiles.at(fillet_source(input, edge));
        const double length = edge_length(edge);
        if (edge.Orientation() == TopAbs_REVERSED) {
            std::reverse(pieces.begin(), pieces.end());
            for (auto& p : pieces) { const double a = p.first; p.first = length-p.last; p.last = length-a; std::reverse(p.poles.begin(), p.poles.end()); }
        }
        for (auto p : pieces) { p.first += offset; p.last += offset; result.push_back(p); }
        offset += length;
    }
    return result;
}

static EdgeProfiles extend_profiles(const FilletBuild& input, BRepFilletAPI_MakeFillet& fillet, int c,
    const EdgeProfiles& profiles, const TopTools_IndexedMapOfShape& selected) {
    auto result = profiles;
    const int count = fillet.NbEdges(c);
    const bool closed = fillet.Closed(c);
    const auto value = [&](int e, bool start) {
        const auto edge = fillet.Edge(c, e+1);
        const auto& p = profiles.at(fillet_source(input, edge));
        return start != (edge.Orientation() == TopAbs_REVERSED) ? p.front().poles.front() : p.back().poles.back();
    };
    for (int start = 0; start < count; ++start) {
        if (selected.Contains(fillet.Edge(c, start+1)) || ((closed || start > 0) && !selected.Contains(fillet.Edge(c, (start+count-1)%count+1)))) continue;
        std::vector<int> gap; double length = 0;
        for (int e = start; e < start+count && (closed || e < count) && !selected.Contains(fillet.Edge(c, e%count+1)); ++e) {
            gap.push_back(e%count); length += edge_length(fillet.Edge(c, e%count+1));
        }
        const int before = (start+count-1)%count, after = (gap.back()+1)%count;
        const double a = !closed && start == 0 ? value(after, true) : value(before, false);
        const double b = !closed && gap.back() == count-1 ? a : value(after, true);
        const RadiusPiece bridge{0, length, {a,a,a,b,b,b}};
        double offset = 0;
        for (int e : gap) {
            const auto edge = fillet.Edge(c, e+1);
            const double size = edge_length(edge);
            auto p = radius_slice(bridge, offset, offset+size); p.first = 0; p.last = size;
            if (edge.Orientation() == TopAbs_REVERSED) std::reverse(p.poles.begin(), p.poles.end());
            result[fillet_source(input, edge)] = {p}; offset += size;
        }
    }
    return result;
}

static FilletBuild round_edges(const FilletBuild& input, const std::vector<size_t>& ids, double radius,
                               const EdgeProfiles* profiles = nullptr, bool validate_result = true,
                               const std::map<size_t, double>* contour_radii = nullptr) {
    const auto base = copied(input);
    BRepFilletAPI_MakeFillet fillet(base.shape);
    TopTools_IndexedMapOfShape selected;
    for (const auto id : ids) {
        if (base.sources.at(id).Extent() != 1)
            throw std::invalid_argument("Fillet edge has no unique successor after removing holes");
        const auto edge = TopoDS::Edge(base.sources[id](1));
        selected.Add(edge);
        if (!fillet.Contour(edge)) fillet.Add(contour_radii ? contour_radii->at(id) : radius, edge);
        if (!fillet.Contour(edge)) throw std::invalid_argument("Could not start a fillet on the selected edge");
    }
    if (profiles) for (int c = 1; c <= fillet.NbContours(); ++c) {
        const int count = fillet.NbEdges(c); const bool closed = fillet.Closed(c);
        const auto picked = [&](int i) { return selected.Contains(fillet.Edge(c, i%count+1)); };
        const auto value = [&](int i, bool start) {
            const auto edge = fillet.Edge(c, i%count+1);
            const auto& p = profiles->at(fillet_source(base, edge));
            return start != (edge.Orientation() == TopAbs_REVERSED) ? p.front().poles.front() : p.back().poles.back();
        };
        std::vector<bool> breaks(count, false); bool split = false;
        for (int i = 0; i < count; ++i) {
            if (i == 0 && !closed) { breaks[i] = true; continue; }
            const int previous = (i+count-1)%count;
            breaks[i] = !picked(previous) || !picked(i);
            if (!breaks[i] && std::abs(value(previous, false)-value(i, true)) > 1e-10) { breaks[i] = true; split = true; }
        }
        if (!split) continue;
        std::vector<size_t> others;
        for (const auto id : ids) if (fillet.Contour(TopoDS::Edge(base.sources[id](1))) != c) others.push_back(id);
        auto result = others.empty() ? base : round_edges(base, others, radius, profiles);
        for (int start = 0; start < count; ++start) if (breaks[start] && picked(start)) {
            std::vector<size_t> run;
            for (int i = start; i < start+count && (closed || i < count) && picked(i) && (i == start || !breaks[i%count]); ++i)
                run.push_back(fillet_source(base, fillet.Edge(c, i%count+1)));
            const auto rounded = round_edges(base, run, radius, profiles);
            const auto removed = combine(base, rounded, true);
            result = combine(result, removed, true);
        }
        require_solid(result); return result;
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
        if (contour_radii) {
            // Complete wall contours must never spill onto an opening rim.
            if (!all) throw std::invalid_argument("Fillet would extend beyond the selected walls");
            const auto first = contour_radii->at(source_id(fillet.Edge(c, 1)));
            for (int e = 2; e <= fillet.NbEdges(c); ++e)
                if (contour_radii->at(source_id(fillet.Edge(c, e))) != first)
                    throw std::invalid_argument("A tangent contour requires a single fillet radius");
        }
        if (!all) partial.push_back(c);
        else for (int e = 1; e <= fillet.NbEdges(c); ++e) complete.push_back(source_id(fillet.Edge(c, e)));
    }
    if (!partial.empty()) {
        auto result = complete.empty() ? base : round_edges(base, complete, radius, profiles);
        for (const int contour : partial) {
            std::vector<size_t> chain;
            for (int e = 1; e <= fillet.NbEdges(contour); ++e) chain.push_back(source_id(fillet.Edge(contour, e)));
            const auto extended = profiles ? extend_profiles(base, fillet, contour, *profiles, selected) : EdgeProfiles{};
            const auto rounded = round_edges(base, chain, radius, profiles ? &extended : nullptr);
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
            const auto covered_length = [&](size_t id, const TopoDS_Shape& solid) {
                BRepAlgoAPI_Common common;
                TopTools_ListOfShape edges, volumes;
                edges.Append(base.sources[id](1)); volumes.Append(solid);
                common.SetArguments(edges); common.SetTools(volumes); common.SetNonDestructive(true); common.Build();
                if (!common.IsDone() || common.HasErrors()) throw std::invalid_argument("Could not check the fillet endpoint boundary");
                GProp_GProps properties; BRepGProp::LinearProperties(common.Shape(), properties);
                return properties.Mass();
            };
            for (const auto& solid : solids) {
                TopTools_IndexedMapOfShape faces;
                TopExp::MapShapes(solid, TopAbs_FACE, faces);
                bool wanted = false, unwanted = false;
                for (const auto id : chain) for (const auto& face : pieces.blends[id]) if (faces.Contains(face)) {
                    if (selected.Contains(base.sources[id](1))) wanted = true;
                    else unwanted = true;
                }
                // Variable-radius envelopes can cross a source face boundary
                // before their spine reaches the junction. Face ancestry alone
                // cannot identify the endpoint-plane cells in that case.
                if (profiles && wanted && unwanted) {
                    wanted = unwanted = false;
                    for (const auto id : chain) if (covered_length(id, solid) > Precision::Confusion()) {
                        if (selected.Contains(base.sources[id](1))) wanted = true;
                        else unwanted = true;
                    }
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
                TopTools_IndexedMapOfShape strip_edges, endpoint_vertices, caps;
                for (const auto& face : pieces.blends[edge]) TopExp::MapShapes(face, TopAbs_EDGE, strip_edges);
                if (profiles) for (const auto& descendant : pieces.sources[edge])
                    TopExp::MapShapes(descendant, TopAbs_VERTEX, endpoint_vertices);
                for (const auto& face : pieces.blends[vertex]) {
                    TopTools_IndexedMapOfShape boundary;
                    TopExp::MapShapes(face, TopAbs_EDGE, boundary);
                    for (const auto& edge : boundary) if (strip_edges.Contains(edge)) { caps.Add(face); break; }
                    // A varying envelope can cross onto the neighboring strip
                    // before its spine reaches the stop. The original endpoint
                    // still belongs to the cap, even when strip ancestry differs.
                    if (profiles && !caps.Contains(face)) {
                        TopExp::MapShapes(face, TopAbs_VERTEX, boundary);
                        for (const auto& point : endpoint_vertices) if (boundary.Contains(point)) { caps.Add(face); break; }
                    }
                }
                pieces.blends[vertex] = caps;
            }
            const auto area = [](const TopTools_IndexedMapOfShape& faces) {
                double sum = 0;
                for (const auto& face : faces) { GProp_GProps p; BRepGProp::SurfaceProperties(face, p); sum += p.Mass(); }
                return sum;
            };
            for (const auto id : chain) if (selected.Contains(base.sources[id](1))) {
                if (profiles) {
                    const double expected = edge_length(TopoDS::Edge(base.sources[id](1)));
                    if (std::abs(covered_length(id, pieces.shape)-expected) > std::max(1e-6, expected*1e-7))
                        throw std::invalid_argument("Endpoint planes would trim the selected fillet spine");
                    continue;
                }
                const double expected = area(removed.blends[id]);
                if (expected <= 0 || std::abs(area(pieces.blends[id]) - expected) > std::max(1e-9, expected * 1e-8))
                    throw std::invalid_argument("Endpoint planes would trim the selected fillet");
            }
            result = combine(result, pieces, true);
        }
        require_solid(result);
        return result;
    }
    std::unique_ptr<ProfileFillet> variable;
    if (profiles) {
        std::vector<TopoDS_Edge> edges;
        for (const auto id : ids) edges.push_back(TopoDS::Edge(base.sources[id](1)));
        variable = std::make_unique<ProfileFillet>(base.shape, edges, [&](const ChFiDS_Spine& spine) { return contour_profile(base, spine, *profiles); });
    } else fillet.Build();
    if (!variable && !fillet.IsDone()) {
        if (fillet.NbFaultyVertices()) throw std::invalid_argument("Could not join fillets at a corner; try a smaller radius");
        throw std::invalid_argument("Could not fillet the selected edges at this radius");
    }
    BRepBuilderAPI_MakeShape& operation = variable ? static_cast<BRepBuilderAPI_MakeShape&>(*variable) : fillet;
    auto result = follow(base, operation);
    require_solid(result, validate_result);
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(result.shape, TopAbs_FACE, faces);
    for (size_t i = 0; i < base.sources.size(); ++i) for (const auto& source : base.sources[i])
        for (const auto& face : operation.Generated(source)) {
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
                            const std::vector<size_t>& ids, double radius, const EdgeProfiles* profiles = nullptr) {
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
        outside = round_edges(filled, outer, radius, profiles);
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
    const auto rounded = round_edges(carrier, inner, radius, profiles);
    auto result = combine(outside, rounded, false);
    require_solid(result);
    return restore(result);
}

static FilletBuild fillet_input(const PamatShape& body, TopTools_IndexedMapOfShape& edges) {
    FilletBuild input;
    input.shape = body.value; input.faces = body.named_faces;
    TopTools_IndexedMapOfShape vertices;
    TopExp::MapShapes(body.value, TopAbs_EDGE, edges); TopExp::MapShapes(body.value, TopAbs_VERTEX, vertices);
    for (const auto* shapes : {&edges, &vertices}) for (const auto& shape : *shapes) {
        input.sources.emplace_back(); input.sources.back().Add(shape);
    }
    input.blends.resize(input.sources.size());
    return input;
}

static FilletBuild finish_fillet(FilletBuild built) {
    const auto unify_and_validate = [](FilletBuild built) {
        ShapeUpgrade_UnifySameDomain simplify(built.shape, true, true, false);
        simplify.SetLinearTolerance(Precision::Confusion());
        simplify.SetAngularTolerance(Precision::Angular());
        simplify.SetSafeInputMode(true);
        simplify.AllowInternalEdges(false);
        simplify.Build();
        built = follow(built, simplify.Shape(), [&](const TopoDS_Shape& source) -> const TopTools_ListOfShape& {
            return simplify.History()->Modified(source);
        });
        require_solid(built);
        return built;
    };
    ShapeAnalysis_CheckSmallFace analysis;
    TopoDS_Edge first, second;
    const double tolerance = Precision::Confusion();
    bool collapsed = false;
    for (TopExp_Explorer face(built.shape, TopAbs_FACE); face.More(); face.Next())
        if (analysis.CheckStripFace(TopoDS::Face(face.Current()), first, second, tolerance)) {
            collapsed = true;
            break;
        }
    if (!collapsed) return unify_and_validate(std::move(built));

    const auto repair_strips = [&](FilletBuild result, bool local) {
        ShapeFix_FixSmallFace repair;
        repair.Init(result.shape);
        repair.SetPrecision(tolerance);
        repair.SetMaxTolerance(tolerance);
        auto context = repair.Context();
        TopoDS_Shape repaired;
        if (local) {
            for (TopExp_Explorer it(result.shape, TopAbs_FACE); it.More(); it.Next()) {
                auto face = TopoDS::Face(context->Apply(it.Current()));
                if (face.IsNull() || !analysis.CheckStripFace(face, first, second, tolerance)) continue;
                if (!repair.ReplaceInCaseOfStrip(face, first, second, tolerance))
                    throw std::runtime_error("Could not locally replace collapsed strip edges");
                repair.RemoveFacesInCaseOfStrip(face);
            }
            // Reshape rebuilds only faces touched by a strip replacement.
            // Repair their pcurves without running FixFace over the unaffected faces.
            for (TopExp_Explorer it(result.shape, TopAbs_FACE); it.More(); it.Next()) {
                const auto face = TopoDS::Face(context->Apply(it.Current()));
                if (!face.IsNull() && !face.IsSame(it.Current()))
                    context->Replace(face, repair.FixFace(face));
            }
            repaired = context->Apply(result.shape);
        } else {
            repair.FixStripFace();
            repaired = repair.Shape();
        }
        const auto history = context->History();
        return follow(result, repaired, [&](const TopoDS_Shape& source) -> const TopTools_ListOfShape& {
            return history->Modified(source);
        });
    };
    // Isolate local healing so a rejected attempt leaves fallback input intact.
    try { return unify_and_validate(repair_strips(copied(built), true)); }
    catch (const Standard_Failure&) {}
    catch (const std::runtime_error&) {}
    catch (const std::invalid_argument&) {}
    return unify_and_validate(repair_strips(std::move(built), false));
}

static std::unique_ptr<PamatShape> fillet_result(const PamatShape& body, FilletBuild& built) {
    auto result = std::make_unique<PamatShape>();
    result->value = built.shape; result->named_faces = std::move(built.faces);
    result->historical_slots = body.historical_slots;
    result->index_faces();
    return result;
}
}

std::unique_ptr<PamatShape> fillet_contours(const PamatShape& body, const std::map<size_t, double>& radii) {
    TopTools_IndexedMapOfShape edges;
    const auto input = fillet_input(body, edges);
    std::vector<size_t> ids;
    for (const auto& entry : radii) ids.push_back(entry.first);
    auto built = round_edges(input, ids, 0., nullptr, false, &radii);
    // Filleting an outward offset can require a second repair before unification.
    if (!BRepCheck_Analyzer(built.shape, true).IsValid()) {
        ShapeFix_Shape repair(built.shape);
        repair.Perform();
        const auto history = repair.Context()->History();
        built = follow(built, repair.Shape(), [&](const TopoDS_Shape& source) -> const TopTools_ListOfShape& {
            return history->Modified(source);
        });
    }
    built = finish_fillet(std::move(built));
    return fillet_result(body, built);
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

extern "C" int pamat_fillet(const PamatShape* body, const size_t* ids, const double* radii, size_t count,
    int mode, const double* points, size_t point_count, double smoothing, int reverse, int every_edge, double transition,
    const char* const* names, size_t name_count,
    PamatShape** output, void (*generated)(void*, size_t, int, const size_t*, size_t), void* context,
    void (*chain_sink)(void*, size_t, int, size_t, int, double), void* chain_context,
    char* error, size_t error_size) {
    return checked([&] {
        if (!count)
            throw std::invalid_argument("Fillet needs selected edges and a positive radius");
        TopTools_IndexedMapOfShape edges;
        const auto input = fillet_input(*body, edges);
        std::vector<size_t> selected(ids, ids + count);
        for (const auto id : selected) if (id >= static_cast<size_t>(edges.Extent()))
            throw std::invalid_argument("Fillet edge is unavailable");
        double radius = 0;
        std::map<size_t, double> values;
        for (size_t i = 0; i < count; ++i) {
            if (!std::isfinite(radii[i]) || radii[i] <= 0) throw std::invalid_argument("Fillet radius must be positive");
            values[ids[i]] = radii[i]; radius = std::max(radius, radii[i]);
        }
        auto chains = radius_chains(*body, input, selected, names, name_count, mode >= 2 && every_edge);
        for (size_t i = 0; i < chains.size(); ++i) for (const auto& edge : chains[i].edges)
            chain_sink(chain_context, i, chains[i].closed, edge.id, edge.reversed, edge.length);
        const auto profiles = radius_profiles(chains, values, mode, std::vector<double>(points, points+2*point_count), smoothing, reverse != 0, transition);
        bool constant = true;
        for (const auto& [id, pieces] : profiles) for (const auto& p : pieces) for (double r : p.poles) {
            constant &= std::abs(r-radii[0]) <= 1e-12; radius = std::max(radius, r);
        }
        const auto* law = constant ? nullptr : &profiles;
        FilletBuild built;
        std::exception_ptr failure;
        // The direct result is structurally checked first. Its full geometric
        // validation belongs after repair. Recursive Boolean inputs still validate
        // before they are used, and a failed final validation can use the fallback.
        try { built = finish_fillet(round_edges(input, selected, radius, law, false)); }
        catch (const Standard_Failure&) { failure = std::current_exception(); }
        catch (const std::runtime_error&) { failure = std::current_exception(); }
        catch (const std::invalid_argument&) { failure = std::current_exception(); }
        if (failure) {
            try { built = fallback(*body, input, selected, radius, law); }
            catch (const Standard_Failure&) { std::rethrow_exception(failure); }
            catch (const std::runtime_error&) { std::rethrow_exception(failure); }
            catch (const std::invalid_argument&) { std::rethrow_exception(failure); }
            built = finish_fillet(std::move(built));
        }
        auto result = fillet_result(*body, built);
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
