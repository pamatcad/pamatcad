#include "sweep.hxx"
#include <AdvApprox_ApproxAFunction.hxx>
#include <AdvApprox_EvaluatorFunction.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_NurbsConvert.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFill.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepLib_CheckCurveOnSurface.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools.hxx>
#include <BRepTools_ReShape.hxx>
#include <TopoDS_Iterator.hxx>
#include <BRepTools_History.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BSplCLib.hxx>
#include <BinTools.hxx>
#include <sstream>
#ifndef __EMSCRIPTEN__
#include <OSD_Parallel.hxx>
#endif
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2d_BezierCurve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <GeomAdaptor_Surface.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomAPI_IntCS.hxx>
#include <Geom_Plane.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_ApproxCurve.hxx>
#include <GeomConvert_CompCurveToBSplineCurve.hxx>
#include <GeomFill_BSplineCurves.hxx>
#include <GeomLib.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_OffsetSurface.hxx>
#include <Geom_BezierSurface.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <IntTools_EdgeEdge.hxx>
#include <IntTools_FaceFace.hxx>
#include <Law_Linear.hxx>
#include <ShapeUpgrade_ShapeDivideClosed.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <gp_Pln.hxx>
#include <math_Matrix.hxx>
#include <tuple>

namespace {
constexpr double tol = 1e-7;
void require(bool ok, const char* msg) {
    if (!ok)
        throw std::invalid_argument(msg);
}
struct Inputs {
    const SweepOptions* sweep;
    const PamatExtrusion* extrusion;
    const PamatShape* const* bodies;
    size_t body_count;
    const PamatShape* const* edges;
    const int* paths;
    size_t path_count;
    const size_t* slots;
    size_t slot_count;
    const double* values;
    size_t count;
    double* extend_handle;
    void* extend_context;
    void (*extend_edge)(void*, size_t, bool);
    double* max_point_error;
    void* fit_context;
    void (*fit_sink)(void*, int, const std::array<double,3>*, size_t);
    void** guide_cache;
    void* guide_context;
    void (*panel_sink)(void*, unsigned, bool, const std::array<float,3>*, const std::array<float,3>*, size_t);
    void (*span_sink)(void*, size_t, size_t, const std::array<double,3>*, size_t);
    bool validate, send_all;
    void* sweep_context;
    void (*sweep_fault)(void*, size_t, size_t);
    void* patch_context;
    void (*patch_issue)(void*, int, const size_t*, size_t, const double*, const double*);
};

TopoDS_Face face(const PamatShape* body, size_t slot) {
    const auto& group = body->named_faces.at(slot);
    require(group.Extent() == 1, "Select one unambiguous face");
    return TopoDS::Face(group(1));
}

double area(const TopoDS_Shape& s) {
    GProp_GProps p;
    BRepGProp::SurfaceProperties(s, p, 1e-9);
    return p.Mass();
}
size_t free_edges(const TopoDS_Shape& s) {
    NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> map;
    TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, map);
    size_t count = 0;
    for (int k = 1; k <= map.Extent(); ++k) {
        if (BRep_Tool::Degenerated(TopoDS::Edge(map.FindKey(k))))
            continue;
        int n = map(k).Extent();
        require(n <= 2, "More than two faces meet along an edge");
        if (n == 1)
            ++count;
    }
    return count;
}

// Boundary identity on a single supporting face. A periodic seam is never a rim.
int side(const TopoDS_Face& f, const TopoDS_Edge& e, bool trim = false) {
    double u0, u1, v0, v1, a, b;
    BRepTools::UVBounds(f, u0, u1, v0, v1);
    auto c = BRep_Tool::CurveOnSurface(e, f, a, b);
    if (c.IsNull())
        return 0;
    auto p = c->Value(a), q = c->Value(b), m = c->Value((a + b) * .5);
    auto at = [](double x, double y, double z, double bound) {
        return std::abs(x - bound) < tol && std::abs(y - bound) < tol && std::abs(z - bound) < tol;
    };
    if (!trim && at(p.X(), q.X(), m.X(), u0))
        return 1;
    if (!trim && at(p.X(), q.X(), m.X(), u1))
        return 2;
    if (!trim && at(p.Y(), q.Y(), m.Y(), v0))
        return 3;
    if (!trim && at(p.Y(), q.Y(), m.Y(), v1))
        return 4;
    if (BRep_Tool::IsClosed(e))
        return 5;
    // A projected trim can split one loop into several arcs on the same face.
    // Key those arcs by their midpoint in the face domain. Resolve only unique
    // matches, never by the transient enumeration order of the splitter.
    if (!(u1 > u0 && v1 > v0))
        return 0;
    double u = (m.X() - u0) / (u1 - u0), v = (m.Y() - v0) / (v1 - v0);
    if (!std::isfinite(u) || !std::isfinite(v))
        return 0;
    return 6 + int(std::round(std::clamp(u, 0., 1.) * 32767)) +
           32768 * int(std::round(std::clamp(v, 0., 1.) * 32767));
}

TopoDS_Wire ordered_wire(const std::vector<TopoDS_Edge>& edges, bool reverse,
                         std::vector<size_t>* source = nullptr) {
    bool closed = false;
    double length = 0;
    auto order = order_path(edges, reverse, &closed, &length);
    BRepBuilderAPI_MakeWire build;
    for (auto [i, flip] : order) {
        auto e = edges.at(i);
        if (flip)
            e.Reverse();
        build.Add(e);
        require(build.IsDone(), "Connect the selected curves");
        if (source) source->push_back(i);
    }
    auto result = build.Wire();
    result.Closed(closed);
    return result;
}

TopoDS_Wire wire(const Inputs& in, size_t p, std::vector<size_t>* source = nullptr) {
    size_t start = 0;
    for (size_t i = 0; i < p; i++)
        start += std::abs(in.paths[i]);
    std::vector<TopoDS_Edge> edges;
    for (int i = 0; i < std::abs(in.paths[p]); i++)
        edges.push_back(TopoDS::Edge(in.edges[start + i]->value));
    return ordered_wire(edges, in.paths[p] < 0, source);
}

// Profiles can contain disconnected chains. Spines, guides and changing
// section stations still require a single connected wire.
std::vector<TopoDS_Wire> profile_wires(const Inputs& in, size_t path, size_t& offset) {
    std::vector<TopoDS_Edge> edges;
    for (int i = 0; i < std::abs(in.paths[path]); ++i)
        edges.push_back(TopoDS::Edge(in.edges[offset++]->value));
    std::vector<TopoDS_Wire> profiles;
    for (const auto& group : connected_paths(edges))
        profiles.push_back(ordered_wire(group, in.paths[path] < 0));
    return profiles;
}

using Net = Handle(Geom_BSplineSurface);
struct Knots {
    std::vector<double> knots;
    std::vector<int> mult;
    Knots(int count, int degree, const double* raw, size_t n) {
        require(degree > 0 && degree <= Geom_BSplineSurface::MaxDegree() && degree < count, "Invalid degree");
        if (n)
            for (size_t i = 0; i < n; ++i) {
                if (i && raw[i] == raw[i - 1])
                    ++mult.back();
                else {
                    require(!i || raw[i] > raw[i - 1], "Knots must be ordered");
                    knots.push_back(raw[i]);
                    mult.push_back(1);
                }
            }
        else
            for (int i = 0; i <= count - degree; ++i) {
                knots.push_back(double(i) / (count - degree));
                mult.push_back(i == 0 || i == count - degree ? degree + 1 : 1);
            }
        require(knots.size() >= 2, "Missing knot span");
    }
};
TopoDS_Face grid(const double* p) {
    int u = p[0], v = p[1], du = p[2], dv = p[3];
    size_t nu = p[6], nv = p[7];
    Knots uk(u, du, p + 8, nu), vk(v, dv, p + 8 + nu, nv);
    NCollection_Array2<gp_Pnt> poles(1, u, 1, v);
    NCollection_Array2<double> weights(1, u, 1, v);
    auto data = p + 8 + nu + nv;
    for (int i = 1; i <= u; ++i)
        for (int j = 1; j <= v; ++j, data += 4) {
            poles(i, j) = gp_Pnt(data[0], data[1], data[2]);
            weights(i, j) = data[3];
        }
    Net n =
        new Geom_BSplineSurface(poles, weights, NCollection_Array1<double>(uk.knots[0], 1, uk.knots.size()),
                                NCollection_Array1<double>(vk.knots[0], 1, vk.knots.size()),
                                NCollection_Array1<int>(uk.mult[0], 1, uk.mult.size()),
                                NCollection_Array1<int>(vk.mult[0], 1, vk.mult.size()), du, dv, p[4] != 0, p[5] != 0);
    return BRepBuilderAPI_MakeFace(n, tol).Face();
}

// The pcurves of a trimmed analytic face must be converted with its surface.
// A circle's angle, for example, is not its rational spline parameter.
struct ControlFace {
    TopoDS_Face domain;
    Net net;
    TopTools_IndexedMapOfShape shared, originalEdges;
    bool rectangular = false;

    ControlFace(const PamatShape* body, const TopoDS_Face& f) : domain(f) {
        NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adj;
        TopExp::MapShapesAndAncestors(body->value, TopAbs_EDGE, TopAbs_FACE, adj);
        int sides = 0, count = 0;
        for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next()) {
            auto e = TopoDS::Edge(it.Current());
            int k = side(f, e);
            if (k >= 1 && k <= 4) {
                // Three matching points alone cannot prove that a spline trim
                // follows an isocurve for the whole edge.
                double a, b, c, d;
                BRepTools::UVBounds(f, e, a, b, c, d);
                if ((k <= 2 ? b - a : d - c) <= tol)
                    sides |= 1 << (k - 1);
            }
            ++count;
            if (adj.FindFromKey(e).Extent() > 1 && !BRep_Tool::IsClosed(e, f))
                shared.Add(e);
        }
        rectangular = count == 4 && sides == 15;
        auto s = BRep_Tool::Surface(f);
        if (auto n = Net::DownCast(s); !n.IsNull())
            net = Net::DownCast(n->Copy());
        else {
            if (s->IsKind(STANDARD_TYPE(Geom_BezierSurface))) {
                // Converting a cropped Bezier renormalizes its UV range to [0,1].
                // Keep the full support so that the original trim coordinates apply.
                net = GeomConvert::SurfaceToBSplineSurface(s);
            } else if (rectangular || BRepAdaptor_Surface(f).GetType() == GeomAbs_Plane) {
                double a, b, c, d;
                BRepTools::UVBounds(f, a, b, c, d);
                net = GeomConvert::SurfaceToBSplineSurface(new Geom_RectangularTrimmedSurface(s, a, b, c, d));
            } else {
                BRepBuilderAPI_NurbsConvert convert(f, true);
                require(convert.IsDone(), "Cannot convert this face and its trims to NURBS");
                domain = TopoDS::Face(convert.Shape());
                net = Net::DownCast(BRep_Tool::Surface(domain));
                require(!net.IsNull(), "Cannot convert this face to NURBS");
                originalEdges = shared;
                shared.Clear();
                for (const auto& edge : originalEdges)
                    shared.Add(convert.ModifiedShape(edge));
                net = Net::DownCast(net->Copy());
            }
            require(!net.IsNull(), "Cannot convert this face to a bounded NURBS surface");
            net->IncreaseDegree(std::max(3, net->UDegree()), std::max(3, net->VDegree()));
        }
    }

    // Values cross the control-net bridge alongside each point's coordinates.
    enum State { Editable = 0, Shared = 1, Outside = 2 };
    std::vector<State> locks() const {
        const int u = net->NbUPoles(), v = net->NbVPoles();
        double a, b, c, d, lo, hi, bot, top;
        BRepTools::UVBounds(domain, a, b, c, d);
        net->Bounds(lo, hi, bot, top);
        const bool full = rectangular && std::abs(a - lo) < tol && std::abs(b - hi) < tol &&
                          std::abs(c - bot) < tol && std::abs(d - top) < tol;
        std::vector<State> result(u * v, full ? Editable : Outside);
        if (full && shared.IsEmpty())
            return result;

        // A pole affects only the spans where both its basis functions are nonzero.
        const int nu = net->UDegree() + 1, nv = net->VDegree() + 1;
        math_Matrix bu(1, 1, 1, nu), bv(1, 1, 1, nv);
        auto mark = [&](const gp_Pnt2d& p, State state) {
            double x = p.X(), y = p.Y();
            net->PeriodicNormalization(x, y);
            int i, j;
            require(!BSplCLib::EvalBsplineBasis(0, nu, net->UKnotSequence(), std::clamp(x, lo, hi), i, bu) &&
                        !BSplCLib::EvalBsplineBasis(0, nv, net->VKnotSequence(), std::clamp(y, bot, top), j, bv) &&
                        i > 0 && j > 0,
                    "Cannot evaluate this control grid");
            for (int k = 1; k <= nu; ++k)
                for (int l = 1; l <= nv; ++l)
                    if (bu(1, k) > 1e-12 && bv(1, l) > 1e-12) {
                        auto& entry = result[((i + k - 2) % u) * v + (j + l - 2) % v];
                        if (entry != Shared)
                            entry = state;
                    }
        };
        // Split each trim at knot lines. Within each open interval the
        // set of influencing basis functions is constant, even on a short trim.
        for (TopExp_Explorer it(domain, TopAbs_EDGE); it.More(); it.Next()) {
            auto e = TopoDS::Edge(it.Current());
            const bool fixed = shared.Contains(e);
            if (full && !fixed)
                continue;
            double first, last;
            auto curve = BRep_Tool::CurveOnSurface(e, domain, first, last);
            require(!curve.IsNull(), "Cannot locate a trim on this face");
            Handle(Geom2d_TrimmedCurve) trim = new Geom2d_TrimmedCurve(curve, first, last);
            std::vector<double> cuts{first, last};
            auto cut = [&](const gp_Pnt2d& point, const gp_Dir2d& dir) {
                Geom2dAPI_InterCurveCurve cross(trim, new Geom2d_Line(point, dir), Precision::PConfusion());
                for (int k = 1; k <= cross.NbPoints(); ++k)
                    cuts.push_back(cross.Intersector().Point(k).ParamOnFirst());
            };
            for (int k = 1; k <= net->NbUKnots(); ++k)
                cut({net->UKnot(k), 0}, {0, 1});
            for (int k = 1; k <= net->NbVKnots(); ++k)
                cut({0, net->VKnot(k)}, {1, 0});
            std::sort(cuts.begin(), cuts.end());
            for (size_t k = 1; k < cuts.size(); ++k) {
                // A circular trim can touch a domain limit at its midpoint.
                for (double t : {1. / 3, 0.5, 2. / 3})
                    mark(curve->Value(cuts[k - 1] + t * (cuts[k] - cuts[k - 1])), fixed ? Shared : Editable);
            }
        }
        // The remaining visible spans are entirely inside the trimmed region.
        if (!full)
            for (int i = 1; i < net->NbUKnots(); ++i)
                for (int j = 1; j < net->NbVKnots(); ++j) {
                    gp_Pnt2d p((net->UKnot(i) + net->UKnot(i + 1)) / 2, (net->VKnot(j) + net->VKnot(j + 1)) / 2);
                    if (BRepClass_FaceClassifier(domain, p, Precision::PConfusion()).State() == TopAbs_IN)
                        mark(p, Editable);
                }
        return result;
    }

    std::vector<State> prepare() {
        auto result = locks();
        // Keep existing grids stable. Only add simple knots when every active
        // pole would disturb a neighbour, e.g. a bicubic lid around a bore.
        for (int spans : {4, 8, 16}) {
            if (std::find(result.begin(), result.end(), Editable) != result.end() || shared.IsEmpty())
                break;
            double a, b, c, d;
            BRepTools::UVBounds(domain, a, b, c, d);
            for (int k = 1; k < spans; ++k) {
                net->InsertUKnot(a + (b - a) * k / spans, 1, tol, false);
                net->InsertVKnot(c + (d - c) * k / spans, 1, tol, false);
            }
            result = locks();
        }
        return result;
    }
};

// Match a shared analytic edge's original 3D parameter to a rational
// isocurve. Reparameterize along the boundary, never across the face.
struct BoundaryParameter : AdvApprox_EvaluatorFunction {
    Net support;
    Handle(Geom2d_Curve) path;
    Handle(Geom_Curve) edge;
    double a = 0, b = 0;

    void Evaluate(int*, double[2], double* t, int* order, double* out, int* error) override {
        *error = 1;
        double s = *t;
        gp_Pnt target;
        gp_Vec velocity;
        edge->D1(*t, target, velocity);
        for (int step = 0; step < 12; ++step) {
            gp_Pnt2d uv;
            gp_Vec2d slope;
            path->D1(s, uv, slope);
            gp_Pnt p;
            gp_Vec du, dv;
            support->D1(uv.X(), uv.Y(), p, du, dv);
            const auto tangent = du * slope.X() + dv * slope.Y();
            const auto speed2 = tangent.SquareMagnitude();
            if (speed2 <= gp::Resolution())
                return;
            if (p.Distance(target) <= tol * .01) {
                const double factor = velocity.Dot(tangent) / speed2;
                out[0] = *order ? slope.X() * factor : uv.X();
                out[1] = *order ? slope.Y() * factor : uv.Y();
                *error = 0;
                return;
            }
            s = std::clamp(s + gp_Vec(p, target).Dot(tangent) / speed2, a, b);
        }
    }

    Handle(Geom2d_Curve) fit(const Net& n, const TopoDS_Edge& e, const Handle(Geom2d_Curve)& curve) {
        support = n;
        path = curve;
        edge = BRep_Tool::Curve(e, a, b);
        require(!edge.IsNull(), "Cannot locate the shared edge");
        double du, dv;
        n->Resolution(tol, du, dv);
        Handle(NCollection_HArray1<double>) accuracy = new NCollection_HArray1<double>(1, 1);
        accuracy->Init(std::min(du, dv) * .1);
        AdvApprox_ApproxAFunction result(0, 1, 0, {}, accuracy, {}, a, b, GeomAbs_C1, 12, 100, *this);
        require(result.IsDone(), "Cannot preserve the edge on the converted face");
        NCollection_Array1<gp_Pnt2d> poles(1, result.NbPoles());
        result.Poles2d(1, poles);
        return new Geom2d_BSplineCurve(poles, result.Knots()->Array1(), result.Multiplicities()->Array1(), result.Degree());
    }
};

// A pole need not lie on the face. Its Greville parameters give a stable
// sample on the underlying surface, including across periodic seams.
gp_Vec pole_normal(const Net& net, int i, int j, TopAbs_Orientation orientation) {
    auto parameter = [](const auto& knots, int index, int degree) {
        double sum = 0;
        for (int k = 1; k <= degree; ++k)
            sum += knots(index + k);
        return sum / degree;
    };
    gp_Pnt point;
    gp_Vec du, dv;
    net->D1(parameter(net->UKnotSequence(), i, net->UDegree()),
            parameter(net->VKnotSequence(), j, net->VDegree()), point, du, dv);
    auto normal = du.Crossed(dv);
    if (normal.Magnitude() <= gp::Resolution())
        return gp_Vec(0, 0, 0);
    normal.Normalize();
    if (orientation == TopAbs_REVERSED)
        normal.Reverse();
    return normal;
}

void edit_poles(const Net& n, const std::vector<ControlFace::State>& locks, TopAbs_Orientation orientation,
                const double* values, size_t count) {
    // Bridge records: u v dx dy dz normal weight radius smoothFalloff strength passes preserveBoundary.
    constexpr size_t stride = 12;
    require(count % stride == 0, "Invalid control point edit");
    if (!count) return;
    const int rows = n->NbUPoles(), cols = n->NbVPoles();
    const bool wrapU = n->IsUPeriodic(), wrapV = n->IsVPeriodic();
    auto neighbours = [&](int id) {
        const int u = id / cols, v = id % cols;
        return std::array<int, 4>{
            u ? id - cols : wrapU ? (rows - 1) * cols + v : -1,
            u + 1 < rows ? id + cols : wrapU ? v : -1,
            v ? id - 1 : wrapV ? id + cols - 1 : -1,
            v + 1 < cols ? id + 1 : wrapV ? id - cols + 1 : -1};
    };
    struct Edit {
        gp_Vec xyz{0, 0, 0};
        double normal = 0, weight = 0, influence = 0;
        const double* smoothing = nullptr;
    };
    std::vector<Edit> edits(locks.size());
    std::map<std::pair<int, bool>, std::vector<int>> groups;
    int passes = 0;
    for (size_t k = 0; k < count; k += stride) {
        const auto* p = values + k;
        require(p[0] >= 0 && p[0] < rows && p[1] >= 0 && p[1] < cols, "Control grid changed");
        const int id = int(p[0]) * cols + int(p[1]);
        require(locks[id] != ControlFace::Outside, "This point is outside the visible trim");
        require(locks[id] != ControlFace::Shared, "Unstitch before changing a shared boundary");
        auto& e = edits[id];
        e.xyz += gp_Vec(p[2], p[3], p[4]);
        e.normal += p[5];
        if (p[6] > 0) e.weight = p[6];
        if (e.xyz.SquareMagnitude() || e.normal) {
            e.influence = 1;
            if (p[7]) groups[{int(p[7]), bool(p[8])}].push_back(id);
        }
        if (p[9] && p[10]) {
            e.smoothing = p + 9;
            passes = std::max(passes, int(p[10]));
        }
    }
    // One breadth-first walk per falloff setting. A shared neighbour receives
    // the strongest move once, independent of how many selected poles touch it.
    for (auto& [settings, seeds] : groups) {
        const auto [radius, smooth] = settings;
        std::sort(seeds.begin(), seeds.end());
        std::vector<int> source(locks.size(), -1);
        for (int id : seeds) source[id] = id;
        size_t head = 0;
        for (int d = 1; d <= radius && head < seeds.size(); ++d) {
            const double t = 1. - double(d) / (radius + 1);
            const double influence = smooth ? t * t * (3 - 2 * t) : t;
            const size_t end = seeds.size();
            while (head < end) {
                const int id = seeds[head++];
                for (int next : neighbours(id)) {
                    if (next < 0 || locks[next] != ControlFace::Editable || source[next] >= 0) continue;
                    source[next] = source[id];
                    seeds.push_back(next);
                    auto& target = edits[next];
                    if (target.influence >= influence) continue;
                    const auto& seed = edits[source[id]];
                    target.influence = influence;
                    target.xyz = seed.xyz * influence;
                    target.normal = seed.normal * influence;
                }
            }
        }
    }
    // Evaluate every direction before changing any pole or rational weight.
    for (int id = 0; id < int(edits.size()); ++id) {
        auto& e = edits[id];
        if (!e.normal) continue;
        auto normal = pole_normal(n, id / cols + 1, id % cols + 1, orientation);
        require(normal.SquareMagnitude() > 0, "No surface normal at this point. Use XYZ movement");
        e.xyz += normal * e.normal;
    }
    for (int id = 0; id < int(edits.size()); ++id) {
        const auto& e = edits[id];
        if (!e.influence && !e.weight) continue;
        const int i = id / cols + 1, j = id % cols + 1;
        n->SetPole(i, j, n->Pole(i, j).Translated(e.xyz), e.weight > 0 ? e.weight : n->Weight(i, j));
    }
    std::vector<std::pair<int, gp_Pnt>> pending;
    for (int pass = 0; pass < passes; ++pass) {
        pending.clear();
        for (int id = 0; id < int(edits.size()); ++id) {
            const auto* smoothing = edits[id].smoothing;
            if (!smoothing || pass >= smoothing[1]) continue;
            const auto adjacent = neighbours(id);
            if (smoothing[2] && std::find(adjacent.begin(), adjacent.end(), -1) != adjacent.end()) continue;
            gp_XYZ sum(0, 0, 0);
            int total = 0;
            for (int next : adjacent) {
                if (next < 0 || locks[next] == ControlFace::Outside) continue;
                sum += n->Pole(next / cols + 1, next % cols + 1).XYZ();
                ++total;
            }
            if (!total) continue;
            const auto center = n->Pole(id / cols + 1, id % cols + 1).XYZ();
            pending.emplace_back(id, gp_Pnt(center + (sum / total - center) * smoothing[0]));
        }
        for (const auto& [id, point] : pending)
            n->SetPole(id / cols + 1, id % cols + 1, point);
    }
}

TopoDS_Face modified_face(const Inputs& in) {
    auto f = face(in.bodies[0], in.slots[0]);
    auto orientation = f.Orientation();
    ControlFace data(in.bodies[0], f);
    auto locked = data.prepare();
    auto n = data.net;
    f = data.domain;
    const auto kind = BRepAdaptor_Surface(f).GetType();
    const bool project = !data.shared.IsEmpty() &&
                         (!data.originalEdges.IsEmpty() || (kind != GeomAbs_BSplineSurface &&
                          kind != GeomAbs_BezierSurface && kind != GeomAbs_Plane));
    auto reference = project ? Net::DownCast(n->Copy()) : Net();
    const double* p = in.values;
    require(p[2] <= Geom_BSplineSurface::MaxDegree() && p[3] <= Geom_BSplineSurface::MaxDegree(),
            "Invalid control degree");
    n->IncreaseDegree(std::max(n->UDegree(), int(p[2])), std::max(n->VDegree(), int(p[3])));
    if (p[0] >= 0) {
        require(p[0] > 0 && p[0] < 1, "Choose a U knot inside the surface");
        n->InsertUKnot(n->UKnot(1) + p[0] * (n->UKnot(n->NbUKnots()) - n->UKnot(1)), 1, tol);
    }
    if (p[1] >= 0) {
        require(p[1] > 0 && p[1] < 1, "Choose a V knot inside the surface");
        n->InsertVKnot(n->VKnot(1) + p[1] * (n->VKnot(n->NbVKnots()) - n->VKnot(1)), 1, tol);
    }
    if (p[0] >= 0 || p[1] >= 0 || p[2] || p[3])
        locked = data.locks();
    edit_poles(n, locked, orientation, p + 4, in.count - 4);
    double u0, u1, v0, v1;
    BRepTools::UVBounds(f, u0, u1, v0, v1);
    TopoDS_Face out;
    if (data.rectangular && data.shared.IsEmpty()) {
        out = BRepBuilderAPI_MakeFace(n, u0, u1, v0, v1, tol).Face();
    } else {
        // Keep wire order, split edges and both pcurves of a periodic seam.
        // Work on a private copy so a preview cannot modify the input shape.
        f.Orientation(TopAbs_FORWARD);
        BRepBuilderAPI_Copy copy(f, true, false);
        auto original = TopoDS::Face(copy.Shape());
        BRep_Builder builder;
        builder.MakeFace(out, n, tol);
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(f, TopAbs_EDGE, edges);
        for (const auto& shape : edges) {
            auto source = TopoDS::Edge(shape.Oriented(TopAbs_FORWARD));
            auto edge = TopoDS::Edge(copy.ModifiedShape(source).Oriented(TopAbs_FORWARD));
            double a, b;
            auto curve = BRep_Tool::CurveOnSurface(edge, original, a, b);
            require(!curve.IsNull(), "Cannot locate a trim on this face");
            // Restore the original 3D seam for sewing to untouched neighbours.
            if (project && data.shared.Contains(source)) {
                const auto& originalEdge = data.originalEdges.IsEmpty()
                    ? source : TopoDS::Edge(data.originalEdges(data.shared.FindIndex(source)));
                if (!source.IsSame(originalEdge)) {
                    auto space = BRep_Tool::Curve(originalEdge, a, b);
                    require(!space.IsNull(), "Cannot preserve the shared edge on this face");
                    builder.UpdateEdge(edge, space, tol);
                    builder.Range(edge, a, b, true);
                }
                auto type = BRepAdaptor_Curve(originalEdge).GetType();
                if (data.originalEdges.IsEmpty() || type == GeomAbs_Circle || type == GeomAbs_Ellipse)
                    curve = BoundaryParameter().fit(reference, originalEdge, curve);
            }
            builder.UpdateEdge(edge, Handle(Geom2d_Curve)(), original, tol);
            if (BRep_Tool::IsClosed(source, f)) {
                auto other = BRep_Tool::CurveOnSurface(TopoDS::Edge(source.Reversed()), f, a, b);
                builder.UpdateEdge(edge, curve, other, out, tol);
            } else {
                builder.UpdateEdge(edge, curve, out, tol);
            }
            if (!data.shared.Contains(source) && !BRep_Tool::Degenerated(source)) {
                builder.UpdateEdge(edge, Handle(Geom_Curve)(), tol);
                for (auto t : {a, b}) {
                    auto uv = curve->Value(t);
                    auto vertex = t == a ? TopExp::FirstVertex(edge) : TopExp::LastVertex(edge);
                    builder.UpdateVertex(vertex, n->Value(uv.X(), uv.Y()), tol);
                }
            }
            builder.Range(edge, out, a, b);
        }
        for (TopExp_Explorer it(original, TopAbs_WIRE); it.More(); it.Next())
            builder.Add(out, it.Current());
        require(BRepLib::BuildCurves3d(out, tol), "Cannot rebuild the face trimming curves");
        BRepLib::SameParameter(out, tol, true);
        for (const auto& source : data.shared) {
            auto edge = TopoDS::Edge(copy.ModifiedShape(source));
            BRepLib_CheckCurveOnSurface check(edge, out);
            check.Perform();
            require(check.IsDone() && check.MaxDistance() <= std::max(1e-6, BRep_Tool::Tolerance(TopoDS::Edge(source))),
                    "Edit would move a shared boundary. Unstitch it first");
        }
    }
    out.Orientation(orientation);
    return out;
}
} // namespace

extern "C" bool pamat_is_solid(const PamatShape* s) {
    return s->value.ShapeType() == TopAbs_SOLID;
}
// Match rims on disposable topology. Read the modified faces in their original
// orientation, before sewing chooses a global front side for the output shell.
extern "C" int pamat_sheet_orientation(const PamatShape* const* bodies, size_t count, double precision,
                                       size_t reference, unsigned char* flips, char* error, size_t size) {
    return checked(
        [&] {
            require(reference < count, "Select a reference surface");
            BRepBuilderAPI_Sewing sewing(precision, true, true, true, true);
            sewing.SetMaxTolerance(precision);
            std::vector<TopoDS_Shape> copies;
            for (size_t i = 0; i < count; ++i) {
                copies.push_back(BRepBuilderAPI_Copy(bodies[i]->value, true, false).Shape());
                sewing.Add(copies.back());
            }
            sewing.Perform();
            require(!sewing.NbMultipleEdges() && !sewing.NbDeletedFaces(),
                    "Ambiguous seam or collapsed face. Check the selected surfaces");
            struct Use { size_t sheet; TopAbs_Orientation direction; };
            TopTools_IndexedMapOfShape edges;
            std::vector<std::vector<Use>> uses;
            for (size_t i = 0; i < count; ++i) {
                for (TopExp_Explorer it(copies[i], TopAbs_FACE); it.More(); it.Next()) {
                    auto f = sewing.ModifiedSubShape(it.Current());
                    require(!f.IsNull() && f.ShapeType() == TopAbs_FACE, "Cannot identify a matching surface");
                    f.Orientation(it.Current().Orientation());
                    for (TopExp_Explorer e(f, TopAbs_EDGE); e.More(); e.Next()) {
                        const auto& edge = TopoDS::Edge(e.Current());
                        if (BRep_Tool::Degenerated(edge)) continue;
                        const size_t index = edges.Add(edge) - 1;
                        if (index == uses.size()) uses.emplace_back();
                        uses[index].push_back({i, edge.Orientation()});
                    }
                }
            }
            std::vector<std::vector<std::pair<size_t, bool>>> neighbors(count);
            for (const auto& pair : uses) {
                require(pair.size() <= 2, "More than two faces meet along an edge");
                if (pair.size() != 2 || pair[0].sheet == pair[1].sheet) continue;
                // Consistent faces traverse a shared edge in opposite directions.
                const bool reverse = pair[0].direction == pair[1].direction;
                neighbors[pair[0].sheet].emplace_back(pair[1].sheet, reverse);
                neighbors[pair[1].sheet].emplace_back(pair[0].sheet, reverse);
            }
            std::vector<size_t> queue{reference};
            std::fill_n(flips, count, 2);
            flips[reference] = 0;
            for (size_t k = 0; k < queue.size(); ++k) {
                const size_t i = queue[k];
                for (const auto& [j, reverse] : neighbors[i]) {
                    const auto flip = flips[i] ^ reverse;
                    if (flips[j] == 2) {
                        flips[j] = flip;
                        queue.push_back(j);
                    } else {
                        require(flips[j] == flip, "Conflicting orientations around a loop of surfaces");
                    }
                }
            }
            require(queue.size() == count, "Choose one connected group of surfaces sharing boundary edges");
        },
        error, size);
}

extern "C" int pamat_sheet_properties(const PamatShape* s, double* value, size_t* edges, size_t* faces, char* error,
                                      size_t size) {
    return checked(
        [&] {
            *value = area(s->value);
            *edges = free_edges(s->value);
            *faces = s->faces.Extent();
        },
        error, size);
}
extern "C" int pamat_boundary(const PamatShape* body, size_t slot, size_t* index, int* code, char* error, size_t size) {
    return checked(
        [&] {
            auto f = face(body, slot);
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(body->value, TopAbs_EDGE, edges);
            if (!*code) {
                require(*index < size_t(edges.Extent()), "Unknown edge");
                *code = side(f, TopoDS::Edge(edges(*index + 1)));
                require(*code != 0, "Cannot identify this trimmed edge unambiguously");
                // A single isoparametric side can have several independent
                // free edges. Use the trim key only when first binding one.
                if (*code<=4) for (TopExp_Explorer it(f,TopAbs_EDGE); it.More(); it.Next()) {
                    if (it.Current().IsSame(edges(*index+1)) || side(f,TopoDS::Edge(it.Current()))!=*code) continue;
                    *code=-side(f,TopoDS::Edge(edges(*index+1)),true);
                    break;
                }
            }
            size_t matches = 0;
            for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next())
                if ((*code<0 ? -side(f,TopoDS::Edge(it.Current()),true) : side(f,TopoDS::Edge(it.Current()))) == *code) {
                    ++matches;
                    *index = edges.FindIndex(it.Current()) - 1;
                }
            require(matches == 1, "Boundary is missing or ambiguous. Select the edge again");
        },
        error, size);
}
extern "C" int pamat_control_net(const PamatShape* s, size_t slot, void (*sink)(void*, const double*, size_t),
                                 void* ctx, char* error, size_t size) {
    return checked(
        [&] {
            auto f = face(s, slot);
            ControlFace data(s, f);
            auto locked = data.prepare();
            auto n = data.net;
            std::vector<double> a = {double(n->NbUPoles()),
                                     double(n->NbVPoles()),
                                     double(n->UDegree()),
                                     double(n->VDegree()),
                                     double(n->IsUPeriodic()),
                                     double(n->IsVPeriodic()),
                                     0,
                                     0};
            for (int i = 1; i <= n->NbUKnots(); i++)
                a.insert(a.end(), n->UMultiplicity(i), n->UKnot(i));
            a[6] = a.size() - 8;
            for (int i = 1; i <= n->NbVKnots(); i++)
                a.insert(a.end(), n->VMultiplicity(i), n->VKnot(i));
            a[7] = a.size() - 8 - a[6];
            for (int i = 1; i <= n->NbUPoles(); i++)
                for (int j = 1; j <= n->NbVPoles(); j++) {
                    auto p = n->Pole(i, j);
                    const auto normal = pole_normal(n, i, j, f.Orientation());
                    a.insert(a.end(), {p.X(), p.Y(), p.Z(), n->Weight(i, j),
                                       double(locked[(i - 1) * n->NbVPoles() + j - 1]),
                                       normal.X(), normal.Y(), normal.Z()});
                }
            sink(ctx, a.data(), a.size());
        },
        error, size);
}
namespace {
using Shapes = std::vector<TopoDS_Shape>;
struct History {
    std::vector<std::pair<TopoDS_Shape, TopoDS_Shape>> links;
    void link(const TopoDS_Shape& a, const TopoDS_Shape& b) {
        if (!b.IsNull() && !a.IsSame(b))
            links.emplace_back(a, b);
    }
    void assign(PamatShape& result, const Inputs& in, size_t count) const {
        TopTools_IndexedMapOfShape current;
        TopExp::MapShapes(result.value, TopAbs_FACE, current);
        for (size_t i = 0; i < count; ++i)
            for (const auto& group : in.bodies[i]->named_faces) {
                TopTools_IndexedMapOfShape seen;
                for (const auto& f : group)
                    seen.Add(f);
                for (const auto& [from, to] : links)
                    if (seen.Contains(from))
                        seen.Add(to);
                auto& out = result.named_faces.emplace_back();
                for (auto& f : seen)
                    if (int id = current.FindIndex(f))
                        out.Add(current(id));
            }
    }
};

// A slit can have both sides in the same shell. Give one use of the edge
// independent topology, retaining its original curves, pcurves and endpoints.
TopoDS_Shape open_seams(const TopoDS_Shape& face, const TopTools_IndexedMapOfShape& seams, History& history) {
    BRepTools_ReShape replace;
    BRep_Builder builder;
    for (const auto& seam : seams) {
        const auto source = seam.Oriented(TopAbs_FORWARD);
        auto copy = source.EmptyCopied();
        for (TopoDS_Iterator it(source); it.More(); it.Next())
            builder.Add(copy, it.Value());
        replace.Replace(source, copy);
    }
    auto result = replace.Apply(face);
    history.link(face, result);
    return result;
}

void collect(const TopoDS_Shape& value, Shapes& results) {
    for (TopExp_Explorer it(value, TopAbs_SHELL); it.More(); it.Next())
        results.push_back(it.Current());
    for (TopExp_Explorer it(value, TopAbs_FACE, TopAbs_SHELL); it.More(); it.Next())
        results.push_back(it.Current());
}

void sew(const Shapes& parts, History& history, Shapes& results, double precision, bool merge = false) {
    if (parts.empty())
        return;
    if (parts.size() == 1 && parts[0].ShapeType() == TopAbs_FACE) {
        results.push_back(parts[0]);
        return;
    }
    BRepBuilderAPI_Sewing sewing(precision, true, true, true, false);
    sewing.SetMaxTolerance(precision);
    for (const auto& part : parts)
        sewing.Add(part);
    sewing.Perform();
    require(sewing.NbMultipleEdges() == 0 && sewing.NbDeletedFaces() == 0, "Conflicting seams or collapsed faces");
    auto sewn = sewing.SewedShape();
    require(!sewn.IsNull(), "No sheet produced");
    for (const auto& part : parts)
        for (TopExp_Explorer it(part, TopAbs_FACE); it.More(); it.Next()) {
            auto f = it.Current();
            if (sewing.IsModifiedSubShape(f))
                history.link(f, sewing.ModifiedSubShape(f));
            else if (sewing.IsModified(f))
                history.link(f, sewing.Modified(f));
        }
    if (merge) {
        ShapeUpgrade_UnifySameDomain unify(sewn, true, true, false);
        unify.SetLinearTolerance(std::min(precision, tol));
        unify.Build();
        for (TopExp_Explorer it(sewn, TopAbs_FACE); it.More(); it.Next())
            for (const auto& next : unify.History()->Modified(it.Current()))
                history.link(it.Current(), next);
        sewn = unify.Shape();
    }
    collect(sewn, results);
}

TopoDS_Shape classify(TopoDS_Shape part, bool control_edit = false, const Inputs* sweep = nullptr, size_t body = 0,
                      const TopoDS_Shape* local = nullptr, double networkArea = -1.) {
    require(!part.IsNull() && BRepCheck_Analyzer(part, true).IsValid(), "Invalid sheet topology or trimming curves");
    double size;
    if (networkArea > 100 * tol * tol && std::isfinite(networkArea)) {
        size = networkArea;
    } else if (sweep) {
        // Only a degeneracy guard. Preserve adaptive integration for marginal
        // sheets and for reported properties, which require an accurate area.
        GProp_GProps quick;
        BRepGProp::SurfaceProperties(part, quick);
        size = quick.Mass();
        if (!std::isfinite(size) || size <= 100 * tol * tol)
            size = area(part);
    } else {
        size = area(part);
    }
    require(std::isfinite(size) && size > tol * tol, "Degenerate sheet");
    BRepAlgoAPI_Check check;
    // Only the self-interference test may be local. Keep topology, short
    // edges, closure and solid checks on the complete sewn result.
    check.SetData(part, true, !local);
    if (sweep || networkArea >= 0.) check.SetRunParallel(pamat::parallel_enabled());
    check.Perform();
    if (check.IsValid() && local && !local->IsNull()) {
        BRepAlgoAPI_Check contacts;
        contacts.SetData(*local, false, true);
        contacts.SetRunParallel(pamat::parallel_enabled());
        contacts.Perform();
        // Confirm a failure on the original shell before publishing errors.
        if (!contacts.IsValid()) return classify(part, false, nullptr, 0, nullptr, networkArea);
    }
    if (!check.IsValid()) {
        if (sweep) {
            TopTools_IndexedMapOfShape faces, faulty;
            TopExp::MapShapes(part, TopAbs_FACE, faces);
            for (const auto& issue : check.Result()) {
                if (issue.GetCheckStatus() != BOPAlgo_SelfIntersect) continue;
                for (const auto& item : issue.GetFaultyShapes1())
                    TopExp::MapShapes(item, TopAbs_FACE, faulty);
            }
            // Sweep has no inherited slots. Match the draft's index_faces order.
            for (int id = 1; id <= faces.Extent(); ++id)
                if (faulty.Contains(faces(id))) sweep->sweep_fault(sweep->sweep_context, body, id - 1);
            if (!faulty.IsEmpty())
                throw std::invalid_argument("Sweep intersects itself. Open the tight bend or reduce the section.");
        }
        // A periodic seam can be reported as a face intersecting itself.
        // Recheck the entire shape, including intersections across the seam,
        // with closed faces split on a temporary copy only.
        constexpr auto invalid = "Self-intersecting or invalid surface";
        require(control_edit, invalid);
        for (const auto& issue : check.Result()) {
            const auto& faulty = issue.GetFaultyShapes1();
            require((issue.GetCheckStatus() == BOPAlgo_SelfIntersect || issue.GetCheckStatus() == BOPAlgo_OperationAborted) &&
                    faulty.Extent() == 1 && faulty.First().ShapeType() == TopAbs_FACE, invalid);
            auto s = BRep_Tool::Surface(TopoDS::Face(faulty.First()));
            require(s->IsUPeriodic() || s->IsVPeriodic(), invalid);
        }
        ShapeUpgrade_ShapeDivideClosed split(BRepBuilderAPI_Copy(part, true, false).Shape());
        require(split.Perform(), invalid);
        auto divided = split.Result();
        require(!divided.IsNull() && BRepCheck_Analyzer(divided, true).IsValid() &&
                    std::abs(area(divided) - size) <= 1e-7 * size && BRepAlgoAPI_Check(divided, true, true).IsValid(),
                invalid);
    }
    if (free_edges(part))
        return part;
    TopoDS_Shell shell;
    if (part.ShapeType() == TopAbs_FACE) {
        BRep_Builder builder;
        builder.MakeShell(shell);
        builder.Add(shell, part);
    } else
        shell = TopoDS::Shell(part);
    shell.Closed(true);
    auto solid = BRepBuilderAPI_MakeSolid(shell).Solid();
    require(BRepLib::OrientClosedSolid(solid), "Shell cannot be oriented");
    validated_volume(solid);
    return solid;
}

constexpr double patch_tolerance = 1e-6;

// A centripetal Catmull-Rom span is a cubic Bezier. Convert its two
// derivatives exactly, so the editable preview and the CAD edges agree.
// A sharp endpoint uses the one-sided chord and breaks tangent continuity.
gp_Vec mesh_tangent(const gp_Pnt& prev, const gp_Pnt& point, const gp_Pnt& next, double span) {
    gp_Vec a(prev, point), b(point, next);
    double t = std::sqrt(a.Magnitude()), u = std::sqrt(b.Magnitude());
    return (a / t - (a + b) / (t + u) + b / u) * span;
}

using Spline = Handle(Geom_BSplineCurve);
TopoDS_Wire mesh_loop(const double* samples, size_t count, const std::vector<Spline>& linked = {}) {
    auto point = [&](size_t i) {
        const double* p = samples + 4 * (i % count);
        return gp_Pnt(p[0], p[1], p[2]);
    };
    auto sharp = [&](size_t i) { return samples[4 * (i % count) + 3] != 0; };
    for (size_t i = 0; i < count; ++i)
        require(point(i).Distance(point(i + 1)) > tol, "Boundary points must be distinct");
    auto tangent = [&](size_t i, double span) {
        return mesh_tangent(point(i + count - 1), point(i), point(i + 1), span);
    };
    BRepBuilderAPI_MakeWire loop;
    for (size_t i = 0; i < count; ++i) {
        gp_Pnt a = point(i), b = point(i + 1);
        if (!linked.empty() && !linked[i].IsNull()) {
            loop.Add(BRepBuilderAPI_MakeEdge(linked[i]).Edge());
        } else if (sharp(i) && sharp(i + 1)) {
            loop.Add(BRepBuilderAPI_MakeEdge(a, b).Edge());
        } else {
            double span = std::sqrt(a.Distance(b));
            NCollection_Array1<gp_Pnt> poles(1, 4);
            poles(1) = a;
            poles(2) = a.Translated((sharp(i) ? gp_Vec(a, b) : tangent(i, span)) / 3.);
            poles(3) = b.Translated((sharp(i + 1) ? gp_Vec(a, b) : tangent(i + 1, span)) / -3.);
            poles(4) = b;
            loop.Add(BRepBuilderAPI_MakeEdge(new Geom_BezierCurve(poles)).Edge());
        }
        require(loop.IsDone(), "Could not join the boundary");
    }
    require(BRep_Tool::IsClosed(loop.Wire()), "The boundary must close");
    return loop.Wire();
}

// Build four composite sides without approximating the picked spans. The
// clamped tensor product then owns an exact copy of each perimeter curve.
Net fitted_perimeter(const TopoDS_Wire& loop, const double* samples) {
    std::vector<Handle(Geom_BSplineCurve)> spans;
    for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) {
        double a, b;
        const auto& edge = it.Current();
        auto curve = BRep_Tool::Curve(edge, a, b);
        auto span = GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(curve, a, b));
        if (edge.Orientation() == TopAbs_REVERSED)
            span->Reverse();
        span->IncreaseDegree(3);
        spans.push_back(span);
    }
    const size_t markerCount = spans.size();
    std::array<Handle(Geom_BSplineCurve), 4> sides;
    if (markerCount == 3) {
        auto& last = spans.back();
        auto half = Handle(Geom_BSplineCurve)::DownCast(last->Copy());
        const double mid = (last->FirstParameter() + last->LastParameter()) / 2.;
        half->Segment(mid, last->LastParameter());
        last->Segment(last->FirstParameter(), mid);
        spans.push_back(half);
    }
    // Prefer deliberate corners. Fill any remaining breaks at the most
    // widely separated markers so one long smooth run can wrap a corner.
    std::vector<size_t> breaks;
    for (size_t i = 0; i < markerCount; ++i)
        if (samples[4*i+3] != 0)
            breaks.push_back(i);
    // A scan can have many markers along a bend and just two across
    // the other direction. Use pronounced changes in chord direction for
    // the four sides, without changing any of the smooth perimeter curves.
    if (breaks.empty() && markerCount > 4) {
        std::vector<std::pair<double,size_t>> turns;
        for (size_t i = 0; i < markerCount; ++i) {
            const auto& prev = spans[(i+markerCount-1)%markerCount];
            const gp_Vec before(prev->StartPoint(), prev->EndPoint());
            const gp_Vec after(spans[i]->StartPoint(), spans[i]->EndPoint());
            turns.emplace_back(before.Angle(after),i);
        }
        std::partial_sort(turns.begin(), turns.begin()+5, turns.end(), std::greater<>());
        if (turns[3].first > .8 && turns[3].first > turns[4].first*1.25) {
            for (int i = 0; i < 4; ++i) breaks.push_back(turns[i].second);
            std::sort(breaks.begin(),breaks.end());
        }
    }
    if (breaks.empty() || breaks.size() > 4)
        breaks = {0};
    while (breaks.size() < 4) {
        size_t gap = 0, split = 0;
        for (size_t i = 0; i < breaks.size(); ++i) {
            const size_t next = i+1 == breaks.size() ? breaks.front()+spans.size() : breaks[i+1];
            if (next - breaks[i] > gap) {
                gap = next - breaks[i];
                split = (breaks[i] + gap/2) % spans.size();
            }
        }
        breaks.push_back(split);
        std::sort(breaks.begin(), breaks.end());
    }
    for (int i = 0; i < 4; ++i) {
        GeomConvert_CompCurveToBSplineCurve side(spans[breaks[i]]);
        size_t end = i == 3 ? breaks[0]+spans.size() : breaks[i+1];
        for (size_t k = breaks[i]+1; k < end; ++k)
            require(side.Add(spans[k % spans.size()], 1e-10, true, true, 1), "Could not connect boundary curves");
        sides[i] = side.BSplineCurve();
        NCollection_Array1<double> knots(sides[i]->Knots());
        BSplCLib::Reparametrize(0., 1., knots);
        sides[i]->SetKnots(knots);
    }
    GeomFill_BSplineCurves fill(sides[0], sides[1], sides[2], sides[3], GeomFill_StretchStyle);
    Net net = fill.Surface();
    // Opposite sides can have almost coincident knots. Blend at the Greville
    // abscissae so linear weights stay linear across uneven knot intervals.
    const int m = net->NbUPoles(), n = net->NbVPoles();
    auto parameter = [](const NCollection_Array1<double>& knots, int i) {
        return (knots(i+1) + knots(i+2) + knots(i+3)) / 3.;
    };
    for (int i = 2; i < m; ++i) {
        const double u = parameter(net->UKnotSequence(), i);
        const auto lower = net->Pole(i,1).XYZ() - net->Pole(1,1).XYZ()*(1-u) - net->Pole(m,1).XYZ()*u;
        const auto upper = net->Pole(i,n).XYZ() - net->Pole(1,n).XYZ()*(1-u) - net->Pole(m,n).XYZ()*u;
        for (int j = 2; j < n; ++j) {
            const double v = parameter(net->VKnotSequence(), j);
            const auto across = net->Pole(1,j).XYZ()*(1-u) + net->Pole(m,j).XYZ()*u;
            net->SetPole(i,j, gp_Pnt(across + lower*(1-v) + upper*v));
        }
    }
    return net;
}

struct FitSample {
    double u, v;
    gp_XYZ displacement;
    // For a tangent constraint, project the requested derivative onto the normal.
    gp_XYZ normal{};
    double influence = 0.;
    int du = 0, dv = 0;
    double soft = 0.;
};

Net displacement_field() {
    NCollection_Array2<gp_Pnt> zero(1,4,1,4);
    zero.Init(gp_Pnt(0,0,0));
    NCollection_Array1<double> knots(1,2);
    knots(1) = 0.;
    knots(2) = 1.;
    NCollection_Array1<int> mult(1,2);
    mult.Init(4);
    return new Geom_BSplineSurface(zero, knots, knots, mult, mult, 3, 3);
}

void add_displacement(Net& net, Net& field) {
    net->InsertUKnots(field->UKnots(), field->UMultiplicities(), 1e-10, false);
    net->InsertVKnots(field->VKnots(), field->VMultiplicities(), 1e-10, false);
    field->InsertUKnots(net->UKnots(), net->UMultiplicities(), 1e-10, false);
    field->InsertVKnots(net->VKnots(), net->VMultiplicities(), 1e-10, false);
    require(net->NbUPoles() == field->NbUPoles() && net->NbVPoles() == field->NbVPoles(),
            "Cannot align the fitted surface with its boundary");
    for (int i = 2; i < net->NbUPoles(); ++i)
        for (int j = 2; j < net->NbVPoles(); ++j)
            net->SetPole(i,j, gp_Pnt(net->Pole(i,j).XYZ() + field->Pole(i,j).XYZ()));
}

// Solve for a 3D displacement with zero boundary poles. Penalize bending of
// the finished sheet, including the contribution from its fixed perimeter.
bool fit_displacements(Net& net, const Net& base, const std::vector<FitSample>& samples,
                       double aspect, double tolerance, int locked = 0, double fairing = .25, int curvature = 0) {
    const int m = net->NbUPoles(), n = net->NbVPoles();
    const int count = (m-2)*(n-2);
    using Row = std::vector<std::pair<int, double>>;
    using Field = std::vector<gp_XYZ>;
    math_Matrix a(1,3,1,4), b(1,3,1,4);
    auto basis = [&](double s, double t, int du, int dv) {
        int i, j;
        require(!BSplCLib::EvalBsplineBasis(du, 4, net->UKnotSequence(), s, i, a) &&
                !BSplCLib::EvalBsplineBasis(dv, 4, net->VKnotSequence(), t, j, b),
                "Cannot evaluate fitted surface");
        Row row;
        row.reserve(16);
        for (int u = 0; u < 4; ++u)
            for (int v = 0; v < 4; ++v) {
                // On a shared tangent seam, fixing row two also fixes the
                // transverse derivative everywhere along the first row.
                // Keep one more inward row unchanged for a curvature match.
                if (i+u <= 1+bool(locked&4)+bool(curvature&4) || i+u >= m-bool(locked&8)-bool(curvature&8) ||
                    j+v <= 1+bool(locked&1)+bool(curvature&1) || j+v >= n-bool(locked&2)-bool(curvature&2)) continue;
                const int k = (i+u-2)*(n-2) + j+v-2;
                row.emplace_back(k,a(du+1,u+1)*b(dv+1,v+1));
            }
        return row;
    };
    std::vector<Row> rows;
    for (const auto& s : samples) rows.push_back(basis(s.u,s.v,s.du,s.dv));

    // Integrate |Suu|² + 2|Suv|² + |Svv|² by Gauss quadrature on each
    // uniform displacement span. Scale the axes by the lengths of the sides.
    // Anchor broad bends to the perimeter blend to avoid flattening a wrap.
    // E = (bend(base + field) + 3*bend(field))/4. Only the linear term
    // depends on the base. Cubic functions overlap within three poles.
    std::vector<std::array<double,49>> bending(count);
    Field load(count);
    const int spans = m-3;
    auto bend = [&](const Row& row, const gp_XYZ& derivative, double scale) {
        for (auto [i,wi] : row) {
            const double w = wi*scale/(4.*spans*spans);
            load[i] -= derivative*(w*fairing);
            for (auto [j,wj] : row) {
                const int u = j/(n-2)-i/(n-2), v = j%(n-2)-i%(n-2);
                bending[i][7*(u+3)+v+3] += w*wj;
            }
        }
    };
    const double gauss[] = {.5-std::sqrt(1./12), .5+std::sqrt(1./12)};
    for (int i = 0; i < spans; ++i)
        for (int j = 0; j < spans; ++j)
            for (double x : gauss) for (double y : gauss) {
                const double u = (i+x)/spans, v = (j+y)/spans;
                gp_Pnt q;
                gp_Vec su,sv,suu,svv,suv;
                base->D2(u,v,q,su,sv,suu,svv,suv);
                bend(basis(u,v,2,0),suu.XYZ(),aspect*aspect);
                bend(basis(u,v,1,1),suv.XYZ(),2.);
                bend(basis(u,v,0,2),svv.XYZ(),1./(aspect*aspect));
            }
    auto eval = [](const Row& row, const Field& x) {
        gp_XYZ sum(0,0,0);
        for (auto [k,w] : row) sum += x[k]*w;
        return sum;
    };
    auto dot = [](const Field& x, const Field& y) {
        double sum = 0;
        for (size_t i = 0; i < x.size(); ++i) sum += x[i].Dot(y[i]);
        return sum;
    };
    for (double weight : {1e-6, 1e-9, 1e-12}) {
        Field x(count), residual(count), product(count);
        for (int k = 0; k < count; ++k) residual[k] = load[k]*weight;
        auto accumulate = [&](Field& field, size_t i, gp_XYZ value) {
            const auto& s = samples[i];
            if (s.soft > 0.) value *= weight*s.soft;
            else if (s.influence > 0.) value = s.normal*(s.normal.Dot(value)*weight*s.influence);
            for (auto [k,w] : rows[i]) field[k] += value*w;
        };
        for (size_t i = 0; i < rows.size(); ++i) accumulate(residual, i, samples[i].displacement);
        Field direction(residual);
        double square = dot(residual,residual);
        for (int step = 0; step < std::min(count*6, 600) && square > 1e-26; ++step) {
            for (int k = 0; k < count; ++k) {
                const int i = k/(n-2), j = k%(n-2);
                gp_XYZ d;
                for (int u = std::max(-3,-i); u <= std::min(3,m-3-i); ++u)
                    for (int v = std::max(-3,-j); v <= std::min(3,n-3-j); ++v)
                        d += direction[k+u*(n-2)+v]*bending[k][7*(u+3)+v+3];
                product[k] = d*weight;
            }
            for (size_t i = 0; i < rows.size(); ++i) accumulate(product, i, eval(rows[i], direction));
            const double denom = dot(direction,product);
            if (!(denom > 0.)) break;
            const double alpha = square / denom;
            for (int k = 0; k < count; ++k) {
                x[k] += direction[k]*alpha;
                residual[k] -= product[k]*alpha;
            }
            const double next = dot(residual,residual);
            for (int k = 0; k < count; ++k)
                direction[k] = residual[k] + direction[k]*(next/square);
            square = next;
        }
        bool fits = true;
        for (size_t i = 0; i < rows.size(); ++i)
            if (!samples[i].influence && !samples[i].soft)
                fits &= (eval(rows[i],x) - samples[i].displacement).Modulus() <= tolerance;
        if (!fits) continue;
        for (int k = 0; k < count; ++k)
            net->SetPole(k/(n-2)+2,k%(n-2)+2,gp_Pnt(x[k]));
        return true;
    }
    return false;
}

Handle(Geom_BezierCurve) guide_span(const std::vector<gp_Pnt>& nodes, const size_t* ids,
                                   size_t length, size_t j, const double* flags) {
    auto at = [&](size_t k) -> const gp_Pnt& { return nodes[ids[k]]; };
    const gp_Vec chord(at(j-1),at(j));
    auto derivative = [&](size_t k) {
        if (!k || k+1 == length || flags[2*ids[k]]) return chord;
        return mesh_tangent(at(k-1),at(k),at(k+1),std::sqrt(chord.Magnitude()));
    };
    NCollection_Array1<gp_Pnt> poles(1,4);
    poles(1) = at(j-1);
    poles(2) = at(j-1).Translated(derivative(j-1)/3.);
    poles(3) = at(j).Translated(derivative(j)/-3.);
    poles(4) = at(j);
    return new Geom_BezierCurve(poles);
}

// Guide nodes have one common (u,v) across every incident curve. Boundary
// anchors are evaluated on the actual rim, independently of mesh tessellation.
template<class Locate>
void network_samples(const Inputs& in, const TopoDS_Wire& loop, const Net& net, const std::vector<gp_Pnt>& picks,
                     Locate locate, std::vector<FitSample>& samples) {
    const auto* settings = in.values + 3 + 4*size_t(in.values[0]) + 3*picks.size();
    const auto* flags = settings+2;
    const size_t count = (in.values+in.count-flags)/2;
    require(count >= picks.size() && in.path_count, "Missing guide nodes");
    std::vector<TopoDS_Edge> edges;
    for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) edges.push_back(it.Current());
    std::vector<gp_Pnt> nodes(picks);
    for (size_t i=picks.size(); i<count; ++i) {
        const auto& edge = edges.at(size_t(flags[2*i]));
        BRepAdaptor_Curve curve(edge);
        double t = flags[2*i+1];
        if (edge.Orientation() == TopAbs_REVERSED) t = 1.-t;
        nodes.push_back(curve.Value(curve.FirstParameter()*(1.-t) + curve.LastParameter()*t));
    }

    using UV = std::pair<double,double>;
    std::vector<UV> uv;
    for (const auto& q : nodes) uv.push_back(locate(q));
    auto inside = [](UV p) { return p.first > 1e-9 && p.first < 1.-1e-9 && p.second > 1e-9 && p.second < 1.-1e-9; };
    std::vector<std::vector<size_t>> adjacent(count);
    size_t cursor = 0;
    for (size_t l=0; l<in.path_count; ++l) {
        size_t length = size_t(in.paths[l]);
        require(length >= 2 && cursor+length <= in.slot_count, "Incomplete guide line");
        for (size_t j=1; j<length; ++j) {
            auto a = in.slots[cursor+j-1], b = in.slots[cursor+j];
            require(a<count && b<count && nodes[a].Distance(nodes[b])>tol, "Guide points must be distinct");
            adjacent[a].push_back(b);
            adjacent[b].push_back(a);
        }
        cursor += length;
    }
    // A returning lip may project onto the rim of the initial blend. Place
    // such nodes by distance along the guides instead of flattening them
    // onto the edge. A junction receives contributions from all directions.
    std::vector<size_t> misplaced;
    for (size_t i=0; i<picks.size(); ++i) {
        auto [u,v] = uv[i];
        if (!inside(uv[i])) {
            require(net->Value(u,v).Distance(nodes[i]) > tol, "Use a boundary anchor for a point on the rim");
            misplaced.push_back(i);
            uv[i] = {.5,.5};
        }
    }
    for (int step=0; step<64 && !misplaced.empty(); ++step) {
        double change = 0;
        for (auto i : misplaced) {
            double u=0., v=0., total=0.;
            for (auto j : adjacent[i]) {
                double w = 1./nodes[i].Distance(nodes[j]);
                total += w;
                u += w*uv[j].first;
                v += w*uv[j].second;
            }
            require(total>0., "Missing guide connection");
            change += std::abs(u/total-uv[i].first) + std::abs(v/total-uv[i].second);
            uv[i] = {u/total,v/total};
        }
        if (change<1e-10) break;
    }

    // Soft positional rows compete with bending, independently of the
    // penalty enforcing hard picks. Higher smoothing reduces their weight.
    const double strength = std::pow(10.,6.-4.*settings[0]);
    auto add = [&](UV p, const gp_Pnt& q, double soft) {
        const auto [u,v] = p;
        FitSample s{u,v,q.XYZ()-net->Value(u,v).XYZ()};
        s.soft = soft;
        samples.push_back(s);
    };
    for (size_t i=0; i<picks.size(); ++i) {
        require(inside(uv[i]), "Guide point coincides with the rim. Adjust its connections");
        add(uv[i],picks[i],flags[2*i+1] ? 6.*strength : 0.);
    }
    cursor = 0;
    for (size_t l=0; l<in.path_count; ++l) {
        const auto ids = in.slots + cursor;
        const size_t length = size_t(in.paths[l]);
        cursor += length;
        for (size_t j=1; j<length; ++j) {
            const auto span = guide_span(nodes,ids,length,j,flags);
            const auto [u0,v0] = uv[ids[j-1]];
            const auto [u1,v1] = uv[ids[j]];
            // Fit the intervening shape, including two-point straight guides.
            // Closest projection avoids warping an already matching sheet.
            for (int k=1; k<6; ++k) {
                const double t = k/6.;
                const auto q = span->Value(t);
                auto p = locate(q);
                UV along{(1.-t)*u0+t*u1, (1.-t)*v0+t*v1};
                if (!inside(p) || std::hypot(p.first-along.first,p.second-along.second) >
                    .5*std::hypot(u1-u0,v1-v0)) p = along;
                if (inside(p)) add(p,q,strength/5.);
                else require(net->Value(p.first,p.second).Distance(q)<tol, "Guide runs outside the sheet");
            }
        }
    }
}

TopoDS_Face fit_interior(const TopoDS_Wire& loop, const double* p, const std::vector<gp_Pnt>& points,
                         const double* guides, double influence, double& error, const Inputs* network) {
    const size_t count = size_t(p[0]);
    Net net = fitted_perimeter(loop, p+3);
    // Invert the actual 3D sheet. Its normal may turn through more than 90
    // degrees, even when the surface is regular everywhere.
    constexpr int divisions = 16;
    std::array<gp_Pnt, divisions*divisions> grid;
    for (int i = 0; i < divisions; ++i)
        for (int j = 0; j < divisions; ++j)
            grid[i*divisions+j] = net->Value((i+.5)/divisions, (j+.5)/divisions);

    double lengthU = 0., lengthV = 0.;
    for (int i = 1; i < divisions; ++i) {
        for (int j : {0, divisions-1}) {
            lengthU += grid[i*divisions+j].Distance(grid[(i-1)*divisions+j]);
            lengthV += grid[j*divisions+i].Distance(grid[j*divisions+i-1]);
        }
    }
    const double aspect = std::clamp(lengthV/std::max(lengthU,tol), .125, 8.);
    auto locate = [&](const gp_Pnt& target) {
        const auto seed = std::min_element(grid.begin(), grid.end(), [&](const gp_Pnt& a, const gp_Pnt& b) {
            return a.SquareDistance(target) < b.SquareDistance(target);
        }) - grid.begin();
        double u = (seed/divisions+.5)/divisions, v = (seed%divisions+.5)/divisions;
        for (int step = 0; step < 32; ++step) {
            gp_Pnt location;
            gp_Vec du, dv;
            net->D1(u, v, location, du, dv);
            const gp_Vec delta(location, target);
            if (delta.SquareMagnitude() < 1e-20) break;
            const auto normal = du.Crossed(dv);
            const double det = normal.SquareMagnitude();
            if (det <= 1e-18*du.SquareMagnitude()*dv.SquareMagnitude()) break;
            const double su = delta.Crossed(dv).Dot(normal)/det;
            const double sv = du.Crossed(delta).Dot(normal)/det;
            double scale = 1.;
            while (scale > 1e-6) {
                const double a = std::clamp(u + su*scale, 0., 1.);
                const double b = std::clamp(v + sv*scale, 0., 1.);
                if (std::abs(a-u)+std::abs(b-v) < 1e-12) return std::pair{u,v};
                if (net->Value(a,b).SquareDistance(target) < delta.SquareMagnitude()) {
                    u = a;
                    v = b;
                    break;
                }
                scale *= .5;
            }
            if (scale <= 1e-6) break;
        }
        return std::pair{u,v};
    };

    std::vector<FitSample> samples;
    if (network) network_samples(*network,loop,net,points,locate,samples);
    else for (size_t i = 0; i < points.size(); ++i) {
        const auto& q = points[i];
        auto [u,v] = locate(q);
        gp_Pnt base;
        gp_Vec du,dv;
        net->D1(u,v,base,du,dv);
        const auto normal = du.Crossed(dv);
        const auto delta = gp_Vec(base,q);
        const double distance = delta.Magnitude();
        const double* guide = guides ? guides + 4*(count+i) : nullptr;
        const double confidence = guide ? influence * guide[3] : 0.;
        const bool atRim = u <= 1e-10 || u >= 1.-1e-10 || v <= 1e-10 || v >= 1.-1e-10;
        if (atRim) {
            // A rounded lip can extend past its rim. Distinguish that case
            // from a pick continuing straight off the edge of a flat panel.
            const double alignment = confidence > 0. && normal.Magnitude() > 0.
                ? std::abs(normal.Dot(gp_Vec(guide[0],guide[1],guide[2]))) / normal.Magnitude() : 1.;
            if (distance <= tol || (alignment > .985 && std::abs(normal.Dot(delta)) < .85*distance*normal.Magnitude()))
                throw std::invalid_argument("Surface point " + std::to_string(i+1) +
                    " lies on or beyond the rim. Move it or adjust the boundary");
        }
        // Give a returning lip space in the parameter domain. At the rim use
        // distances to opposite sides instead of collapsing picks to u/v=0.
        const auto across = [&](double t, const gp_Pnt& a, const gp_Pnt& b) {
            const double da = q.Distance(a), db = q.Distance(b);
            const double nearestDistance = std::min(da,db);
            if (nearestDistance <= tol) return t;
            const double blend = std::clamp(2.*distance/nearestDistance - 1., 0., 1.);
            return t + blend*(da/(da+db)-t);
        };
        const double newU = across(u, net->Value(0,v), net->Value(1,v));
        v = across(v, net->Value(u,0), net->Value(u,1));
        u = newU;
        if (!(u > 0 && u < 1 && v > 0 && v < 1))
            throw std::invalid_argument("Surface point " + std::to_string(i+1) + " coincides with the boundary");
        samples.push_back({u,v,q.XYZ() - net->Value(u,v).XYZ()});
    }
    // A guide specifies a plane, with no prescribed speed or curvature.
    // Penalize n.Su and n.Sv at the pick. Along a fixed edge only the
    // derivative across the edge has free poles.
    if (guides && influence > 0.) {
        for (size_t i = 0; i < count + points.size(); ++i) {
            const auto* g = guides + 4*i;
            const double weight = 24.*influence*g[3];
            if (weight <= 0.) continue;
            double u, v;
            if (i < count) {
                const auto* marker = p+3+4*i;
                if (marker[3]) continue;
                std::tie(u,v) = locate(gp_Pnt(marker[0],marker[1],marker[2]));
            } else {
                u = samples[i-count].u;
                v = samples[i-count].v;
            }
            const gp_XYZ normal(g[0],g[1],g[2]);
            gp_Pnt q;
            gp_Vec du,dv;
            net->D1(u,v,q,du,dv);
            if (v > 0. && v < 1.) samples.push_back({u,v,du.Reversed().XYZ(),normal,weight*aspect,1,0});
            if (u > 0. && u < 1.) samples.push_back({u,v,dv.Reversed().XYZ(),normal,weight/aspect,0,1});
        }
    }
    // Fit a smooth displacement field independently of the perimeter knots.
    // A very narrow knot span or a sharp corner must not introduce a ridge
    // through the fitted samples. The field vanishes on all four sides.
    Net field = displacement_field();
    // A coarse field can satisfy every pick by introducing a local fold.
    // Retry with more freedom before reporting that the fit is ambiguous.
    auto regular = [&]() {
        std::array<gp_Vec,32> row;
        for (int i = 0; i < 32; ++i)
            for (int j = 0; j < 32; ++j) {
                const double u = (i+.5)/32, v = (j+.5)/32;
                gp_Pnt q;
                gp_Vec du,dv,fu,fv;
                net->D1(u,v,q,du,dv);
                field->D1(u,v,q,fu,fv);
                du += fu;
                dv += fv;
                const auto normal = du.Crossed(dv);
                if (normal.SquareMagnitude() <= 1e-18*du.SquareMagnitude()*dv.SquareMagnitude()
                    || (i && row[j].Dot(normal) <= 0.) || (j && row[j-1].Dot(normal) <= 0.)) return false;
                row[j] = normal;
            }
        return true;
    };
    Net candidate;
    int folds = 0;
    for (int k = 1; ; k *= 2) {
        // Leave room to adjust slopes around each pick. A nearly determined
        // coarse grid can hit every point and oscillate badly between them.
        const auto minCells = std::max(2*points.size(), network ? samples.size()/2 : size_t(0));
        if (k >= 4 && (k == 64 || size_t(k*k) >= minCells) &&
            fit_displacements(field,net,samples,aspect,p[1])) {
            if (regular()) break;
            if (network) {
                // Keep a solved field if a finer fit fails. The final sheet
                // gets a separate geometric check, including any offset.
                if (folds >= 2 || k == 64) break;
                candidate = Handle(Geom_BSplineSurface)::DownCast(field->Copy());
            }
            require(++folds < 3 && k <= 32, "The fit folds back on itself. Adjust the boundary or add points along the bend");
        }
        if (k == 64 && !candidate.IsNull()) {
            field = candidate;
            break;
        }
        require(k <= 32, "Cannot meet the interior tolerance. Check for conflicting points");
        for (int i = 0; i < k; ++i) {
            field->InsertUKnot((i+.5)/k, 1, 1e-10, false);
            field->InsertVKnot((i+.5)/k, 1, 1e-10, false);
        }
    }
    add_displacement(net, field);
    // The corresponding point on the finished sheet bounds the closest
    // distance, even when a global extrema search misses a narrow knot span.
    error = 0.;
    for (size_t i = 0; i < points.size(); ++i) {
        const double deviation = points[i].Distance(net->Value(samples[i].u, samples[i].v));
        if (!samples[i].soft) require(deviation <= p[1], "Surface point deviation exceeds the interior tolerance");
        error = std::max(error, deviation);
    }
    return BRepBuilderAPI_MakeFace(net, tol).Face();
}

using Positions = std::vector<std::array<double,3>>;
void send_fit(const Inputs& in, int kind, const Positions& points) {
    if (in.fit_context && !points.empty())
        in.fit_sink(in.fit_context,kind,points.data(),points.size());
}
std::array<double,3> xyz(const gp_Pnt& p) { return {p.X(),p.Y(),p.Z()}; }

// A generated clamped panel often has an exact copy of a boundary row
// as its 3D edge. Identical bases bound the gap over the entire interval
// by the largest pole difference, even across very short knot intervals.
bool matches_panel_row(const TopoDS_Face& face, const TopoDS_Edge& edge) {
    double a,b,lo,hi;
    auto net=Net::DownCast(BRep_Tool::Surface(face));
    auto c=Spline::DownCast(BRep_Tool::Curve(edge,a,b));
    auto line=Handle(Geom2d_Line)::DownCast(BRep_Tool::CurveOnSurface(edge,face,lo,hi));
    if (net.IsNull() || c.IsNull() || line.IsNull() || a!=0. || b!=1. || lo!=a || hi!=b ||
        c->IsRational() || net->IsURational() || net->IsVRational()) return false;
    const auto origin=line->Location();
    const auto dir=line->Direction();
    const bool alongU=dir.X()==1. && dir.Y()==0. && origin.X()==0.;
    if (!alongU && !(dir.Y()==1. && dir.X()==0. && origin.Y()==0.)) return false;
    const double t=alongU ? origin.Y() : origin.X();
    if (t!=0. && t!=1.) return false;
    auto row=Spline::DownCast(alongU ? net->VIso(t) : net->UIso(t));
    if (row.IsNull() || c->Degree()!=row->Degree() || c->NbKnots()!=row->NbKnots() ||
        c->NbPoles()!=row->NbPoles() || c->IsPeriodic() || row->IsPeriodic()) return false;
    for (int i=1; i<=c->NbKnots(); ++i)
        if (c->Knot(i)!=row->Knot(i) || c->Multiplicity(i)!=row->Multiplicity(i)) return false;
    for (int i=1; i<=c->NbPoles(); ++i)
        if (c->Pole(i).Distance(row->Pole(i))>patch_tolerance) return false;
    return true;
}

TopoDS_Face finish_fit(const TopoDS_Face& result, double distance, const std::array<double,4>* trim = nullptr,
                       const Inputs* in = nullptr) {
    for (TopExp_Explorer it(result, TopAbs_EDGE); it.More(); it.Next()) {
        const auto edge=TopoDS::Edge(it.Current());
        if (in && in->body_count && matches_panel_row(result,edge)) continue;
        BRepLib_CheckCurveOnSurface check(edge, result);
        check.Perform();
        if (check.IsDone() && check.MaxDistance()<=patch_tolerance) continue;
        require(in && in->body_count,"Cannot preserve the G0 boundary within 0.000001 mm");
        const BRepAdaptor_Curve c(edge);
        const double parameter=check.IsDone() ? check.MaxParameter() : (c.FirstParameter()+c.LastParameter())*.5;
        send_fit(*in,2,{xyz(c.Value(parameter))});
        require(check.IsDone(),"Could not verify the marked panel edge. Check nearby guide ends and short boundary spans");
        throw std::invalid_argument("The panel edge exceeds the G0 tolerance of 0.000001 mm");
    }
    if (distance != 0.) {
        auto base = BRep_Tool::Surface(result);
        Handle(Geom_OffsetSurface) offset = new Geom_OffsetSurface(base,distance);
        // At an artificial corner of a smooth loop the two rim tangents
        // are collinear. Its normal is undefined there. Bound the exact
        // offset at the one-sided limit, within the rim tolerance on the base.
        double uTrim[] = {0.,0.}, vTrim[] = {0.,0.};
        if (trim) {
            uTrim[0] = (*trim)[0];
            uTrim[1] = (*trim)[1];
            vTrim[0] = (*trim)[2];
            vTrim[1] = (*trim)[3];
        } else for (int i=0; i<2; ++i) for (int j=0; j<2; ++j) {
            gp_Pnt q;
            gp_Vec u,v;
            base->D1(i,j,q,u,v);
            if (u.Crossed(v).SquareMagnitude() > 1e-18*u.SquareMagnitude()*v.SquareMagnitude()) continue;
            const double trim = std::min(1e-6, patch_tolerance/(u.Magnitude()+v.Magnitude()));
            uTrim[i] = uTrim[i] ? std::min(uTrim[i],trim) : trim;
            vTrim[j] = vTrim[j] ? std::min(vTrim[j],trim) : trim;
        }
        BRepBuilderAPI_MakeFace make(offset,uTrim[0],1.-uTrim[1],vTrim[0],1.-vTrim[1],tol);
        require(make.IsDone(), "Cannot build the offset sheet");
        return make.Face();
    }
    return result;
}

TopoDS_Face fit_mesh_surface(const Inputs& in, bool curved, bool network) {
    const auto* p = in.values;
    require(in.count >= 15, "Pick at least three boundary points");
    const size_t count = size_t(p[0]), interior = size_t(p[2]);
    const size_t end = 3 + 4*count + 3*interior;
    require(count >= 3 && end <= in.count, "Missing boundary points");
    const auto loop = mesh_loop(p + 3, count);
    if (!curved) {
        BRepBuilderAPI_MakeFace make(loop, true);
        require(make.IsDone(), "Cannot trim the fitted plane with this boundary");
        return make.Face();
    }

    if (network)
        require(in.count >= end+2+2*interior, "Missing guide settings");
    else
        require(interior && (in.count == end+1 || in.count == end+1+4*(count+interior)),
                "Missing surface points or local measurements");
    std::vector<gp_Pnt> points;
    for (size_t j = 3 + 4*count; j < end; j += 3)
        points.emplace_back(p[j], p[j+1], p[j+2]);
    double error;
    const auto result = fit_interior(loop, p, points, network || in.count == end+1 ? nullptr : p+end+1,
                                     network ? 0. : p[end], error, network ? &in : nullptr);
    if (in.max_point_error) *in.max_point_error = error;
    return finish_fit(result, network ? p[end+1] : 0.);
}

// All fit panels have rectangular trim bounds. On failure, sample every
// panel so the full draft remains available for editing.
void sample_fit(const Inputs& in, const TopoDS_Face& sheet, bool draft = false) {
    const auto surface = BRep_Tool::Surface(sheet);
    const auto offset = Handle(Geom_OffsetSurface)::DownCast(surface);
    double u0,u1,v0,v1;
    BRepTools::UVBounds(sheet,u0,u1,v0,v1);
    constexpr int n = 32;
    const double du = (u1-u0)/n, dv = (v1-v0)/n;
    auto cell = [&](Positions& triangles, int i, int j) {
        const double u = u0+i*du, v = v0+j*dv;
        const auto a = xyz(surface->Value(u,v)), b = xyz(surface->Value(u+du,v));
        const auto c = xyz(surface->Value(u+du,v+dv)), d = xyz(surface->Value(u,v+dv));
        triangles.insert(triangles.end(),{a,b,c,a,c,d});
    };
    if (draft) {
        Positions triangles;
        for (int i=0; i<n; ++i) for (int j=0; j<n; ++j) cell(triangles,i,j);
        send_fit(in,0,triangles);
        return;
    }
    struct Sample {
        double u, v;
        gp_Pnt point;
        gp_Vec normal;
        double scale;
    };
    auto sample = [&](double u, double v) {
        gp_Pnt p;
        gp_Vec a,b;
        surface->D1(u,v,p,a,b);
        return Sample{u,v,p,a.Crossed(b),a.Magnitude()*b.Magnitude()};
    };
    Positions bends, collapsed, reversed;
    auto inspect = [&](Sample a, Sample b) {
        if (a.normal.Dot(b.normal) > 0. || a.normal.Magnitude() <= 1e-9*a.scale ||
            b.normal.Magnitude() <= 1e-9*b.scale) return false;
        // Bisect only across an unresolved flip. At a collapse the area
        // element vanishes, even if one derivative goes to zero by itself.
        const double scale = std::min(a.normal.Magnitude(),b.normal.Magnitude());
        for (int k = 0; k < 40; ++k) {
            const auto m = sample((a.u+b.u)*.5,(a.v+b.v)*.5);
            if (m.normal.Magnitude() <= 1e-9*std::max(scale,m.scale)) {
                collapsed.push_back(xyz(m.point));
                return false;
            }
            if (a.normal.Dot(m.normal) <= 0.) b = m;
            else if (m.normal.Dot(b.normal) <= 0.) a = m;
            else break;
        }
        return true;
    };
    std::array<Sample,n> row;
    std::array<bool,n*n> tight{};
    // Sample strictly inside the domain. Smooth boundary arcs may have
    // collinear tangents at the four artificial corners of the patch.
    for (int i=0; i<n; ++i) for (int j=0; j<n; ++j) {
        const auto s = sample(u0+(i+.5)*du,v0+(j+.5)*dv);
        if (s.normal.Magnitude() <= 1e-9*s.scale)
            collapsed.push_back(xyz(s.point));
        if (i && inspect(row[j],s)) tight[(i-1)*n+j] = tight[i*n+j] = true;
        if (j && inspect(row[j-1],s)) tight[i*n+j-1] = tight[i*n+j] = true;
        row[j] = s;
        if (!offset.IsNull()) {
            gp_Pnt q;
            gp_Vec a,b;
            offset->BasisSurface()->D1(s.u,s.v,q,a,b);
            if (a.Crossed(b).Dot(s.normal) <= 0.) cell(reversed,i,j);
        }
    }

    if (!reversed.empty()) {
        send_fit(in,4,reversed);
        throw std::invalid_argument("The offset reverses the sheet in the red areas. Reduce the offset");
    }
    if (!collapsed.empty()) {
        send_fit(in,2,collapsed);
        throw std::invalid_argument("The surface collapses at the red markers. Adjust the nearby guides or boundary");
    }
    for (int i=0; i<n; ++i) for (int j=0; j<n; ++j)
        if (tight[i*n+j]) cell(bends,i,j);
    send_fit(in,1,bends);
}

// The cache belongs to one session's current guide preview. Compare exact
// spline data after computing the network constraints, so a change can
// propagate across a junction without relying on row or column numbers.
using PanelKey = std::vector<double>;
using Float3 = std::array<float,3>;
struct GuidePatch {
    Net net;
    unsigned id = 0;
    double offset = 0.;
    std::array<double,4> trim{};
    std::vector<Float3> positions, normals;
    Bnd_Box bounds;
    bool reversed = false;
};
struct CheckedFace {
    std::string brep;
    std::vector<int> topology;
    Bnd_Box bounds;
    double area = 0.;
    Positions bends;
};
struct GuideCache {
    std::vector<CheckedFace> validated;
    std::map<PanelKey,GuidePatch> patches;
    std::vector<TopoDS_Shape> supports;
    unsigned next = 1;
};

TopoDS_Shape validate_network(const Inputs& in, const TopoDS_Shape& part) {
    std::vector<TopoDS_Face> faces;
    for (TopExp_Explorer it(part,TopAbs_FACE); it.More(); it.Next())
        faces.push_back(TopoDS::Face(it.Current()));
    require(!faces.empty(), "Expected a fitted sheet");
    auto* cache = in.guide_cache ? static_cast<GuideCache*>(*in.guide_cache) : nullptr;
    const size_t count = faces.size();
    if (count > 1024) cache = nullptr;
    bool reuse = cache && cache->validated.size() == count;
    std::vector<CheckedFace> next(count);
    std::vector<size_t> dirty;
    TopTools_IndexedMapOfShape shared;
    size_t bytes = 0;
    for (size_t i=0; i<count; ++i) {
        auto& entry = next[i];
        if (cache) {
            // Compare exact post-sewing surfaces, pcurves, trims and tolerances.
            // Local face records alone cannot detect newly split shared edges.
            std::ostringstream stream(std::ios::out | std::ios::binary);
            try {
                BinTools::Write(faces[i],stream,false,false,BinTools_FormatVersion_CURRENT);
                entry.brep = stream.str();
            } catch (const Standard_Failure&) {
                // A missing comparison key disables reuse, never validation.
            }
            bytes += entry.brep.size();
            if (!stream.good() || entry.brep.empty() || bytes > 32*1024*1024) {
                cache->validated.clear();
                cache = nullptr;
                reuse = false;
            }
            for (auto type : {TopAbs_EDGE,TopAbs_VERTEX})
                for (TopExp_Explorer it(faces[i],type); it.More(); it.Next())
                    entry.topology.push_back(shared.Add(it.Current()));
            if (reuse) {
                auto& prior = cache->validated[i];
                if (prior.brep == entry.brep && prior.topology == entry.topology) {
                    entry = std::move(prior);
                    continue;
                }
            }
        }
        dirty.push_back(i);
    }
    // Workers never call the Rust sink. Collect diagnostics in face order,
    // including warnings from faces which survived several unvalidated drafts.
    struct Result { std::exception_ptr error; int kind = 1; };
    std::vector<Result> results(count);
    auto inspect = [&](int k) {
        const auto i = dirty[k];
        auto& entry = next[i];
        auto& result = results[i];
        try {
            Inputs local = in;
            std::pair<int*,Positions*> sink{&result.kind,&entry.bends};
            local.fit_context = &sink;
            local.fit_sink = [](void* ctx, int kind, const std::array<double,3>* data, size_t n) {
                auto& target = *static_cast<std::pair<int*,Positions*>*>(ctx);
                *target.first = kind;
                target.second->assign(data,data+n);
            };
            sample_fit(local,faces[i]);
            entry.area = area(faces[i]);
            try {
                BRepBndLib::Add(faces[i],entry.bounds,false);
                entry.bounds.Enlarge(patch_tolerance);
                if (entry.bounds.IsVoid()) entry.bounds.SetWhole();
            } catch (const Standard_Failure&) {
                entry.bounds.SetWhole();
            }
        } catch (...) { result.error = std::current_exception(); }
    };
#ifndef __EMSCRIPTEN__
    if (dirty.size() >= 4 && pamat::parallel_enabled())
        OSD_Parallel::For(0,static_cast<int>(dirty.size()),inspect);
    else
#endif
        for (size_t k=0; k<dirty.size(); ++k) inspect(static_cast<int>(k));
    double total = 0.;
    try {
        for (size_t i=0; i<count; ++i) {
            send_fit(in,results[i].kind,next[i].bends);
            if (results[i].error) std::rethrow_exception(results[i].error);
            total += next[i].area;
        }
    } catch (const std::invalid_argument&) {
        for (const auto& face : faces) sample_fit(in,face,true);
        throw;
    }
    TopoDS_Shape local;
    if (reuse && !dirty.empty()) {
        BRep_Builder builder;
        TopoDS_Compound candidates;
        builder.MakeCompound(candidates);
        size_t included = 0;
        for (size_t i=0; i<count; ++i) {
            if (next[i].bounds.IsVoid() || next[i].bounds.IsOpen()) { reuse=false; break; }
            // Include even remote folds. The display mesh is not a bound.
            if (std::any_of(dirty.begin(),dirty.end(),[&](size_t j) {
                return i==j || !next[i].bounds.IsOut(next[j].bounds);
            })) {
                builder.Add(candidates,faces[i]);
                ++included;
            }
        }
        if (included == count) reuse=false;
        local = candidates;
    }
    try {
        auto checked = classify(part,false,nullptr,0,reuse ? &local : nullptr,total);
        if (cache) cache->validated = std::move(next);
        return checked;
    } catch (const Standard_Failure&) {
        for (const auto& face : faces) sample_fit(in,face,true);
        throw std::invalid_argument("Cannot validate the fitted sheet. Check the boundary and guides");
    } catch (const std::invalid_argument&) {
        for (const auto& face : faces) sample_fit(in,face,true);
    }
    // A rejected sheet still needs exact intersection traces. Each row owns
    // its output so scheduling cannot reorder the displayed paths.
    std::vector<std::vector<Positions>> traces(count);
    auto trace = [&](size_t i, size_t j) {
        if (next[i].bounds.IsOut(next[j].bounds)) return;
        const auto surface = BRep_Tool::Surface(faces[i]), other = BRep_Tool::Surface(faces[j]);
        double u0,u1,v0,v1,x0,x1,y0,y1;
        BRepTools::UVBounds(faces[i],u0,u1,v0,v1);
        BRepTools::UVBounds(faces[j],x0,x1,y0,y1);
        // The general topology check includes self-intersections. Recover
        // the two parameter traces only for a rejected sheet, and verify
        // that distinct locations really coincide on the trimmed surface.
        IntTools_FaceFace check;
        check.SetParameters(true,true,true,tol);
        try {
            check.Perform(faces[i],faces[j]);
        } catch (const Standard_Failure&) {
            return;
        }
        if (check.IsDone()) for (const auto& line : check.Lines()) {
            double first,last;
            gp_Pnt start,end;
            const auto a = line.FirstCurve2d(), b = line.SecondCurve2d();
            if (a.IsNull() || b.IsNull() || !line.Bounds(first,last,start,end) ||
                !std::isfinite(first) || !std::isfinite(last) || first >= last ||
                !std::isfinite(line.Tolerance())) continue;
            // Each trace can deviate from the common 3D curve by the
            // reported approximation tolerance, in opposite directions.
            const double tolerance = std::max(tol,line.Tolerance());
            Positions path;
            auto flush = [&]() {
                if (path.size() > 1) traces[i].push_back(std::move(path));
                path.clear();
            };
            for (int k=0; k<=64; ++k) {
                const double t = first+(last-first)*k/64.;
                const auto p = a->Value(t), q = b->Value(t);
                // A shared edge can lie on any side of either panel.
                const bool distinct = i==j ? p.Distance(q)>tol :
                    (p.X()>u0+tol && p.X()<u1-tol && p.Y()>v0+tol && p.Y()<v1-tol) ||
                    (q.X()>x0+tol && q.X()<x1-tol && q.Y()>y0+tol && q.Y()<y1-tol);
                if (distinct && p.X()>=u0-tol && p.X()<=u1+tol && p.Y()>=v0-tol && p.Y()<=v1+tol &&
                    q.X()>=x0-tol && q.X()<=x1+tol && q.Y()>=y0-tol && q.Y()<=y1+tol) {
                    const auto point = line.Curve()->Value(t);
                    if (point.Distance(surface->Value(p.X(),p.Y())) <= tolerance &&
                        point.Distance(other->Value(q.X(),q.Y())) <= tolerance) {
                        path.push_back(xyz(point));
                        continue;
                    }
                }
                flush();
            }
            flush();
        }
    };
    auto traceRow = [&](int row) {
        const size_t i = row;
        for (size_t j=i; j<count; ++j) trace(i,j);
    };
#ifndef __EMSCRIPTEN__
    if (count >= 4 && pamat::parallel_enabled())
        OSD_Parallel::For(0,static_cast<int>(count),traceRow);
    else
#endif
        for (size_t i=0; i<count; ++i) traceRow(static_cast<int>(i));
    bool crossed = false;
    for (const auto& row : traces) for (const auto& path : row) {
        send_fit(in,3,path);
        crossed = true;
    }
    throw std::invalid_argument(crossed
        ? "The sheet intersects itself along the red lines. Adjust the nearby guides or boundary"
        : "Cannot validate the fitted sheet. Check the boundary and guides");
}

// Append trimmed pieces without resampling. Matching derivative lengths
// keeps the smooth Catmull-Rom spans C1, with knots at deliberate corners.
Spline joined_spline(const std::vector<Spline>& pieces) {
    require(!pieces.empty(), "The guide must divide the rim into two arcs");
    GeomConvert_CompCurveToBSplineCurve side(pieces.front());
    for (size_t i=1; i<pieces.size(); ++i)
        require(side.Add(pieces[i],1e-10,true,true,1), "Could not join the guide or rim");
    auto spline = side.BSplineCurve();
    NCollection_Array1<double> knots(spline->Knots());
    BSplCLib::Reparametrize(0.,1.,knots);
    spline->SetKnots(knots);
    return spline;
}

// In both panels U goes from the start to the end of the guide. V goes
// from the guide to the outer rim. The two short sides start at V = 0.
using Rim = std::array<Spline,3>;
Rim guide_rim(const std::vector<Spline>& edges, double from, double to, bool reverse, int sections = 3) {
    if (to <= from) to += edges.size();
    std::vector<Spline> pieces;
    for (size_t i=size_t(from); i<to; ++i) {
        const double a = std::max(0.,from-i), b = std::min(1.,to-i);
        if (b-a <= 1e-12) continue;
        auto piece = Handle(Geom_BSplineCurve)::DownCast(edges[i%edges.size()]->Copy());
        piece->Segment(a,b);
        if (reverse) piece->Reverse();
        pieces.push_back(piece);
    }
    if (reverse) std::reverse(pieces.begin(),pieces.end());
    if (sections == 1) return {joined_spline(pieces)};
    // Favor actual corners, then pronounced turns. For a featureless
    // arc use its midpoint (one corner) or quarter points (two corners).
    std::vector<double> lengths{0.};
    std::vector<std::pair<double,double>> turns;
    for (size_t i=0; i<pieces.size(); ++i) {
        auto& curve = pieces[i];
        const auto chord = gp_Vec(curve->StartPoint(),curve->EndPoint());
        require(chord.Magnitude() > tol, "Move the guide ends farther from each other or the nearest rim point");
        if (i) {
            const auto& prev = pieces[i-1];
            const auto a = prev->DN(prev->LastParameter(),1);
            const auto b = curve->DN(curve->FirstParameter(),1);
            const double turn = gp_Vec(prev->StartPoint(),prev->EndPoint()).Angle(chord);
            if (a.Angle(b) > 1e-5 || turn > .8)
                turns.emplace_back(a.Angle(b) > 1e-5 ? 4.+turn : turn,lengths.back());
        }
        lengths.push_back(lengths.back()+chord.Magnitude());
    }
    const double length = lengths.back();
    require(length > tol, "Choose distinct guide endpoints");
    std::sort(turns.rbegin(), turns.rend());
    double a = .25*length, b = .75*length;
    if (turns.size() >= 2) {
        a = std::min(turns[0].second,turns[1].second);
        b = std::max(turns[0].second,turns[1].second);
    } else if (!turns.empty()) {
        if (turns[0].second <= .5*length) a = turns[0].second;
        else b = turns[0].second;
    }
    auto section = [&](double lo, double hi) {
        std::vector<Spline> spans;
        for (size_t i=0; i<pieces.size(); ++i) {
            const double x = std::max(lo,lengths[i]), y = std::min(hi,lengths[i+1]);
            if (y <= x) continue;
            auto span = Handle(Geom_BSplineCurve)::DownCast(pieces[i]->Copy());
            const double start = span->FirstParameter();
            const double scale = (span->LastParameter()-start)/(lengths[i+1]-lengths[i]);
            span->Segment(start+(x-lengths[i])*scale,start+(y-lengths[i])*scale);
            spans.push_back(span);
        }
        return joined_spline(spans);
    };
    if (sections == 2) {
        const double corner = turns.empty() ? length*.5 : turns.front().second;
        return {section(0.,corner),section(corner,length)};
    }
    Rim rim{section(0.,a),section(a,b),section(b,length)};
    rim[2]->Reverse();
    return rim;
}

Spline network_field(const gp_Vec* d, bool turn, const gp_Vec& middle, double width=0.) {
    const double speed = width>0. ? width : std::sqrt(d[0].Magnitude()*d[1].Magnitude());
    const int n = turn ? 5 : 4;
    NCollection_Array1<gp_Pnt> poles(1,2*n);
    NCollection_Array1<double> knots(1,n);
    NCollection_Array1<int> mult(1,n);
    for (int i=1; i<=n; ++i) {
        const auto v = i==1 ? d[0] : i==n ? d[1] : i==2 ? d[0].Normalized()*speed :
                       i==n-1 ? d[1].Normalized()*speed : middle*speed;
        poles(2*i-1) = poles(2*i) = gp_Pnt(v.XYZ());
        knots(i) = i==1 ? 0. : i==n ? 1. : i==2 ? .2 : i==n-1 ? .8 : .5;
        mult(i) = i==1 || i==n ? 4 : 2;
    }
    return new Geom_BSplineCurve(poles,knots,mult,3);
}

// Both sides share a direction field across the guide. Vary the speed
// independently on either side while matching the rim derivatives exactly.
Spline guide_derivative(const Inputs& in, const Spline& guide, const Rim& rim, const Rim& other, bool linked) {
    gp_Vec ends[2];
    double speed[2];
    for (int k=0; k<2; ++k) {
        const auto d = rim[k*2]->DN(0.,1);
        const auto opposite = other[k*2]->DN(0.,1);
        if (d.Magnitude()<=tol || opposite.Magnitude()<=tol || !d.IsOpposite(opposite,1e-7)) {
            send_fit(in,2,{xyz(guide->Value(k))});
            throw std::invalid_argument("G1 needs a smooth rim at the red marker. Move the guide end or choose G0");
        }
        ends[k] = d.Normalized();
        speed[k] = d.Magnitude();
    }
    gp_Vec across(other[1]->Value(.5),rim[1]->Value(.5));
    const auto tangent = guide->DN(.5,1).Normalized();
    across -= tangent*across.Dot(tangent);
    if (across.Magnitude() <= tol) across = ends[0]+ends[1];
    if (across.Magnitude()<=tol) {
        send_fit(in,2,{xyz(guide->Value(.5))});
        throw std::invalid_argument("Cannot determine G1 at the red marker. Adjust the boundary or choose G0");
    }
    if (linked) {
        const gp_Vec d[]{ends[0]*speed[0],ends[1]*speed[1]};
        // Use the same tangent plane on both sides, but only this panel's
        // projected width to set the reach of its derivative in the middle.
        across.Normalize();
        const double width=gp_Vec(guide->Value(.5),rim[1]->Value(.5)).Dot(across);
        const double scale=std::sqrt(speed[0]*speed[1]);
        return network_field(d,true,across,std::clamp(width,.25*scale,scale));
    }
    const auto middle = across.Normalized()*2. - (ends[0]+ends[1])*.5;
    NCollection_Array1<gp_Pnt> poles(1,4);
    poles(1) = gp_Pnt(ends[0].XYZ()*speed[0]);
    poles(2) = gp_Pnt((middle*(2.*speed[0])+ends[0]*speed[1]).XYZ()/3.);
    poles(3) = gp_Pnt((middle*(2.*speed[1])+ends[1]*speed[0]).XYZ()/3.);
    poles(4) = gp_Pnt(ends[1].XYZ()*speed[1]);
    return GeomConvert::CurveToBSplineCurve(new Geom_BezierCurve(poles));
}

// A wide panel and a tapered return can share a short guide. Extending
// the guide derivative over the entire Coons blend can invert the return.
// Relax only free poles on the nonuniform Greville grid. Leave v=0 and
// its first inward row fixed so both position and G1 survive the solve.
void fair_strip(const Net& panel) {
    constexpr int divisions=12;
    for (int j=1; j<divisions; ++j) {
        panel->InsertUKnot(double(j)/divisions,1,1e-10,false);
        panel->InsertVKnot(double(j)/divisions,1,1e-10,false);
    }
    const int m=panel->NbUPoles(),n=panel->NbVPoles();
    const double length=panel->Value(0.,.5).Distance(panel->Value(1.,.5));
    const double width=panel->Value(.5,0.).Distance(panel->Value(.5,1.));
    if (length<=tol || width<=tol) return;
    auto weights=[](const auto& knots, int i, double scale) {
        const double a=(knots(i+3)-knots(i))*scale;
        const double b=(knots(i+4)-knots(i+1))*scale;
        return std::array<double,2>{1./(a*(a+b)),1./(b*(a+b))};
    };
    for (int pass=0; pass<120; ++pass) {
        for (int i=2; i<m; ++i) {
            // Bias the interpolation toward the path from guide to cap
            // so the two long sides don't pull a concave cap inside out.
            const auto u=weights(panel->UKnotSequence(),i,4.*length);
            for (int j=3; j<n; ++j) {
                const auto v=weights(panel->VKnotSequence(),j,width);
                const auto q=(panel->Pole(i-1,j).XYZ()*u[0]+panel->Pole(i+1,j).XYZ()*u[1]+
                              panel->Pole(i,j-1).XYZ()*v[0]+panel->Pole(i,j+1).XYZ()*v[1])/(u[0]+u[1]+v[0]+v[1]);
                panel->SetPole(i,j,gp_Pnt(q));
            }
        }
    }
}

// The first two curves run in +U (bottom, top), the others in +V
// (left, right). A supplied transverse derivative fixes that seam's
// tangent plane. Each panel refines its own copies of the shared curves.
using Sides = std::array<Spline,4>;
Net guide_panel(Sides sides, Sides slopes, double smoothing, bool strip) {
    int locked = 0;
    for (int k=0; k<4; ++k) {
        sides[k] = Spline::DownCast(sides[k]->Copy());
        if (!slopes[k].IsNull()) {
            slopes[k] = Spline::DownCast(slopes[k]->Copy());
            locked |= 1<<k;
        }
    }
    for (int k : {0,2}) {
        auto& base = sides[k];
        for (auto curve : {sides[k+1],slopes[k],slopes[k+1]})
            if (!curve.IsNull()) base->InsertKnots(curve->Knots(),curve->Multiplicities(),1e-12,false);
        for (auto curve : {sides[k+1],slopes[k],slopes[k+1]}) if (!curve.IsNull()) {
            curve->InsertKnots(base->Knots(),base->Multiplicities(),1e-12,false);
            require(base->NbPoles()==curve->NbPoles(), "Cannot align the guide and rim knots");
        }
    }
    // Cubic B-spline coefficients for t, t(1-t)^2 and t^2(t-1).
    // An unconstrained end retains the linear Coons blend.
    auto weights = [&](int axis, int i) {
        const auto& knots = sides[axis]->KnotSequence();
        const double a = knots(i+1), b = knots(i+2), c = knots(i+3);
        const double t = (a+b+c)/3., t2 = (a*b+b*c+c*a)/3., t3 = a*b*c;
        const double start = slopes[2-axis].IsNull() ? 0. : t-2*t2+t3;
        const double end = slopes[3-axis].IsNull() ? 0. : t3-t2;
        return std::array<double,4>{1-t+start+end,t-start-end,start,end};
    };
    const int m = sides[0]->NbPoles(), n = sides[2]->NbPoles();
    NCollection_Array2<gp_Pnt> poles(1,m,1,n);
    for (int j=1; j<=n; ++j) {
        const auto v = weights(2,j);
        // Subtract the corner data counted in both interpolants. The
        // network derivative curves have zero twist at both ends.
        gp_XYZ residual[4];
        for (int k=0; k<2; ++k) {
            const auto& side = sides[k+2];
            residual[k] = side->Pole(j).XYZ() - side->StartPoint().XYZ()*v[0] - side->EndPoint().XYZ()*v[1]
                - side->DN(0.,1).XYZ()*v[2] - side->DN(1.,1).XYZ()*v[3];
            if (!slopes[k+2].IsNull())
                residual[k+2] = slopes[k+2]->Pole(j).XYZ()
                    - sides[0]->DN(k,1).XYZ()*v[0] - sides[1]->DN(k,1).XYZ()*v[1];
        }
        for (int i=1; i<=m; ++i) {
            auto point = sides[0]->Pole(i).XYZ()*v[0] + sides[1]->Pole(i).XYZ()*v[1];
            for (int k=0; k<2; ++k) if (!slopes[k].IsNull())
                point += slopes[k]->Pole(i).XYZ()*v[k+2];
            const auto u = weights(0,i);
            for (int k=0; k<4; ++k) point += residual[k]*u[k];
            poles(i,j) = gp_Pnt(point);
        }
    }
    Net panel = new Geom_BSplineSurface(poles,sides[0]->Knots(),sides[2]->Knots(),
        sides[0]->Multiplicities(),sides[2]->Multiplicities(),3,3);
    if (strip) fair_strip(panel);
    if (smoothing > 0.) {
        auto field = displacement_field();
        for (int i=1; i<8; ++i) {
            field->InsertUKnot(i/8.,1,1e-10,false);
            field->InsertVKnot(i/8.,1,1e-10,false);
        }
        const double width = panel->Value(.5,0).Distance(panel->Value(.5,1));
        const double length = panel->Value(0,.5).Distance(panel->Value(1,.5));
        const double aspect = std::clamp(width/std::max(length,tol),.125,8.);
        require(fit_displacements(field,panel,{},aspect,tol,locked,smoothing),
                "Could not smooth the guide panels");
        add_displacement(panel,field);
    }
    return panel;
}

// In rim order a rectangular network has four runs of endpoints:
// rows ascending, columns ascending, rows descending, columns descending.
// This ordering is intrinsic, even if the sheet wraps through 180 degrees.
struct GuideGrid {
    size_t rows, cols; // panel counts
    std::vector<Spline> horizontal, vertical;
    Spline& h(size_t i, size_t j) { return horizontal[i*cols+j]; }
    Spline& v(size_t i, size_t j) { return vertical[i*(cols+1)+j]; }
};

struct GuidePaths {
    std::vector<size_t> rimStarts;
    std::vector<std::vector<size_t>> lines;
    std::vector<Spline> curves;
    std::vector<size_t> ends;
    std::vector<std::vector<Spline>> spans;
    std::vector<std::vector<double>> parameters;
    std::vector<int> axes;
};

// A G2 end may have additional knots inside a picked span. CompCurve
// retains each join, so count intervals rather than treating every knot as a pick.
std::vector<double> guide_parameters(const Spline& curve, const std::vector<Spline>& spans) {
    std::vector<double> params{curve->FirstParameter()};
    int index=1;
    for (const auto& span : spans) {
        index+=span->NbKnots()-1;
        require(index<=curve->NbKnots(),"Cannot identify the guide picks");
        params.push_back(curve->Knot(index));
    }
    require(index==curve->NbKnots(),"Cannot identify the guide picks");
    return params;
}

template<class MakeSpan>
GuideGrid build_guide_network(const Inputs& in, const std::vector<Spline>& rim,
                              const std::vector<gp_Pnt>& nodes, size_t interior, const double* flags,
                              GuidePaths& paths, MakeSpan makeSpan) {
    size_t count = in.path_count;
    auto& lines = paths.lines;
    lines.resize(count);
    std::vector<size_t> ends;
    std::vector<std::vector<size_t>> uses(nodes.size());
    auto& spans = paths.spans;
    spans.resize(count);
    std::vector<TopoDS_Edge> curves;
    const bool multiple = paths.rimStarts.size()>2;
    bool regular = !multiple;
    auto location = [&](size_t id) {
        return std::fmod(flags[2*id]+flags[2*id+1],double(rim.size()));
    };
    auto reject = [&](size_t id, const char* message) {
        send_fit(in,2,{xyz(nodes[id])});
        throw std::invalid_argument(message);
    };
    size_t pos = 0;
    for (size_t i=0; i<count; ++i) {
        const size_t length = size_t(in.paths[i]);
        require(length>=2 && length<=in.slot_count-pos, "Incomplete guide line");
        const auto* ids = in.slots+pos;
        pos += length;
        lines[i].assign(ids,ids+length);
        for (auto id : lines[i]) {
            auto& at = uses.at(id);
            at.push_back(i);
            if (at.size()>2) regular = false;
        }
        for (auto id : {ids[0],ids[length-1]}) {
            if (id<interior) { regular = false; continue; }
            for (auto other : ends) if (nodes[id].Distance(nodes[other])<=tol)
                reject(id,"Choose distinct boundary endpoints at the red marker");
            ends.push_back(id);
        }
        for (size_t j=1; j<length; ++j) {
            if (nodes[ids[j-1]].Distance(nodes[ids[j]])<=tol)
                reject(ids[j],"Guide points must be distinct");
            spans[i].push_back(makeSpan(i,ids,length,j));
        }
        paths.curves.push_back(joined_spline(spans[i]));
        curves.push_back(BRepBuilderAPI_MakeEdge(paths.curves.back()).Edge());
    }
    require(pos==in.slot_count,"Incomplete guide network");
    require(ends.size()>=2,"Connect the guides to at least two boundary locations");
    if (multiple) {
        // Only a guide's own anchors can touch a rim. A crossing in the
        // viewport alone is harmless on a wrapped sheet.
        const auto& starts=paths.rimStarts;
        std::vector<TopoDS_Edge> boundary;
        for (size_t k=1; k<starts.size(); ++k) for (size_t i=starts[k-1]; i<starts[k]; ++i) {
            const auto edge=BRepBuilderAPI_MakeEdge(rim[i]).Edge();
            auto check=[&](const TopoDS_Edge& other, size_t guide) {
                IntTools_EdgeEdge contact(edge,other);
                contact.Perform();
                require(contact.IsDone(),"Could not check boundary intersections");
                for (const auto& part : contact.CommonParts()) {
                    const bool overlap=part.Type()==TopAbs_EDGE;
                    const auto p=rim[i]->Value(overlap ? .5*(part.Range1().First()+part.Range1().Last())
                                                       : part.VertexParameter1());
                    auto anchor=[&](size_t id) {
                        return id>=interior && flags[2*id]>=starts[k-1] && flags[2*id]<starts[k] &&
                               nodes[id].Distance(p)<=patch_tolerance;
                    };
                    if (guide<count && !overlap &&
                        (anchor(lines[guide].front()) || anchor(lines[guide].back()))) continue;
                    send_fit(in,2,{xyz(p)});
                    throw std::invalid_argument(guide<count ?
                        "A guide crosses a boundary. End it at the red marker" :
                        "Boundaries touch or cross at the red marker. Separate the loops");
                }
            };
            for (size_t j=0; j<starts[k-1]; ++j) check(boundary[j],count);
            for (size_t j=0; j<count; ++j) check(curves[j],j);
            boundary.push_back(edge);
        }
    }
    std::sort(ends.begin(),ends.end(),[&](size_t a, size_t b){return location(a)<location(b);});
    auto owner = [&](size_t id){ return uses[id].front(); };
    auto interleaved = [&](size_t i, size_t j) {
        const double a = location(lines[i].front()), b = location(lines[i].back());
        auto between = [&](size_t id){return (location(id)>a)!=(location(id)>b);};
        return between(lines[j].front())!=between(lines[j].back());
    };
    std::vector<bool> crosses_first(count,false);
    for (size_t i=0; i<count; ++i) for (size_t j=i+1; j<count; ++j) {
        const bool full = !multiple && lines[i].front()>=interior && lines[i].back()>=interior &&
                          lines[j].front()>=interior && lines[j].back()>=interior;
        const bool cross = full && interleaved(i,j);
        if (!i) crosses_first[j] = cross;
        if (cross!=(crosses_first[i]!=crosses_first[j])) regular = false;
        size_t junction = nodes.size();
        for (auto id : lines[i]) if (std::binary_search(uses[id].begin(),uses[id].end(),j)) {
            if ((full && !cross) || junction!=nodes.size())
                reject(id,"The red junction is out of order. Two guides can meet only once");
            junction = id;
        }
        // Check true 3D contacts independently of rim order. Never weld
        // coincident picks or infer a junction from a screen projection.
        IntTools_EdgeEdge check(curves[i],curves[j]);
        check.Perform();
        require(check.IsDone(),"Could not check guide intersections");
        for (const auto& part : check.CommonParts()) {
            double first,last;
            auto curve = BRep_Tool::Curve(curves[i],first,last);
            const bool overlap = part.Type()==TopAbs_EDGE;
            const auto point = curve->Value(overlap ? .5*(part.Range1().First()+part.Range1().Last())
                                                   : part.VertexParameter1());
            if (!overlap && junction<nodes.size() && point.Distance(nodes[junction])<=patch_tolerance) continue;
            send_fit(in,2,{xyz(point)});
            throw std::invalid_argument(overlap ? "Guides overlap at the red marker. Separate the lines"
                : "Guides cross without a shared fit point. Connect them at the red marker");
        }
        if (cross && junction==nodes.size()) {
            // Alternating endpoints require a connection even when the
            // curves miss each other in space. Mark both nearest locations.
            BRepExtrema_DistShapeShape closest(curves[i],curves[j]);
            if (closest.IsDone() && closest.NbSolution())
                send_fit(in,2,{xyz(closest.PointOnShape1(1)),xyz(closest.PointOnShape2(1))});
            throw std::invalid_argument("Crossing guides need a shared fit point. Connect the marked guides");
        }
    }
    // Keep the original U,V orientation of the full guides when adding
    // partial lines, so untouched quads retain their exact cache keys.
    if (!regular) {
        for (size_t i=0; i<count; ++i)
            paths.parameters.push_back(guide_parameters(paths.curves[i],spans[i]));
        paths.ends = ends;
        paths.axes.resize(count);
        if (multiple) return {};
        ends.erase(std::remove_if(ends.begin(),ends.end(),[&](size_t id) {
            const auto& line = lines[owner(id)];
            return line.front()<interior || line.back()<interior;
        }),ends.end());
        count = ends.size()/2;
        if (!count) return {};
        crosses_first.assign(lines.size(),false);
        for (auto id : ends) if (owner(id)!=owner(ends.front()))
            crosses_first[owner(id)] = interleaved(owner(ends.front()),owner(id));
    }
    // Take the first complete run in rim order as the row direction.
    // Using the first drawn line's family can rotate every panel by 90
    // degrees when an insertion changes a square grid into a rectangle.
    const size_t opposite = std::count(crosses_first.begin(),crosses_first.end(),true);
    size_t start = 0, rows = 0, columns = 0;
    auto end = [&](size_t i){ return ends[(start+i)%ends.size()]; };
    for (; start<ends.size(); ++start) {
        columns = crosses_first[owner(end(0))] ? count-opposite : opposite;
        rows = count-columns;
        bool ok = true;
        for (size_t i=0; ok && i<rows; ++i) ok = owner(end(i))==owner(end(count+rows-1-i));
        for (size_t j=0; ok && j<columns; ++j) ok = owner(end(rows+j))==owner(end(2*count-1-j));
        if (ok) break;
    }
    if (!regular) {
        if (start<ends.size()) for (size_t k=0; k<count; ++k) {
            const size_t from = k<rows ? end(k) : end(2*count-1-(k-rows));
            const size_t i = owner(from);
            paths.axes[i] = (lines[i].front()==from ? 1 : -1)*(k<rows ? 1 : 2);
        }
        return {};
    }
    require(start<ends.size(),"Check the boundary order of the guide lines");
    GuideGrid grid{rows+1,columns+1,{},{}};
    grid.horizontal.resize((grid.rows+1)*grid.cols);
    grid.vertical.resize(grid.rows*(grid.cols+1));
    // Split only after computing the original spline handles. A junction
    // must keep its neighbors on both sides when determining its tangent.
    for (size_t k=0; k<count; ++k) {
        const bool horizontal = k<rows;
        const size_t from = horizontal ? end(k) : end(2*count-1-(k-rows));
        const size_t line = owner(from);
        auto& ids = lines[line];
        auto& pieces = spans[line];
        if (ids.front()!=from) {
            std::reverse(ids.begin(),ids.end());
            std::reverse(pieces.begin(),pieces.end());
            for (auto& piece : pieces) piece->Reverse();
        }
        const size_t expected = horizontal ? columns : rows;
        size_t first = 0, index = 0;
        for (size_t j=1; j<ids.size(); ++j) {
            const size_t id = ids[j];
            if (id<interior) {
                if (uses[id].size()==1) continue;
                const size_t other = uses[id].front()==line ? uses[id].back() : uses[id].front();
                if (index>=expected || other!=owner(end((horizontal ? rows : 0)+index)))
                    reject(id,"The red junction is out of order. Follow the guides in boundary order");
            } else require(index==expected,"Each guide must cross every guide in the other direction");
            auto& edge = horizontal ? grid.h(k+1,index) : grid.v(index,k-rows+1);
            edge = joined_spline({pieces.begin()+first,pieces.begin()+j});
            first = j;
            ++index;
        }
    }
    auto arc = [&](size_t i, size_t j, bool reverse, int sections) {
        return guide_rim(rim,location(end(i)),location(end(j)),reverse,sections);
    };
    for (size_t i=1; i<rows; ++i) {
        grid.v(i,0) = arc(i-1,i,false,1)[0];
        grid.v(i,grid.cols) = arc(count+rows-1-i,count+rows-i,true,1)[0];
    }
    if (!columns) {
        const auto top = arc(rows-1,count,false,3);
        const auto bottom = arc(count+rows-1,0,true,3);
        grid.h(grid.rows,0) = top[1];
        grid.h(0,0) = bottom[1];
        for (size_t j=0; j<2; ++j) {
            grid.v(rows,j) = top[2*j];
            grid.v(0,j) = bottom[2*j];
            grid.v(0,j)->Reverse();
        }
    } else {
        for (size_t j=1; j<columns; ++j) {
            grid.h(grid.rows,j) = arc(rows+j-1,rows+j,false,1)[0];
            grid.h(0,j) = arc(2*count-1-j,2*count-j,true,1)[0];
        }
        // Each change of guide family contains exactly one outer corner.
        auto tl = arc(rows-1,rows,false,2), tr = arc(count-1,count,false,2);
        auto br = arc(count+rows-1,count+rows,true,2), bl = arc(2*count-1,0,true,2);
        grid.v(rows,0) = tl[0];
        grid.h(grid.rows,0) = tl[1];
        grid.h(grid.rows,columns) = tr[0];
        grid.v(rows,grid.cols) = tr[1];
        grid.v(rows,grid.cols)->Reverse();
        grid.h(0,columns) = br[0];
        grid.v(0,grid.cols) = br[1];
        grid.v(0,0) = bl[0];
        grid.v(0,0)->Reverse();
        grid.h(0,0) = bl[1];
    }
    return grid;
}

// Solve each shared seam once. Opposite panels may have different
// widths. Change speed while the direction is fixed at each end, then
// rotate both fields together in the middle. This keeps them positively
// proportional over the whole seam, with zero twist at all grid vertices.
void network_tangency(const Inputs& in, const Sides& before, const Sides& after,
                      int axis, Spline& low, Spline& high) {
    const auto& seam = after[axis];
    gp_Vec a[2], b[2];
    for (int k=0; k<2; ++k) {
        a[k] = before[2-axis+k]->DN(1.,1);
        b[k] = after[2-axis+k]->DN(0.,1);
        const auto along = seam->DN(k,1);
        if (a[k].Magnitude()<=tol || b[k].Magnitude()<=tol || a[k].Angle(b[k])>1e-7 ||
            along.Crossed(a[k]).Magnitude()<=1e-9*along.Magnitude()*a[k].Magnitude()) {
            send_fit(in,2,{xyz(seam->Value(k))});
            throw std::invalid_argument("G1 needs smooth, distinct tangents at the red junction. Adjust the guides or choose G0");
        }
    }
    const bool turn = a[0].Dot(a[1]) < -.5*a[0].Magnitude()*a[1].Magnitude();
    gp_Vec middle;
    if (turn) {
        middle = gp_Vec(before[axis]->Value(.5),after[axis+1]->Value(.5));
        const auto along = seam->DN(.5,1).Normalized();
        middle -= along*middle.Dot(along);
        if (middle.Magnitude()<=tol) {
            send_fit(in,2,{xyz(seam->Value(.5))});
            throw std::invalid_argument("Cannot determine G1 at the red marker. Add a crossing guide or choose G0");
        }
        middle.Normalize();
    }
    low = network_field(a,turn,middle);
    high = network_field(b,turn,middle);
}

PanelKey panel_key(const Sides& sides, const Sides& slopes, double smoothing) {
    PanelKey key{smoothing};
    // All inputs here are non-periodic, non-rational cubics.
    for (const auto* group : {&sides,&slopes}) for (const auto& c : *group) {
        if (c.IsNull()) { key.push_back(0.); continue; }
        key.push_back(c->NbKnots());
        for (int i=1; i<=c->NbKnots(); ++i) {
            key.push_back(c->Knot(i));
            key.push_back(c->Multiplicity(i));
        }
        for (const auto& p : c->Poles()) key.insert(key.end(),{p.X(),p.Y(),p.Z()});
    }
    return key;
}

// Uniform edge parameters give both sides of a seam the same display
// vertices even when the neighboring patches have different knot vectors.
constexpr int guide_steps = 24;
void sample_guide_patch(GuidePatch& patch) {
    const auto& trim = patch.trim;
    patch.positions.clear();
    patch.normals.clear();
    patch.bounds.SetVoid();
    auto pack = [](const gp_XYZ& p) -> Float3 { return {float(p.X()),float(p.Y()),float(p.Z())}; };
    for (int i=0; i<=guide_steps; ++i) for (int j=0; j<=guide_steps; ++j) {
        // Keep triangle winding consistent with the oriented sheet normal.
        const double u = trim[0]+(1.-trim[0]-trim[1])*(patch.reversed ? j : i)/guide_steps;
        const double v = trim[2]+(1.-trim[2]-trim[3])*(patch.reversed ? i : j)/guide_steps;
        gp_Pnt q;
        gp_Vec du,dv;
        patch.net->D1(u,v,q,du,dv);
        auto normal = du.Crossed(dv);
        if (normal.Magnitude()<=1e-12*du.Magnitude()*dv.Magnitude()) {
            // Use the one-sided limit at artificial smooth rim corners.
            gp_Pnt inside;
            patch.net->D1(std::clamp(u,1e-6,1.-1e-6),std::clamp(v,1e-6,1.-1e-6),inside,du,dv);
            normal = du.Crossed(dv);
        }
        if (normal.SquareMagnitude()>0.) normal.Normalize();
        if (patch.reversed) normal.Reverse();
        q.Translate(normal*patch.offset);
        patch.positions.push_back(pack(q.XYZ()));
        patch.normals.push_back(pack(normal.XYZ()));
        patch.bounds.Add(q);
    }
}

// Preview-only broad phase and proper segment/triangle crossings. Ignore
// contacts on the common edges. The exact B-rep check remains authoritative.
void check_guide_neighbors(const Inputs& in, const GuidePatch& a, const GuidePatch& b) {
    if (a.bounds.IsOut(b.bounds)) return;
    constexpr int stride = guide_steps+1;
    auto vertex = [](const GuidePatch& patch, int index) {
        const auto& p = patch.positions[index];
        return gp_Pnt(p[0],p[1],p[2]);
    };
    auto crosses = [](const gp_Pnt& p,const gp_Pnt& q,const gp_Pnt& x,const gp_Pnt& y,const gp_Pnt& z,
                      gp_Pnt& hit) {
        const gp_Vec u(x,y), v(x,z), normal = u.Crossed(v);
        const double d = normal.Dot(gp_Vec(x,p)), e = normal.Dot(gp_Vec(x,q));
        if (d*e>=0. || std::min(std::abs(d),std::abs(e))<=tol*normal.Magnitude()) return false;
        hit = p.Translated(gp_Vec(p,q)*(d/(d-e)));
        const gp_Vec w(x,hit);
        const double s = w.Crossed(v).Dot(normal), t = u.Crossed(w).Dot(normal);
        return s>0. && t>0. && s+t<normal.SquareMagnitude();
    };
    // Sweep each row against the other panel's row boxes before testing
    // individual cells. A provisional hit only annotates the live draft.
    using Cell = std::array<gp_Pnt,4>;
    auto cell = [&](const GuidePatch& patch, int k) -> Cell {
        return {vertex(patch,k),vertex(patch,k+1),vertex(patch,k+stride+1),vertex(patch,k+stride)};
    };
    auto intersects = [&](const Cell& l, const Cell& r, gp_Pnt& hit) {
        for (int i=0; i<4; ++i) {
            const auto& p = l[i];
            const auto& q = l[(i+1)%4];
            if (crosses(p,q,r[0],r[1],r[2],hit) || crosses(p,q,r[0],r[2],r[3],hit)) return true;
        }
        return false;
    };
    std::array<Bnd_Box,guide_steps> rows;
    for (int i=0; i<guide_steps; ++i)
        for (int j=0; j<2*stride; ++j) rows[i].Add(vertex(b,i*stride+j));
    for (int i=0; i<guide_steps; ++i) for (int j=0; j<guide_steps; ++j) {
        const auto left = cell(a,i*stride+j);
        Bnd_Box bounds;
        for (const auto& p : left) bounds.Add(p);
        if (bounds.IsOut(b.bounds)) continue;
        for (int k=0; k<guide_steps; ++k) if (!bounds.IsOut(rows[k])) {
            for (int l=0; l<guide_steps; ++l) {
                if (&a==&b && (k<i || (k==i && l<=j) || (k<=i+1 && std::abs(l-j)<=1))) continue;
                const auto right = cell(b,k*stride+l);
                Bnd_Box other;
                for (const auto& p : right) other.Add(p);
                if (bounds.IsOut(other)) continue;
                gp_Pnt hit;
                if (intersects(left,right,hit) || intersects(right,left,hit)) {
                    send_fit(in,2,{xyz(hit)});
                    return;
                }
            }
        }
    }
}

struct RimFrame {
    gp_Vec normal,du,dv;
    double uu,uv,vv;

    // Pull directions back to the face's UV basis and evaluate its second fundamental form.
    double bend(const gp_Vec& a, const gp_Vec& b) const {
        const double det=du.Crossed(dv).Dot(normal);
        const double x=a.Crossed(dv).Dot(normal)/det,y=du.Crossed(a).Dot(normal)/det;
        const double u=b.Crossed(dv).Dot(normal)/det,v=du.Crossed(b).Dot(normal)/det;
        return uu*x*u+uv*(x*v+y*u)+vv*y*v;
    }
};

// The display coordinates on linked spans are hints only. Resolve the
// oriented 3D edge, its trim on the supporting face and both endpoints
// together, so the adjacent mesh spans also follow a rebuilt source.
struct RimSupport {
    TopoDS_Edge edge;
    Handle(Geom_Curve) curve;
    Handle(Geom2d_Curve) uv;
    Handle(Geom_Surface) surface;
    double first, last;
    int order;
    size_t segment;
    bool reversed;
    std::optional<RimFrame> limits[2];
};

std::optional<RimFrame> sample_rim_frame(const Inputs& in, const RimSupport& link, double p) {
    const auto uv=link.uv->Value(p);
    gp_Pnt q;
    gp_Vec u,v,uu,vv,xy;
    link.surface->D2(uv.X(),uv.Y(),q,u,v,uu,vv,xy);
    const auto edge=link.curve->Value(p);
    if (q.Distance(edge)>patch_tolerance) {
        send_fit(in,2,{xyz(edge)});
        throw std::invalid_argument("The marked edge differs from its supporting face by more than 0.000001 mm");
    }
    auto normal=u.Crossed(v);
    if (normal.Magnitude()<=1e-9*u.Magnitude()*v.Magnitude()) return std::nullopt;
    normal.Normalize();
    return RimFrame{normal,u,v,normal.Dot(uu),normal.Dot(xy),normal.Dot(vv)};
}

RimFrame rim_limit(const Inputs& in, const RimSupport& link, bool high) {
    const double end=high ? link.last : link.first;
    // Approach from within the last (or first) smooth span. Keep the
    // point on the original edge and extrapolate only the differential data.
    GeomAdaptor_Curve curve(link.curve,link.first,link.last);
    NCollection_Array1<double> knots(1,curve.NbIntervals(GeomAbs_CN)+1);
    curve.Intervals(knots,GeomAbs_CN);
    const double step=knots(high ? knots.Upper()-1 : 2)-end;
    const auto tangent=link.curve->DN(end,1);
    std::optional<RimFrame> previous,estimate;
    bool stablePlane=false,converging=false;
    for (double h=step/64.; end+h!=end && std::abs(h)>std::abs(step)*1e-10; h*=.5) {
        const auto sample=sample_rim_frame(in,link,end+h);
        if (!sample) break;
        // Compare the second fundamental forms in an orthonormal basis
        // along and across the edge, independent of the collapsing UV axes.
        const auto n=sample->normal;
        auto x=link.curve->DN(end+h,1);
        x-=n*n.Dot(x);
        if (x.SquareMagnitude()==0.) break;
        x.Normalize();
        const auto y=n.Crossed(x);
        const RimFrame local{n,x,y,sample->bend(x,x),sample->bend(x,y),
                             link.order==2 ? sample->bend(y,y) : 0.};
        if (previous) {
            auto normal=n*2.-previous->normal;
            normal.Normalize();
            auto along=tangent-normal*normal.Dot(tangent);
            if (along.SquareMagnitude()==0.) break;
            along.Normalize();
            const RimFrame limit{normal,along,normal.Crossed(along),2.*local.uu-previous->uu,
                                 2.*local.uv-previous->uv,2.*local.vv-previous->vv};
            if (estimate && std::abs(h)<=std::abs(step)/1024.) {
                stablePlane=(normal-estimate->normal).Magnitude()<1e-7 &&
                    std::abs(normal.Dot(tangent))<1e-7*tangent.Magnitude();
                const bool stable=stablePlane && (link.order==1 ||
                    (std::abs(limit.uu-estimate->uu)<1e-7 && std::abs(limit.uv-estimate->uv)<1e-7 &&
                     std::abs(limit.vv-estimate->vv)<1e-7));
                if (stable && converging) return limit;
                converging=stable;
            }
            estimate=limit;
        }
        previous=local;
    }
    send_fit(in,2,{xyz(link.curve->Value(end))});
    throw std::invalid_argument(stablePlane ? "No stable curvature at the marked endpoint. Choose G1 or G0 for the chain" :
                                             "No stable tangent plane at the marked endpoint. Choose G0 for the chain");
}

RimFrame rim_frame(const Inputs& in, const RimSupport& link, double p) {
    // Even just inside a singular corner, check the actual edge position.
    // Use the same limiting derivatives for steering and seam validation.
    const auto frame=sample_rim_frame(in,link,p);
    const bool high=p-link.first>link.last-p;
    if (link.limits[high] && std::abs(p-(high ? link.last : link.first))<=1e-8*(link.last-link.first))
        return *link.limits[high];
    if (frame) return *frame;
    send_fit(in,2,{xyz(link.curve->Value(p))});
    throw std::invalid_argument("Cannot determine a tangent plane inside the marked edge");
}

struct RimContact {
    const RimSupport* link=nullptr;
    double t=0.;
};

// Shape each free cubic before the panels lock their perimeter. Path zero
// is the rim, followed by the guide lines in their original picked order.
void steer_span(const Inputs& in, const Spline& span, size_t path, size_t segment,
                const RimContact& start, const RimContact& finish) {
    if ((!start.link || !start.link->order) && (!finish.link || !finish.link->order)) return;
    require(span->Degree()==3 && span->NbPoles()==4,"Expected a cubic mesh span at the linked edge");
    bool adjusted=false;
    RimFrame frames[2];
    const RimContact ends[]{start,finish};
    // Set both velocities first. On a single cubic the opposite velocity
    // also contributes to the acceleration at this end.
    for (int end=0; end<2; ++end) {
        const auto [link,t]=ends[end];
        if (!link || !link->order) continue;
        const double p=link->first+(link->last-link->first)*(link->reversed ? 1.-t : t);
        frames[end]=rim_frame(in,*link,p);
        const auto& normal=frames[end].normal;
        const auto d=span->DN(end,1);
        const double slope=d.Dot(normal);
        if ((d-normal*slope).Magnitude()<=std::max(tol,1e-9*d.Magnitude())) {
            send_fit(in,2,{xyz(span->Value(end))});
            throw std::invalid_argument("No direction in the tangent plane at the marked end. Move the nearest pick or choose G0 for the chain");
        }
        if (std::abs(slope)<=1e-12) continue;
        const int i=end ? 3 : 2;
        span->SetPole(i,span->Pole(i).Translated(normal*(end ? slope : -slope)/3.));
        adjusted=true;
    }
    for (int end=0; end<2; ++end) {
        if (!ends[end].link || ends[end].link->order<2) continue;
        const auto& frame=frames[end];
        const auto d=span->DN(end,1);
        const double delta=frame.bend(d,d)-frame.normal.Dot(span->DN(end,2));
        if (std::abs(delta)<=1e-12) continue;
        // Six poles give independent position, velocity and acceleration at
        // both ends. Simple knots keep the entire span C2 between picks.
        span->InsertKnot(1./3.,1,1e-12,false);
        span->InsertKnot(2./3.,1,1e-12,false);
        const int i=end ? 4 : 3;
        span->SetPole(i,span->Pole(i).Translated(frame.normal*(delta/27.)));
        adjusted=true;
    }
    if (!adjusted || !in.guide_context) return;
    Positions samples;
    for (int i=0; i<=24; ++i) samples.push_back(xyz(span->Value(i/24.)));
    in.span_sink(in.guide_context,path,segment,samples.data(),samples.size());
}

std::vector<RimSupport> linked_rim(const Inputs& in, std::vector<double>& markers,
                                   std::vector<Spline>& linked, const std::vector<size_t>& next) {
    std::vector<RimSupport> result;
    const auto count = linked.size();
    std::vector<bool> fixed(count);
    TopTools_IndexedMapOfShape used;
    for (size_t k=0; k<in.body_count; ++k) {
        const auto* spec = in.values+in.count-3*(in.body_count-k);
        const auto i = size_t(spec[0]);
        require(i<count && linked[i].IsNull(),"Invalid linked boundary span");
        auto edge = TopoDS::Edge(in.edges[k]->value);
        require(!BRep_Tool::IsClosed(edge) && !BRep_Tool::Degenerated(edge) && !used.Contains(edge),
                "Choose distinct open surface edges");
        used.Add(edge);
        NCollection_IndexedDataMap<TopoDS_Shape,TopTools_ListOfShape,TopTools_ShapeMapHasher> owners;
        TopExp::MapShapesAndAncestors(in.bodies[k]->value,TopAbs_EDGE,TopAbs_FACE,owners);
        require(owners.Contains(edge) && owners.FindFromKey(edge).Extent()==1,
                "Select a free edge of a surface");
        auto face = TopoDS::Face(owners.FindFromKey(edge).First());
        double a,b,lo,hi;
        auto source = BRep_Tool::Curve(edge,a,b);
        auto uv = BRep_Tool::CurveOnSurface(edge,face,lo,hi);
        require(!source.IsNull() && !uv.IsNull() && a<b && BRep_Tool::SameParameter(edge),
                "Cannot evaluate the linked edge on its supporting face");
        result.push_back({edge,source,uv,BRep_Tool::Surface(face),a,b,int(spec[2]),i,bool(spec[1]),{}});
        auto& link=result.back();
        if (link.order) for (int end=0; end<2; ++end)
            if (!sample_rim_frame(in,link,end ? b : a)) link.limits[end]=rim_limit(in,link,end);
        Handle(Geom_TrimmedCurve) trim = new Geom_TrimmedCurve(source,a,b,true,false);
        auto span = GeomConvert::CurveToBSplineCurve(trim);
        // Guide panels use polynomial cubic bases. Never discard rational
        // weights or truncate a higher-degree edge to fit that basis.
        if (span->IsRational() || span->Degree()>3) {
            GeomConvert_ApproxCurve approx(trim,patch_tolerance*.05,GeomAbs_C1,512,3);
            require(approx.IsDone() && approx.MaxError()<=patch_tolerance*.05,
                    "Cannot represent the linked edge within Stitch tolerance");
            span = approx.Curve();
            span->SetPole(1,source->Value(a));
            span->SetPole(span->NbPoles(),source->Value(b));
        }
        if (spec[1]) span->Reverse();
        for (size_t end=0; end<2; ++end) {
            const auto index = end ? next[i] : i;
            auto* p = markers.data()+4*index;
            const auto q = end ? span->EndPoint() : span->StartPoint();
            if (fixed[index]) {
                gp_Pnt previous(p[0],p[1],p[2]);
                require(previous.Distance(q)<=tol,"Connect neighboring surface edges at a shared endpoint");
                span->SetPole(end ? span->NbPoles() : 1,previous);
            } else {
                p[0]=q.X(); p[1]=q.Y(); p[2]=q.Z(); p[3]=1.;
                fixed[index]=true;
            }
        }
        linked[i]=span;
    }
    return result;
}

// Trial sewing catches failures that a point-distance test misses. A guide
// may split an original edge into several sections. Every section must
// join the new sheet, even if another edge would already connect the bodies.
void check_linked_seams(const Inputs& in, const TopoDS_Shape& sheet) {
    BRepBuilderAPI_Sewing sewing(patch_tolerance,true,true,true,false);
    sewing.SetMaxTolerance(patch_tolerance);
    sewing.Add(sheet);
    TopTools_IndexedMapOfShape bodies, rim;
    for (size_t k=0; k<in.body_count; ++k) bodies.Add(in.bodies[k]->value);
    for (const auto& body : bodies) sewing.Add(body);
    sewing.Perform();
    require(!sewing.NbMultipleEdges() && !sewing.NbDeletedFaces(),"Conflicting or collapsed linked seams");
    // Sewing may split either side. Resolve both through the same reshape
    // map and require every resulting section to belong to the new sheet.
    TopExp::MapShapes(sewing.ModifiedSubShape(sheet),TopAbs_EDGE,rim);
    for (size_t k=0; k<in.body_count; ++k) {
        const auto& source=in.edges[k]->value;
        const auto mapped=sewing.ModifiedSubShape(source);
        TopExp_Explorer part(mapped,TopAbs_EDGE);
        bool complete=part.More();
        for (; part.More(); part.Next()) complete &= rim.Contains(part.Current());
        if (complete) continue;
        const BRepAdaptor_Curve c(TopoDS::Edge(source));
        send_fit(in,2,{xyz(c.Value((c.FirstParameter()+c.LastParameter())*.5))});
        throw std::invalid_argument("Cannot stitch the full marked edge within 0.000001 mm");
    }
}

// Each joined side retains knots at the boundaries of its input spans.
// Recover the affine parameter interval on the source trim, including
// reversed sections and partial spans on either side of a guide anchor.
struct RimInterval {
    int side;
    double a,b,first,last;
    const RimSupport* support;
};
std::vector<RimInterval> support_intervals(const Sides& sides, const std::vector<RimSupport>& links,
                                           std::vector<double>& covered) {
    std::vector<RimInterval> ranges;
    for (size_t k=0; k<links.size(); ++k) {
        const auto& link=links[k];
        if (!link.order) continue;
        auto parameter=[&](const gp_Pnt& p, double& t) {
            if (p.Distance(link.curve->Value(link.first))<=patch_tolerance) t=link.first;
            else if (p.Distance(link.curve->Value(link.last))<=patch_tolerance) t=link.last;
            else {
                GeomAPI_ProjectPointOnCurve proj(p,link.curve,link.first,link.last);
                if (!proj.NbPoints() || proj.LowerDistance()>patch_tolerance) return false;
                t=proj.LowerDistanceParameter();
            }
            return true;
        };
        for (int s=0; s<4; ++s) {
            const auto& c=sides[s];
            for (int j=1; j<c->NbKnots(); ++j) {
                double a=c->Knot(j),b=c->Knot(j+1),first,last;
                if (!parameter(c->Value(a),first) || !parameter(c->Value(b),last) || first==last) continue;
                if (link.curve->Value((first+last)*.5).Distance(c->Value((a+b)*.5))>patch_tolerance) continue;
                ranges.push_back({s,a,b,first,last,&link});
                covered[k]+=std::abs(last-first)/(link.last-link.first);
            }
        }
    }
    std::sort(ranges.begin(),ranges.end(),[](const RimInterval& a,const RimInterval& b) {
        return std::tie(a.side,a.a)<std::tie(b.side,b.a);
    });
    return ranges;
}

// A guide with a G1 join also locks a mixed derivative at the rim. On a
// twisting face zero twist would contradict even a correctly steered guide.
// Bend the initial constant-direction part of both fields proportionally,
// leaving the speed transition and the opposite end independent.
void steer_slopes(const Inputs& in, const Sides& sides, Sides& slopes, const RimInterval& r) {
    for (int k=0; k<2; ++k) {
        if (k ? std::abs(r.b-1.)>1e-12 : std::abs(r.a)>1e-12) continue;
        const int side=(r.side<2 ? 2 : 0)+k;
        auto& field=slopes[side];
        if (field.IsNull()) continue;
        const bool high=r.side%2;
        const auto& link=*r.support;
        const double p=k ? r.last : r.first;
        const auto frame=rim_frame(in,link,p);
        const auto along=sides[side]->DN(high,1);
        const gp_Vec across(field->Value(high).XYZ());
        const double twist=frame.bend(along,across);
        double second=0.;
        if (link.order==2) {
            // Differentiate the normal acceleration constraint along the
            // rim, on this side of the knot. The twist is purely normal.
            const auto acceleration=sides[side]->DN(high,2);
            auto residual=[&](double h) {
                const auto f=rim_frame(in,link,p+h*(r.last-r.first)/(r.b-r.a));
                return f.bend(along,along)-f.normal.Dot(acceleration);
            };
            const double h=(k ? -1. : 1.)*std::min(1e-5,.25*(r.b-r.a));
            second=(4.*residual(h)-residual(2.*h)-3.*residual(0.))/(2.*h);
        }
        if (std::abs(twist)+std::abs(second)<1e-10) continue;
        const double h=high ? (field->Knot(field->NbKnots()-1)-1.)/3. : field->Knot(2)/3.;
        field=Spline::DownCast(field->Copy());
        field->InsertKnot(high+h,2,1e-12,false);
        field->InsertKnot(high+2.*h,2,1e-12,false);
        for (int j=1; j<=5; ++j) {
            const double change=j==1 ? h*twist/3. : j==2 ? 2.*h*twist/3.+h*h*second/6. : 0.;
            field->SetPole(high ? field->NbPoles()-j : 1+j,gp_Pnt((across+frame.normal*change).XYZ()));
        }
    }
}

struct RimConstraint : RimFrame {
    int side, index;
    double t;
    std::array<double,4> basis;
    bool curvature;
};

// Fit the whole first inward row at once. At a G1 guide the first two
// poles are already fixed by the guide and its twist in steer_slopes.
// Each sample spans four cubic poles (12 coordinates), so the normal
// equations stay banded even when many source edges meet on one side.
void fit_tangent_row(const Net& panel, const Sides& slopes, const std::vector<RimConstraint>& rows, int side) {
    const bool alongU=side<2;
    const int axis=alongU ? 2 : 0;
    const int first=2+!slopes[axis].IsNull();
    const int last=(alongU ? panel->NbUPoles() : panel->NbVPoles())-1-!slopes[axis+1].IsNull();
    const int edge=side%2 ? (alongU ? panel->NbVPoles() : panel->NbUPoles()) : 1;
    const int inner=side%2 ? edge-1 : edge+1;
    auto pole=[&](int i,int j) { return alongU ? panel->Pole(i,j) : panel->Pole(j,i); };
    const int size=3*(last-first+1);
    if (size<=0) return;
    std::vector<std::array<double,12>> band(size);
    std::vector<double> rhs(size);
    for (const auto& r : rows) if (r.side==side) {
        double error=0.;
        std::array<double,12> weights{};
        for (int j=0; j<4; ++j) {
            const int i=r.index+j;
            error+=r.basis[j]*r.normal.Dot(gp_Vec(pole(i,edge),pole(i,inner)));
            if (i<first || i>last) continue;
            for (int c=0; c<3; ++c) weights[3*j+c]=r.basis[j]*r.normal.Coord(c+1);
        }
        const int start=3*(r.index-first);
        for (int i=0; i<12; ++i) if (weights[i]) {
            rhs[start+i]-=weights[i]*error;
            for (int j=0; j<=i; ++j) band[start+i][i-j]+=weights[i]*weights[j];
        }
    }
    // Regularize toward the original net in unconstrained directions.
    // Cholesky factor and forward solve, then back substitute in place.
    for (int i=0; i<size; ++i) {
        band[i][0]+=1e-9;
        for (int j=std::max(0,i-11); j<=i; ++j) {
            double a=band[i][i-j];
            for (int k=std::max(0,i-11); k<j; ++k) a-=band[i][i-k]*band[j][j-k];
            if (j==i) band[i][0]=std::sqrt(a);
            else {
                band[i][i-j]=a/band[j][0];
                rhs[i]-=band[i][i-j]*rhs[j];
            }
        }
        rhs[i]/=band[i][0];
    }
    for (int i=size-1; i>=0; --i) {
        for (int j=i+1; j<std::min(size,i+12); ++j) rhs[i]-=band[j][j-i]*rhs[j];
        rhs[i]/=band[i][0];
    }
    for (int i=first; i<=last; ++i) {
        const int j=3*(i-first);
        const auto q=pole(i,inner).Translated(gp_Vec(rhs[j],rhs[j+1],rhs[j+2]));
        panel->SetPole(alongU ? i : inner,alongU ? inner : i,q);
    }
}

// In a clamped cubic the first and second inward rows control transverse
// velocity and acceleration. Project just their normal components onto the
// support constraints. Keep the entire perimeter and internal G1 rows fixed.
bool fit_supports(const Inputs& in, Net& panel, const Sides& slopes, const std::vector<RimInterval>& ranges,
                  bool refine) {
    if (ranges.empty()) return true;
    int steps[2]={8,8}, passes=60;
    const bool tangentRow=refine && std::all_of(ranges.begin(),ranges.end(),[&](const auto& r) {
        return r.support->order==1 && r.side/2==ranges.front().side/2;
    });
    const RimInterval* previous=nullptr;
    for (const auto& r : ranges) {
        const int resolution=tangentRow || r.support->order==2 ? (refine ? 48 : 24) : (refine ? 24 : 8);
        steps[r.side/2]=std::max(steps[r.side/2],resolution);
        // A rapidly turning rim can need a finer grid and more sweeps to
        // reach the same angular tolerance. Only retry panels at that end.
        if (refine && !tangentRow && ((r.support->limits[0] && std::min(r.first,r.last)==r.support->first) ||
                       (r.support->limits[1] && std::max(r.first,r.last)==r.support->last))) {
            steps[r.side/2]=std::max(steps[r.side/2],32);
            passes=120;
        }
        // At a join between supporting faces the tangent planes may agree
        // while their rates of change differ. Give each side its own twist.
        if (refine && previous && previous->side==r.side && previous->support!=r.support &&
            std::abs(previous->b-r.a)<=1e-12) {
            if (r.side<2) panel->InsertUKnot(r.a,3,1e-10,false);
            else panel->InsertVKnot(r.a,3,1e-10,false);
        }
        previous=&r;
    }
    // Double knots let the fitted row follow a rapidly changing normal
    // while retaining C1 within the panel. Keep the other axis unchanged.
    for (int axis=0; axis<2; ++axis) {
        const int mult=tangentRow && axis==ranges.front().side/2 ? 2 : 1;
        for (int j=1; j<steps[axis]; ++j) {
            const double t=double(j)/steps[axis];
            if (axis) panel->InsertVKnot(t,mult,1e-10,false);
            else panel->InsertUKnot(t,mult,1e-10,false);
        }
    }
    const int m=panel->NbUPoles(), n=panel->NbVPoles();
    std::vector<RimConstraint> rows;
    for (const auto& range : ranges) {
        const auto& link=*range.support;
        const bool alongU=range.side<2;
        const auto& knots=alongU ? panel->UKnots() : panel->VKnots();
        const auto& sequence=alongU ? panel->UKnotSequence() : panel->VKnotSequence();
        for (int j=1; j<knots.Length(); ++j) {
            const double a=std::max(range.a,knots(j)), b=std::min(range.b,knots(j+1));
            if (b-a<1e-12) continue;
            // Check the two one-sided limits at a knot independently.
            for (int l=0; l<=8; ++l) {
                const double t=a+(b-a)*std::clamp(l/8.,1e-8,1.-1e-8);
                const double p=range.first+(range.last-range.first)*((t-range.a)/(range.b-range.a));
                math_Matrix basis(1,1,1,4);
                int index;
                require(!BSplCLib::EvalBsplineBasis(0,4,sequence,t,index,basis),"Cannot evaluate a linked span");
                rows.push_back({rim_frame(in,link,p),range.side,index,t,
                    {basis(1,1),basis(1,2),basis(1,3),basis(1,4)},link.order==2});
            }
        }
    }
    if (tangentRow) {
        for (int side=ranges.front().side; side<=ranges.back().side; ++side)
            fit_tangent_row(panel,slopes,rows,side);
        passes=0;
    }
    // Alternating projections let adjacent supports share corner controls.
    // Fixed transverse guides can make a solution impossible. Check the
    // actual derivatives again after the last sweep, including mixed G2.
    for (int pass=0; pass<=passes; ++pass) {
        const bool check=pass==passes;
        bool changed=false;
        for (const auto& r : rows) {
            const bool alongU=r.side<2, high=r.side%2;
            const auto& knots=alongU ? panel->VKnotSequence() : panel->UKnotSequence();
            const int last=knots.Length();
            const double h=high ? 1.-knots(last-4) : knots(5);
            const double h2=high ? 1.-knots(last-5) : knots(6);
            gp_Pnt p;
            gp_Vec u,v,uu,vv,uv;
            panel->D2(alongU ? r.t : double(high),alongU ? double(high) : r.t,p,u,v,uu,vv,uv);
            const gp_Vec d=alongU ? v : u, second=alongU ? vv : uu;
            const double slope=r.normal.Dot(d);
            const double bend=r.curvature ? r.normal.Dot(second)-r.bend(d,d) : 0.;
            if (check) {
                auto normal=u.Crossed(v);
                if (normal.Magnitude()<=1e-12 || normal.Normalized().Crossed(r.normal).Magnitude()>1e-5) {
                    if (!refine) return false;
                    send_fit(in,2,{xyz(p)});
                    throw std::invalid_argument("Cannot match G1 at the marked edge. Adjust the meeting guide or boundary");
                }
                if (r.curvature && (std::abs(uu.Dot(r.normal)-r.bend(u,u))>1e-5*u.SquareMagnitude() ||
                                    std::abs(vv.Dot(r.normal)-r.bend(v,v))>1e-5*v.SquareMagnitude() ||
                                    std::abs(uv.Dot(r.normal)-r.bend(u,v))>1e-5*u.Magnitude()*v.Magnitude())) {
                    if (!refine) return false;
                    send_fit(in,2,{xyz(p)});
                    throw std::invalid_argument("Cannot match G2 at the marked edge. Adjust the meeting guide or boundary");
                }
                continue;
            }
            auto move=[&](int depth,double amount) {
                if (std::abs(amount)<1e-12) return;
                const int row=high ? (alongU ? n : m)-depth : 1+depth;
                double norm=0.;
                std::array<double,4> weights{};
                for (int j=0; j<4; ++j) {
                    const int i=r.index+j, axis=alongU ? 2 : 0;
                    if (i<=1+!slopes[axis].IsNull() || i>=(alongU?m:n)-!slopes[axis+1].IsNull()) continue;
                    weights[j]=r.basis[j];
                    norm+=weights[j]*weights[j];
                }
                if (norm<1e-12) return;
                for (int j=0; j<4; ++j) if (weights[j]) {
                    const int i=alongU ? r.index+j : row, k=alongU ? row : r.index+j;
                    panel->SetPole(i,k,panel->Pole(i,k).Translated(r.normal*(amount*weights[j]/norm)));
                }
                changed=true;
            };
            const double delta=slope*(high ? h : -h)/3.;
            move(1,delta);
            if (r.curvature) move(2,delta*(1.+h2/h)-bend*h*h2/6.);
        }
        if (!changed && !check) pass=passes-1;
    }
    return true;
}

struct GuideUpdate {
    const Inputs& in;
    const std::vector<RimSupport>& supports;
    std::vector<double> covered;
    GuideCache* cache = nullptr;
    std::map<PanelKey,GuidePatch> next;
    std::vector<GuidePatch*> current;
    std::vector<bool> changed;
    GuideUpdate(const Inputs& inputs, const std::vector<RimSupport>& links)
        : in(inputs), supports(links), covered(links.size()) {
        if (!in.guide_cache) return;
        if (!*in.guide_cache) *in.guide_cache = new GuideCache;
        cache = static_cast<GuideCache*>(*in.guide_cache);
        // Identical perimeter curves may belong to different support faces.
        std::vector<TopoDS_Shape> sources;
        for (size_t i=0; i<links.size(); ++i) {
            sources.push_back(in.bodies[i]->value);
            sources.push_back(links[i].edge);
        }
        if (cache->supports!=sources) {
            cache->patches.clear();
            cache->validated.clear();
            cache->supports=std::move(sources);
        }
    }
    Net panel(const Sides& sides, Sides slopes, double smoothing, bool strip=false) {
        const auto ranges=support_intervals(sides,supports,covered);
        for (const auto& r : ranges) steer_slopes(in,sides,slopes,r);
        auto build=[&] {
            auto result=guide_panel(sides,slopes,smoothing,strip);
            if (!fit_supports(in,result,slopes,ranges,false)) {
                result=guide_panel(sides,slopes,smoothing,strip);
                fit_supports(in,result,slopes,ranges,true);
            }
            return result;
        };
        if (!cache) return build();
        auto key = panel_key(sides,slopes,smoothing);
        key.push_back(double(strip));
        for (const auto& r : ranges)
            key.insert(key.end(),{double(r.side),r.a,r.b,r.first,r.last,double(r.support->order),double(r.support->segment)});
        auto old = cache->patches.find(key);
        auto [it,inserted] = next.try_emplace(std::move(key));
        require(inserted,"Coincident guide panels. Check the boundary order");
        auto& patch = it->second;
        if (old!=cache->patches.end()) patch = std::move(old->second);
        else patch.net = build();
        current.push_back(&patch);
        changed.push_back(old==cache->patches.end());
        return patch.net;
    }
    void display(size_t k, double offset, bool reversed, std::array<double,4> trim = {}) {
        if (!cache) return;
        auto& patch = *current[k];
        const bool rebuilt = changed[k];
        if (rebuilt || patch.offset!=offset || patch.trim!=trim || patch.reversed!=reversed) {
            changed[k] = true;
            patch.id = cache->next++;
            patch.offset = offset;
            patch.trim = trim;
            patch.reversed = reversed;
            sample_guide_patch(patch);
        }
        in.panel_sink(in.guide_context,patch.id,rebuilt,patch.positions.data(),patch.normals.data(),
                      changed[k] || in.send_all ? patch.positions.size() : 0);
    }
    void finish() {
        for (size_t i=0; i<supports.size(); ++i) {
            const auto& link=supports[i];
            if (!link.order || std::abs(covered[i]-1.)<=1e-6) continue;
            send_fit(in,2,{xyz(link.curve->Value((link.first+link.last)*.5))});
            throw std::invalid_argument("Cannot follow the entire marked surface edge");
        }
        if (!cache) return;
        if (!in.validate) for (size_t i=0; i<current.size(); ++i) if (changed[i])
            for (size_t j=0; j<current.size(); ++j) if (!changed[j] || j>=i)
                check_guide_neighbors(in,*current[i],*current[j]);
        // Keep only this revision and bound retention on very large grids.
        cache->patches.clear();
        if (next.size()<=1024) cache->patches.swap(next);
    }
};

void fit_grid(const Inputs& in, GuideUpdate& update, GuideGrid grid, bool tangent, double smoothing, double offset,
              History& history, Shapes& out) {
    const size_t count = grid.rows*grid.cols;
    std::vector<Sides> sides(count), slopes(count);
    std::vector<Net> panels(count);
    // Each elementary region has four oriented edges. Compute all
    // tangent constraints before fitting or smoothing any panel.
    for (size_t i=0; i<grid.rows; ++i) for (size_t j=0; j<grid.cols; ++j) {
        const size_t k = i*grid.cols+j;
        sides[k] = {grid.h(i,j),grid.h(i+1,j),grid.v(i,j),grid.v(i,j+1)};
        if (tangent && i) network_tangency(in,sides[k-grid.cols],sides[k],0,slopes[k-grid.cols][1],slopes[k][0]);
        if (tangent && j) network_tangency(in,sides[k-1],sides[k],2,slopes[k-1][3],slopes[k][2]);
    }
    for (size_t k=0; k<count; ++k) panels[k] = update.panel(sides[k],slopes[k],smoothing);

    double error = 0.;
    auto verify = [&](size_t k, int axis, size_t previous) {
        const auto& edge = sides[k][axis];
        for (int span=1; span<edge->NbKnots(); ++span) for (int s=0; s<=16; ++s) {
            const double t = edge->Knot(span)+(edge->Knot(span+1)-edge->Knot(span))*s/16.;
            const auto target = edge->Value(t);
            gp_Vec normals[2];
            for (int side=0; side<2; ++side) {
                gp_Pnt q;
                gp_Vec du,dv;
                panels[side ? previous : k]->D1(axis ? side : t,axis ? t : side,q,du,dv);
                error = std::max(error,q.Distance(target));
                normals[side] = du.Crossed(dv);
                if (normals[side].Magnitude()<=1e-9*du.Magnitude()*dv.Magnitude()) {
                    send_fit(in,2,{xyz(target)});
                    throw std::invalid_argument("The sheet collapses at the red marker. Adjust the guide or its endpoints");
                }
            }
            if (tangent && normals[0].Angle(normals[1])>1e-5) {
                send_fit(in,2,{xyz(target)});
                throw std::invalid_argument("Cannot match G1 at the red marker. Adjust the guide or choose G0");
            }
        }
    };
    // If a corner needs trimming, move the entire corresponding outer
    // grid line by the same parameter amount. Otherwise only one side
    // of the next seam loses its endpoint when offsetting a smooth rim.
    std::array<double,4> margins{};
    if (offset!=0.) {
        double speed = 1.;
        for (size_t k=0; k<count; ++k) for (int u=0; u<2; ++u) for (int v=0; v<2; ++v) {
            gp_Pnt q;
            gp_Vec du,dv;
            panels[k]->D1(u,v,q,du,dv);
            speed = std::max(speed,du.Magnitude()+dv.Magnitude());
            if (k%grid.cols==u*(grid.cols-1) && k/grid.cols==v*(grid.rows-1) &&
                du.Crossed(dv).Magnitude()<=1e-9*du.Magnitude()*dv.Magnitude())
                margins[u] = margins[2+v] = patch_tolerance;
        }
        for (auto& margin : margins) margin /= speed;
    }
    Shapes faces;
    for (size_t k=0; k<count; ++k) {
        if (k>=grid.cols) verify(k,0,k-grid.cols);
        if (k%grid.cols) verify(k,2,k-1);
        // The rim runs clockwise in this grid's UV coordinates.
        const std::array<double,4> trim{
            k%grid.cols==0 ? margins[0] : 0., k%grid.cols==grid.cols-1 ? margins[1] : 0.,
            k<grid.cols ? margins[2] : 0., k>=count-grid.cols ? margins[3] : 0.};
        update.display(k,offset,true,trim);
        if (!in.validate) continue;
        auto face = finish_fit(BRepBuilderAPI_MakeFace(panels[k],tol).Face(),-offset,&trim,&in);
        face.Reverse();
        faces.push_back(face);
    }
    require(error<=patch_tolerance,"Cannot preserve the guide curves");
    update.finish();
    if (in.max_point_error) *in.max_point_error = error;
    if (!in.validate) return;
    sew(faces,history,out,patch_tolerance);
    require(out.size()==1 && out.front().ShapeType()==TopAbs_SHELL &&
            free_edges(out.front())==2*(grid.rows+grid.cols),
            "Cannot join the guide panels. Check the offset and boundary");
    if (tangent) BRepLib::EncodeRegularity(out.front(),1e-5);
}

// A region uses intervals of the original curves. A T can put two short
// intervals opposite one long interval without cutting the latter panel.
struct RegionSpan {
    size_t curve;
    double a, b;
    RegionSpan reversed() const { return {curve,b,a}; }
    double at(double t) const { return a+(b-a)*t; }
    double local(double u) const { return (u-a)/(b-a); }
    Spline spline(const std::vector<Spline>& pool, const GuidePaths& paths) const {
        // Join the same original pieces in the same direction as a grid.
        // Trimming the whole curve instead introduces knot roundoff.
        if (curve<paths.lines.size()) {
            const auto& params = paths.parameters[curve];
            auto i = std::find(params.begin(),params.end(),a);
            auto j = std::find(params.begin(),params.end(),b);
            if (i!=params.end() && j!=params.end()) {
                std::vector<Spline> pieces;
                for (auto k=i; k!=j; k+=i<j?1:-1) {
                    const auto index=k-params.begin()-(i>j);
                    auto part = Spline::DownCast(paths.spans[curve][index]->Copy());
                    if (i>j) part->Reverse();
                    pieces.push_back(part);
                }
                return joined_spline(pieces);
            }
        }
        auto c = Spline::DownCast(pool.at(curve)->Copy());
        c->Segment(std::min(a,b),std::max(a,b));
        if (b<a) c->Reverse();
        NCollection_Array1<double> knots(c->Knots());
        BSplCLib::Reparametrize(0.,1.,knots);
        c->SetKnots(knots);
        return c;
    }
};
using Region = std::vector<RegionSpan>;

// Walk the two sides of each guide and just the sheet side of each rim.
// Each rim's winding is independent. Orient the junctions by carrying
// their local normal along the actual guide, without a global projection.
std::vector<Region> trace_boundaries(const Inputs& in, const std::vector<Spline>& edges,
        const std::vector<double>& markers, const GuidePaths& paths, const std::vector<gp_Pnt>& nodes,
        const double* flags, std::vector<Spline>& pool) {
    const size_t n=nodes.size(), count=paths.lines.size();
    const auto& starts=paths.rimStarts;
    auto reject=[&](size_t i, const char* message) {
        send_fit(in,2,{xyz(nodes[i])});
        throw std::invalid_argument(message);
    };
    const char* unclear="Ambiguous connection at the red marker. Add a guide or a shared point";
    const char* open="Connect the marked boundary to the network with another guide";
    struct Arc { size_t to; RegionSpan span; gp_Vec direction; };
    std::vector<Arc> arcs;
    std::vector<std::vector<size_t>> fan(n), ends(starts.size()-1);
    std::vector<size_t> uses(n), rim(n,ends.size()), next(n), prev(n);
    std::vector<double> at(n);
    for (auto id : paths.ends) {
        const auto segment=size_t(flags[2*id]);
        const size_t k=std::upper_bound(starts.begin(),starts.end(),segment)-starts.begin()-1;
        rim[id]=k;
        at[id]=std::fmod(segment-starts[k]+flags[2*id+1],double(starts[k+1]-starts[k]));
        ends[k].push_back(id);
    }
    for (size_t k=0; k<ends.size(); ++k) {
        auto& loop=ends[k];
        if (loop.size()<2) {
            send_fit(in,2,{xyz(edges[starts[k]]->StartPoint())});
            throw std::invalid_argument(open);
        }
        std::sort(loop.begin(),loop.end(),[&](size_t i,size_t j){return at[i]<at[j];});
        for (size_t j=0; j<loop.size(); ++j) {
            const auto a=loop[j],b=loop[(j+1)%loop.size()];
            next[a]=b;
            prev[b]=a;
        }
    }
    for (const auto& line : paths.lines) for (auto id : line) ++uses[id];
    for (size_t k=0; k<count; ++k) {
        const auto& ids=paths.lines[k];
        const auto& params=paths.parameters[k];
        size_t start=0;
        for (size_t j=1; j<ids.size(); ++j) if (j+1==ids.size() || uses[ids[j]]>1) {
            const size_t a=ids[start],b=ids[j];
            auto x=paths.spans[k][start]->DN(0.,1), y=-paths.spans[k][j-1]->DN(1.,1);
            if (x.Magnitude()<=tol || y.Magnitude()<=tol) reject(a,unclear);
            fan[a].push_back(arcs.size());
            arcs.push_back({b,{k,params[start],params[j]},x.Normalized()});
            fan[b].push_back(arcs.size());
            arcs.push_back({a,{k,params[j],params[start]},y.Normalized()});
            start=j;
        }
    }
    std::vector<gp_Vec> normal(n);
    for (size_t i=0; i<n; ++i) if (!fan[i].empty()) {
        if (rim[i]<ends.size()) {
            const size_t k=rim[i], j=starts[k]+size_t(at[i]);
            const double t=at[i]-size_t(at[i]);
            auto along=edges[j]->DN(t,1).Normalized();
            if (t==0.) along+=edges[j==starts[k]?starts[k+1]-1:j-1]->DN(1.,1).Normalized();
            normal[i]=along.Crossed(arcs[fan[i][0]].direction);
        } else {
            for (auto a : fan[i]) for (auto b : fan[i]) {
                const auto cross=arcs[a].direction.Crossed(arcs[b].direction);
                if (cross.SquareMagnitude()>normal[i].SquareMagnitude()) normal[i]=cross;
            }
        }
        if (normal[i].Magnitude()<1e-8) reject(i,unclear);
        normal[i].Normalize();
    }
    std::vector<int> sign(n);
    std::vector<size_t> queue;
    auto orient=[&](size_t id,int value) {
        if (sign[id] && sign[id]!=value) reject(id,unclear);
        if (!sign[id]) queue.push_back(id);
        sign[id]=value;
    };
    orient(ends.front().front(),1);
    for (size_t j=0; j<queue.size(); ++j) {
        const auto i=queue[j];
        if (rim[i]<ends.size()) orient(next[i],sign[i]);
        for (auto h : fan[i]) {
            const auto& arc=arcs[h];
            const auto& s=arc.span;
            auto axis=arc.direction, carried=normal[i];
            // Minimal rotation from one unit tangent to the next.
            for (int step=1; step<=16; ++step) {
                auto v=step==16 ? -arcs[h^1].direction :
                    paths.curves[s.curve]->DN(s.at(step/16.),1)*(s.b-s.a);
                if (v.Magnitude()<=1e-12) reject(i,unclear);
                v.Normalize();
                const double d=1.+axis.Dot(v);
                if (d<=1e-10) reject(i,unclear);
                carried-=(axis+v)*(carried.Dot(v)/d);
                axis=v;
            }
            const auto dot=carried.Dot(normal[arc.to]);
            if (std::abs(dot)<1e-7) reject(i,unclear);
            orient(arc.to,sign[i]*(dot>0.?1:-1));
        }
    }
    // The clockwise neighbor of the returning half-edge keeps the same
    // face on the left. A boundary anchor has one possible continuation.
    std::vector<size_t> turn(arcs.size());
    for (size_t i=0; i<n; ++i) if (!fan[i].empty()) {
        if (!sign[i]) reject(i,open);
        if (rim[i]<ends.size()) continue;
        auto& order=fan[i];
        const auto z=normal[i]*sign[i];
        const auto y=z.Crossed(arcs[order.front()].direction);
        const auto x=y.Crossed(z);
        auto angle=[&](size_t h) {
            const auto& d=arcs[h].direction;
            return std::atan2(y.Dot(d),x.Dot(d));
        };
        std::sort(order.begin(),order.end(),[&](size_t a,size_t b){return angle(a)<angle(b);});
        for (size_t j=0; j<order.size(); ++j) {
            const auto a=order[j],b=order[(j+1)%order.size()];
            if (std::cos(angle(a)-angle(b))>1.-1e-12) reject(i,unclear);
            turn[b]=a;
        }
    }
    std::vector<bool> seen(arcs.size());
    std::vector<size_t> visited(n);
    std::vector<Region> regions;
    std::vector<std::vector<Spline>> rims;
    for (size_t k=0; k<ends.size(); ++k)
        rims.emplace_back(edges.begin()+starts[k],edges.begin()+starts[k+1]);
    for (size_t seed=0; seed<arcs.size(); ++seed) if (!seen[seed]) {
        Region sides;
        auto visit=[&](size_t id) {
            if (visited[id]==regions.size()+1) reject(id,open);
            visited[id]=regions.size()+1;
        };
        auto h=seed;
        do {
            const auto& arc=arcs[h];
            const auto i=arc.to;
            if (seen[h]) reject(i,unclear);
            seen[h]=true;
            visit(i);
            if (!sides.empty() && sides.back().curve==arc.span.curve) sides.back().b=arc.span.b;
            else sides.push_back(arc.span);
            if (rim[i]==ends.size()) {
                h=turn[h^1];
                continue;
            }
            const auto k=rim[i], to=sign[i]>0 ? next[i] : prev[i];
            visit(to);
            double a=at[i], b=at[to];
            if (sign[i]<0) std::swap(a,b);
            if (b<=a) b+=rims[k].size();
            sides.push_back(sign[i]>0 ? RegionSpan{count+k,a,b} : RegionSpan{count+k,b,a});
            h=fan[to].front();
        } while (h!=seed);
        if (sides.size()>1 && sides.front().curve==sides.back().curve) {
            sides.front().a=sides.back().a;
            sides.pop_back();
        }
        Region region;
        for (const auto& side : sides) {
            if (side.curve<count) { region.push_back(side); continue; }
            const auto k=side.curve-count;
            const auto& loop=rims[k];
            const double a=std::min(side.a,side.b), b=std::max(side.a,side.b);
            std::vector<double> cuts{a};
            for (size_t j=size_t(a)+1; j<b-1e-10; ++j)
                if (j-a>1e-10 && markers[4*(starts[k]+j%loop.size())+3]) cuts.push_back(j);
            cuts.push_back(b);
            const size_t first=region.size();
            for (size_t j=1; j<cuts.size(); ++j) {
                const int parts=cuts.size()==2 && sides.size()<4 ? int(5-sides.size()) : 1;
                auto pieces=guide_rim(loop,cuts[j-1],cuts[j],false,parts);
                if (parts==3) pieces[2]->Reverse();
                for (int p=0; p<parts; ++p) {
                    region.push_back({pool.size(),0.,1.});
                    pool.push_back(pieces[p]);
                }
            }
            if (side.b<side.a) {
                std::reverse(region.begin()+first,region.end());
                for (size_t j=first; j<region.size(); ++j) region[j]=region[j].reversed();
            }
        }
        if (region.size()<3) reject(arcs[seed].to,unclear);
        regions.push_back(std::move(region));
    }
    return regions;
}

// Insert whole paths into the disk in dependency order. Each section
// between two already installed picks must split exactly one current loop.
// No projection or mesh adjacency is involved, even on a wrapped scan.
std::vector<Region> trace_regions(const Inputs& in, const std::vector<Spline>& rim, const std::vector<double>& markers,
        const GuidePaths& paths, const std::vector<gp_Pnt>& nodes, const double* flags,
        std::vector<Spline>& pool) {
    struct Step { size_t from, to; RegionSpan span; };
    using Loop = std::vector<Step>;
    const size_t count = paths.lines.size();
    auto location = [&](size_t i) { return std::fmod(flags[2*i]+flags[2*i+1],double(rim.size())); };
    std::vector<bool> placed(nodes.size()), done(count);
    std::vector<Loop> loops(1);
    for (size_t j=0; j<paths.ends.size(); ++j) {
        const size_t a = paths.ends[j], b = paths.ends[(j+1)%paths.ends.size()];
        placed[a] = true;
        loops[0].push_back({a,b,{count,location(a),location(b)}});
    }
    for (size_t pass=0; pass<count; ++pass) {
        size_t k = 0;
        while (k<count && (done[k] || !placed[paths.lines[k].front()] || !placed[paths.lines[k].back()])) ++k;
        if (k==count) {
            for (size_t i=0; i<count; ++i) if (!done[i])
                send_fit(in,2,{xyz(nodes[paths.lines[i].front()]),xyz(nodes[paths.lines[i].back()])});
            throw std::invalid_argument("Connect the marked guides to the boundary or to guides that already divide the sheet");
        }
        done[k] = true;
        const auto& ids = paths.lines[k];
        const auto& params = paths.parameters[k];
        size_t first = 0;
        for (size_t last=1; last<ids.size(); ++last) if (placed[ids[last]]) {
            const auto a = ids[first], b = ids[last];
            size_t found = loops.size();
            for (size_t i=0; i<loops.size(); ++i) {
                bool hasA = false, hasB = false;
                for (const auto& step : loops[i]) {
                    hasA |= step.from==a;
                    hasB |= step.from==b;
                }
                if (!hasA || !hasB) continue;
                if (found!=loops.size()) {
                    send_fit(in,2,{xyz(nodes[a]),xyz(nodes[b])});
                    throw std::invalid_argument("Ambiguous guide connection. Choose points on different sides of one region");
                }
                found = i;
            }
            if (found==loops.size()) {
                send_fit(in,2,{xyz(nodes[a]),xyz(nodes[b])});
                throw std::invalid_argument("Missing shared fit point or junctions out of order between the red markers");
            }
            auto& loop = loops[found];
            auto start = [&](size_t id) {
                return std::find_if(loop.begin(),loop.end(),[&](const Step& s){return s.from==id;});
            };
            std::rotate(loop.begin(),start(a),loop.end());
            const auto split = start(b);
            Loop other(split,loop.end());
            loop.erase(split,loop.end());
            for (size_t j=first; j<last; ++j) {
                const size_t r = last-(j-first);
                other.push_back({ids[j],ids[j+1],{k,params[j],params[j+1]}});
                loop.push_back({ids[r],ids[r-1],{k,params[r],params[r-1]}});
            }
            loops.push_back(std::move(other));
            first = last;
        }
        for (auto id : ids) placed[id]=true;
    }
    std::vector<Region> regions;
    for (const auto& loop : loops) {
        Region sides;
        for (auto& step : loop) {
            if (!sides.empty() && sides.back().curve==step.span.curve) sides.back().b = step.span.b;
            else sides.push_back(step.span);
        }
        if (sides.size()>1 && sides.front().curve==sides.back().curve) {
            sides.front().a = sides.back().a;
            sides.pop_back();
        }
        Region region;
        size_t missing = sides.size()<4 ? 4-sides.size() : 0;
        for (auto side : sides) {
            if (side.curve!=count) { region.push_back(side); continue; }
            // Preserve explicit rim corners. On a smooth end arc supply
            // the missing parametric corners just as for a regular strip.
            if (side.b<=side.a) side.b+=rim.size();
            std::vector<double> cuts{side.a};
            for (size_t i=size_t(side.a)+1; i<side.b-1e-10; ++i)
                if (i-side.a>1e-10 && markers[4*(i%rim.size())+3]) cuts.push_back(i);
            cuts.push_back(side.b);
            auto add = [&](Spline curve) {
                region.push_back({pool.size(),0.,1.});
                pool.push_back(curve);
            };
            if (cuts.size()==2 && missing) {
                const int parts = int(std::min(size_t(2),missing))+1;
                auto arc = guide_rim(rim,side.a,side.b,false,parts);
                if (parts==3) arc[2]->Reverse();
                for (int j=0; j<parts; ++j) add(arc[j]);
                missing -= parts-1;
            } else {
                for (size_t j=1; j<cuts.size(); ++j)
                    add(guide_rim(rim,cuts[j-1],cuts[j],false,1)[0]);
            }
        }
        require(region.size()>=3,"Guide connections must enclose a region with at least three sides");
        regions.push_back(std::move(region));
    }
    return regions;
}

struct RegionPanel {
    std::array<RegionSpan,4> refs;
    Sides sides, slopes;
    Net net;
};

// Keep quads intact. In an n-sided region each corner owns a quad
// bounded by two original half-sides and two shared interior spokes.
std::vector<RegionPanel> region_panels(const std::vector<Region>& regions, std::vector<Spline>& pool,
                                        const GuidePaths& paths) {
    std::vector<RegionPanel> panels;
    auto add = [&](RegionSpan a, RegionSpan b, RegionSpan c, RegionSpan d) {
        RegionPanel panel{{d.reversed(),b,a,c.reversed()},{},{},{}};
        for (int k=0; k<4; ++k) panel.sides[k]=panel.refs[k].spline(pool,paths);
        panels.push_back(std::move(panel));
    };
    // Both sides of a subdivided guide may need a spoke at the same
    // parameter. Give them one common direction before solving either
    // patch. If a real guide ends there, its tangent takes precedence.
    using Site = std::pair<size_t,double>;
    std::map<Site,gp_Vec> across;
    std::vector<gp_Pnt> centers;
    for (const auto& region : regions) {
        gp_XYZ sum;
        for (const auto& side : region) sum += pool[side.curve]->Value(side.a).XYZ();
        centers.emplace_back(sum/double(region.size()));
        if (region.size()==4) continue;
        for (const auto& side : region) {
            const auto t = side.at(.5);
            const gp_Vec chord(pool[side.curve]->Value(t),centers.back());
            require(chord.Magnitude()>tol,"Cannot divide this guide region. Adjust the guide points");
            across[{side.curve,t}] += chord.Normalized()*(side.b>side.a?1.:-1.);
        }
    }
    for (const auto& region : regions) for (size_t j=0; j<region.size(); ++j) {
        const auto& side = region[j];
        auto it = across.find({side.curve,side.a});
        if (it==across.end()) continue;
        const auto& prev = region[(j+region.size()-1)%region.size()];
        const auto tangent = pool[prev.curve]->DN(prev.b,1)*(prev.a-prev.b);
        it->second = tangent*(side.b>side.a?1.:-1.);
    }
    for (size_t i=0; i<regions.size(); ++i) {
        const auto& region = regions[i];
        const auto n = region.size();
        if (n==4) {
            size_t start = 0;
            for (size_t j=0; j<4; ++j) {
                const auto& side = region[j];
                if (side.curve>=paths.axes.size() || !paths.axes[side.curve]) continue;
                const int dir = paths.axes[side.curve]*(side.b>side.a?1:-1);
                start = (j+(dir==2?0:dir==1?3:dir==-2?2:1))%4;
                break;
            }
            add(region[start],region[(start+1)%4],region[(start+2)%4],region[(start+3)%4]);
            continue;
        }
        std::vector<gp_Pnt> mid;
        for (const auto& side : region) {
            const auto& c = pool[side.curve];
            mid.push_back(c->Value(side.at(.5)));
        }
        const auto& center = centers[i];
        gp_Vec normal;
        for (size_t j=0; j<n; ++j)
            normal += gp_Vec(center,mid[j]).Crossed(gp_Vec(center,mid[(j+1)%n]));
        require(normal.Magnitude()>tol*tol,"Cannot find an interior plane for this guide region");
        normal.Normalize();
        std::vector<RegionSpan> spokes;
        for (size_t j=0; j<n; ++j) {
            const gp_Vec chord(mid[j],center);
            const auto& side = region[j];
            const auto dir = across.at({side.curve,side.at(.5)});
            require(dir.Magnitude()>tol,"Cannot resolve the interior guide connection");
            const auto start = dir.Normalized()*(side.b>side.a?1.:-1.)*chord.Magnitude();
            const auto end = chord-normal*normal.Dot(chord);
            require(end.Magnitude()>tol,"Cannot divide this guide region. Adjust the guide points");
            // The final quarter lies in the common center plane. This
            // allows non-opposite transverse directions at an n-way join.
            NCollection_Array1<gp_Pnt> poles(1,6);
            poles(1)=mid[j];
            poles(2)=mid[j].Translated(start*.25);
            poles(3)=center.Translated(end*-.5);
            poles(4)=center.Translated(end*(-1./6.));
            poles(5)=center.Translated(end*(-1./12.));
            poles(6)=center;
            NCollection_Array1<double> knots(1,3);
            NCollection_Array1<int> mult(1,3);
            knots(1)=0.; knots(2)=.75; knots(3)=1.;
            mult(1)=mult(3)=4; mult(2)=2;
            spokes.push_back({pool.size(),0.,1.});
            pool.push_back(new Geom_BSplineCurve(poles,knots,mult,3));
        }
        for (size_t j=0; j<n; ++j) {
            const auto k = (j+n-1)%n;
            auto a = region[j], b = region[k];
            a.b = a.at(.5);
            b.a = b.at(.5);
            add(a,spokes[j],spokes[k].reversed(),b);
        }
    }
    return panels;
}

struct RegionUse {
    size_t panel;
    int side;
    // Positive when increasing the transverse parameter goes inward.
    int inward() const { return side%2 ? -1 : 1; }
};

struct RegionSeam {
    RegionUse left, right;
    double lo, hi;
};

// Partition each shared curve at the union of both sides' endpoints.
// The intervals refer to one spline even when the local UVs run backwards.
std::vector<RegionSeam> region_seams(const std::vector<RegionPanel>& panels, size_t guides,
                                     size_t rimEnd, size_t curves, size_t& free) {
    std::vector<std::vector<RegionUse>> uses(curves);
    for (size_t i=0; i<panels.size(); ++i) for (int j=0; j<4; ++j) {
        const auto id = panels[i].refs[j].curve;
        if (id>=guides && id<rimEnd) ++free;
        else uses[id].push_back({i,j});
    }
    std::vector<RegionSeam> seams;
    for (size_t id=0; id<uses.size(); ++id) {
        if (id>=guides && id<rimEnd) continue;
        std::vector<double> cuts{0.,1.};
        for (auto u : uses[id]) {
            const auto& span = panels[u.panel].refs[u.side];
            cuts.insert(cuts.end(),{span.a,span.b});
        }
        std::sort(cuts.begin(),cuts.end());
        for (size_t i=1; i<cuts.size(); ++i) {
            const double a = cuts[i-1], b = cuts[i];
            if (b-a<=1e-12) continue;
            RegionUse pair[2]{};
            bool found[2]{};
            for (auto u : uses[id]) {
                const auto& span = panels[u.panel].refs[u.side];
                const double t = span.local((a+b)*.5);
                if (t<=0. || t>=1.) continue;
                const bool reverse = (span.b<span.a) != (u.side==1 || u.side==2);
                require(!found[reverse],"Overlapping guide regions");
                found[reverse]=true;
                pair[reverse]=u;
            }
            require(found[0] && found[1],"Open seam in the guide network");
            seams.push_back({pair[0],pair[1],a,b});
        }
    }
    return seams;
}

struct CrossSlope { gp_Vec value, derivative; };
using RegionField = std::map<double,CrossSlope>;

// At an extraordinary vertex the incoming directions may have different
// components along the seam. Transport that difference with the actual
// tangent until both sides have rotated into the shared middle direction.
// On a cubic span this is a quintic. Refine its Hermite representation
// only where needed, retaining zero twist at the panel corners.
void region_transition(RegionField& field, const Spline& edge, double start, double end,
                       const gp_Vec& from, const gp_Vec& to) {
    const auto [it,inserted] = field.emplace(start,CrossSlope{from,{}});
    require(inserted || it->second.value.IsEqual(from,tol,1e-7),"Conflicting guide directions at a junction");
    field[end] = {to,{}};
    const auto axis = to.Normalized();
    const auto tangent = edge->DN(start,1);
    const auto along = tangent-axis*axis.Dot(tangent);
    require(along.Magnitude()>tol,"Cannot resolve the transverse guide direction");
    const double shear = from.Dot(along)/along.SquareMagnitude();
    const double scale = from.Crossed(tangent).Magnitude()/tangent.Magnitude();
    if (std::abs(shear)*tangent.Magnitude()<1e-10*scale) return;
    const double dt = end-start;
    auto sample = [&](double s) {
        const double t = start+s*dt;
        const double w = s*s*(3.-2.*s), dw = 6.*s*(1.-s)/dt;
        const auto v = from+(edge->DN(t,1)-tangent)*shear;
        return CrossSlope{v*(1.-w)+to*w,(to-v)*dw+edge->DN(t,2)*(shear*(1.-w))};
    };
    auto refine = [&](auto&& self, double a, double b, const CrossSlope& x, const CrossSlope& y, int depth) -> void {
        const double h = (b-a)*dt;
        for (double f : {.25,.5,.75}) {
            const double g = 1.-f;
            const auto v = x.value*(g*g*(1.+2.*f))+y.value*(f*f*(1.+2.*g))+
                           (x.derivative*g-y.derivative*f)*(f*g*h);
            if ((v-sample(a+(b-a)*f).value).Magnitude()<=1e-7*scale) continue;
            require(depth<28 && std::abs(h)>1e-9,"Cannot resolve G1 near a curved junction. Adjust the guide or choose G0");
            const double m = .5*(a+b);
            const auto z = sample(m);
            field[start+m*dt] = z;
            self(self,a,m,x,z,depth+1);
            self(self,m,b,z,y,depth+1);
            break;
        }
    };
    refine(refine,0.,1.,it->second,field.at(end),0);
}

// The two inward fields must give opposite transverse directions modulo
// the seam tangent. At a T, the through panel gets its direction from
// the terminating guide, while retaining its own transverse speed.
void region_tangency(const Inputs& in, std::vector<RegionPanel>& panels, const std::vector<RegionSeam>& seams) {
    std::vector<std::array<RegionField,4>> fields(panels.size());
    for (auto seam : seams) {
        const RegionUse pair[] = {seam.left,seam.right};
        const auto& a = panels[pair[0].panel].refs[pair[0].side];
        const auto& b = panels[pair[1].panel].refs[pair[1].side];
        if (a.a==b.a && a.b==b.b && pair[0].side==(pair[1].side^1)) {
            const auto low = pair[0].side%2 ? pair[0] : pair[1];
            const auto high = pair[0].side%2 ? pair[1] : pair[0];
            auto& before = panels[low.panel];
            auto& after = panels[high.panel];
            const int axis = high.side;
            bool aligned = true;
            for (int k=0; k<2; ++k) {
                const auto x = before.sides[2-axis+k]->DN(1.,1);
                const auto y = after.sides[2-axis+k]->DN(0.,1);
                if (x.Magnitude()<=tol || y.Magnitude()<=tol || x.Angle(y)>1e-7) aligned = false;
            }
            if (aligned) {
                network_tangency(in,before.sides,after.sides,axis,before.slopes[low.side],after.slopes[high.side]);
                continue;
            }
        }
        gp_Vec ends[2][2], direction[2];
        auto local = [&](int s, double u) {
            const auto use = pair[s];
            return std::clamp(panels[use.panel].refs[use.side].local(u),0.,1.);
        };
        auto reject = [&](double u) {
            const auto& c = panels[pair[0].panel].sides[pair[0].side];
            send_fit(in,2,{xyz(c->Value(local(0,u)))});
            throw std::invalid_argument("G1 needs a common tangent plane at the red junction. Adjust the guides or choose G0");
        };
        for (int k=0; k<2; ++k) {
            const double u = k ? seam.hi : seam.lo;
            int through = -1;
            double speed = 0.;
            for (int s=0; s<2; ++s) {
                const auto use = pair[s];
                const auto& panel = panels[use.panel];
                const int axis = use.side<2 ? 2 : 0;
                const double t = local(s,u);
                const auto a = panel.sides[axis]->DN(use.side%2,1);
                const auto b = panel.sides[axis+1]->DN(use.side%2,1);
                if (t>1e-9 && t<1.-1e-9) {
                    through=s;
                    speed=(1.-t)*a.Magnitude()+t*b.Magnitude();
                } else {
                    ends[s][k]=(t<.5?a:b)*double(use.inward());
                    if (ends[s][k].Magnitude()<=tol) reject(u);
                }
            }
            if (through>=0) ends[through][k]=ends[1-through][k].Normalized()*-speed;
            const auto& c = panels[pair[0].panel].sides[pair[0].side];
            const auto along = c->DN(local(0,u),1);
            const auto a = along.Crossed(ends[0][k]), b = ends[1][k].Crossed(along);
            if (a.Magnitude()<=1e-9*along.Magnitude()*ends[0][k].Magnitude() ||
                b.Magnitude()<=1e-9*along.Magnitude()*ends[1][k].Magnitude() || a.Angle(b)>1e-6) reject(u);
            direction[k]=(ends[0][k].Normalized()-ends[1][k].Normalized()).Normalized();
        }
        double blend[] = {.8*seam.lo+.2*seam.hi, .2*seam.lo+.8*seam.hi};
        for (int k=0; k<2; ++k) if (!ends[0][k].IsOpposite(ends[1][k],1e-7)) {
            // End both transitions at the same parameter, staying within
            // the first polynomial span even on a reversed, split side.
            const double u = k ? seam.hi : seam.lo;
            const auto& edge = panels[pair[0].panel].sides[pair[0].side];
            for (int j=2; j<edge->NbKnots(); ++j) {
                const double t = a.at(edge->Knot(j));
                if (k ? t>blend[k] && t<u-1e-12 : t<blend[k] && t>u+1e-12)
                    blend[k] = .2*u+.8*t;
            }
        }
        for (int s=0; s<2; ++s) {
            const auto use = pair[s];
            auto& field = fields[use.panel][use.side];
            const double speed = std::sqrt(ends[s][0].Magnitude()*ends[s][1].Magnitude());
            for (int k=0; k<2; ++k) {
                const double u = k ? seam.hi : seam.lo;
                const double t = local(s,u);
                const gp_Vec d = ends[s][k]*double(use.inward());
                const auto& edge = panels[use.panel].sides[use.side];
                region_transition(field,edge,t,local(s,blend[k]),d,direction[k]*(speed*use.inward()*(s?-1.:1.)));
            }
        }
    }
    for (size_t i=0; i<panels.size(); ++i) for (int side=0; side<4; ++side) {
        const auto& field = fields[i][side];
        if (field.empty()) continue;
        const int n = int(field.size());
        NCollection_Array1<gp_Pnt> poles(1,2*n);
        NCollection_Array1<double> knots(1,n);
        NCollection_Array1<int> mult(1,n);
        int j = 0;
        for (const auto& [t,d] : field) {
            ++j;
            knots(j) = j==1 ? 0. : j==n ? 1. : t;
            mult(j) = j==1 || j==n ? 4 : 2;
        }
        j=0;
        for (const auto& item : field) {
            const auto& d = item.second;
            ++j;
            const double prev = j==1 ? 0. : knots(j)-knots(j-1);
            const double next = j==n ? 0. : knots(j+1)-knots(j);
            poles(2*j-1) = gp_Pnt((d.value-d.derivative*(prev/3.)).XYZ());
            poles(2*j) = gp_Pnt((d.value+d.derivative*(next/3.)).XYZ());
        }
        panels[i].slopes[side] = new Geom_BSplineCurve(poles,knots,mult,3);
    }
}

void fit_regions(const Inputs& in, GuideUpdate& update, const std::vector<Spline>& rim,
                 const std::vector<double>& markers, const GuidePaths& paths,
                 const std::vector<gp_Pnt>& nodes, const double* flags, bool tangent, double smoothing,
                 double offset, History& history, Shapes& out) {
    auto pool = paths.curves;
    const auto regions = paths.rimStarts.size()>2
        ? trace_boundaries(in,rim,markers,paths,nodes,flags,pool)
        : trace_regions(in,rim,markers,paths,nodes,flags,pool);
    const size_t rimEnd = pool.size();
    auto panels = region_panels(regions,pool,paths);
    size_t free = 0;
    const auto seams = region_seams(panels,paths.lines.size(),rimEnd,pool.size(),free);
    // Coplanar loops already share a tangent plane. Forcing a common
    // transverse speed around a tapered ring can invert its corners.
    // Keep the G1 normal check below, including after support matching.
    const auto planar = [&] {
        if (paths.rimStarts.size()<=2 || panels.empty()) return false;
        const auto& sides=panels.front().sides;
        const auto normal=sides[0]->DN(0.,1).Crossed(sides[2]->DN(0.,1));
        if (normal.Magnitude()<=tol*tol) return false;
        const gp_Pln plane(sides[0]->StartPoint(),gp_Dir(normal));
        for (const auto& curve : pool) for (int j=1; j<=curve->NbPoles(); ++j)
            if (plane.Distance(curve->Pole(j))>1e-9) return false;
        for (const auto& link : update.supports) if (link.order) {
            GeomAdaptor_Surface surface(link.surface);
            if (surface.GetType()!=GeomAbs_Plane ||
                !surface.Plane().Axis().Direction().IsParallel(plane.Axis().Direction(),1e-10)) return false;
        }
        return true;
    };
    if (tangent && !planar()) region_tangency(in,panels,seams);
    for (auto& panel : panels) panel.net = update.panel(panel.sides,panel.slopes,smoothing);
    double error = 0.;
    for (const auto& seam : seams) {
        const auto& edge = pool[panels[seam.left.panel].refs[seam.left.side].curve];
        // Check the refined spans near junctions too. Sampling only the
        // original guide knots could skip an entire tangent transition.
        std::vector<double> cuts{seam.lo,seam.hi};
        for (auto use : {seam.left,seam.right}) {
            const auto& panel = panels[use.panel];
            for (const auto& c : {panel.sides[use.side],panel.slopes[use.side]}) if (!c.IsNull())
                for (int j=2; j<c->NbKnots(); ++j) {
                    const double u = panel.refs[use.side].at(c->Knot(j));
                    if (u>seam.lo && u<seam.hi) cuts.push_back(u);
                }
        }
        std::sort(cuts.begin(),cuts.end());
        for (size_t j=1; j<cuts.size(); ++j) {
            const double a = cuts[j-1], b = cuts[j];
            if (b-a<=1e-12) continue;
            for (int k=0; k<=16; ++k) {
                const double u = a+(b-a)*k/16.;
                const auto point = edge->Value(u);
                auto normal = [&](RegionUse use) {
                    const auto& panel = panels[use.panel];
                    const double t = std::clamp(panel.refs[use.side].local(u),0.,1.);
                    gp_Pnt q;
                    gp_Vec du,dv;
                    panel.net->D1(use.side<2?t:use.side%2,use.side<2?use.side%2:t,q,du,dv);
                    error = std::max(error,q.Distance(point));
                    const auto n = du.Crossed(dv);
                    if (n.Magnitude()<=1e-9*du.Magnitude()*dv.Magnitude()) {
                        send_fit(in,2,{xyz(point)});
                        throw std::invalid_argument("The guide region collapses at the red marker. Adjust the nearby guides");
                    }
                    return n;
                };
                const auto n = normal(seam.left), m = normal(seam.right);
                if (tangent && n.Angle(m)>1e-5) {
                    send_fit(in,2,{xyz(point)});
                    throw std::invalid_argument("Cannot match G1 at the red marker. Adjust the guide or choose G0");
                }
            }
        }
    }
    require(error<=patch_tolerance,"Cannot preserve the guide curves");
    if (in.max_point_error) *in.max_point_error = error;
    Shapes faces;
    for (size_t i=0; i<panels.size(); ++i) {
        update.display(i,offset,true);
        if (in.validate) {
            auto face = finish_fit(BRepBuilderAPI_MakeFace(panels[i].net,tol).Face(),-offset,nullptr,&in);
            face.Reverse();
            faces.push_back(face);
        }
    }
    update.finish();
    if (!in.validate) return;
    sew(faces,history,out,patch_tolerance);
    require(out.size()==1 && out.front().ShapeType()==TopAbs_SHELL && free_edges(out.front())==free,
            "Cannot join the guide regions. Check the offset and boundary");
    if (tangent) BRepLib::EncodeRegularity(out.front(),1e-5);
}

void fit_guide(const Inputs& in, History& history, Shapes& out) {
    const auto* p = in.values;
    const size_t count = size_t(p[0]), interior = size_t(p[2]);
    const size_t end = 3+4*count+3*interior;
    const size_t trailer=3*in.body_count;
    require(count>=3 && in.path_count && in.count>=end+3+2*(interior+2)+trailer,
            "Expected complete guides and boundary");
    // Shared junctions repeat slots. The packed nodes are dense, followed
    // by continuity, optional loop start indices and the linked edges.
    require(in.slot_count>=2,"Incomplete guide");
    const size_t n = 1+*std::max_element(in.slots,in.slots+in.slot_count);
    require(n>=interior+2 && in.slot_count>=n && in.count>=end+2+2*n+1+trailer,
            "Expected complete guides and boundary");
    std::vector<double> localFlags(p+end+2,p+end+3+2*n);
    std::vector<size_t> starts{0}, previous(count), next(count);
    const size_t limit=in.count-trailer;
    size_t action=end+3+2*n;
    for (; action<limit && p[action]!=-1.; ++action) {
        const size_t j=action;
        require(p[j]>=starts.back()+3 && p[j]<=count-3,"Invalid boundary range");
        starts.push_back(size_t(p[j]));
    }
    starts.push_back(count);
    for (size_t k=1; k<starts.size(); ++k) for (size_t i=starts[k-1]; i<starts[k]; ++i) {
        next[i]=i+1==starts[k] ? starts[k-1] : i+1;
        previous[next[i]]=i;
    }
    auto* flags = localFlags.data();
    const auto* ids = in.slots;
    const bool tangent = flags[2*n] != 0.;
    std::vector<double> markers(p+3,p+3+4*count);
    std::vector<Spline> linked(count);
    const auto supports=linked_rim(in,markers,linked,next);
    GuideUpdate update(in,supports);
    std::vector<Spline> edges;
    for (size_t k=1; k<starts.size(); ++k) {
        const auto lo=starts[k-1],hi=starts[k];
        const auto loop=mesh_loop(markers.data()+4*lo,hi-lo,{linked.begin()+lo,linked.begin()+hi});
        for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) {
            double a,b;
            const auto& edge = it.Current();
            auto curve = BRep_Tool::Curve(edge,a,b);
            auto span = GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(curve,a,b));
            if (edge.Orientation()==TopAbs_REVERSED) span->Reverse();
            span->IncreaseDegree(3);
            NCollection_Array1<double> knots(span->Knots());
            BSplCLib::Reparametrize(0.,1.,knots);
            span->SetKnots(knots);
            edges.push_back(span);
        }
    }
    require(edges.size()==count,"Could not follow the rim");
    std::vector<const RimSupport*> support(count);
    for (const auto& link : supports) support[link.segment]=&link;
    if (!supports.empty()) for (size_t i=0; i<count; ++i) {
        if (support[i]) continue;
        steer_span(in,edges[i],0,i,{support[previous[i]],1.},{support[next[i]],0.});
    }
    std::vector<gp_Pnt> nodes;
    for (size_t j=3+4*count; j<end; j+=3) nodes.emplace_back(p[j],p[j+1],p[j+2]);
    for (size_t i=interior; i<n; ++i) {
        const auto index=size_t(flags[2*i]);
        auto& t=flags[2*i+1];
        const auto& span=edges.at(index);
        if (!linked[index].IsNull() && t>0. && t<1.) {
            GeomAdaptor_Curve c(span);
            GCPnts_AbscissaPoint at(1e-9,c,GCPnts_AbscissaPoint::Length(c,1e-9)*t,0.);
            require(at.IsDone(),"Cannot place the guide endpoint on this edge");
            t=at.Parameter();
        }
        nodes.push_back(span->Value(t));
    }
    auto contact=[&](size_t id, int minimumOrder=1) -> RimContact {
        if (id<interior || supports.empty()) return {};
        size_t i=size_t(flags[2*id]);
        double t=flags[2*id+1];
        // A marker hit is stored as the start of the next segment.
        if (!support[i] || support[i]->order<minimumOrder) {
            if (t==0.) { i=previous[i]; t=1.; }
            else if (t==1.) { i=next[i]; t=0.; }
        }
        return support[i] && support[i]->order>=minimumOrder ? RimContact{support[i],t} : RimContact{};
    };
    auto interpolated=[&](const Inputs& sink, const std::vector<gp_Pnt>& picks,
                          size_t line, const size_t* indices, size_t length, size_t j) {
        auto span=GeomConvert::CurveToBSplineCurve(guide_span(picks,indices,length,j,flags));
        if (!supports.empty() && (j==1 || j+1==length))
            steer_span(sink,span,line+1,j-1,contact(indices[j-1]),contact(indices[j]));
        return span;
    };
    std::vector<std::vector<Spline>> preserved(in.path_count);
    size_t selected=in.path_count;
    if (action<limit) {
        require(limit>=action+3 && (limit-action-3)%5==0,"Invalid guide adjustment");
        selected=size_t(p[action+1]);
        const double amount=p[action+2];
        std::vector<size_t> first{0};
        for (size_t i=0;i<in.path_count;++i) {
            require(in.paths[i]>=2 && size_t(in.paths[i])<=in.slot_count-first.back(),"Incomplete guide");
            first.push_back(first.back()+in.paths[i]);
        }
        // Keep the source cubic and its original knots. Only the cut between
        // two adjoining spans moves when a shared junction slides.
        std::vector<std::map<size_t,gp_Pnt>> originals(in.path_count);
        for (size_t k=action+3;k<limit;k+=5)
            originals.at(size_t(p[k])).emplace(size_t(p[k+1]),gp_Pnt(p[k+2],p[k+3],p[k+4]));
        std::map<size_t,gp_Pnt> moves;
        Handle(Geom_Plane) plane;
        if (selected<in.path_count) {
            const auto start=first[selected],last=first[selected+1]-1;
            require(last>=start+3,"Straighten needs two interior points");
            const auto& a=nodes[ids[start]];
            const gp_Vec axis(a,nodes[ids[last]]);
            gp_XYZ mean(0,0,0);
            for (size_t j=start+1;j<last;++j) mean+=nodes[ids[j]].XYZ();
            mean/=double(last-start-1);
            auto normal=axis.Crossed(gp_Vec(a,gp_Pnt(mean)));
            require(axis.Magnitude()>tol && normal.Magnitude()>tol*axis.Magnitude(),
                    "The endpoints and mean do not define a plane");
            normal.Normalize();
            plane=new Geom_Plane(a,gp_Dir(normal));
            for (size_t j=start+1;j<last;++j) {
                const auto id=ids[j];
                const auto& q=nodes[id];
                const double distance=gp_Vec(a,q).Dot(normal);
                if (std::abs(distance)>1e-10 && amount>0.)
                    moves.emplace(id,q.Translated(normal*(-amount*distance)));
            }
        }
        Inputs quiet=in;
        quiet.guide_context=nullptr;
        std::map<size_t,gp_Pnt> shared;
        for (size_t i=0;i<in.path_count;++i) {
            if (i==selected) continue;
            const size_t length=in.paths[i];
            const auto* line=ids+first[i];
            if (originals[i].empty() && std::none_of(line,line+length,[&](size_t id){return moves.count(id);})) continue;
            auto source=nodes;
            for (const auto& [j,q]:originals[i]) {
                require(j>0 && j<length-1,"Invalid slide source");
                source[line[j]]=q;
            }
            std::vector<Spline> pieces;
            for (size_t j=1;j<length;++j) {
                require(source[line[j-1]].Distance(source[line[j]])>tol,"Coincident source picks");
                pieces.push_back(interpolated(quiet,source,i,line,length,j));
            }
            auto curve=joined_spline(pieces);
            auto params=guide_parameters(curve,pieces);
            const auto knots=params;
            for (const auto& [j,q]:originals[i]) {
                GeomAPI_ProjectPointOnCurve proj(nodes[line[j]],curve,knots[j-1],knots[j+1]);
                require(proj.NbPoints() && proj.LowerDistance()<=tol,"Shared point left the crossing guide");
                params[j]=proj.LowerDistanceParameter();
            }
            for (size_t j=0;j<length;++j) {
                const auto id=line[j];
                if (!moves.count(id)) continue;
                require(j && j+1<length,"Cannot slide the endpoint of another guide");
                GeomAPI_IntCS hit(curve,plane);
                double best=1e100,target=0.;
                if (hit.IsDone()) for (int k=1;k<=hit.NbPoints();++k) {
                    double u,v,t;
                    hit.Parameters(k,u,v,t);
                    const double delta=std::abs(t-params[j]);
                    if (t>params[j-1]+1e-10 && t<params[j+1]-1e-10 && delta<best) {
                        best=delta;
                        target=t;
                    }
                }
                require(best<1e100,"The crossing guide misses the plane between neighboring points");
                params[j]+=amount*(target-params[j]);
                const auto q=curve->Value(params[j]);
                require(shared.emplace(id,q).first->second.Distance(q)<=tol,
                        "The crossing guides cannot slide to the same point");
            }
            for (size_t j=1;j<length;++j) {
                require(params[j]>params[j-1]+1e-10,"Shared points cannot change order");
                auto piece=Spline::DownCast(curve->Copy());
                piece->Segment(params[j-1],params[j]);
                NCollection_Array1<double> local(piece->Knots());
                BSplCLib::Reparametrize(0.,1.,local);
                piece->SetKnots(local);
                preserved[i].push_back(piece);
            }
        }
        for (const auto& [id,q]:moves) nodes[id]=shared.count(id)?shared.at(id):q;
    }
    auto makeSpan=[&](size_t line, const size_t* indices, size_t length, size_t j) {
        if (line!=selected && preserved[line].empty()) return interpolated(in,nodes,line,indices,length,j);
        Inputs quiet=in;
        quiet.guide_context=nullptr;
        auto span=preserved[line].empty()?interpolated(quiet,nodes,line,indices,length,j):preserved[line][j-1];
        if (in.guide_context) {
            Positions samples;
            for (int k=0;k<=24;++k) samples.push_back(xyz(span->Value(k/24.)));
            in.span_sink(in.guide_context,line+1,j-1,samples.data(),samples.size());
        }
        return span;
    };
    if (in.path_count>1 || starts.size()>2) {
        GuidePaths paths;
        paths.rimStarts=starts;
        auto grid = build_guide_network(in,edges,nodes,interior,flags,paths,makeSpan);
        if (grid.rows) return fit_grid(in,update,std::move(grid),tangent,p[end],p[end+1],history,out);
        return fit_regions(in,update,edges,markers,paths,nodes,flags,tangent,p[end],p[end+1],history,out);
    }
    require(in.slot_count==n && size_t(in.paths[0])==n,"Incomplete guide");
    require(nodes.at(ids[0]).Distance(nodes.at(ids[n-1]))>tol,"Choose distinct guide endpoints");
    for (size_t i=1; i<n; ++i)
        require(nodes.at(ids[i-1]).Distance(nodes.at(ids[i]))>tol,"Guide points must be distinct");
    std::vector<Spline> spans;
    for (size_t j=1; j<n; ++j)
        spans.push_back(makeSpan(0,ids,n,j));
    double a = flags[2*ids[0]]+flags[2*ids[0]+1];
    double b = flags[2*ids[n-1]]+flags[2*ids[n-1]+1];
    const bool linkedStart=contact(ids[0],0).link, linkedEnd=contact(ids[n-1],0).link;
    const bool strip=tangent && (linkedStart || linkedEnd);
    // Solve from the linked edge in either picking direction. Keep the
    // span notifications above in the editor's original segment order.
    const bool reverseGuide=strip && linkedEnd && (!linkedStart || b<a);
    if (reverseGuide) {
        std::swap(a,b);
        std::reverse(spans.begin(),spans.end());
        for (auto& span : spans) span->Reverse();
    }
    const auto guide = joined_spline(spans);
    Rim rims[] = {guide_rim(edges,a,b,false),guide_rim(edges,b,a,true)};
    Net panels[2];
    for (int k=0; k<2; ++k) {
        const auto derivative = tangent ? guide_derivative(in,guide,rims[k],rims[1-k],strip) : Spline();
        panels[k] = update.panel({guide,rims[k][1],rims[k][0],rims[k][2]}, {derivative}, p[end],strip);
    }
    // Check both sides in a common direction, including inside every
    // knot span. The guide tangent may change at a sharp pick.
    for (int i=1; i<guide->NbKnots(); ++i) for (int j=0; j<=16; ++j) {
        const double u = guide->Knot(i)+(guide->Knot(i+1)-guide->Knot(i))*j/16.;
        gp_Vec normals[2];
        for (int k=0; k<2; ++k) {
            gp_Pnt q;
            gp_Vec du,dv;
            panels[k]->D1(u,0.,q,du,dv);
            require(q.Distance(guide->Value(u)) <= patch_tolerance, "Cannot preserve the guide curve");
            normals[k] = du.Crossed(dv);
            require(normals[k].Magnitude() > 1e-9*du.Magnitude()*dv.Magnitude(),
                    "The sheet collapses along the guide. Move the guide or its endpoints");
        }
        if (tangent && !normals[0].IsOpposite(normals[1],1e-5)) {
            send_fit(in,2,{xyz(guide->Value(u))});
            throw std::invalid_argument("Cannot match G1 at the red marker. Adjust the guide or choose G0");
        }
    }
    for (int k=0; k<2; ++k) update.display(k,p[end+1],!k);
    update.finish();
    if (!in.validate) return;
    Shapes faces;
    for (int k=0; k<2; ++k) {
        // The first rim follows the wire from A to B, opposite to the
        // natural traversal of its v=1 edge. Keep offset signs consistent.
        auto face = finish_fit(BRepBuilderAPI_MakeFace(panels[k],tol).Face(), k ? p[end+1] : -p[end+1],nullptr,&in);
        if (!k) face.Reverse();
        faces.push_back(face);
    }
    sew(faces,history,out,patch_tolerance);
    require(out.size()==1 && out.front().ShapeType()==TopAbs_SHELL && free_edges(out.front())==6,
            "Cannot join both faces along the guide. Check the offset and boundary");
    if (tangent) BRepLib::EncodeRegularity(out.front(),1e-5);
    const auto params=guide_parameters(guide,spans);
    double error = 0.;
    for (size_t j=1; j+1<n; ++j)
        for (const auto& panel : panels)
            error = std::max(error,panel->Value(params[j],0.).Distance(nodes[ids[reverseGuide ? n-1-j : j]]));
    require(error<=patch_tolerance,"Cannot preserve the guide picks");
    if (in.max_point_error) *in.max_point_error = error;
}

TopoDS_Face four_sided_patch(const TopoDS_Wire& loop) {
    std::array<Handle(Geom_TrimmedCurve), 4> curves;
    BRepTools_WireExplorer it(loop);
    for (auto& curve : curves) {
        if (!it.More())
            return {};
        const auto& edge = it.Current();
        double a, b;
        auto source = BRep_Tool::Curve(edge, a, b);
        if (source.IsNull())
            return {};
        curve = new Geom_TrimmedCurve(source, a, b, true, false);
        if (edge.Orientation() == TopAbs_REVERSED)
            curve->Reverse();
        it.Next();
    }

    // Surface Extrude can represent a straight side as a two-pole spline.
    auto straight = [&](int i) {
        GeomAdaptor_Curve c(curves[i]);
        return c.GetType() == GeomAbs_Line || (c.GetType() == GeomAbs_BSplineCurve && c.NbPoles() == 2);
    };
    if (straight(0) && straight(2))
        std::rotate(curves.begin(), curves.begin() + 1, curves.end());
    TopoDS_Face panel;
    if (straight(1) && straight(3)) {
        // Opposite sections traverse the wire in opposite directions.
        curves[2]->Reverse();
        // BRepFill adds pcurves to its input edges. Keep the source bodies untouched.
        panel = BRepFill::Face(BRepBuilderAPI_MakeEdge(curves[0]).Edge(), BRepBuilderAPI_MakeEdge(curves[2]).Edge());
    } else {
        auto spline = [&](int i) { return GeomConvert::CurveToBSplineCurve(curves[i]); };
        GeomFill_BSplineCurves fill(spline(0), spline(1), spline(2), spline(3), GeomFill_StretchStyle);
        panel = BRepBuilderAPI_MakeFace(fill.Surface(), tol).Face();
    }
    if (panel.IsNull() || !BRepCheck_Analyzer(panel).IsValid())
        return {};

    // Match by endpoints, then check coincidence along each trimmed edge.
    // Conics and their rational splines need not share a parameterization.
    size_t matched = 0;
    for (TopExp_Explorer edges(panel, TopAbs_EDGE); edges.More(); edges.Next()) {
        const auto& side = TopoDS::Edge(edges.Current());
        auto p = BRep_Tool::Pnt(TopExp::FirstVertex(side)), q = BRep_Tool::Pnt(TopExp::LastVertex(side));
        auto found = std::find_if(curves.begin() + matched, curves.end(), [&](const auto& curve) {
            auto a = curve->StartPoint(), b = curve->EndPoint();
            return (a.IsEqual(p, patch_tolerance) && b.IsEqual(q, patch_tolerance)) ||
                   (a.IsEqual(q, patch_tolerance) && b.IsEqual(p, patch_tolerance));
        });
        if (found == curves.end())
            return {};
        IntTools_EdgeEdge check(BRepBuilderAPI_MakeEdge(*found).Edge(), side);
        check.Perform();
        if (!check.IsDone() || check.CommonParts().Length() != 1 || check.CommonParts().First().Type() != TopAbs_EDGE)
            return {};
        BRepLib_CheckCurveOnSurface fit(side, panel);
        fit.Perform();
        if (!fit.IsDone() || !(fit.MaxDistance() <= patch_tolerance))
            return {};
        std::iter_swap(curves.begin() + matched++, found);
    }
    return matched == curves.size() ? panel : TopoDS_Face{};
}

// A fitted sheet can split one smooth side at every guide. Build the panel
// on four composite curves but keep each original trim as a separate edge.
TopoDS_Face segmented_patch(const Inputs& in, const TopoDS_Wire& loop) {
    std::vector<Spline> spans;
    for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) {
        const auto& edge = it.Current();
        double a, b;
        auto source = BRep_Tool::Curve(edge, a, b);
        if (source.IsNull()) return {};
        auto span = GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(source, a, b, true, false));
        // guide_panel blends polynomial cubic rows. Never approximate a higher
        // degree or rational boundary to force it into that representation.
        if (span->IsRational() || span->Degree() > 3) return {};
        if (edge.Orientation() == TopAbs_REVERSED) span->Reverse();
        span->IncreaseDegree(3);
        NCollection_Array1<double> knots(span->Knots());
        BSplCLib::Reparametrize(0., 1., knots);
        span->SetKnots(knots);
        spans.push_back(span);
    }
    const int n = int(spans.size());
    if (n != loop.NbChildren() || n < 5) return {};

    // Split at the longest diagonal. Use signed area so a concavity on
    // one arc cannot put both remaining corners on the same side.
    std::vector<gp_Pnt> vertices;
    for (const auto& span : spans) vertices.push_back(span->StartPoint());
    std::array<int, 5> corner{};
    gp_Vec normal;
    for (int i = 1; i + 1 < n; ++i)
        normal += gp_Vec(vertices[0], vertices[i]).Crossed(gp_Vec(vertices[0], vertices[i + 1]));
    if (normal.Magnitude() <= tol * tol) return {};
    normal.Normalize();
    double longest2 = 0.;
    for (int i = 0; i < n; ++i) for (int j = i + 2; j < n; ++j) {
        if (i == 0 && j == n - 1) continue;
        const auto d = vertices[i].SquareDistance(vertices[j]);
        if (d > longest2) {
            longest2 = d;
            corner = {i, i + 1, j, j + 1, i + n};
        }
    }
    const auto& origin = vertices[corner[0]];
    const auto across = gp_Vec(origin, vertices[corner[2]]).Crossed(normal);
    for (int k : {1, 3}) {
        double widest = 0.;
        for (int i = corner[k - 1] + 1; i < corner[k + 1]; ++i) {
            const double d = (k == 1 ? 1. : -1.) * across.Dot(gp_Vec(origin, vertices[i % n]));
            if (d > widest) {
                widest = d;
                corner[k] = i;
            }
        }
        if (widest <= std::sqrt(longest2) * tol) return {};
    }

    Sides sides;
    std::array<std::vector<double>, 4> parameters;
    for (int k = 0; k < 4; ++k) {
        std::vector<Spline> pieces;
        for (int j = corner[k]; j < corner[k+1]; ++j) pieces.push_back(spans[j % n]);
        sides[k] = joined_spline(pieces);
        parameters[k] = guide_parameters(sides[k], pieces);
        if (k >= 2) sides[k]->Reverse();
    }
    // The loop visits bottom, right, top, left. The panel takes both U
    // curves followed by both V curves, all in increasing parameter order.
    auto panel = guide_panel({sides[0], sides[2], sides[3], sides[1]}, {}, 0., false);
    BRep_Builder builder;
    TopoDS_Face cap;
    builder.MakeFace(cap, panel, tol);
    BRepBuilderAPI_MakeWire boundary;
    const gp_Pnt2d uv[] = {{0.,0.}, {1.,0.}, {1.,1.}, {0.,1.}, {0.,0.}};
    for (int k = 0; k < 4; ++k) {
        const gp_Vec2d direction(uv[k], uv[k+1]);
        for (int j = corner[k]; j < corner[k+1]; ++j) {
            const auto edge = BRepBuilderAPI_MakeEdge(spans[j % n]).Edge();
            NCollection_Array1<gp_Pnt2d> ends(1, 2);
            for (int h : {0, 1})
                ends(1+h) = uv[k].Translated(direction * parameters[k][j - corner[k] + h]);
            builder.UpdateEdge(edge, new Geom2d_BezierCurve(ends), cap, tol);
            boundary.Add(edge);
            if (!boundary.IsDone()) return {};
        }
    }
    builder.Add(cap, boundary.Wire());
    finish_fit(cap, 0.);
    sample_fit(in, cap);
    return cap;
}

// Verify against the trimmed B-spline, not just the intermediate plate.
// A point on the untrimmed extension cannot constrain the selected opening.
std::string check_patch_interior(const TopoDS_Face& result, const std::vector<gp_Pnt>& points,
                                 const std::vector<TopoDS_Wire>& guides) {
    auto surface = BRep_Tool::Surface(result);
    auto contains = [&](const gp_Pnt& p, bool allowRim) {
        GeomAPI_ProjectPointOnSurf projection(p, surface, tol);
        if (!projection.NbPoints() || !(projection.LowerDistance() <= patch_tolerance)) return false;
        double u, v;
        projection.LowerDistanceParameters(u, v);
        auto state = BRepClass_FaceClassifier(result, gp_Pnt2d(u, v), tol).State();
        return state == TopAbs_IN || (allowRim && state == TopAbs_ON);
    };
    for (size_t i = 0; i < points.size(); ++i)
        if (!contains(points[i], false))
            return "Patch cannot pass through interior point " + std::to_string(i + 1) + " within the boundary";
    for (size_t i = 0; i < guides.size(); ++i) {
        for (BRepTools_WireExplorer it(guides[i]); it.More(); it.Next()) {
            BRepAdaptor_Curve curve(it.Current());
            NCollection_Array1<double> knots(1, curve.NbIntervals(GeomAbs_CN) + 1);
            curve.Intervals(knots, GeomAbs_CN);
            for (int k = 1; k < knots.Upper(); ++k)
                for (int j = 0; j <= 127; ++j)
                    if (!contains(curve.Value(knots(k) + (knots(k+1)-knots(k))*j/127.), true))
                        return "Patch cannot follow guide " + std::to_string(i + 1) + " within the boundary";
        }
    }
    return {};
}

// A cubic perimeter can be retained exactly while solving for an interior
// displacement. For coplanar supports lock the corresponding derivative rows.
TopoDS_Face constrained_panel(const Inputs& in, const TopoDS_Wire& loop,
                              const std::vector<gp_Pnt>& points, const std::vector<TopoDS_Wire>& guides) {
    for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) {
        BRepAdaptor_Curve c(it.Current());
        if (c.GetType() == GeomAbs_Line) continue;
        if ((c.GetType() != GeomAbs_BSplineCurve && c.GetType() != GeomAbs_BezierCurve)
            || c.IsRational() || c.Degree() > 3) return {};
    }
    const double corners[16] = {0,0,0,1, 0,0,0,1, 0,0,0,1, 0,0,0,1};
    auto base = fitted_perimeter(loop, corners);
    int locked = 0, curvature = 0;
    for (int i = 0; i < 4; ++i) {
        if (!in.values[i]) continue;
        BRepAdaptor_Curve c(TopoDS::Edge(in.edges[i]->value));
        auto a = c.Value(c.FirstParameter()), b = c.Value(c.LastParameter());
        const gp_Pnt ends[4][2] = {{base->Value(0,0),base->Value(1,0)}, {base->Value(0,1),base->Value(1,1)},
                                   {base->Value(0,0),base->Value(0,1)}, {base->Value(1,0),base->Value(1,1)}};
        int side = 0;
        for (; side < 4; ++side) {
            const auto& e = ends[side];
            if ((a.Distance(e[0]) < tol && b.Distance(e[1]) < tol) ||
                (a.Distance(e[1]) < tol && b.Distance(e[0]) < tol)) break;
        }
        if (side == 4) return {};
        locked |= 1 << side;
        if (in.values[i] == 2) curvature |= 1 << side;
    }
    std::vector<FitSample> samples;
    auto add = [&](const gp_Pnt& p) {
        GeomAPI_ProjectPointOnSurf projection(p, base, tol);
        if (!projection.NbPoints()) return false;
        double u, v;
        projection.LowerDistanceParameters(u, v);
        if (std::min({u,v,1-u,1-v}) <= 1e-10) return projection.LowerDistance() <= patch_tolerance;
        samples.push_back({u,v,p.XYZ()-base->Value(u,v).XYZ()});
        return true;
    };
    for (const auto& p : points) if (!add(p)) return {};
    for (const auto& guide : guides) {
        for (BRepTools_WireExplorer it(guide); it.More(); it.Next()) {
            BRepAdaptor_Curve curve(it.Current());
            NCollection_Array1<double> knots(1, curve.NbIntervals(GeomAbs_CN)+1);
            curve.Intervals(knots, GeomAbs_CN);
            for (int k = 1; k < knots.Upper(); ++k)
                for (int j = 0; j <= 96; ++j)
                    if (!add(curve.Value(knots(k) + (knots(k+1)-knots(k))*j/96.))) return {};
        }
    }
    const double aspect = base->Value(1,.5).Distance(base->Value(0,.5)) /
                          base->Value(.5,1).Distance(base->Value(.5,0));
    if (!(aspect > 0) || !std::isfinite(aspect) || samples.empty()) return {};
    for (int cells : {4,8,16,32}) {
        auto field = displacement_field();
        for (int j = 1; j < cells; ++j) {
            field->InsertUKnot(double(j)/cells, 1, 1e-10, false);
            field->InsertVKnot(double(j)/cells, 1, 1e-10, false);
        }
        if (!fit_displacements(field, base, samples, aspect, patch_tolerance*.75, locked, .25, curvature)) continue;
        auto net = Net::DownCast(base->Copy());
        add_displacement(net, field);
        auto result = BRepBuilderAPI_MakeFace(net, tol).Face();
        if (!check_patch_interior(result, points, guides).empty()) continue;
        sample_fit(in, result);
        return result;
    }
    return {};
}

// Compare differential geometry on the actual fitted face. The plate
// solver can reorder its constraints and approximates its final B-spline.
void check_patch_join(const TopoDS_Edge& edge, const TopoDS_Face& support, const TopoDS_Face& result,
                      int order, size_t index) {
    const auto label = " at Patch edge " + std::to_string(index+1);
    auto frame = [&](const TopoDS_Face& f, const gp_Pnt& p) {
        auto surface = BRep_Tool::Surface(f);
        GeomAPI_ProjectPointOnSurf projection(p, surface, tol);
        if (!projection.NbPoints() || !(projection.LowerDistance() <= patch_tolerance))
            throw std::invalid_argument("Cannot match position (G0)" + label);
        double u, v;
        projection.LowerDistanceParameters(u,v);
        gp_Pnt q;
        gp_Vec du,dv,uu,vv,uv;
        if (order == 2) surface->D2(u,v,q,du,dv,uu,vv,uv);
        else surface->D1(u,v,q,du,dv);
        auto n = du.Crossed(dv);
        if (n.Magnitude() <= 1e-10*du.Magnitude()*dv.Magnitude())
            throw std::invalid_argument("Undefined tangent plane" + label);
        n.Normalize();
        return RimFrame{n,du,dv,n.Dot(uu),n.Dot(uv),n.Dot(vv)};
    };
    BRepAdaptor_Curve curve(edge);
    for (int k = 0; k < 17; ++k) {
        const auto p = curve.Value(curve.FirstParameter()+(curve.LastParameter()-curve.FirstParameter())*(k+.5)/17.);
        const auto a = frame(support,p), b = frame(result,p);
        if (a.normal.Crossed(b.normal).Magnitude() > 1e-4)
            throw std::invalid_argument("Cannot match tangency (G1)" + label);
        if (order < 2) continue;
        const double sign = a.normal.Dot(b.normal) < 0 ? -1. : 1.;
        const auto x = a.du.Normalized(), y = a.normal.Crossed(x);
        for (const auto& d : {x,y,(x+y).Normalized()})
            if (std::abs(a.bend(d,d)-sign*b.bend(d,d)) > 1e-4)
                throw std::invalid_argument("Cannot match curvature (G2)" + label);
    }
}

// Keep the same vertex clustering as order_path. Report the original
// selection indices, even when the boundary was reversed or interleaved.
enum PatchFault { Gap, Candidate, Branch, OpenEnd, SeparateLoop, Support, Continuity };

void report_patch_boundary(const Inputs& in) {
    std::vector<TopoDS_Edge> edges;
    for (int i = 0; i < std::abs(in.paths[0]); ++i)
        edges.push_back(TopoDS::Edge(in.edges[i]->value));
    std::vector<std::pair<size_t,size_t>> ends;
    std::vector<std::vector<size_t>> incident;
    std::vector<double> lengths;
    const auto points = index_path(edges, ends, incident, lengths);
    std::vector<bool> visited(points.size());
    std::vector<std::pair<size_t,size_t>> chains;
    for (size_t seed = 0; seed < points.size(); ++seed) {
        if (visited[seed]) continue;
        visited[seed] = true;
        std::vector<size_t> vertices{seed}, terminals, group;
        bool branched = false;
        for (size_t k = 0; k < vertices.size(); ++k) {
            const size_t v = vertices[k];
            const auto& ids = incident[v];
            if (ids.size() == 1) terminals.push_back(v);
            if (ids.size() > 2) {
                branched = true;
                in.patch_issue(in.patch_context, Branch, ids.data(), ids.size(), xyz(points[v]).data(), nullptr);
            }
            for (size_t i : ids) {
                const auto [a, b] = ends[i];
                if (a == v) group.push_back(i);
                const auto neighbour = a == v ? b : a;
                if (!visited[neighbour]) {
                    vertices.push_back(neighbour);
                    visited[neighbour] = true;
                }
            }
        }
        if (branched) {
            for (size_t v : terminals)
                in.patch_issue(in.patch_context, OpenEnd, incident[v].data(), 1, xyz(points[v]).data(), nullptr);
        } else if (terminals.empty()) {
            if (vertices.size() < points.size())
                in.patch_issue(in.patch_context, SeparateLoop, group.data(), group.size(), nullptr, nullptr);
        } else {
            chains.emplace_back(terminals.front(), terminals.back());
        }
    }
    if (chains.empty()) return;
    // Grow one possible loop from both ends, never closing a partial
    // chain on itself. With multiple chains the pairing is a suggestion.
    const auto kind = chains.size() == 1 ? Gap : Candidate;
    const auto gap = [&](size_t a, size_t b) {
        size_t ids[] = {incident[a][0], incident[b][0]};
        in.patch_issue(in.patch_context, kind, ids, 2, xyz(points[a]).data(), xyz(points[b]).data());
    };
    auto [head, tail] = chains.front();
    for (size_t i = 1; i < chains.size(); ++i) {
        size_t best = i;
        double distance = std::numeric_limits<double>::infinity();
        bool useHead = false, reverse = false;
        for (size_t j = i; j < chains.size(); ++j) {
            for (bool h : {false,true}) for (bool r : {false,true}) {
                const auto v = r ? chains[j].second : chains[j].first;
                const double d = points[h ? head : tail].SquareDistance(points[v]);
                if (d < distance) {
                    distance = d;
                    best = j;
                    useHead = h;
                    reverse = r;
                }
            }
        }
        std::swap(chains[i], chains[best]);
        auto [a,b] = chains[i];
        if (reverse) std::swap(a,b);
        auto& end = useHead ? head : tail;
        gap(end, a);
        end = b;
    }
    gap(tail, head);
}

TopoDS_Face patch(const Inputs& in) {
    std::vector<size_t> source;
    TopoDS_Wire loop;
    try {
        loop = wire(in, 0, &source);
        require(BRep_Tool::IsClosed(loop), "Patch needs a closed boundary");
    } catch (const std::invalid_argument&) {
        report_patch_boundary(in);
        throw;
    }
    const auto count = source.size();
    require(count && in.count >= count && (in.count-count)%3 == 0, "Invalid Patch constraints");
    std::vector<gp_Pnt> points;
    for (size_t i = count; i < in.count; i += 3)
        points.emplace_back(in.values[i], in.values[i+1], in.values[i+2]);
    std::vector<TopoDS_Wire> guides;
    for (size_t i = 1; i < in.path_count; ++i) {
        try {
            guides.push_back(wire(in, i));
        } catch (const std::invalid_argument& e) {
            throw std::invalid_argument("Patch guide " + std::to_string(i) + ": " + e.what());
        }
    }
    const bool interior = !points.empty() || !guides.empty();
    // MakeWire may copy edges to share vertices. Resolve support on the
    // original edge before using the traversal order for the plate solver.
    std::vector<TopoDS_Face> supports(count);
    size_t next = 0;
    bool sameSupport = true;
    for (size_t i = 0; i < count; ++i) {
        if (!in.values[i]) continue;
        require(next < in.body_count, "Missing Patch support");
        auto support = face(in.bodies[next], in.slots[next]);
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(support, TopAbs_EDGE, edges);
        if (!edges.Contains(in.edges[i]->value)) {
            in.patch_issue(in.patch_context, Support, &i, 1, nullptr, nullptr);
            throw std::invalid_argument("Patch edge " + std::to_string(i+1) + " does not belong to its support face");
        }
        supports[i] = support;
        if (next && !support.IsSame(face(in.bodies[0], in.slots[0]))) sameSupport = false;
        ++next;
    }
    auto satisfies = [&](const TopoDS_Face& candidate) {
        return !interior || check_patch_interior(candidate, points, guides).empty();
    };
    if (!next) {
        BRepBuilderAPI_MakeFace plane(loop, true);
        if (plane.IsDone() && satisfies(plane.Face()))
            return plane.Face();
        if (!plane.IsDone() && loop.NbChildren() == 4) {
            try {
                auto panel = four_sided_patch(loop);
                if (!panel.IsNull() && satisfies(panel))
                    return panel;
            } catch (const Standard_Failure&) {
                // Unsupported curve conversions still have the general plate fit.
            }
        }
    }
    // A complete inner loop already has an exact continuation across the opening.
    // Reuse its pcurves and support so the join preserves curvature, even on a
    // trimmed spline. All requested joins must refer to that same support.
    if (next && sameSupport) {
        TopTools_IndexedMapOfShape selected;
        TopExp::MapShapes(loop, TopAbs_EDGE, selected);
        auto support = face(in.bodies[0], in.slots[0]);
        auto orientation = support.Orientation();
        support.Orientation(TopAbs_FORWARD);
        auto outer = BRepTools::OuterWire(support);
        for (TopExp_Explorer it(support, TopAbs_WIRE); it.More(); it.Next()) {
            if (outer.IsSame(it.Current()))
                continue;
            TopTools_IndexedMapOfShape rim;
            TopExp::MapShapes(it.Current(), TopAbs_EDGE, rim);
            if (rim.Extent() != selected.Extent() ||
                !std::all_of(rim.begin(), rim.end(), [&](const auto& edge) { return selected.Contains(edge); }))
                continue;
            auto cap = TopoDS::Face(support.EmptyCopied());
            BRep_Builder builder;
            builder.Add(cap, it.Current().Reversed());
            cap.Orientation(orientation);
            if (satisfies(cap)) return cap;
        }
    }
    BRepOffsetAPI_MakeFilling fill;
    fill.SetConstrParam(1e-8, patch_tolerance, 1e-4, 1e-4);
    std::optional<gp_Pln> common;
    bool planar = next != 0;
    for (size_t index : source) {
        const auto& edge = TopoDS::Edge(in.edges[index]->value);
        const auto& support = supports[index];
        if (support.IsNull()) {
            fill.Add(edge, GeomAbs_C0);
            continue;
        }
        BRepAdaptor_Surface surface(support);
        if (surface.GetType() != GeomAbs_Plane) planar = false;
        else if (!common) common = surface.Plane();
        else if (!common->Axis().Direction().IsParallel(surface.Plane().Axis().Direction(), 1e-10)
                 || common->Distance(surface.Plane().Location()) > tol) planar = false;
        // OCCT 8 uses the derivative count here. GeomAbs_G2 has numeric value 3.
        fill.Add(edge, support, static_cast<GeomAbs_Shape>(int(in.values[index])));
    }
    bool planarJoins = !next;
    if (planar && common) {
        // A G0 part of a mixed loop may leave the common support plane.
        BRepBuilderAPI_MakeFace plane(loop, true);
        if (plane.IsDone()) {
            BRepAdaptor_Surface surface(plane.Face());
            if (surface.GetType() == GeomAbs_Plane &&
                common->Axis().Direction().IsParallel(surface.Plane().Axis().Direction(), 1e-10) &&
                common->Distance(surface.Plane().Location()) <= tol) {
                planarJoins = true;
                if (satisfies(plane.Face())) return plane.Face();
            }
        }
    }
    auto checkJoins = [&](const TopoDS_Face& result) {
        for (size_t i = 0; i < count; ++i) {
            if (supports[i].IsNull()) continue;
            try {
                check_patch_join(TopoDS::Edge(in.edges[i]->value), supports[i], result, int(in.values[i]), i);
            } catch (const std::invalid_argument&) {
                in.patch_issue(in.patch_context, Continuity, &i, 1, nullptr, nullptr);
                throw;
            }
        }
    };
    if (interior && count == 4 && planarJoins) {
        try {
            auto panel = constrained_panel(in, loop, points, guides);
            if (!panel.IsNull()) {
                checkJoins(panel);
                return panel;
            }
        } catch (const Standard_Failure&) {
            // Fall through to the general plate fit for unsupported parameterizations.
        }
    }
    for (const auto& guide : guides)
        for (BRepTools_WireExplorer it(guide); it.More(); it.Next())
            fill.Add(it.Current(), GeomAbs_C0, false);
    for (const auto& point : points) fill.Add(point);
    if (interior || next) {
        fill.SetResolParam(3, 25, 4, false);
        fill.SetApproxParam(12, 64);
    }
    const bool segmented = !next && !interior && count > 4;
    bool fitted = false, matched = false;
    try {
        fill.Build();
        fitted = fill.IsDone();
        matched = fitted && fill.G0Error() <= patch_tolerance;
    } catch (const Standard_Failure&) {
        // Try the segmented fallback when applicable, otherwise report a fit failure.
    }
    if (segmented && !matched) {
        try {
            auto cap = segmented_patch(in, loop);
            if (!cap.IsNull()) return cap;
        } catch (const Standard_Failure&) {
            // Keep the original fit error for unsupported composite curves.
        } catch (const std::invalid_argument&) {
            // The composite panel must pass the same boundary and fold checks.
        }
    }
    require(fitted, "Patch could not fit a surface to the selected constraints");
    require(matched, "Patch cannot match the boundary, interior points or guides within 0.000001 mm");
    auto result = TopoDS::Face(fill.Shape());
    for (TopExp_Explorer it(result, TopAbs_EDGE); it.More(); it.Next()) {
        BRepLib_CheckCurveOnSurface fit(TopoDS::Edge(it.Current()), result);
        fit.Perform();
        require(fit.IsDone() && fit.MaxDistance() <= patch_tolerance, "Patch cannot preserve the G0 boundary within 0.000001 mm");
    }
    checkJoins(result);
    const auto problem = check_patch_interior(result, points, guides);
    if (!problem.empty()) throw std::invalid_argument(problem);
    return result;
}

void loft(const Inputs& in, Shapes& out) {
    size_t sections = size_t(in.values[1]);
    if (in.path_count > sections) {
        require(sections == 2 && in.path_count == 4, "Guided Loft requires two open sections and two side rails");
        BRepOffsetAPI_MakeFilling fill;
        for (int p : {0, 3, 1, 2})
            for (BRepTools_WireExplorer it(wire(in, p)); it.More(); it.Next())
                fill.Add(it.Current(), GeomAbs_C0);
        fill.Build();
        require(fill.IsDone() && fill.G0Error() < 1e-5, "Rails do not connect the sections");
        collect(fill.Shape(), out);
        return;
    }
    BRepOffsetAPI_ThruSections builder(false, in.values[0] == 0, tol);
    builder.SetMutableInput(false);
    bool closed = false;
    for (size_t i = 0; i < sections; ++i) {
        auto w = wire(in, i);
        if (i == 0)
            closed = BRep_Tool::IsClosed(w);
        else
            require(closed == BRep_Tool::IsClosed(w), "Use all open or all closed sections");
        builder.AddWire(w);
    }
    builder.Build();
    require(builder.IsDone(), "Could not connect loft sections");
    collect(builder.Shape(), out);
}

void split(const Inputs& in, History& history, Shapes& out, bool trim) {
    const auto& base = in.bodies[0]->value;
    const auto* p = in.values;
    const bool multiple = trim && p[0] >= 2;
    if (trim && !multiple && in.path_count) {
        BRepBuilderAPI_MakeFace make(wire(in, 0), true);
        require(make.IsDone(), "Select a closed planar trim boundary");
        auto f = make.Face();
        Bnd_Box bounds;
        BRepBndLib::Add(base, bounds);
        BRepBndLib::Add(f, bounds);
        const gp_Vec shift =
            gp_Vec(BRepAdaptor_Surface(f).Plane().Axis().Direction()) * (std::sqrt(bounds.SquareExtent()) + 1);
        gp_Trsf move;
        move.SetTranslation(-shift);
        auto prism = BRepPrimAPI_MakePrism(BRepBuilderAPI_Transform(f, move, true).Shape(), shift * 2).Shape();
        auto apply = [&](auto& bo) {
            TopTools_ListOfShape objects, tools;
            objects.Append(base);
            tools.Append(prism);
            bo.SetArguments(objects);
            bo.SetTools(tools);
            bo.SetNonDestructive(true);
            bo.Build();
            require(bo.IsDone(), "Could not project trimming boundary");
            for (TopExp_Explorer it(base, TopAbs_FACE); it.More(); it.Next())
                for (const auto& next : bo.Modified(it.Current()))
                    history.link(it.Current(), next);
            collect(bo.Shape(), out);
        };
        if (p[0]) {
            BRepAlgoAPI_Common bo;
            apply(bo);
        } else {
            BRepAlgoAPI_Cut bo;
            apply(bo);
        }
        double sum = 0;
        for (auto& part : out)
            sum += area(part);
        require(sum > tol * tol && sum < area(base) - tol * tol, "The boundary does not divide the sheet");
        return;
    }
    BRepAlgoAPI_Splitter splitter;
    TopTools_ListOfShape objects, tools;
    objects.Append(base);
    if (!trim) {
        tools.Append(BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(p[0], p[1], p[2]), gp_Dir(p[3], p[4], p[5]))).Face());
    } else {
        for (size_t i = 1; i < in.body_count; ++i)
            tools.Append(in.bodies[i]->value);
        // Sweep the actual wire, not a filled sketch face. Only the normal
        // direction spans the target, so short open curves stay short.
        for (size_t i = 0; i < in.path_count; ++i) {
            const auto chain = wire(in, i);
            Bnd_Box bounds;
            BRepBndLib::Add(base, bounds);
            BRepBndLib::Add(chain, bounds);
            const auto* normal = p + 1 + 3*i;
            const auto shift = gp_Vec(normal[0], normal[1], normal[2]) * (std::sqrt(bounds.SquareExtent()) + 1);
            gp_Trsf move;
            move.SetTranslation(-shift);
            auto start = BRepBuilderAPI_Transform(chain, move, true).Shape();
            tools.Append(BRepPrimAPI_MakePrism(start, shift * 2).Shape());
        }
        if (multiple) splitter.SetRunParallel(pamat::parallel_enabled());
    }
    splitter.SetArguments(objects);
    splitter.SetTools(tools);
    splitter.SetNonDestructive(true);
    splitter.Build();
    require(splitter.IsDone(), "Could not split the surface");
    Shapes pieces;
    bool divided = false;
    for (TopExp_Explorer it(base, TopAbs_FACE); it.More(); it.Next()) {
        auto f = it.Current();
        auto& descendants = splitter.Modified(f);
        if (descendants.Extent() > 1)
            divided = true;
        for (const auto& next : descendants)
            history.link(f, next);
    }
    require(divided, "Cutter does not divide the selected surface");
    if (!trim) {
        Shapes sides[2];
        gp_Pln plane(gp_Pnt(p[0], p[1], p[2]), gp_Dir(p[3], p[4], p[5]));
        for (TopExp_Explorer it(splitter.Shape(), TopAbs_FACE); it.More(); it.Next()) {
            GProp_GProps props;
            BRepGProp::SurfaceProperties(it.Current(), props);
            sides[gp_Vec(plane.Location(), props.CentreOfMass()).Dot(plane.Axis().Direction()) > 0].push_back(
                it.Current());
        }
        require(!sides[0].empty() && !sides[1].empty(), "Plane does not separate the surface");
        for (auto& group : sides)
            sew(group, history, out, 1e-6);
    } else {
        for (TopExp_Explorer it(splitter.Shape(), TopAbs_FACE); it.More(); it.Next())
            pieces.push_back(it.Current());
        const size_t first = 1 + 3*in.path_count;
        require(!pieces.empty() && (multiple || in.count == 4), "Pick a point on the region to keep");
        // Walk only across pre-existing seams. Newly generated edges delimit trim regions.
        TopTools_IndexedMapOfShape seams;
        for (TopExp_Explorer it(base, TopAbs_EDGE); it.More(); it.Next()) {
            seams.Add(it.Current());
            for (const auto& edge : splitter.Modified(it.Current()))
                seams.Add(edge);
        }
        NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adjacency;
        TopExp::MapShapesAndAncestors(splitter.Shape(), TopAbs_EDGE, TopAbs_FACE, adjacency);
        TopTools_IndexedMapOfShape visited;
        std::vector<Shapes> regions;
        for (const auto& seed : pieces) {
            if (visited.Contains(seed)) continue;
            visited.Add(seed);
            auto& region = regions.emplace_back();
            region.push_back(seed);
            for (size_t i = 0; i < region.size(); ++i) {
                for (TopExp_Explorer it(region[i], TopAbs_EDGE); it.More(); it.Next()) {
                    if (!seams.Contains(it.Current())) continue;
                    for (const auto& neighbour : adjacency.FindFromKey(it.Current())) {
                        if (visited.Contains(neighbour)) continue;
                        visited.Add(neighbour);
                        region.push_back(neighbour);
                    }
                }
            }
        }
        require(regions.size() > 1, "The cutters do not separate the surface");
        if (multiple && tools.Extent() > 1) {
            // A missed tool must not be masked by a successful cut elsewhere.
            // Look for a new separating edge, including a tool's own rim.
            TopTools_IndexedMapOfShape cuts;
            for (int i = 1; i <= adjacency.Extent(); ++i)
                if (adjacency(i).Extent() >= 2 && !seams.Contains(adjacency.FindKey(i)))
                    cuts.Add(adjacency.FindKey(i));
            size_t index = 0;
            for (const auto& tool : tools) {
                bool divides = false;
                for (TopExp_Explorer it(tool, TopAbs_FACE); it.More() && !divides; it.Next())
                    for (const auto& edge : splitter.Generated(it.Current()))
                        if (cuts.Contains(edge)) divides = true;
                for (TopExp_Explorer it(tool, TopAbs_EDGE); it.More() && !divides; it.Next()) {
                    divides = cuts.Contains(it.Current());
                    for (const auto& edge : splitter.Modified(it.Current()))
                        if (cuts.Contains(edge)) divides = true;
                }
                if (!divides)
                    throw std::invalid_argument("Trim cutter " + std::to_string(in.slots[index]+1) + " does not divide the surface");
                ++index;
            }
        }
        // Viewport hits lie on tessellated triangles. Allow for display
        // deflection, but do not snap a stale pick to a distant sheet.
        double pickTolerance = tol;
        if (multiple && in.count > first) {
            Bnd_Box bounds;
            BRepBndLib::Add(base, bounds);
            pickTolerance = std::max(tol, std::sqrt(bounds.SquareExtent()) * .001);
        }
        // Compare whole regions. A pick on a stitched seam can touch two
        // faces of one region without being ambiguous at a cut.
        std::vector<bool> picked(regions.size());
        for (size_t j = first; j < in.count; j += 3) {
            auto point = BRepBuilderAPI_MakeVertex(gp_Pnt(p[j], p[j+1], p[j+2])).Vertex();
            size_t best = 0;
            double nearest = 1e100, second = 1e100;
            for (size_t i = 0; i < regions.size(); ++i) {
                double distance = 1e100;
                for (const auto& f : regions[i]) {
                    BRepExtrema_DistShapeShape d(f, point);
                    if (d.IsDone()) distance = std::min(distance, d.Value());
                }
                if (distance < nearest) {
                    second = nearest;
                    nearest = distance;
                    best = i;
                } else second = std::min(second, distance);
            }
            require(!multiple || nearest <= pickTolerance, "Pick a trim region on the target surface");
            require(second - nearest > tol, "Pick inside a trim region, away from the cut");
            require(!picked[best], "Two picks refer to the same trim region");
            picked[best] = true;
        }
        for (size_t i = 0; i < regions.size(); ++i) {
            const bool keep = multiple && p[0] == 4 ? !picked[i] : picked[i];
            if (keep || p[0] == 2)
                sew(regions[i], history, out, 1e-6);
        }
        require(!out.empty(), "Keep at least one trim region");
    }
}

// The ruled extension joins C(t) to C(t) + length * outward(t). Fit both
// curves together so that corresponding points have the same spline parameter.
class TangentRows final : public AdvApprox_EvaluatorFunction {
    const BRepAdaptor_Surface& surface;
    Handle(Geom2d_Curve) uv;
    double first, last, width;

public:
    TangentRows(const BRepAdaptor_Surface& s, const TopoDS_Edge& e, double length) : surface(s), width(length) {
        uv = BRep_Tool::CurveOnSurface(e, s.Face(), first, last);
        require(!uv.IsNull() && last > first, "Cannot evaluate this boundary");
        if ((e.Orientation() == TopAbs_REVERSED) != (s.Face().Orientation() == TopAbs_REVERSED))
            width = -width;
    }

    std::array<gp_Pnt, 2> at(double t, gp_Vec* normal = nullptr) const {
        gp_Pnt2d param;
        gp_Vec2d slope;
        uv->D1(first + t * (last - first), param, slope);
        gp_Pnt p;
        gp_Vec du, dv;
        surface.D1(param.X(), param.Y(), p, du, dv);
        auto tangent = du * slope.X() + dv * slope.Y();
        auto n = du.Crossed(dv);
        auto outward = tangent.Crossed(n);
        require(outward.Magnitude() > gp::Resolution(), "Cannot extend at a singularity");
        if (normal)
            *normal = n.Normalized();
        return {p, p.Translated(outward.Normalized() * width)};
    }

    void Evaluate(int*, double range[2], double* t, int* order, double* out, int* error) override {
        *error = 0;
        if (*order == 0) {
            for (const auto& p : at(*t))
                for (int j = 1; j <= 3; ++j)
                    *out++ = p.Coord(j);
        } else if (*order == 1) {
            // Use one-sided derivatives at span ends, staying inside the trimmed edge.
            double h = std::min(1e-5, (range[1] - range[0]) / 4);
            if (*t + 2 * h > range[1])
                h = -h;
            const auto a = at(*t), b = at(*t + h), c = at(*t + 2 * h);
            for (int row = 0; row < 2; ++row) {
                auto d = (gp_Vec(a[row], b[row]) * 4 - gp_Vec(a[row], c[row])) / (2 * h);
                for (int j = 1; j <= 3; ++j)
                    *out++ = d.Coord(j);
            }
        } else {
            *error = 1;
        }
    }

    TopoDS_Face flap() {
        Handle(NCollection_HArray1<double>) tolerances = new NCollection_HArray1<double>(1, 2);
        tolerances->Init(tol * .05);
        AdvApprox_ApproxAFunction fit(0, 0, 2, {}, {}, tolerances, 0., 1., GeomAbs_C1, 12, 100, *this);
        require(fit.IsDone(), "Cannot fit a tangent extension to this edge");
        NCollection_Array2<gp_Pnt> poles(1, fit.NbPoles(), 1, 2);
        for (int j = 1; j <= 2; ++j) {
            NCollection_Array1<gp_Pnt> row(1, fit.NbPoles());
            fit.Poles(j, row);
            for (int i = 1; i <= fit.NbPoles(); ++i)
                poles(i, j) = row(i);
        }
        NCollection_Array1<double> knots(1, 2);
        knots(1) = 0;
        knots(2) = 1;
        NCollection_Array1<int> mult(1, 2);
        mult.Init(2);
        Handle(Geom_BSplineSurface) strip = new Geom_BSplineSurface(
            poles, fit.Knots()->Array1(), knots, fit.Multiplicities()->Array1(), mult, fit.Degree(), 1);
        for (int i = 1; i < strip->NbUKnots(); ++i) {
            for (int j = 0; j <= 12; ++j) {
                double t = strip->UKnot(i) + (strip->UKnot(i + 1) - strip->UKnot(i)) * j / 12;
                gp_Vec normal;
                auto target = at(t, &normal);
                gp_Pnt p, q;
                gp_Vec u, v, endU, endV;
                strip->D1(t, 0., p, u, v);
                strip->D1(t, 1., q, endU, endV);
                require(p.Distance(target[0]) <= tol && q.Distance(target[1]) <= tol,
                        "Tangent extension exceeds modeling tolerance");
                auto startNormal = u.Crossed(v);
                require(startNormal.Dot(endU.Crossed(endV)) > 0., "Tangent extension folds back, reduce the distance");
                require(startNormal.Normalized().Crossed(normal).Magnitude() <= 1e-5,
                        "Cannot match the tangent plane along this edge");
            }
        }
        return BRepBuilderAPI_MakeFace(strip, tol).Face();
    }
};

struct ExtensionStrip {
    TopoDS_Shape shape;
    gp_Pnt tip;
    gp_Vec direction;
};

ExtensionStrip natural_extension(const TopoDS_Face& owner, int k, double length, bool grow) {
    BRepAdaptor_Surface s(owner);
    double a, b, c0, d;
    BRepTools::UVBounds(owner, a, b, c0, d);
    gp_Pnt point;
    gp_Vec du, dv;
    s.D1((a + b) * .5, (c0 + d) * .5, point, du, dv);
    Handle(Geom_Surface) support = BRep_Tool::Surface(owner);
    if (s.GetType() == GeomAbs_BSplineSurface || s.GetType() == GeomAbs_BezierSurface) {
        // Extend a copy of the trimmed domain. The original support can be shared by other faces.
        Handle(Geom_BoundedSurface) bounded = new Geom_RectangularTrimmedSurface(support, a, b, c0, d);
        GeomLib::ExtendSurfByLength(bounded, length, 1, k <= 2, k == 2 || k == 4);
        double lo, hi, bot, top;
        bounded->Bounds(lo, hi, bot, top);
        if (k == 1)
            b = a, a = lo;
        if (k == 2)
            a = b, b = hi;
        if (k == 3)
            d = c0, c0 = bot;
        if (k == 4)
            c0 = d, d = top;
        support = bounded;
    } else {
        const auto speed = (k <= 2 ? du : dv).Magnitude();
        require(speed > tol, "Cannot extend at a singularity");
        double increment = length / speed;
        if (k == 1)
            b = a, a -= increment;
        if (k == 2)
            a = b, b += increment;
        if (k == 3)
            d = c0, c0 -= increment;
        if (k == 4)
            c0 = d, d += increment;
    }
    if (grow) {
        double u0,u1,v0,v1;
        BRepTools::UVBounds(owner,u0,u1,v0,v1);
        a = std::min(a,u0);
        b = std::max(b,u1);
        c0 = std::min(c0,v0);
        d = std::max(d,v1);
    }
    auto flap = BRepBuilderAPI_MakeFace(support, a, b, c0, d, tol).Face();
    // Natural can curve away from the original tangent. Anchor the arrow on the new edge.
    support->D1(k == 1 ? a : k == 2 ? b : (a + b) * .5,
                k == 3 ? c0 : k == 4 ? d : (c0 + d) * .5, point, du, dv);
    return {flap, point, (k <= 2 ? du : dv).Normalized() * (k == 1 || k == 3 ? -1. : 1.)};
}

ExtensionStrip extension_strip(const TopoDS_Face& owner, const TopoDS_Edge& edge, double length,
                               int mode, const double* axis) {
    BRepAdaptor_Surface s(owner);
    BRepAdaptor_Curve c(edge);
    const bool straight = mode == 1, tangent = mode == 2;
    const bool planarLine = s.GetType() == GeomAbs_Plane && c.GetType() == GeomAbs_Line;
    if (straight || tangent || planarLine || (s.GetType() == GeomAbs_Plane && c.GetType() == GeomAbs_Circle)) {
        TangentRows rows(s, edge, length);
        const auto [mid, end] = rows.at(.5);
        gp_Vec outward(mid, end);
        // A generator of a cone or cylinder has a constant tangent plane.
        const bool generator = c.GetType() == GeomAbs_Line &&
                               (s.GetType() == GeomAbs_Cylinder || s.GetType() == GeomAbs_Cone);
        if (straight || planarLine || generator) {
            gp_Vec dir = outward.Normalized();
            if (axis)
                dir = gp_Vec(axis[0], axis[1], axis[2]).Normalized();
            else if (BRep_Tool::IsClosed(edge) && c.GetType() == GeomAbs_Circle)
                dir = gp_Vec(c.Circle().Axis().Direction());
            if (dir.Dot(outward) < -tol * length)
                dir.Reverse();
            if (BRep_Tool::IsClosed(edge) && c.GetType() == GeomAbs_Circle)
                require(std::abs(dir.Dot(gp_Vec(c.Circle().Axis().Direction()))) > tol,
                        "Choose a direction outside the plane of the rim");
            const int samples = c.GetType() == GeomAbs_Line ? 1 : 32;
            for (int j = 0; j <= samples; ++j) {
                gp_Pnt p;
                gp_Vec u;
                c.D1(c.FirstParameter() + (c.LastParameter() - c.FirstParameter()) * j / samples, p, u);
                require(u.Crossed(dir).Magnitude() > tol * u.Magnitude(),
                        "Choose a direction that is not parallel to the edge");
            }
            auto flap = BRepPrimAPI_MakePrism(edge, dir * length, true).Shape();
            return {flap, mid.Translated(dir * length), dir};
        }

        // Preserve an analytic cone, cylinder or annulus at a circular rim.
        if (c.GetType() == GeomAbs_Circle && (s.GetType() == GeomAbs_Plane || s.GetType() == GeomAbs_Cone ||
            s.GetType() == GeomAbs_Cylinder || s.GetType() == GeomAbs_Sphere || s.GetType() == GeomAbs_Torus)) {
            const auto circle = c.Circle();
            const auto [p, q] = rows.at(0.);
            const double angle = c.LastParameter() - c.FirstParameter();
            if (q.Rotated(circle.Axis(), angle * .5).Distance(end) <= tol &&
                q.Rotated(circle.Axis(), angle).Distance(rows.at(1.)[1]) <= tol) {
                require(gp_Vec(circle.Location(), q).Dot(gp_Vec(circle.Location(), p)) > tol * circle.Radius(),
                        "Tangent extension reaches the axis, reduce the distance");
                // On cylinders and cones the V parameter is distance along a straight ruling.
                // Keep the original angular seam and only span the selected arc.
                if (s.GetType() == GeomAbs_Cone || s.GetType() == GeomAbs_Cylinder) {
                    double first, last;
                    auto uv = BRep_Tool::CurveOnSurface(edge, owner, first, last);
                    auto a = uv->Value(first), b = uv->Value(last);
                    if (std::abs(a.Y() - b.Y()) < tol && std::abs(std::abs(a.X() - b.X()) - angle) < tol) {
                        double v = a.Y() + (s.Value(a.X(), a.Y() + length).Distance(q) < tol ? length : -length);
                        auto flap = BRepBuilderAPI_MakeFace(BRep_Tool::Surface(owner), std::min(a.X(), b.X()),
                            std::max(a.X(), b.X()), std::min(a.Y(), v), std::max(a.Y(), v), tol).Face();
                        return {flap, end, outward.Normalized()};
                    }
                }
                auto line = BRepBuilderAPI_MakeEdge(p, q).Edge();
                auto flap = BRepPrimAPI_MakeRevol(line, circle.Axis(), angle, true).Shape();
                return {flap, end, outward.Normalized()};
            }
        }
        return {rows.flap(), end, outward.Normalized()};
    }
    int k = side(owner, edge);
    require(k >= 1 && k <= 4, "Choose a parameter boundary of the underlying surface");
    return natural_extension(owner, k, length, false);
}

// Keep the part connected to the original boundary. Every piece of the
// artificial far edge must be discarded, including on partial or curved hits.
TopoDS_Shape limit_extension(const ExtensionStrip& strip, const gp_Pnt& root, const TopoDS_Shape& target) {
    auto boundary = [&](const gp_Pnt& at) {
        auto vertex = BRepBuilderAPI_MakeVertex(at).Vertex();
        for (TopExp_Explorer it(strip.shape, TopAbs_EDGE); it.More(); it.Next()) {
            BRepExtrema_DistShapeShape distance(vertex, it.Current());
            if (distance.IsDone() && distance.Value() <= 1e-6) return it.Current();
        }
        throw std::invalid_argument("Cannot locate the extension boundary");
    };
    auto start = boundary(root), end = boundary(strip.tip);
    BRepAlgoAPI_Splitter split;
    TopTools_ListOfShape objects, tools;
    objects.Append(strip.shape);
    tools.Append(target);
    split.SetArguments(objects);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.SetRunParallel(pamat::parallel_enabled());
    split.Build();
    require(split.IsDone(), "Could not intersect the extension with the target");
    TopTools_IndexedMapOfShape farEdges;
    farEdges.Add(end);
    for (const auto& e : split.Modified(end)) farEdges.Add(e);
    const auto& roots = split.Modified(start);
    require(roots.Extent() <= 1, "The target crosses the original edge");
    if (!roots.IsEmpty()) start = roots.First();
    for (TopExp_Explorer it(split.Shape(), TopAbs_FACE); it.More(); it.Next()) {
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(it.Current(), TopAbs_EDGE, edges);
        if (!edges.Contains(start)) continue;
        for (const auto& e : edges)
            require(!farEdges.Contains(e), "Target does not span the entire extension");
        require(it.Current().NbChildren() == strip.shape.NbChildren(), "Target leaves a hole in the extension");
        return it.Current();
    }
    throw std::invalid_argument("Cannot find a continuous intersection with the target");
}

void extend(const Inputs& in, History& history, Shapes& out) {
    const auto& base = in.bodies[0]->value;
    const bool loop = in.slots[0] != 0;
    const size_t limit = in.slots[1];
    const auto* params = in.values + (limit == 1 ? 6 : 0);
    const auto* axis = params + 2 < in.values + in.count ? params + 2 : nullptr;
    const int mode = int(params[1]);
    double length = params[0];
    require(limit || length > tol, "Use a positive extension length");

    NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> owners;
    TopExp::MapShapesAndAncestors(base, TopAbs_EDGE, TopAbs_FACE, owners);
    std::vector<TopoDS_Edge> edges;
    std::vector<TopoDS_Face> faces;
    TopTools_IndexedMapOfShape used;
    auto add = [&](const TopoDS_Edge& e) {
        require(owners.Contains(e) && owners.FindFromKey(e).Extent() == 1 && !BRep_Tool::Degenerated(e),
                "Select a free edge");
        require(!used.Contains(e), "Select distinct free edges");
        used.Add(e);
        const auto& owner = owners.FindFromKey(e).First();
        for (TopExp_Explorer it(owner, TopAbs_EDGE); it.More(); it.Next())
            if (it.Current().IsSame(e)) {
                edges.push_back(TopoDS::Edge(it.Current()));
                faces.push_back(TopoDS::Face(owner));
                return;
            }
        throw std::invalid_argument("Boundary is missing");
    };
    for (int i = 0; i < in.paths[0]; ++i) add(TopoDS::Edge(in.edges[i]->value));
    if (loop) {
        // Follow topological vertices, never jump between nearby holes.
        NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> incident;
        TopExp::MapShapesAndAncestors(base, TopAbs_VERTEX, TopAbs_EDGE, incident);
        for (size_t i = 0; i < edges.size(); ++i) {
            const auto edge = edges[i];
            for (TopExp_Explorer v(edge, TopAbs_VERTEX); v.More(); v.Next())
                for (const auto& e : incident.FindFromKey(v.Current()))
                    if (!used.Contains(e) && owners.FindFromKey(e).Extent() == 1 &&
                        !BRep_Tool::Degenerated(TopoDS::Edge(e))) add(TopoDS::Edge(e));
        }
    }
    bool closed;
    double perimeter;
    const auto order = order_path(edges, false, &closed, &perimeter);
    require(!loop || closed, "The boundary does not form one closed loop");
    TopTools_IndexedMapOfShape sourceEdges;
    TopExp::MapShapes(base, TopAbs_EDGE, sourceEdges);
    for (const auto& edge : edges)
        in.extend_edge(in.extend_context, sourceEdges.FindIndex(edge)-1, false);
    TopoDS_Shape target;
    if (limit) {
        Bnd_Box bounds;
        BRepBndLib::Add(base, bounds);
        if (limit == 1) {
            const auto* p = in.values;
            gp_Pln plane(gp_Pnt(p[0],p[1],p[2]), gp_Dir(p[3],p[4],p[5]));
            target = BRepBuilderAPI_MakeFace(plane).Face();
            // Include oblique intersections beyond the source bounding box.
            for (size_t i = 0; i < edges.size(); ++i) {
                BRepAdaptor_Surface surface(faces[i]);
                TangentRows rows(surface, edges[i], 1.);
                gp_Vec dir;
                if (mode == 1)
                    dir = extension_strip(faces[i],edges[i],1.,mode,axis).direction;
                for (double t : {0., .5, 1.}) {
                    const auto [a,b] = rows.at(t);
                    const auto speed = std::abs((mode == 1 ? dir : gp_Vec(a,b)).Dot(plane.Axis().Direction()));
                    if (speed > tol) length = std::max(length, plane.Distance(a) / speed);
                }
            }
        } else {
            target = limit == 2 ? face(in.bodies[1], in.slots[2]) : in.bodies[1]->value;
            BRepBndLib::Add(target, bounds);
        }
        length = std::max(length, std::sqrt(bounds.SquareExtent())) * 1.05 + 1e-5;
        // A temporary tool must not pass through a shrinking circular rim's
        // apex or wrap a cylinder back onto the original face.
        for (size_t i = 0; i < edges.size() && mode != 1; ++i) {
            BRepAdaptor_Curve curve(edges[i]);
            BRepAdaptor_Surface surface(faces[i]);
            if (curve.GetType() == GeomAbs_Circle) {
                const auto [p,q] = TangentRows(surface,edges[i],1.).at(0.);
                const auto circle = curve.Circle();
                const auto inward = gp_Vec(p,q).Dot(gp_Vec(p,circle.Location()).Normalized());
                if (inward > tol) length = std::min(length,(circle.Radius()-tol*10)/inward);
            } else if (mode == 0 && surface.GetType() == GeomAbs_Cylinder && side(faces[i],edges[i]) <= 2) {
                double a,b,c,d;
                BRepTools::UVBounds(faces[i],a,b,c,d);
                length = std::min(length,(2*M_PI-(b-a))*surface.Cylinder().Radius()-tol*10);
            }
        }
        require(length > tol, "Cannot reach the target before the extension collapses");
    }

    auto handle = [&](const ExtensionStrip& strip) {
        if (!in.extend_handle) return;
        for (int k = 0; k < 3; ++k) {
            in.extend_handle[k] = strip.tip.Coord(k+1);
            in.extend_handle[k+3] = strip.direction.Coord(k+1);
        }
    };
    // A single untrimmed parametric rectangle has one continuation at
    // corners. Grow its domain in a stable order instead of sewing separate
    // extrapolations that stop at the old ends of each isocurve.
    if (!limit && mode == 0 && edges.size() > 1 && in.bodies[0]->faces.Extent() == 1 &&
        BRepAdaptor_Surface(faces[0]).GetType() != GeomAbs_Plane) {
        int sides = 0, total = 0;
        for (TopExp_Explorer it(faces[0], TopAbs_EDGE); it.More(); it.Next()) {
            const auto& edge = TopoDS::Edge(it.Current());
            const int k = side(faces[0],edge);
            if (k < 1 || k > 4) break;
            double u0,u1,v0,v1;
            BRepTools::UVBounds(faces[0],edge,u0,u1,v0,v1);
            if ((k <= 2 ? u1-u0 : v1-v0) > tol) break;
            sides |= 1 << (k-1);
            ++total;
        }
        if (total == 4 && sides == 15 && owners.Extent() == 4 && faces[0].NbChildren() == 1) {
            auto domain = faces[0];
            std::set<int> selected;
            for (const auto& edge : edges) selected.insert(side(domain,edge));
            const int first = side(domain,edges[0]);
            for (int k : selected) {
                auto grown = natural_extension(domain,k,length,true);
                if (k == first) handle(grown);
                domain = TopoDS::Face(grown.shape);
            }
            domain.Orientation(faces[0].Orientation());
            history.link(faces[0],domain);
            out.push_back(domain);
            return;
        }
    }
    std::vector<ExtensionStrip> strips;
    std::vector<gp_Pnt> roots;
    std::vector<std::array<gp_Pnt,2>> corners, tips;
    std::vector<bool> linear, miter;
    for (const auto& [i, reverse] : order) {
        const auto& edge = edges[i];
        BRepAdaptor_Curve curve(edge);
        roots.push_back(curve.Value((curve.FirstParameter()+curve.LastParameter())*.5));
        auto a = BRep_Tool::Pnt(TopExp::FirstVertex(edge,true));
        auto b = BRep_Tool::Pnt(TopExp::LastVertex(edge,true));
        if (reverse) std::swap(a,b);
        corners.push_back({a,b});
        auto strip = extension_strip(faces[i], edge, length, mode, axis);
        const auto offset = strip.direction * length;
        tips.push_back({a.Translated(offset), b.Translated(offset)});
        linear.push_back(curve.GetType() == GeomAbs_Line &&
                         roots.back().Translated(offset).Distance(strip.tip) < tol &&
                         strip.shape.ShapeType() == TopAbs_FACE &&
                         BRepAdaptor_Surface(TopoDS::Face(strip.shape)).GetType() == GeomAbs_Plane);
        miter.push_back(false);
        strips.push_back(strip);
    }
    const size_t count = strips.size();
    // Intersect consecutive offset lines. Each strip owns half of a convex
    // corner, or loses the overlap on the inside of a concave corner.
    for (size_t j = 0; count > 1 && (closed ? j < count : j+1 < count); ++j) {
        const size_t k = (j+1)%count;
        if (!linear[j] || !linear[k] || tips[j][1].Distance(tips[k][0]) < tol) continue;
        const gp_Vec u(corners[j][0],corners[j][1]), v(corners[k][0],corners[k][1]);
        const auto n = u.Crossed(v);
        require(n.Magnitude() > tol*u.Magnitude()*v.Magnitude(), "Cannot join parallel extensions");
        const gp_Vec gap(tips[j][1],tips[k][0]);
        const auto join = tips[j][1].Translated(u*(gap.Crossed(v).Dot(n)/n.SquareMagnitude()));
        require(gp_Vec(tips[k][0],join).Crossed(v).Magnitude() <= tol*v.Magnitude(),
                "The extensions do not meet at this corner");
        tips[j][1] = tips[k][0] = join;
        miter[j] = miter[k] = true;
    }
    Shapes parts{base};
    for (size_t j = 0; j < count; ++j) {
        auto& strip = strips[j];
        const size_t i = order[j].first;
        try {
            if (miter[j]) {
                const auto& [a,b] = corners[j];
                const auto& [c,d] = tips[j];
                require(gp_Vec(a,b).Dot(gp_Vec(c,d)) > tol*a.Distance(b),
                        "Extension collapses a corner, reduce the distance");
                BRepBuilderAPI_MakeWire border;
                for (auto [x,y] : {std::pair{a,b}, {b,d}, {d,c}, {c,a}})
                    border.Add(BRepBuilderAPI_MakeEdge(x,y).Edge());
                strip.shape = BRepBuilderAPI_MakeFace(border.Wire(), true).Face();
                strip.tip = gp_Pnt((c.XYZ()+d.XYZ())*.5);
            }
            parts.push_back(limit ? limit_extension(strip, roots[j], target) : strip.shape);
        } catch (const std::invalid_argument& error) {
            const auto id = sourceEdges.FindIndex(edges[i]);
            in.extend_edge(in.extend_context, id-1, true);
            throw std::invalid_argument("Extend edge " + std::to_string(id) + ": " + error.what());
        }
        if (i == 0) handle(strip);
    }
    sew(parts, history, out, 1e-6, true);
    require(out.size() == 1, "Extension did not join the selected edges");
    if (count > 1) {
        // A connected shell alone is insufficient: two strips can join the
        // base while leaving open sides at an intermediate vertex.
        owners.Clear();
        TopExp::MapShapesAndAncestors(out.front(), TopAbs_EDGE, TopAbs_FACE, owners);
        for (int i = 1; i <= owners.Extent(); ++i) {
            if (owners(i).Extent() != 1) continue;
            for (TopExp_Explorer v(owners.FindKey(i), TopAbs_VERTEX); v.More(); v.Next()) {
                const auto point = BRep_Tool::Pnt(TopoDS::Vertex(v.Current()));
                for (size_t j = closed ? 0 : 1; j < count; ++j)
                    require(point.Distance(corners[j][0]) > tol, "Extension leaves an open corner");
            }
        }
    }
}
} // namespace

TopoDS_Shape classify_surface(const TopoDS_Shape& part) {
    return classify(part);
}

extern "C" void pamat_guide_cache_free(void* handle) {
    delete static_cast<GuideCache*>(handle);
}

// Order matches SheetOp. Keep each public tool independent of solid commands.
extern "C" int pamat_sheet(int op, const Inputs* args, void (*sink)(void*, PamatShape*), void* ctx, char* error,
                           size_t size) {
    return checked(
        [&] {
            const Inputs& in = *args;
            const double* p = in.values;
            Shapes out;
            History history;
            size_t ancestors = 0;
            switch (op) {
            case 0:
                out.push_back(patch(in));
                break;
            case 1:
                out.push_back(grid(p));
                break;
            case 2: {
                require(in.extrusion && in.path_count, "Missing Surface Extrude settings");
                size_t index = 0;
                for (size_t path = 0; path < in.path_count; ++path) {
                    for (const auto& profile : profile_wires(in, path, index)) {
                        const auto walls = extrude_wire(profile, *in.extrusion);
                        const auto before = out.size();
                        if (walls.size() == 1)
                            collect(walls.front(), out);
                        else
                            sew(walls, history, out, 1e-6, true);
                        require(out.size() == before + 1, "Extrusion did not produce one sheet per chain");
                    }
                }
                break;
            }
            case 3: {
                const gp_Ax1 axis(gp_Pnt(p[0], p[1], p[2]), gp_Dir(p[3], p[4], p[5]));
                const double angle = std::min(p[6] + p[7], 2 * M_PI);
                // Sweep once from the second side's start to avoid an internal seam.
                gp_Trsf start;
                start.SetRotation(axis, -p[7]);
                size_t index = 0;
                for (size_t i = 0; i < in.path_count; ++i) {
                    for (auto profile : profile_wires(in, i, index)) {
                        if (p[7] != 0.)
                            profile = TopoDS::Wire(BRepBuilderAPI_Transform(profile, start, true).Shape());
                        BRepPrimAPI_MakeRevol rev(profile, axis, angle, true);
                        require(rev.IsDone() && !rev.Shape().IsNull(), "Could not revolve section");
                        const auto before = out.size();
                        collect(rev.Shape(), out);
                        require(out.size() > before, "A section on the axis cannot produce a surface");
                    }
                }
                break;
            }
            case 4: {
                if (in.sweep) {
                    const size_t count = in.path_count - 2;
                    require(count && in.count == 10 * count, "Missing Sweep section data");
                    std::vector<TopoDS_Shape> profiles;
                    const bool stations = count > 1 && p[1] > 0;
                    std::vector<size_t> frames;
                    size_t body = 0;
                    size_t offset = std::abs(in.paths[0]) + std::abs(in.paths[1]);
                    for (size_t i = 2; i < in.path_count; ++i) {
                        if (in.paths[i] && !stations) {
                            for (const auto& profile : profile_wires(in, i, offset)) {
                                profiles.push_back(profile);
                                frames.push_back(i - 2);
                            }
                            continue;
                        }
                        frames.push_back(i - 2);
                        if (in.paths[i]) profiles.push_back(wire(in, i));
                        else {
                            if (in.slots[body] == size_t(-1)) profiles.push_back(in.bodies[body]->value);
                            else profiles.push_back(face(in.bodies[body], in.slots[body]));
                            ++body;
                        }
                    }
                    const auto build = [&](const std::vector<TopoDS_Shape>& sections, size_t frame) {
                        for (const auto& sheet : sweep_sheets(*in.sweep, in.edges, std::abs(in.paths[0]), in.paths[1],
                                 in.bodies + body, in.slots + body, in.body_count - body, sections, p, p + count + 9 * frame))
                            collect(sheet, out);
                    };
                    if (stations) build(profiles, 0);
                    else for (size_t i = 0; i < profiles.size(); ++i) build({profiles[i]}, frames[i]);
                    break;
                }
                // Original Sweep placement and spline representation for existing features.
                const auto spine = wire(in, 1);
                size_t offset = 0;
                for (const auto& profile : profile_wires(in, 0, offset)) {
                    BRepOffsetAPI_MakePipeShell sweep(spine);
                    if (in.path_count > 2)
                        sweep.SetMode(wire(in, 2), true, BRepFill_NoContact);
                    else if (p[0]) {
                        BRepTools_WireExplorer it(spine);
                        BRepAdaptor_Curve c(it.Current());
                        gp_Pnt a;
                        gp_Vec d;
                        c.D1(c.FirstParameter(), a, d);
                        sweep.SetMode(gp_Ax2(a, gp_Dir(d)));
                    }
                    if (p[1] == 1)
                        sweep.Add(profile, false, false);
                    else {
                        require(p[1] > 0 && !BRep_Tool::IsClosed(spine), "Use positive scaling on an open path");
                        GProp_GProps props;
                        BRepGProp::LinearProperties(spine, props);
                        Handle(Law_Linear) scale = new Law_Linear;
                        scale->Set(0, 1, props.Mass(), p[1]);
                        sweep.SetLaw(profile, scale, false, false);
                    }
                    sweep.Build();
                    require(sweep.IsDone(), "Sweep failed");
                    collect(sweep.Shape(), out);
                }
                break;
            }
            case 5:
                loft(in, out);
                break;
            case 6: {
                Shapes parts;
                size_t before = 0;
                ancestors = in.body_count;
                for (size_t i = 0; i < ancestors; i++) {
                    parts.push_back(in.bodies[i]->value);
                    before += free_edges(parts.back());
                }
                sew(parts, history, out, p[0], true);
                size_t after = 0;
                for (auto& part : out)
                    after += free_edges(part);
                require(after < before, "No boundaries meet within tolerance");
                require(out.size() == 1, "Select one connected set of surfaces");
                break;
            }
            case 7:
            case 13:
            case 14: {
                ancestors = 1;
                TopTools_IndexedMapOfShape selected;
                for (size_t i = 0; i < in.slot_count; ++i)
                    selected.Add(face(in.bodies[0], in.slots[i]));
                require(size_t(selected.Extent()) == in.slot_count, "Select distinct faces");
                // Walk the original topology. Sewing here would close intentional
                // slits or join unrelated coincident boundaries.
                const auto& body = *in.bodies[0];
                NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adjacent;
                TopExp::MapShapesAndAncestors(body.value, TopAbs_EDGE, TopAbs_FACE, adjacent);
                TopTools_IndexedMapOfShape cuts;
                if (op == 7) {
                    if (in.path_count) {
                        for (int i = 0; i < in.paths[0]; ++i) {
                            const auto& edge = in.edges[i]->value;
                            require(adjacent.Contains(edge), "Select shared edges of one body");
                            const auto& sides = adjacent.FindFromKey(edge);
                            require(sides.Extent() == 2 && !sides.First().IsSame(sides.Last()) &&
                                        !BRep_Tool::Degenerated(TopoDS::Edge(edge)),
                                    "Select an edge shared by two different faces");
                            require(!cuts.Contains(edge), "Select each shared edge only once");
                            cuts.Add(edge);
                        }
                    } else {
                        for (int i = 1; i <= adjacent.Extent(); ++i) {
                            const auto& sides = adjacent(i);
                            if (sides.Extent() != 2 || sides.First().IsSame(sides.Last()) ||
                                BRep_Tool::Degenerated(TopoDS::Edge(adjacent.FindKey(i)))) continue;
                            const bool left = selected.Contains(sides.First()), right = selected.Contains(sides.Last());
                            if (p[0] ? left != right : left || right) cuts.Add(adjacent.FindKey(i));
                        }
                    }
                    require(!cuts.IsEmpty(), "Select a shared edge or a face group with a shared boundary");
                }
                // Selected pieces precede the rest, preserving existing Unstitch
                // body order. Move Faces and Delete Faces request just one side.
                TopTools_IndexedMapOfShape visited;
                BRep_Builder builder;
                for (bool picked : {true, false}) {
                    if ((op == 13 && picked) || (op == 14 && !picked)) continue;
                    for (const auto& seed : body.faces) {
                        if (selected.Contains(seed) != picked || visited.Contains(seed)) continue;
                        visited.Add(seed);
                        TopTools_IndexedMapOfShape component;
                        component.Add(seed);
                        for (int j = 1; j <= component.Extent(); ++j) {
                            for (TopExp_Explorer it(component(j), TopAbs_EDGE); it.More(); it.Next()) {
                                if (cuts.Contains(it.Current()) || BRep_Tool::Degenerated(TopoDS::Edge(it.Current()))) continue;
                                for (const auto& neighbor : adjacent.FindFromKey(it.Current())) {
                                    if (selected.Contains(neighbor) != picked || visited.Contains(neighbor)) continue;
                                    visited.Add(neighbor);
                                    component.Add(neighbor);
                                }
                            }
                        }
                        TopoDS_Shell shell;
                        builder.MakeShell(shell);
                        for (const auto& f : component) {
                            TopTools_IndexedMapOfShape seams;
                            if (in.path_count && op == 7) {
                                for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next()) {
                                    if (!cuts.Contains(it.Current())) continue;
                                    const auto& sides = adjacent.FindFromKey(it.Current());
                                    if (sides.Last().IsSame(f) && component.Contains(sides.First())) seams.Add(it.Current());
                                }
                            }
                            builder.Add(shell, seams.IsEmpty() ? f : open_seams(f, seams, history));
                        }
                        out.push_back(shell);
                    }
                }
                if (op == 7) {
                    size_t free = 0;
                    for (const auto& part : out) free += free_edges(part);
                    require(free == free_edges(body.value) + 2 * cuts.Extent(), "Could not release all selected edges");
                }
                break;
            }
            case 8:
                ancestors = 1;
                out.push_back(in.bodies[0]->value.Reversed());
                break;
            case 9:
            case 10:
                ancestors = 1;
                split(in, history, out, op == 10);
                break;
            case 11:
                ancestors = 1;
                extend(in, history, out);
                break;
            case 18:
                fit_guide(in, history, out);
                if (in.guide_cache && !in.validate) return;
                if (in.body_count) check_linked_seams(in,out.at(0));
                break;
            case 15:
            case 16:
            case 17:
                out.push_back(fit_mesh_surface(in, op != 15, op == 17));
                break;
            case 12: {
                ancestors = 1;
                auto target = face(in.bodies[0], in.slots[0]);
                auto replacement = modified_face(in);
                history.link(target, replacement);
                Shapes patchwork;
                size_t replaced = 0;
                for (auto& f : in.bodies[0]->faces) {
                    if (f.IsSame(target))
                        ++replaced;
                    patchwork.push_back(f.IsSame(target) ? replacement : f);
                }
                require(replaced == 1, "Select one editable face");
                sew(patchwork, history, out, 1e-6);
                require(out.size() == 1 && free_edges(out[0]) == free_edges(in.bodies[0]->value),
                        "Edit would break a shared boundary");
                break;
            }
            default:
                throw std::invalid_argument("Unknown surface operation");
            }
            require(op == 13 || !out.empty(), "Operation produced no faces");
            std::vector<std::unique_ptr<PamatShape>> results;
            for (auto& part : out) {
                auto shape = std::make_unique<PamatShape>();
                // Reversing a validated open sheet preserves its geometry, trims and connectivity.
                if (op == 7 && in.path_count && free_edges(part)) {
                    // Only connectivity changed on the validated source. The two
                    // free copies of a slit intentionally coincide in space.
                    require(BRepCheck_Analyzer(part, true).IsValid(), "Invalid unstitch topology");
                    shape->value = part;
                } else if (op == 8 || (op == 4 && !in.validate))
                    shape->value = part;
                else
                    shape->value = (op == 17 || op == 18) ? validate_network(in,part) :
                        classify(part, op == 12, op == 4 ? &in : nullptr, results.size());
                history.assign(*shape, in, ancestors);
                shape->index_faces();
                results.push_back(std::move(shape));
            }
            for (auto& result : results)
                sink(ctx, result.release());
        },
        error, size);
}
