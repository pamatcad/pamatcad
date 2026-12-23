#include "bridge_internal.hxx"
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
#include <BRepTools_History.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BSplCLib.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <GeomConvert.hxx>
#include <GeomFill_BSplineCurves.hxx>
#include <GeomLib.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BezierSurface.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <IntTools_EdgeEdge.hxx>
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
#include <gp_Pln.hxx>
#include <math_Matrix.hxx>

namespace {
constexpr double tol = 1e-7;
void require(bool ok, const char* msg) {
    if (!ok)
        throw std::invalid_argument(msg);
}
struct Inputs {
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
int side(const TopoDS_Face& f, const TopoDS_Edge& e) {
    double u0, u1, v0, v1, a, b;
    BRepTools::UVBounds(f, u0, u1, v0, v1);
    auto c = BRep_Tool::CurveOnSurface(e, f, a, b);
    if (c.IsNull())
        return 0;
    auto p = c->Value(a), q = c->Value(b), m = c->Value((a + b) * .5);
    auto at = [](double x, double y, double z, double bound) {
        return std::abs(x - bound) < tol && std::abs(y - bound) < tol && std::abs(z - bound) < tol;
    };
    if (at(p.X(), q.X(), m.X(), u0))
        return 1;
    if (at(p.X(), q.X(), m.X(), u1))
        return 2;
    if (at(p.Y(), q.Y(), m.Y(), v0))
        return 3;
    if (at(p.Y(), q.Y(), m.Y(), v1))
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

TopoDS_Wire ordered_wire(const std::vector<TopoDS_Edge>& edges, bool reverse) {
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
    }
    auto result = build.Wire();
    result.Closed(closed);
    return result;
}

TopoDS_Wire wire(const Inputs& in, size_t p) {
    size_t start = 0;
    for (size_t i = 0; i < p; i++)
        start += std::abs(in.paths[i]);
    std::vector<TopoDS_Edge> edges;
    for (int i = 0; i < std::abs(in.paths[p]); i++)
        edges.push_back(TopoDS::Edge(in.edges[start + i]->value));
    return ordered_wire(edges, in.paths[p] < 0);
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
    for (size_t k = 4; k < in.count; k += 6) {
        require(p[k] >= 0 && p[k] < n->NbUPoles() && p[k + 1] >= 0 && p[k + 1] < n->NbVPoles(), "Control grid changed");
        int i = int(p[k]) + 1, j = int(p[k + 1]) + 1;
        auto state = locked[(i - 1) * n->NbVPoles() + j - 1];
        require(state != ControlFace::Outside, "This point is outside the visible trim");
        require(state != ControlFace::Shared, "Unstitch before changing a shared boundary");
        n->SetPole(i, j, n->Pole(i, j).Translated(gp_Vec(p[k + 2], p[k + 3], p[k + 4])),
                   p[k + 5] > 0 ? p[k + 5] : n->Weight(i, j));
    }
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
            }
            size_t matches = 0;
            for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next())
                if (side(f, TopoDS::Edge(it.Current())) == *code) {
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
                    a.insert(a.end(),
                             {p.X(), p.Y(), p.Z(), n->Weight(i, j), double(locked[(i - 1) * n->NbVPoles() + j - 1])});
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

TopoDS_Shape classify(TopoDS_Shape part, bool control_edit = false) {
    require(!part.IsNull() && BRepCheck_Analyzer(part, true).IsValid(), "Invalid sheet topology or trimming curves");
    double size = area(part);
    require(std::isfinite(size) && size > tol * tol, "Degenerate sheet");
    BRepAlgoAPI_Check check(part, true, true);
    if (!check.IsValid()) {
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

TopoDS_Face patch(const Inputs& in) {
    auto loop = wire(in, 0);
    require(BRep_Tool::IsClosed(loop), "Patch needs a closed boundary");
    if (in.values[0] == 0 && in.count == 1) {
        BRepBuilderAPI_MakeFace plane(loop, true);
        if (plane.IsDone())
            return plane.Face();
        if (loop.NbChildren() == 4) {
            try {
                auto panel = four_sided_patch(loop);
                if (!panel.IsNull())
                    return panel;
            } catch (const Standard_Failure&) {
                // Unsupported curve conversions still have the general plate fit.
            }
        }
    }
    // A complete inner loop already has an exact continuation across the opening.
    // Reuse its pcurves and support so the join preserves curvature, even on a
    // trimmed spline. An interior point constraint still needs the plate solver.
    if (in.values[0] > 0 && in.count == 1) {
        TopTools_IndexedMapOfShape selected;
        TopExp::MapShapes(loop, TopAbs_EDGE, selected);
        for (size_t i = 0; i < in.body_count; ++i) {
            auto support = face(in.bodies[i], in.slots[i]);
            auto orientation = support.Orientation();
            support.Orientation(TopAbs_FORWARD);
            auto outer = BRepTools::OuterWire(support);
            if (outer.IsNull())
                continue;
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
                return cap;
            }
        }
    }
    BRepOffsetAPI_MakeFilling fill;
    fill.SetConstrParam(1e-8, patch_tolerance, 1e-4, 1e-4);
    int order = int(in.values[0]);
    std::optional<gp_Pln> common_plane;
    bool planar = order && in.count == 1;
    for (BRepTools_WireExplorer it(loop); it.More(); it.Next()) {
        auto e = it.Current();
        if (!order)
            fill.Add(e, GeomAbs_C0);
        else {
            bool found = false;
            for (size_t i = 0; i < in.body_count; ++i) {
                auto support = face(in.bodies[i], in.slots[i]);
                TopTools_IndexedMapOfShape edges;
                TopExp::MapShapes(support, TopAbs_EDGE, edges);
                if (edges.Contains(e)) {
                    BRepAdaptor_Surface surface(support);
                    if (surface.GetType() != GeomAbs_Plane)
                        planar = false;
                    else if (!common_plane)
                        common_plane = surface.Plane();
                    else if (!common_plane->Axis().Direction().IsParallel(surface.Plane().Axis().Direction(), 1e-10)
                             || common_plane->Distance(surface.Plane().Location()) > tol)
                        planar = false;
                    // OCCT 8 passes this argument straight through to BRepFill_CurveConstraint
                    // as a derivative count (0..2). GeomAbs_G2 has the numeric value 3.
                    fill.Add(e, support, static_cast<GeomAbs_Shape>(order));
                    found = true;
                    break;
                }
            }
            require(found, "Boundary does not belong to the selected support");
        }
    }
    // The common support is already an exact G2 solution. A plate fit would
    // approximate the trim curve, creating gaps where the edge already matches.
    if (planar && common_plane) {
        BRepBuilderAPI_MakeFace plane(*common_plane, loop, true);
        require(plane.IsDone(), "Could not trim the common supporting plane");
        return plane.Face();
    }
    for (size_t i = 1; i < in.count; i += 3)
        fill.Add(gp_Pnt(in.values[i], in.values[i + 1], in.values[i + 2]));
    fill.Build();
    require(fill.IsDone(), "Patch could not fit a surface to the selected constraints");
    require(fill.G0Error() <= patch_tolerance, "Patch cannot match the boundary or interior points within 0.000001 mm");
    require(order < 1 || fill.G1Error() <= 1e-4, "Patch cannot match the support tangency (G1)");
    require(order < 2 || fill.G2Error() <= 1e-4, "Patch cannot match the support curvature (G2)");
    return TopoDS::Face(fill.Shape());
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
    if (trim && in.path_count) {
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
    TopoDS_Shape tool =
        trim ? in.bodies[1]->value
             : TopoDS_Shape(BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(p[0], p[1], p[2]), gp_Dir(p[3], p[4], p[5]))).Face());
    BRepAlgoAPI_Splitter splitter;
    TopTools_ListOfShape objects, tools;
    objects.Append(base);
    tools.Append(tool);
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
        require(!pieces.empty() && in.count == 4, "Pick a point on the region to keep");
        auto point = BRepBuilderAPI_MakeVertex(gp_Pnt(p[1], p[2], p[3])).Vertex();
        double nearest = 1e100, second = 1e100;
        TopoDS_Shape keep;
        for (const auto& f : pieces) {
            BRepExtrema_DistShapeShape d(f, point);
            if (!d.IsDone())
                continue;
            if (d.Value() < nearest) {
                second = nearest;
                nearest = d.Value();
                keep = f;
            } else
                second = std::min(second, d.Value());
        }
        require(!keep.IsNull() && second - nearest > tol, "Pick a point inside one trim region");
        // Walk only across pre-existing seams. Newly generated edges delimit trim regions.
        TopTools_IndexedMapOfShape seams;
        for (TopExp_Explorer it(base, TopAbs_EDGE); it.More(); it.Next()) {
            seams.Add(it.Current());
            for (const auto& edge : splitter.Modified(it.Current()))
                seams.Add(edge);
        }
        NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adjacency;
        TopExp::MapShapesAndAncestors(splitter.Shape(), TopAbs_EDGE, TopAbs_FACE, adjacency);
        TopTools_IndexedMapOfShape region;
        region.Add(keep);
        for (int i = 1; i <= region.Extent(); ++i) {
            for (TopExp_Explorer it(region(i), TopAbs_EDGE); it.More(); it.Next()) {
                if (!seams.Contains(it.Current()))
                    continue;
                for (const auto& neighbour : adjacency.FindFromKey(it.Current()))
                    region.Add(neighbour);
            }
        }
        require(size_t(region.Extent()) < pieces.size(), "The cutter does not separate the surface");
        Shapes selected;
        for (const auto& f : pieces)
            if (region.Contains(f))
                selected.push_back(f);
        sew(selected, history, out, 1e-6);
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

void extend(const Inputs& in, History& history, Shapes& out) {
    const auto& base = in.bodies[0]->value;
    auto edge = TopoDS::Edge(in.edges[0]->value);
    double length = in.values[0];
    require(length > tol, "Use a positive extension length");
    TopoDS_Face owner;
    for (TopExp_Explorer it(base, TopAbs_FACE); it.More(); it.Next()) {
        for (TopExp_Explorer edges(it.Current(), TopAbs_EDGE); edges.More(); edges.Next())
            if (edge.IsSame(edges.Current())) {
                require(owner.IsNull(), "Select a free edge");
                owner = TopoDS::Face(it.Current());
                edge = TopoDS::Edge(edges.Current());
            }
    }
    require(!owner.IsNull(), "Boundary is missing");
    BRepAdaptor_Surface s(owner);
    BRepAdaptor_Curve c(edge);
    const bool straight = in.values[1] == 1, tangent = in.values[1] == 2;
    const bool planarLine = s.GetType() == GeomAbs_Plane && c.GetType() == GeomAbs_Line;
    auto publish = [&](const TopoDS_Shape& flap, const gp_Pnt& tip, const gp_Vec& direction) {
        auto unit = direction.Normalized();
        for (int i = 0; in.extend_handle && i < 3; ++i) {
            in.extend_handle[i] = tip.Coord(i + 1);
            in.extend_handle[i + 3] = unit.Coord(i + 1);
        }
        sew({base, flap}, history, out, 1e-6, true);
        require(out.size() == 1, "Extension did not join the selected edge");
    };
    if (straight || tangent || planarLine) {
        TangentRows rows(s, edge, length);
        const auto [mid, end] = rows.at(.5);
        gp_Vec outward(mid, end);
        // A generator of a cone or cylinder has a constant tangent plane.
        const bool generator = c.GetType() == GeomAbs_Line &&
                               (s.GetType() == GeomAbs_Cylinder || s.GetType() == GeomAbs_Cone);
        if (straight || planarLine || generator) {
            gp_Vec dir = outward.Normalized();
            if (in.count == 5)
                dir = gp_Vec(in.values[2], in.values[3], in.values[4]).Normalized();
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
            publish(flap, mid.Translated(dir * length), dir);
            return;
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
                        publish(flap, end, outward);
                        return;
                    }
                }
                auto line = BRepBuilderAPI_MakeEdge(p, q).Edge();
                auto flap = BRepPrimAPI_MakeRevol(line, circle.Axis(), angle, true).Shape();
                publish(flap, end, outward);
                return;
            }
        }
        publish(rows.flap(), end, outward);
        return;
    }
    int k = side(owner, edge);
    require(k >= 1 && k <= 4, "Choose a parameter boundary of the underlying surface");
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
    auto flap = BRepBuilderAPI_MakeFace(support, a, b, c0, d, tol).Face();
    // Natural can curve away from the original tangent. Anchor the arrow on the new edge.
    support->D1(k == 1 ? a : k == 2 ? b : (a + b) * .5,
                k == 3 ? c0 : k == 4 ? d : (c0 + d) * .5, point, du, dv);
    publish(flap, point, (k <= 2 ? du : dv) * (k == 1 || k == 3 ? -1. : 1.));
}
} // namespace

TopoDS_Shape classify_surface(const TopoDS_Shape& part) {
    return classify(part);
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
                require(in.extrusion && in.path_count == 1, "Missing Surface Extrude settings");
                std::vector<TopoDS_Edge> edges;
                for (int i = 0; i < std::abs(in.paths[0]); ++i)
                    edges.push_back(TopoDS::Edge(in.edges[i]->value));
                for (const auto& group : connected_paths(edges)) {
                    const auto profile = ordered_wire(group, in.paths[0] < 0);
                    const auto walls = extrude_wire(profile, *in.extrusion);
                    const auto before = out.size();
                    if (walls.size() == 1)
                        collect(walls.front(), out);
                    else
                        sew(walls, history, out, 1e-6, true);
                    require(out.size() == before + 1, "Extrusion did not produce one sheet per chain");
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
                    std::vector<TopoDS_Edge> edges;
                    for (int j = 0; j < std::abs(in.paths[i]); ++j)
                        edges.push_back(TopoDS::Edge(in.edges[index++]->value));
                    for (const auto& group : connected_paths(edges)) {
                        auto profile = ordered_wire(group, in.paths[i] < 0);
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
                auto profile = wire(in, 0), spine = wire(in, 1);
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
                if (op == 13 || op == 14) {
                    // Walk existing topological edges. Sewing here could close a
                    // small gap or join coincident free rims on the remaining sheet.
                    NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adjacent;
                    TopExp::MapShapesAndAncestors(in.bodies[0]->value, TopAbs_EDGE, TopAbs_FACE, adjacent);
                    TopTools_IndexedMapOfShape visited;
                    const bool keepSelected = op == 14;
                    BRep_Builder builder;
                    for (const auto& seed : in.bodies[0]->faces) {
                        if (selected.Contains(seed) != keepSelected || visited.Contains(seed)) continue;
                        visited.Add(seed);
                        Shapes component{seed};
                        TopoDS_Shell shell;
                        builder.MakeShell(shell);
                        for (size_t j = 0; j < component.size(); ++j) {
                            builder.Add(shell, component[j]);
                            for (TopExp_Explorer it(component[j], TopAbs_EDGE); it.More(); it.Next()) {
                                if (BRep_Tool::Degenerated(TopoDS::Edge(it.Current()))) continue;
                                for (const auto& neighbor : adjacent.FindFromKey(it.Current())) {
                                    if (selected.Contains(neighbor) != keepSelected || visited.Contains(neighbor)) continue;
                                    visited.Add(neighbor);
                                    component.push_back(neighbor);
                                }
                            }
                        }
                        out.push_back(shell);
                    }
                    break;
                }
                Shapes rest;
                for (auto& f : in.bodies[0]->faces)
                    if (selected.Contains(f))
                        out.push_back(f);
                    else
                        rest.push_back(f);
                sew(rest, history, out, 1e-6);
                require(out.size() > 1, "Select a face adjoining another face");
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
                shape->value = classify(part, op == 12);
                history.assign(*shape, in, ancestors);
                shape->index_faces();
                results.push_back(std::move(shape));
            }
            for (auto& result : results)
                sink(ctx, result.release());
        },
        error, size);
}
