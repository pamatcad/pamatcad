#include "bridge_internal.hxx"
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BOPAlgo_ArgumentAnalyzer.hxx>
#include <BOPAlgo_MakerVolume.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <TopoDS_Wire.hxx>
#include <BRepOffsetAPI_MakeDraft.hxx>
#include <BRepOffsetAPI_MakeEvolved.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeHalfSpace.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Tool.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <Bnd_Box2d.hxx>
#include <BndLib_Add2dCurve.hxx>
#include <IntTools_FaceFace.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomLProp_CurAndInf2d.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <BRepTools_History.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <memory>
#include <string>
#include <stdexcept>
#include <utility>

namespace {
using ZRange = std::pair<double, double>;
ZRange axial_bounds(const TopoDS_Shape& shape, const gp_Pnt& origin, const gp_Dir& axis) {
    gp_Trsf frame;
    frame.SetTransformation(gp_Ax3(origin, axis));
    Bnd_Box box;
    BRepBndLib::AddOptimal(shape.Moved(TopLoc_Location(frame)), box, false, false);
    if (box.IsVoid() || box.IsOpen()) throw std::runtime_error("Expected finite extrusion bounds");
    return {box.CornerMin().Z(), box.CornerMax().Z()};
}

// CheckerSI tests a face's supporting surface within rectangular UV bounds.
// A folded portion already removed by the trimming wires is not part of the
// solid. Prove that at least one branch of every intersection stays outside.
bool self_intersection_outside_face(const TopoDS_Face& face) {
    BRepAdaptor_Surface surface(face, false);
    // Periodic seam copies need separate treatment; do not infer their domain
    // membership from unwrapped parameters here.
    if (surface.IsUClosed() || surface.IsVClosed() || surface.IsUPeriodic() || surface.IsVPeriodic()) return false;
    IntTools_FaceFace intersection;
    intersection.SetParameters(true, true, true, Precision::Confusion());
    intersection.Perform(face, face);
    if (!intersection.IsDone() || !intersection.Points().IsEmpty() || intersection.Lines().IsEmpty()) return false;
    for (const auto& line : intersection.Lines()) {
        double first, last; gp_Pnt start, end;
        if (!line.Bounds(first, last, start, end) || !std::isfinite(first) || !std::isfinite(last) || first >= last) return false;
        const std::array<Handle(Geom2d_Curve), 2> curves{line.FirstCurve2d(), line.SecondCurve2d()};
        if (curves[0].IsNull() || curves[1].IsNull()) return false;
        if (!std::isfinite(line.Tolerance()) || line.Tolerance() < 0) return false;
        const double tolerance = std::max({Precision::Confusion(), BRep_Tool::Tolerance(face), line.Tolerance()});
        const double u_tolerance = surface.UResolution(tolerance), v_tolerance = surface.VResolution(tolerance);
        if (!std::isfinite(u_tolerance) || !std::isfinite(v_tolerance) || u_tolerance <= 0 || v_tolerance <= 0) return false;
        const double crossing_tolerance = std::max(Precision::PConfusion(), std::min(u_tolerance, v_tolerance));
        const double classification_tolerance = std::max({Precision::PConfusion(), u_tolerance, v_tolerance});
        std::vector<double> cuts{first, last};
        for (const auto& curve : curves) {
            Handle(Geom2d_Curve) bounded = new Geom2d_TrimmedCurve(curve, first, last);
            bool has_boundary = false;
            for (TopExp_Explorer it(face, TopAbs_EDGE); it.More(); it.Next()) {
                double a, b;
                const auto boundary = BRep_Tool::CurveOnSurface(TopoDS::Edge(it.Current()), face, a, b);
                if (boundary.IsNull() || !std::isfinite(a) || !std::isfinite(b) || a >= b) return false;
                has_boundary = true;
                Geom2dAPI_InterCurveCurve crossing(bounded, new Geom2d_TrimmedCurve(boundary, a, b), crossing_tolerance);
                const auto& result = crossing.Intersector();
                if (!result.IsDone()) return false;
                for (int i = 1; i <= result.NbPoints(); ++i) cuts.push_back(result.Point(i).ParamOnFirst());
                for (int i = 1; i <= result.NbSegments(); ++i) {
                    const auto& segment = result.Segment(i);
                    if (!segment.HasFirstPoint() || !segment.HasLastPoint()) return false;
                    cuts.push_back(segment.FirstPoint().ParamOnFirst());
                    cuts.push_back(segment.LastPoint().ParamOnFirst());
                }
            }
            if (!has_boundary) return false;
        }
        for (auto& parameter : cuts) {
            if (!std::isfinite(parameter) || parameter < first - Precision::PConfusion() ||
                parameter > last + Precision::PConfusion()) return false;
            parameter = std::clamp(parameter, first, last);
        }
        std::sort(cuts.begin(), cuts.end());
        // Never merge nearby crossings: even a short retained interval matters.
        cuts.erase(std::unique(cuts.begin(), cuts.end()), cuts.end());
        auto outside = [&](double parameter) {
            std::array<TopAbs_State, 2> states;
            for (size_t i = 0; i < curves.size(); ++i) {
                const auto uv = curves[i]->Value(parameter);
                if (!std::isfinite(uv.X()) || !std::isfinite(uv.Y())) return false;
                states[i] = BRepClass_FaceClassifier(face, uv, classification_tolerance).State();
                if (states[i] == TopAbs_UNKNOWN) return false;
            }
            return states[0] == TopAbs_OUT || states[1] == TopAbs_OUT;
        };
        // Membership is constant between trimming-boundary crossings. Check
        // each interval and its endpoints, including tangencies and overlaps.
        for (size_t i = 0; i < cuts.size(); ++i) {
            if (!outside(cuts[i])) return false;
            if (i + 1 == cuts.size()) continue;
            const double midpoint = cuts[i] + (cuts[i + 1] - cuts[i]) / 2;
            if (midpoint <= cuts[i] || midpoint >= cuts[i + 1] || !outside(midpoint)) return false;
        }
    }
    return true;
}

// Some line/arc regions are intersections of plane and circle material sides.
// Intersect their exact drafted supports to allow corner/edge disappearance.
// The starting-section check below is essential: a general concave profile is
// not necessarily representable by this intersection of supports.
PamatShape trimmed_analytic_taper(const TopoDS_Face& input, const std::vector<TopoDS_Edge>& edges,
                                 double length, double taper) {
    const double slope = std::tan(taper), tolerance = 10 * Precision::Confusion();
    const auto outer = BRepTools::OuterWire(input);
    std::vector<TopoDS_Wire> loops{outer};
    for (TopExp_Explorer it(input, TopAbs_WIRE); it.More(); it.Next())
        if (!it.Current().IsSame(outer)) loops.push_back(TopoDS::Wire(it.Current()));
    std::vector<std::pair<TopoDS_Edge, size_t>> boundaries;
    std::vector<std::array<double, 3>> planes;
    bool has_circle = false;
    Bnd_Box bounds;
    BRepBndLib::AddOptimal(input, bounds, false, false);
    for (size_t w = 0; w < loops.size(); ++w) {
        auto wire = BRepTools::OuterWire(BRepBuilderAPI_MakeFace(gp_Pln(gp::XOY()), loops[w], true).Face());
        if (w) wire.Reverse();
        for (BRepTools_WireExplorer it(wire); it.More(); it.Next()) {
            const auto edge = it.Current();
            size_t source = 0;
            while (source < edges.size() && !edge.IsSame(edges[source])) ++source;
            if (source == edges.size()) throw std::invalid_argument("Analytic taper lost a source edge");
            boundaries.emplace_back(edge, source);
            BRepAdaptor_Curve curve(edge);
            gp_Pnt p; gp_Vec tangent;
            curve.D1((curve.FirstParameter() + curve.LastParameter()) / 2, p, tangent);
            if (edge.Orientation() == TopAbs_REVERSED) tangent.Reverse();
            tangent.Normalize();
            if (curve.GetType() == GeomAbs_Line) {
                const auto n = tangent.Crossed(gp_Vec(gp::DZ()));
                planes.push_back({n.X(), n.Y(), n.X()*p.X() + n.Y()*p.Y()});
            } else if (curve.GetType() == GeomAbs_Circle) {
                has_circle = true;
                const auto circle = curve.Circle();
                const bool inside = gp_Vec(circle.Location(), p).Crossed(tangent).Z() > 0;
                const double r = std::max(circle.Radius(), circle.Radius() + (inside ? 1 : -1)*length*slope);
                const auto c = circle.Location();
                bounds.Add(gp_Pnt(c.X()-r, c.Y()-r, 0));
                bounds.Add(gp_Pnt(c.X()+r, c.Y()+r, 0));
            } else throw std::invalid_argument("Analytic taper requires lines and circular arcs");
        }
    }
    if (planes.empty() || !has_circle) throw std::invalid_argument("No mixed line-arc boundary");
    // Include possible miter corners after an intervening arc disappears.
    for (size_t i = 0; i < planes.size(); ++i) for (size_t j = 0; j < i; ++j) {
        const auto& a = planes[i]; const auto& b = planes[j];
        const double determinant = a[0]*b[1] - a[1]*b[0];
        if (std::abs(determinant) <= Precision::Angular()) continue;
        for (double offset : {0., length*slope}) {
            const double x = ((a[2]+offset)*b[1] - (b[2]+offset)*a[1])/determinant;
            const double y = (a[0]*(b[2]+offset) - b[0]*(a[2]+offset))/determinant;
            if (!std::isfinite(x) || !std::isfinite(y)) throw std::invalid_argument("Analytic taper has unbounded corners");
            bounds.Add(gp_Pnt(x, y, 0));
        }
    }
    const auto lo = bounds.CornerMin(), hi = bounds.CornerMax();
    const double padding = lo.Distance(hi);
    const auto base = BRepBuilderAPI_MakeFace(gp_Pln(gp::XOY()), lo.X()-padding, hi.X()+padding,
                                            lo.Y()-padding, hi.Y()+padding).Face();
    PamatShape result;
    result.value = BRepPrimAPI_MakePrism(base, gp_Vec(0, 0, length)).Shape();
    result.named_faces.resize(edges.size() + 2);
    for (const auto& [edge, source] : boundaries) {
        BRepAdaptor_Curve curve(edge);
        gp_Pnt p; gp_Vec tangent;
        curve.D1((curve.FirstParameter() + curve.LastParameter()) / 2, p, tangent);
        if (edge.Orientation() == TopAbs_REVERSED) tangent.Reverse();
        tangent.Normalize();
        TopoDS_Shape tool;
        bool subtract = false;
        if (curve.GetType() == GeomAbs_Line) {
            const auto n = tangent.Crossed(gp_Vec(gp::DZ()));
            const auto plane = BRepBuilderAPI_MakeFace(gp_Pln(p, gp_Dir(n.X(), n.Y(), -slope))).Face();
            tool = BRepPrimAPI_MakeHalfSpace(plane, p.Translated(-n)).Solid();
            result.named_faces[source + 2].Add(plane);
        } else {
            const auto circle = curve.Circle();
            subtract = gp_Vec(circle.Location(), p).Crossed(tangent).Z() < 0;
            const double rate = subtract ? -slope : slope;
            const bool ends_at_apex = rate < 0 && -circle.Radius()/rate <= length;
            const double height = ends_at_apex ? -circle.Radius()/rate : length;
            // Set an exact zero at the apex; cancellation can otherwise leave
            // a tiny positive radius that OCCT rejects as a degenerate circle.
            const double end_radius = ends_at_apex ? 0 : circle.Radius() + height*rate;
            tool = BRepPrimAPI_MakeCone(gp_Ax2(circle.Location(), gp::DZ()), circle.Radius(),
                                      end_radius, height).Shape();
            for (TopExp_Explorer it(tool, TopAbs_FACE); it.More(); it.Next())
                if (BRepAdaptor_Surface(TopoDS::Face(it.Current())).GetType() == GeomAbs_Cone)
                    result.named_faces[source + 2].Add(it.Current());
        }
        std::unique_ptr<BRepAlgoAPI_BooleanOperation> operation;
        if (subtract) operation = std::make_unique<BRepAlgoAPI_Cut>();
        else operation = std::make_unique<BRepAlgoAPI_Common>();
        NCollection_List<TopoDS_Shape> arguments, tools;
        arguments.Append(result.value); tools.Append(tool);
        operation->SetArguments(arguments); operation->SetTools(tools);
        operation->SetNonDestructive(true); operation->Build();
        if (!operation->IsDone() || operation->HasErrors()) throw std::invalid_argument("Could not trim analytic taper surfaces");
        operation->SimplifyResult(true, true);
        result.value = operation->Shape();
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(result.value, TopAbs_FACE, faces);
        for (auto& slot : result.named_faces) {
            TopTools_IndexedMapOfShape updated;
            auto keep = [&](const TopoDS_Shape& candidate) {
                const int index = faces.FindIndex(candidate);
                if (index) updated.Add(faces.FindKey(index));
            };
            for (const auto& f : slot) {
                keep(f);
                for (const auto& modified : operation->Modified(f)) keep(modified);
            }
            slot = std::move(updated);
        }
    }
    TopExp_Explorer solids(result.value, TopAbs_SOLID);
    if (!solids.More()) throw std::invalid_argument("Analytic taper has no solid material");
    result.value = solids.Current(); solids.Next();
    if (solids.More()) throw std::invalid_argument("Analytic taper produced disconnected solids");
    validated_volume(result.value);
    if (!BRepAlgoAPI_Check(result.value, false, true).IsValid()) throw std::invalid_argument("Analytic taper contains intersecting surfaces");
    TopTools_IndexedMapOfShape faces, named;
    TopExp::MapShapes(result.value, TopAbs_FACE, faces);
    for (const auto& f : faces) {
        BRepAdaptor_Surface surface(TopoDS::Face(f));
        if (surface.GetType() != GeomAbs_Plane || !surface.Plane().Axis().Direction().IsParallel(gp::DZ(), Precision::Angular())) continue;
        const double z = surface.Plane().Location().Z();
        if (std::abs(z) <= tolerance) result.named_faces[1].Add(f);
        else if (std::abs(z-length) <= tolerance) result.named_faces[0].Add(f);
    }
    NCollection_List<TopoDS_Shape> profile, start;
    profile.Append(input);
    for (const auto& f : result.named_faces[1]) start.Append(f);
    if (start.IsEmpty()) throw std::invalid_argument("Analytic taper lost its starting profile");
    for (bool reverse : {false, true}) {
        BRepAlgoAPI_Cut difference;
        difference.SetArguments(reverse ? start : profile); difference.SetTools(reverse ? profile : start);
        difference.SetNonDestructive(true); difference.Build();
        if (!difference.IsDone() || difference.HasErrors() || TopExp_Explorer(difference.Shape(), TopAbs_FACE).More())
            throw std::invalid_argument("Analytic taper does not reproduce the starting profile");
    }
    for (const auto& slot : result.named_faces) for (const auto& f : slot) named.Add(f);
    if (named.Extent() != faces.Extent()) throw std::invalid_argument("Analytic taper lost source-face history");
    return result;
}

PamatShape trimmed_taper(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                        const gp_Dir& direction, double length, double taper, const gp_Pnt& start) {
    gp_Trsf frame;
    frame.SetTransformation(gp_Ax3(start, direction));
    const TopLoc_Location local(frame), world(frame.Inverted());
    const auto input = TopoDS::Face(face.Moved(local));
    try {
        std::vector<TopoDS_Edge> local_edges;
        for (const auto& edge : edges) local_edges.push_back(TopoDS::Edge(edge.Moved(local)));
        auto result = trimmed_analytic_taper(input, local_edges, length, taper);
        for (auto& slot : result.named_faces) {
            TopTools_IndexedMapOfShape updated;
            for (const auto& f : slot) updated.Add(f.Moved(world));
            slot = std::move(updated);
        }
        result.value.Move(world);
        return result;
    } catch (const Standard_Failure&) {} catch (const std::exception&) {}
    const auto outer = BRepTools::OuterWire(input);
    std::vector<TopoDS_Wire> loops{outer};
    for (TopExp_Explorer it(input, TopAbs_WIRE); it.More(); it.Next())
        if (!it.Current().IsSame(outer)) loops.push_back(TopoDS::Wire(it.Current()));
    const double offset = length * std::tan(taper);
    std::string failure = "no valid trimmed solid";
    // Exact subdivision avoids OCCT's C0 spline sweep/medial-axis failures.
    // Retry finer spans only when the resulting solid fails validation.
    for (int refinement : {1, 2, 4}) try {
        std::vector<std::vector<TopoDS_Edge>> pieces(edges.size());
        std::vector<TopoDS_Wire> boundaries;
        TopoDS_Face spine;
        for (size_t w = 0; w < loops.size(); ++w) {
            auto normalized = BRepBuilderAPI_MakeFace(gp_Pln(gp::XOY()), loops[w], true).Face();
            auto boundary = BRepTools::OuterWire(normalized);
            if (w) boundary.Reverse();
            boundaries.push_back(boundary);
            BRep_Builder builder;
            TopoDS_Wire wire; builder.MakeWire(wire);
            for (BRepTools_WireExplorer it(boundary); it.More(); it.Next()) {
                const auto edge = it.Current();
                size_t source = 0;
                while (source < edges.size() && !edge.IsSame(edges[source].Moved(local))) ++source;
                if (source == edges.size()) throw std::invalid_argument("Trimmed taper lost a source edge");
                BRepAdaptor_Curve adaptor(edge);
                NCollection_Array1<double> intervals(1, adaptor.NbIntervals(GeomAbs_C2) + 1);
                adaptor.Intervals(intervals, GeomAbs_C2);
                double first, last;
                const auto curve = BRep_Tool::Curve(edge, first, last);
                std::vector<double> breaks(intervals.begin(), intervals.end());
                double pfirst, plast;
                const auto pcurve = BRep_Tool::CurveOnSurface(edge, normalized, pfirst, plast);
                if (!pcurve.IsNull()) {
                    GeomLProp_CurAndInf2d inflections;
                    inflections.PerformInf(new Geom2d_TrimmedCurve(pcurve, pfirst, plast));
                    if (inflections.IsDone()) for (int i = 1; i <= inflections.NbPoints(); ++i)
                        if (inflections.Parameter(i) > first + Precision::PConfusion() && inflections.Parameter(i) < last - Precision::PConfusion())
                            breaks.push_back(inflections.Parameter(i));
                }
                std::sort(breaks.begin(), breaks.end());
                breaks.erase(std::unique(breaks.begin(), breaks.end(), [](double a, double b) { return b - a <= Precision::PConfusion(); }), breaks.end());
                auto previous = TopExp::FirstVertex(edge);
                const auto final = TopExp::LastVertex(edge);
                const int subdivisions = adaptor.GetType() == GeomAbs_BSplineCurve || adaptor.GetType() == GeomAbs_BezierCurve ? refinement : 1;
                for (size_t i = 0; i + 1 < breaks.size(); ++i) for (int j = 0; j < subdivisions; ++j) {
                    const double a = breaks[i] + (breaks[i + 1] - breaks[i]) * j / subdivisions;
                    const double b = breaks[i] + (breaks[i + 1] - breaks[i]) * (j + 1) / subdivisions;
                    auto next = i + 2 == breaks.size() && j + 1 == subdivisions
                              ? final : BRepBuilderAPI_MakeVertex(curve->Value(b)).Vertex();
                    auto part = BRepBuilderAPI_MakeEdge(curve, previous, next, a, b).Edge();
                    part.Orientation(edge.Orientation());
                    builder.Add(wire, part); pieces[source].push_back(part); previous = next;
                }
            }
            wire.Closed(true);
            if (w == 0) spine = BRepBuilderAPI_MakeFace(gp_Pln(gp::XOY()), wire, true).Face();
            else spine = BRepBuilderAPI_MakeFace(spine, wire).Face();
        }
        const auto slope = BRepBuilderAPI_MakeEdge(gp::Origin(), gp_Pnt(0, -offset, length)).Edge();
        BRepOffsetAPI_MakeEvolved evolved(spine, BRepBuilderAPI_MakeWire(slope).Wire(), GeomAbs_Arc, true, true);
        if (!evolved.IsDone() || evolved.Shape().IsNull()) throw std::invalid_argument("OCCT could not construct the trimmed envelope");
        PamatShape result;
        result.value = evolved.Shape();
        result.named_faces.resize(edges.size() + 2);
        for (size_t i = 0; i < pieces.size(); ++i) for (const auto& part : pieces[i]) {
            for (const auto& generated : evolved.GeneratedShapes(part, slope))
                for (TopExp_Explorer it(generated, TopAbs_FACE); it.More(); it.Next()) result.named_faces[i + 2].Add(it.Current());
            // Corner faces inherit both incident source edges.
            for (TopExp_Explorer vertex(part, TopAbs_VERTEX); vertex.More(); vertex.Next())
                for (const auto& generated : evolved.GeneratedShapes(vertex.Current(), slope))
                    for (TopExp_Explorer it(generated, TopAbs_FACE); it.More(); it.Next()) result.named_faces[i + 2].Add(it.Current());
        }
        // MakeEvolved uses round salient corners. Add/cut the exact miter wedge
        // for straight edges; never silently round an existing sharp corner.
        bool extended_corners = false;
        for (const auto& boundary : boundaries) {
            std::vector<TopoDS_Edge> ordered;
            for (BRepTools_WireExplorer it(boundary); it.More(); it.Next()) ordered.push_back(it.Current());
            for (size_t i = 0; i < ordered.size(); ++i) {
                const auto& a = ordered[i]; const auto& b = ordered[(i + 1) % ordered.size()];
                BRepAdaptor_Curve ca(a), cb(b);
                gp_Pnt vertex, next; gp_Vec ta, tb;
                ca.D1(a.Orientation() == TopAbs_REVERSED ? ca.FirstParameter() : ca.LastParameter(), vertex, ta);
                cb.D1(b.Orientation() == TopAbs_REVERSED ? cb.LastParameter() : cb.FirstParameter(), next, tb);
                if (a.Orientation() == TopAbs_REVERSED) ta.Reverse();
                if (b.Orientation() == TopAbs_REVERSED) tb.Reverse();
                ta.Normalize(); tb.Normalize();
                const double turn = ta.Crossed(tb).Z();
                if (std::abs(turn) <= Precision::Angular() || offset * turn <= 0) continue;
                extended_corners = true;
                if (ca.GetType() != GeomAbs_Line || cb.GetType() != GeomAbs_Line)
                    throw std::invalid_argument("Sharp curved-corner trimming is not supported for this boundary");
                const auto na = ta.Crossed(gp_Vec(gp::DZ())), nb = tb.Crossed(gp_Vec(gp::DZ()));
                const double divisor = 1 + na.Dot(nb);
                if (divisor <= Precision::Angular()) throw std::invalid_argument("Trimmed taper has an undefined corner extension");
                const auto top = vertex.Translated(gp_Vec(0, 0, length));
                const std::array<gp_Pnt, 4> points{vertex, top.Translated(na * offset),
                    top.Translated((na + nb) * (offset / divisor)), top.Translated(nb * offset)};
                const std::array<std::array<int, 3>, 4> triangles{{{0,1,2}, {0,2,3}, {0,3,1}, {1,3,2}}};
                BRepBuilderAPI_Sewing sew(Precision::Confusion());
                std::vector<TopoDS_Face> wedge_faces;
                for (const auto& triangle : triangles) {
                    BRepBuilderAPI_MakePolygon polygon;
                    for (int index : triangle) polygon.Add(points[index]);
                    polygon.Close();
                    const auto f = BRepBuilderAPI_MakeFace(polygon.Wire()).Face();
                    wedge_faces.push_back(f); sew.Add(f);
                }
                sew.Perform();
                if (sew.SewedShape().ShapeType() != TopAbs_SHELL || sew.NbFreeEdges()) throw std::invalid_argument("Could not close the taper corner");
                auto wedge = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sew.SewedShape())).Solid();
                BRepLib::OrientClosedSolid(wedge);
                for (size_t source = 0; source < edges.size(); ++source) for (size_t side = 0; side < 2; ++side)
                    if (edges[source].Moved(local).IsSame(side == 0 ? a : b)) {
                        const auto f = sew.IsModifiedSubShape(wedge_faces[side]) ? sew.ModifiedSubShape(wedge_faces[side]) : wedge_faces[side];
                        result.named_faces[source + 2].Add(f);
                    }
                std::unique_ptr<BRepAlgoAPI_BooleanOperation> operation;
                if (offset > 0) operation = std::make_unique<BRepAlgoAPI_Fuse>();
                else operation = std::make_unique<BRepAlgoAPI_Cut>();
                NCollection_List<TopoDS_Shape> arguments, tools;
                arguments.Append(result.value); tools.Append(wedge);
                operation->SetArguments(arguments); operation->SetTools(tools); operation->SetNonDestructive(true); operation->Build();
                if (!operation->IsDone() || operation->HasErrors()) throw std::invalid_argument("Could not trim the taper corner");
                result.value = operation->Shape();
                TopTools_IndexedMapOfShape faces; TopExp::MapShapes(result.value, TopAbs_FACE, faces);
                for (auto& slot : result.named_faces) {
                    TopTools_IndexedMapOfShape updated;
                    for (const auto& f : slot) {
                        if (faces.Contains(f)) updated.Add(f);
                        for (const auto& modified : operation->Modified(f)) if (faces.Contains(modified)) updated.Add(modified);
                    }
                    slot = std::move(updated);
                }
            }
        }
        if (extended_corners) {
            ShapeUpgrade_UnifySameDomain unify(result.value, true, true, true);
            unify.SetSafeInputMode(true); unify.Build();
            result.value = unify.Shape();
            TopTools_IndexedMapOfShape faces; TopExp::MapShapes(result.value, TopAbs_FACE, faces);
            for (auto& slot : result.named_faces) {
                TopTools_IndexedMapOfShape updated;
                for (const auto& f : slot) {
                    if (faces.Contains(f)) updated.Add(f);
                    for (const auto& modified : unify.History()->Modified(f)) if (faces.Contains(modified)) updated.Add(modified);
                }
                slot = std::move(updated);
            }
        }
        TopExp_Explorer solids(result.value, TopAbs_SOLID);
        if (!solids.More()) throw std::invalid_argument("Trimmed taper has no solid material");
        const auto solid = solids.Current(); solids.Next();
        if (solids.More()) throw std::invalid_argument("Trimmed taper produced disconnected solids");
        result.value = solid;
        validated_volume(result.value);
        BRepAlgoAPI_Check validity(result.value, false, true);
        bool valid = validity.IsValid();
        if (!valid && !validity.Result().IsEmpty()) {
            valid = true;
            for (const auto& issue : validity.Result()) {
                if (issue.GetCheckStatus() != BOPAlgo_SelfIntersect || issue.GetFaultyShapes1().Extent() != 1 ||
                    issue.GetFaultyShapes1().First().ShapeType() != TopAbs_FACE ||
                    !self_intersection_outside_face(TopoDS::Face(issue.GetFaultyShapes1().First()))) {
                    valid = false;
                    break;
                }
            }
        }
        if (!valid) throw std::invalid_argument("Trimmed taper still contains intersecting surfaces");
        TopTools_IndexedMapOfShape faces, named;
        TopExp::MapShapes(result.value, TopAbs_FACE, faces);
        for (const auto& f : faces) {
            const BRepAdaptor_Surface surface(TopoDS::Face(f));
            if (surface.GetType() != GeomAbs_Plane || std::abs(surface.Plane().Axis().Direction().Z()) < 1 - Precision::Angular()) continue;
            const double z = surface.Plane().Location().Z();
            if (std::abs(z) <= 10 * Precision::Confusion()) result.named_faces[1].Add(f);
            else if (std::abs(z - length) <= 10 * Precision::Confusion()) result.named_faces[0].Add(f);
        }
        // Distinguish trimmed patches by their source-curve parameter order.
        // Kernel face enumeration and geometric size are never identities.
        for (size_t source = 0; source < edges.size(); ++source) {
            const auto group = result.named_faces[source + 2];
            if (group.Extent() <= 1) continue;
            double first, last;
            const auto curve = BRep_Tool::Curve(TopoDS::Edge(edges[source].Moved(local)), first, last);
            std::vector<std::pair<double, TopoDS_Shape>> ordered;
            for (const auto& f : group) {
                if (!faces.Contains(f)) continue;
                double parameter = std::numeric_limits<double>::infinity();
                for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next()) {
                    const auto edge = TopoDS::Edge(it.Current());
                    if (BRep_Tool::Degenerated(edge)) continue;
                    const auto range = axial_bounds(edge, gp::Origin(), gp::DZ());
                    if (std::max(std::abs(range.first), std::abs(range.second)) > 10 * Precision::Confusion()) continue;
                    BRepAdaptor_Curve base(edge);
                    const auto midpoint = base.Value((base.FirstParameter() + base.LastParameter()) / 2);
                    GeomAPI_ProjectPointOnCurve projection(midpoint, curve, first, last);
                    if (projection.NbPoints() && projection.LowerDistance() <= 10 * Precision::Confusion())
                        parameter = std::min(parameter, projection.LowerDistanceParameter());
                }
                // Corner-only faces retain the ancestry of both incident edges.
                if (std::isfinite(parameter)) ordered.emplace_back(parameter, f);
            }
            std::sort(ordered.begin(), ordered.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
            for (size_t i = 0; i < ordered.size(); ++i) {
                if (i && ordered[i].first - ordered[i - 1].first <= Precision::PConfusion())
                    throw std::invalid_argument("Trimmed taper has indistinguishable source partitions");
                const auto label = "taper/" + std::to_string(pieces[source].size()) + "/" + std::to_string(i) + "/" + std::to_string(ordered.size());
                result.generated_parts.emplace(result.named_faces.size(), std::make_pair(source + 2, label));
                result.named_faces.emplace_back().Add(ordered[i].second);
            }
        }
        for (auto& slot : result.named_faces) {
            TopTools_IndexedMapOfShape updated;
            for (const auto& f : slot) if (faces.Contains(f)) {
                named.Add(f); updated.Add(faces.FindKey(faces.FindIndex(f)).Moved(world));
            }
            slot = std::move(updated);
        }
        if (named.Extent() != faces.Extent()) throw std::invalid_argument("Trimmed taper lost source-face history");
        result.value.Move(world);
        return result;
    } catch (const Standard_Failure& error) { failure = error.GetMessageString() ? error.GetMessageString() : "OCCT failure"; }
      catch (const std::exception& error) { failure = error.what(); }
    throw std::invalid_argument("Could not construct trimmed taper: " + failure);
}

PamatShape tapered_profile(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                          const gp_Dir& direction, double length, double taper, const gp_Pnt& start) {
    const double tolerance = 10 * Precision::Confusion();
    const gp_Pln base_plane(start, direction), end_plane(start.Translated(gp_Vec(direction) * length), direction);
    PamatShape result;
    result.named_faces.resize(edges.size() + 2);
    result.named_faces[1].Add(face);
    BRepBuilderAPI_Sewing sewing(tolerance);
    sewing.Add(face);
    BOPAlgo_MakerVolume intersections;
    intersections.AddArgument(face);
    bool trim_corners = false;
    const auto outer = BRepTools::OuterWire(face);
    std::vector<TopoDS_Wire> wires{outer};
    for (TopExp_Explorer it(face, TopAbs_WIRE); it.More(); it.Next())
        if (!it.Current().IsSame(outer)) wires.push_back(TopoDS::Wire(it.Current()));
    TopoDS_Face end_cap;
    for (size_t w = 0; w < wires.size(); ++w) {
        // MakeDraft processes one wire. Normalize each loop independently and
        // reverse the draft sense for holes, which shrink when material expands.
        const auto loop_face = BRepBuilderAPI_MakeFace(base_plane, wires[w], true).Face();
        const auto wire = BRepTools::OuterWire(loop_face);
        const double offset = length * std::tan(taper) * (w == 0 ? 1 : -1);
        for (BRepTools_WireExplorer it(wire); it.More(); it.Next()) {
            const auto edge = it.Current();
            double first, last;
            auto curve = BRep_Tool::CurveOnSurface(edge, loop_face, first, last);
            if (curve.IsNull()) throw std::invalid_argument("Cannot determine taper boundary curvature");
            Handle(Geom2d_TrimmedCurve) trimmed = new Geom2d_TrimmedCurve(curve, first, last);
            GeomLProp_CurAndInf2d extrema;
            extrema.PerformCurExt(trimmed);
            if (!extrema.IsDone()) throw std::invalid_argument("Cannot determine taper boundary curvature");
            std::vector<double> parameters;
            for (int i = 1; i <= extrema.NbPoints(); ++i) parameters.push_back(extrema.Parameter(i));
            Geom2dAdaptor_Curve adaptor(trimmed);
            NCollection_Array1<double> intervals(1, adaptor.NbIntervals(GeomAbs_C2) + 1);
            adaptor.Intervals(intervals, GeomAbs_C2);
            for (int i = 1; i < intervals.Upper(); ++i) {
                parameters.push_back(std::nextafter(intervals(i), intervals(i + 1)));
                parameters.push_back(std::nextafter(intervals(i + 1), intervals(i)));
            }
            // A folded offset can pass BREP validity checks (e.g. a hole swept
            // past its centre). Check curvature extrema before constructing it.
            for (double parameter : parameters) {
                gp_Pnt2d p; gp_Vec2d tangent, second;
                trimmed->D2(parameter, p, tangent, second);
                const double speed = tangent.Magnitude();
                if (speed <= Precision::Confusion()) throw std::invalid_argument("Taper boundary has an undefined tangent");
                double curvature = tangent.Crossed(second) / (speed * speed * speed);
                if (edge.Orientation() == TopAbs_REVERSED) curvature = -curvature;
                if (1 + offset * curvature <= Precision::Confusion())
                    throw std::invalid_argument("Taper would collapse or fold a profile boundary");
            }
        }
        // Region edges may reference a small interval of one closed spline.
        // Give the sweep exact restricted carriers so its corner extension
        // cannot inspect unrelated spans of that closed curve.
        BRep_Builder builder;
        TopoDS_Wire draft_wire;
        builder.MakeWire(draft_wire);
        auto draft_edges = edges;
        for (BRepTools_WireExplorer it(wire); it.More(); it.Next()) {
            const auto original = it.Current();
            auto edge = original;
            double first, last;
            const auto curve = BRep_Tool::Curve(original, first, last);
            const auto spline = Handle(Geom_BSplineCurve)::DownCast(curve);
            if (!spline.IsNull() && (first > spline->FirstParameter() + Precision::PConfusion() ||
                                    last < spline->LastParameter() - Precision::PConfusion())) {
                const auto segment = Handle(Geom_BSplineCurve)::DownCast(spline->Copy());
                segment->Segment(first, last);
                edge = BRepBuilderAPI_MakeEdge(segment, TopExp::FirstVertex(original),
                                               TopExp::LastVertex(original), first, last).Edge();
                edge.Orientation(original.Orientation());
            }
            builder.Add(draft_wire, edge);
            for (size_t i = 0; i < edges.size(); ++i)
                if (original.IsSame(edges[i])) draft_edges[i] = edge;
        }
        draft_wire.Closed(wire.Closed());
        BRepOffsetAPI_MakeDraft draft(draft_wire, direction, std::abs(taper));
        draft.SetDraft(offset < 0);
        draft.SetOptions(BRepBuilderAPI_RightCorner);
        // Perform takes slant length; the API length is measured along the axis.
        draft.Perform(length / std::cos(taper));
        if (!draft.IsDone()) throw std::invalid_argument("Could not construct tapered profile surfaces");
        const auto shell = draft.Shell();
        sewing.Add(shell);
        // A right-corner sweep can leave its extended faces untrimmed while
        // still reporting success. Intersect faces separately: a shell passed
        // as one Boolean argument would hide intersections between its faces.
        for (TopExp_Explorer it(shell, TopAbs_FACE); it.More(); it.Next())
            intersections.AddArgument(it.Current());
        for (size_t i = 0; i < edges.size(); ++i)
            for (const auto& generated : draft.Generated(draft_edges[i]))
                for (TopExp_Explorer it(generated, TopAbs_FACE); it.More(); it.Next())
                    result.named_faces[i + 2].Add(it.Current());

        TopTools_IndexedDataMapOfShapeListOfShape ancestors;
        TopExp::MapShapesAndAncestors(shell, TopAbs_EDGE, TopAbs_FACE, ancestors);
        NCollection_List<TopoDS_Shape> end_edges;
        // Draft can leave coincident longitudinal seam edges separate.
        // Sewing closes them; validate all remaining free edges afterwards.
        for (int i = 1; i <= ancestors.Extent(); ++i) {
            if (ancestors.FindFromIndex(i).Extent() != 1) continue;
            const auto& edge = ancestors.FindKey(i);
            auto [lo, hi] = axial_bounds(edge, start, direction);
            if (std::abs(lo - length) <= tolerance && std::abs(hi - length) <= tolerance) end_edges.Append(edge);
        }
        BRepBuilderAPI_MakeWire end_wire;
        end_wire.Add(end_edges);
        if (!end_wire.IsDone() || !end_wire.Wire().Closed()) {
            trim_corners = true;
            continue;
        }
        if (trim_corners) continue;
        const auto loop_cap = BRepBuilderAPI_MakeFace(end_plane, end_wire.Wire(), true).Face();
        if (w == 0) end_cap = loop_cap;
        else end_cap = BRepBuilderAPI_MakeFace(end_cap, TopoDS::Wire(BRepTools::OuterWire(loop_cap).Reversed())).Face();
    }
    if (trim_corners) {
        gp_Trsf frame;
        frame.SetTransformation(gp_Ax3(start, direction));
        Bnd_Box bounds;
        for (const auto& argument : intersections.Arguments())
            BRepBndLib::AddOptimal(argument.Moved(TopLoc_Location(frame)), bounds, false, false);
        if (bounds.IsVoid() || bounds.IsOpen()) throw std::invalid_argument("Taper has unbounded corner surfaces");
        const auto lo = bounds.CornerMin(), hi = bounds.CornerMax();
        const double padding = lo.Distance(hi);
        const auto lid = BRepBuilderAPI_MakeFace(end_plane, lo.X() - padding, hi.X() + padding,
                                               lo.Y() - padding, hi.Y() + padding).Face();
        intersections.AddArgument(lid);
        intersections.SetIntersect(true);
        intersections.SetAvoidInternalShapes(true);
        intersections.SetNonDestructive(true);
        intersections.Perform();
        if (intersections.HasErrors()) throw std::invalid_argument("Could not intersect tapered corner surfaces");
        TopExp_Explorer solids(intersections.Shape(), TopAbs_SOLID);
        if (!solids.More()) throw std::invalid_argument("Tapered corner surfaces did not enclose material");
        result.value = solids.Current();
        solids.Next();
        if (solids.More()) throw std::invalid_argument("Tapered corner surfaces enclose ambiguous material");
        validated_volume(result.value);
        if (!BRepAlgoAPI_Check(result.value, false, true).IsValid())
            throw std::invalid_argument("Tapered corner trimming produced intersecting surfaces");
        result.named_faces[0].Add(lid);
        TopTools_IndexedMapOfShape faces, named;
        TopExp::MapShapes(result.value, TopAbs_FACE, faces);
        for (auto& slot : result.named_faces) {
            TopTools_IndexedMapOfShape updated;
            auto keep = [&](const TopoDS_Shape& candidate) {
                const int index = faces.FindIndex(candidate);
                if (index) { updated.Add(faces.FindKey(index)); named.Add(faces.FindKey(index)); }
            };
            for (const auto& original : slot) {
                keep(original);
                for (const auto& modified : intersections.Modified(original)) keep(modified);
            }
            slot = std::move(updated);
        }
        if (result.named_faces[1].IsEmpty() || named.Extent() != faces.Extent())
            throw std::invalid_argument("Tapered corner trimming lost profile history");
        // A closed cell is not sufficient if another part of the starting
        // profile was left outside it by an incomplete surface intersection.
        BRepAlgoAPI_Cut uncovered;
        NCollection_List<TopoDS_Shape> profiles, solids_to_check;
        profiles.Append(face); solids_to_check.Append(result.value);
        uncovered.SetArguments(profiles); uncovered.SetTools(solids_to_check);
        uncovered.SetNonDestructive(true); uncovered.Build();
        if (!uncovered.IsDone() || uncovered.HasErrors() ||
            TopExp_Explorer(uncovered.Shape(), TopAbs_FACE).More())
            throw std::invalid_argument("Tapered corner trimming lost part of the starting profile");
        return result;
    }
    result.named_faces[0].Add(end_cap);
    sewing.Add(end_cap);
    sewing.Perform();
    const auto shell = sewing.SewedShape();
    if (shell.ShapeType() != TopAbs_SHELL || sewing.NbFreeEdges() || sewing.NbMultipleEdges())
        throw std::invalid_argument("Taper would produce an open or self-intersecting solid");
    auto solid = BRepBuilderAPI_MakeSolid(TopoDS::Shell(shell)).Solid();
    if (!BRepLib::OrientClosedSolid(solid))
        throw std::invalid_argument("Taper would produce an inconsistently oriented solid");
    BRepAlgoAPI_Check validity(solid, false, true);
    for (const auto& issue : validity.Result()) {
        const auto invalid = [] { throw std::invalid_argument("Taper would produce invalid or self-intersecting geometry"); };
        if (issue.GetCheckStatus() != BOPAlgo_SelfIntersect || issue.GetFaultyShapes1().Extent() != 1 ||
            issue.GetFaultyShapes1().First().ShapeType() != TopAbs_FACE) invalid();
        const auto f = TopoDS::Face(issue.GetFaultyShapes1().First());
        bool seam = false;
        for (TopExp_Explorer it(f, TopAbs_EDGE); it.More(); it.Next())
            seam |= BRep_Tool::IsClosed(TopoDS::Edge(it.Current()), f);
        if (!seam) invalid();
        // OCCT may report the two parameter-space copies of an existing closed
        // face seam as a self-intersection. Accept only intersections whose
        // entire pcurves lie on opposite sides of that same natural seam.
        IntTools_FaceFace intersection;
        intersection.SetParameters(true, true, true, Precision::Confusion());
        intersection.Perform(f, f);
        if (!intersection.IsDone() || !intersection.Points().IsEmpty() || intersection.Lines().IsEmpty()) invalid();
        BRepAdaptor_Surface surface(f, false);
        const std::array<double, 4> bounds{surface.FirstUParameter(), surface.FirstVParameter(),
                                          surface.LastUParameter(), surface.LastVParameter()};
        const double parameter_tolerance = 10 * Precision::PConfusion();
        for (const auto& line : intersection.Lines()) {
            std::array<std::array<double, 4>, 2> boxes;
            const std::array<Handle(Geom2d_Curve), 2> curves{line.FirstCurve2d(), line.SecondCurve2d()};
            for (size_t i = 0; i < curves.size(); ++i) {
                if (curves[i].IsNull()) invalid();
                Bnd_Box2d box;
                BndLib_Add2dCurve::AddOptimal(curves[i], curves[i]->FirstParameter(), curves[i]->LastParameter(),
                                             parameter_tolerance / 10, box);
                if (box.IsVoid() || box.IsOpenXmin() || box.IsOpenXmax() || box.IsOpenYmin() || box.IsOpenYmax()) invalid();
                box.SetGap(0);
                box.Get(boxes[i][0], boxes[i][1], boxes[i][2], boxes[i][3]);
            }
            bool on_seam = false;
            for (size_t axis = 0; axis < 2; ++axis) {
                if (!(axis == 0 ? surface.IsUClosed() : surface.IsVClosed())) continue;
                for (size_t order = 0; order < 2; ++order) {
                    const auto& a = boxes[order]; const auto& b = boxes[1 - order];
                    on_seam |= std::abs(a[axis] - bounds[axis]) <= parameter_tolerance &&
                               std::abs(a[axis + 2] - bounds[axis]) <= parameter_tolerance &&
                               std::abs(b[axis] - bounds[axis + 2]) <= parameter_tolerance &&
                               std::abs(b[axis + 2] - bounds[axis + 2]) <= parameter_tolerance;
                }
            }
            if (!on_seam) invalid();
        }
    }
    result.value = solid;
    TopTools_IndexedMapOfShape faces, named;
    TopExp::MapShapes(solid, TopAbs_FACE, faces);
    for (auto& slot : result.named_faces) {
        TopTools_IndexedMapOfShape updated;
        for (const auto& original : slot) {
            const auto modified = sewing.IsModifiedSubShape(original) ? sewing.ModifiedSubShape(original) : original;
            for (TopExp_Explorer it(modified, TopAbs_FACE); it.More(); it.Next()) {
                const int index = faces.FindIndex(it.Current());
                if (index) { updated.Add(faces.FindKey(index)); named.Add(faces.FindKey(index)); }
            }
        }
        if (updated.IsEmpty()) throw std::invalid_argument("Taper lost a generating face");
        slot = std::move(updated);
    }
    if (named.Extent() != faces.Extent()) throw std::invalid_argument("Taper produced faces without source boundaries");
    return result;
}

PamatShape side_prism(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                      const gp_Dir& direction, double length, double taper, const gp_Pnt& start,
                      bool* validated = nullptr) {
    if (validated) *validated = false;
    if (taper != 0) {
        const auto outer = BRepTools::OuterWire(face);
        for (TopExp_Explorer loop(face, TopAbs_WIRE); loop.More(); loop.Next()) {
            const double offset = length * std::tan(taper) * (loop.Current().IsSame(outer) ? 1 : -1);
            for (TopExp_Explorer edge(loop.Current(), TopAbs_EDGE); edge.More(); edge.Next()) {
                const BRepAdaptor_Curve curve(TopoDS::Edge(edge.Current()));
                if (curve.GetType() == GeomAbs_Circle && offset <= -curve.Circle().Radius() + Precision::Confusion())
                    return trimmed_taper(face, edges, direction, length, taper, start);
            }
        }
    }
    try {
        BRepPrimAPI_MakePrism prism(face, gp_Vec(direction) * length, true);
        if (!prism.IsDone()) throw std::runtime_error("Could not extrude profile");
        PamatShape result;
        result.value = prism.Shape();
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(result.value, TopAbs_FACE, faces);
        auto keep = [&](TopTools_IndexedMapOfShape& slot, const TopoDS_Shape& generated) {
            slot.Add(faces.FindKey(faces.FindIndex(generated)));
        };
        keep(result.named_faces.emplace_back(), prism.LastShape());
        keep(result.named_faces.emplace_back(), prism.FirstShape());
        for (const auto& edge : edges) {
            auto& side = result.named_faces.emplace_back();
            for (const auto& generated : prism.Generated(edge))
                if (generated.ShapeType() == TopAbs_FACE) keep(side, generated);
        }
        if (taper == 0) return result;
        for (size_t slot = 2; slot < result.named_faces.size(); ++slot)
            for (const auto& side : result.named_faces[slot]) {
                const auto type = BRepAdaptor_Surface(TopoDS::Face(side)).GetType();
                if (type != GeomAbs_Plane && type != GeomAbs_Cylinder && type != GeomAbs_Cone)
                    return tapered_profile(face, edges, direction, length, taper, start);
            }
        BRepOffsetAPI_DraftAngle draft(result.value);
        const gp_Pln neutral(start, direction);
        for (size_t slot = 2; slot < result.named_faces.size(); ++slot) {
            for (const auto& side : result.named_faces[slot]) {
                if (draft.ModifiedFaces().Contains(side)) continue;
                draft.Add(TopoDS::Face(side), direction, -taper, neutral);
                if (!draft.AddDone()) throw std::runtime_error("Cannot taper this profile boundary");
            }
        }
        draft.Build();
        if (!draft.IsDone()) throw std::runtime_error("Could not construct the tapered extrusion");
        result.value = draft.Shape();
        faces.Clear();
        TopExp::MapShapes(result.value, TopAbs_FACE, faces);
        for (auto& slot : result.named_faces) {
            TopTools_IndexedMapOfShape updated;
            for (const auto& original : slot) {
                const auto& modified = draft.ModifiedShape(original);
                const int index = faces.FindIndex(modified);
                if (!index) throw std::runtime_error("Taper lost a generating face");
                updated.Add(faces.FindKey(index));
            }
            slot = std::move(updated);
        }
        validated_volume(result.value);
        // validated_volume already checks BREP validity. Use the same
        // interference analysis without the wrapper's second validity pass.
        BOPAlgo_ArgumentAnalyzer check;
        check.SetShape1(result.value);
        check.ArgumentTypeMode() = true;
        check.SmallEdgeMode() = false;
        check.SelfInterMode() = true;
        check.Perform();
        if (check.HasErrors() || check.HasFaulty()) throw std::invalid_argument("Taper requires intersection trimming");
        if (validated) *validated = true;
        return result;
    } catch (const Standard_Failure&) { if (taper == 0) throw; }
      catch (const std::exception&) { if (taper == 0) throw; }
    return trimmed_taper(face, edges, direction, length, taper, start);
}

template<class Operation>
TopoDS_Shape boolean_result(Operation& operation) {
    operation.SetNonDestructive(true);
    operation.Build();
    if (!operation.IsDone() || operation.HasErrors()) throw std::runtime_error("Extrusion intersection failed");
    return operation.Shape();
}

TopoDS_Shape extrusion_limit(const PamatExtrudeSide& side) {
    const bool target_is_face = side.target_face != std::numeric_limits<size_t>::max();
    TopoDS_Shape body = side.target->value;
    if (target_is_face) {
        const auto& slot = side.target->named_faces.at(side.target_face);
        if (slot.Extent() != 1) throw std::invalid_argument("The limiting face is missing or ambiguous");
        body = slot.FindKey(1);
    }
    return body;
}

double object_length(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                     const gp_Pnt& start, const gp_Dir& dir, const PamatExtrudeSide& side) {
    if (!side.target) return std::abs(side.length);
    const bool target_is_face = side.target_face != std::numeric_limits<size_t>::max();
    const auto body = extrusion_limit(side);
    auto [lo, hi] = axial_bounds(body, start, dir);
    const double tol = Precision::Confusion();
    if (hi <= tol) throw std::invalid_argument("Limiting object is behind the extrusion");
    if (side.extent == 1) return std::max(0., lo);
    if (side.extent == 4) return hi;

    if (target_is_face) {
        if (side.extent == 2) {
            const auto envelope = side_prism(face, edges, dir, hi + 10 * tol, side.taper, start);
            NCollection_List<TopoDS_Shape> swept, target;
            swept.Append(envelope.value);
            target.Append(body);
            BRepAlgoAPI_Common common;
            common.SetArguments(swept);
            common.SetTools(target);
            const auto inside = boolean_result(common);
            double first = TopExp_Explorer(inside, TopAbs_VERTEX).More()
                ? axial_bounds(inside, start, dir).first
                : std::numeric_limits<double>::infinity();
            BRepAlgoAPI_Section section(envelope.value, body, false);
            const auto contact = boolean_result(section);
            if (TopExp_Explorer(contact, TopAbs_VERTEX).More())
                first = std::min(first, axial_bounds(contact, start, dir).first);
            if (std::isfinite(first)) return std::max(0., first);
            if (hi - lo <= tol) {
                const auto probe = side_prism(face, edges, dir, hi, side.taper, start);
                NCollection_List<TopoDS_Shape> caps, tools;
                for (const auto& cap : probe.named_faces.front()) caps.Append(cap);
                if (!caps.IsEmpty()) {
                    tools.Append(body);
                    BRepAlgoAPI_Common common;
                    common.SetArguments(caps);
                    common.SetTools(tools);
                    if (TopExp_Explorer(boolean_result(common), TopAbs_FACE).More()) return hi;
                }
            }
            throw std::invalid_argument("The extrusion does not touch the limiting face");
        }
        if (hi - lo <= tol) {
            const auto probe = side_prism(face, edges, dir, hi, side.taper, start);
            NCollection_List<TopoDS_Shape> caps, tools;
            for (const auto& cap : probe.named_faces.front()) caps.Append(cap);
            if (!caps.IsEmpty()) {
                tools.Append(body);
                BRepAlgoAPI_Cut remainder;
                remainder.SetArguments(caps);
                remainder.SetTools(tools);
                if (!TopExp_Explorer(boolean_result(remainder), TopAbs_FACE).More()) return hi;
            }
        }
        throw std::invalid_argument("The entire extrusion cap cannot fit on the limiting face");
    }

    // Clip the full extrusion to the selected body. Its first occupied station is touch.
    // For containment, project all solid parts of the complementary material onto the
    // extrusion axis. A station can contain the entire cap only outside these intervals
    // (or at their boundaries). This also handles voids and nonmonotonic cross sections.
    const auto envelope = side_prism(face, edges, dir, hi, side.taper, start);
    NCollection_List<TopoDS_Shape> tools, arguments;
    arguments.Append(envelope.value);
    tools.Append(body);
    if (side.extent == 2) {
        BRepAlgoAPI_Common common;
        common.SetArguments(arguments);
        common.SetTools(tools);
        const auto inside = boolean_result(common);
        double first = TopExp_Explorer(inside, TopAbs_SOLID).More()
                       ? axial_bounds(inside, start, dir).first
                       : std::numeric_limits<double>::infinity();
        // Section includes point or edge contacts with no shared solid material.
        BRepAlgoAPI_Section section(envelope.value, body, false);
        const auto contact = boolean_result(section);
        if (TopExp_Explorer(contact, TopAbs_VERTEX).More()) {
            first = std::min(first, axial_bounds(contact, start, dir).first);
        }
        if (std::isfinite(first)) return std::max(0., first);
        throw std::invalid_argument("The extrusion does not touch the limiting body");
    }
    BRepAlgoAPI_Cut cut;
    cut.SetArguments(arguments); cut.SetTools(tools);
    auto outside = boolean_result(cut);
    std::vector<double> stations{std::max(0.,lo), hi};
    for (TopExp_Explorer it(outside, TopAbs_SOLID); it.More(); it.Next()) {
        auto range = axial_bounds(it.Current(), start, dir);
        stations.push_back(range.first);
        stations.push_back(range.second);
    }
    std::sort(stations.begin(), stations.end());
    for (double height : stations) {
        if (height < -tol || height > hi + tol) continue;
        NCollection_List<TopoDS_Shape> caps;
        if (height > tol) {
            auto probe = side_prism(face, edges, dir, height, side.taper, start);
            // A split cap has several faces; a vanished cap is not containment.
            if (probe.named_faces.front().IsEmpty()) continue;
            for (const auto& cap : probe.named_faces.front()) caps.Append(cap);
        } else caps.Append(face);
        BRepAlgoAPI_Cut remainder;
        remainder.SetArguments(caps); remainder.SetTools(tools);
        auto uncovered = boolean_result(remainder);
        if (!TopExp_Explorer(uncovered, TopAbs_FACE).More()) return std::max(0., height);
    }
    throw std::invalid_argument("The entire extrusion cap cannot fit inside the limiting body");
}

void extrude_face(TopoDS_Face face, std::vector<TopoDS_Edge> edges,
                  const PamatExtrusion& options, PamatShape** output) {
    const gp_Dir normal(options.normal[0], options.normal[1], options.normal[2]);
    gp_Pnt start(options.origin[0], options.origin[1], options.origin[2]);
    const gp_Vec translation = gp_Vec(normal) * options.offset;
    start.Translate(translation);
    if (options.offset != 0) {
        gp_Trsf trsf;
        trsf.SetTranslation(translation);
        TopLoc_Location shift(trsf);
        face.Move(shift);
        for (auto& edge : edges) edge.Move(shift);
    }
    auto make = [&](const PamatExtrudeSide& side, bool* validated = nullptr) {
        const auto dir = side.length < 0 ? normal.Reversed() : normal;
        double length = object_length(face, edges, start, dir, side);
        if (!std::isfinite(length) || length <= Precision::Confusion())
            throw std::invalid_argument("Extrusion has no forward length");
        auto shape = side_prism(face, edges, dir, length, side.taper, start, validated);
        if (side.target && axial_bounds(shape.value, start, dir).second < length - 10 * Precision::Confusion())
            throw std::invalid_argument("Taper terminates before the limiting body station");
        return shape;
    };
    bool validated = false;
    auto result = std::make_unique<PamatShape>(make(options.sides[0], &validated));
    if (options.two_sides) {
        // Fusion changes the returned solid; its final validation is required.
        validated = false;
        auto other = make(options.sides[1]);
        BRepAlgoAPI_Fuse fuse;
        NCollection_List<TopoDS_Shape> args, tools;
        args.Append(result->value); tools.Append(other.value);
        fuse.SetArguments(args); fuse.SetTools(tools);
        boolean_result(fuse);
        fuse.SimplifyResult(true, true);
        TopExp_Explorer solids(fuse.Shape(), TopAbs_SOLID);
        if (!solids.More()) throw std::runtime_error("Two sides did not form a solid");
        result->value = solids.Current();
        solids.Next();
        if (solids.More()) throw std::runtime_error("Two sides produced multiple solids");
        TopTools_IndexedMapOfShape boundary;
        TopExp::MapShapes(result->value, TopAbs_FACE, boundary);
        std::vector<TopTools_IndexedMapOfShape> slots;
        auto append = [&](const TopTools_IndexedMapOfShape& sources) {
            auto& slot = slots.emplace_back();
            auto keep = [&](const TopoDS_Shape& candidate) {
                const int i = boundary.FindIndex(candidate);
                if (i) slot.Add(boundary.FindKey(i));
            };
            for (const auto& source : sources) {
                keep(source);
                for (const auto& next : fuse.Modified(source)) keep(next);
            }
        };
        // End 1, end 2, side-1 edges, side-2 edges. There is no internal start cap.
        append(result->named_faces[0]);
        append(other.named_faces[0]);
        for (size_t i=2; i<2 + edges.size(); ++i) append(result->named_faces[i]);
        for (size_t i=2; i<2 + edges.size(); ++i) append(other.named_faces[i]);
        // Same-direction sides can retain their common starting boundary.
        // It is distinct from the user-visible start cap of a one-sided feature.
        TopTools_IndexedMapOfShape starts = result->named_faces[1];
        for(const auto& face:other.named_faces[1]) starts.Add(face);
        append(starts);
        std::map<size_t, std::pair<size_t, std::string>> parts;
        for (const auto& [slot, origin] : result->generated_parts) {
            parts.emplace(slots.size(), origin);
            append(result->named_faces[slot]);
        }
        for (const auto& [slot, origin] : other.generated_parts) {
            parts.emplace(slots.size(), std::make_pair(origin.first + edges.size(), origin.second));
            append(other.named_faces[slot]);
        }
        result->generated_parts = std::move(parts);
        result->named_faces = std::move(slots);
    }
    if (!validated) validated_volume(result->value);
    result->index_faces();
    *output = result.release();
}
}

// Build the actual moving wire, including draft. Contact tests must use the
// same section as the preview, even for an open chain with no planar cap.
static TopoDS_Wire end_wire(const TopoDS_Wire& profile, const gp_Dir& normal,
                            const gp_Dir& dir, double length, double taper) {
    gp_Vec shift = gp_Vec(dir) * length;
    TopoDS_Wire end = profile;
    if (taper != 0.) {
        const double delta = length * std::tan(taper);
        BRepTools_WireExplorer it(profile);
        auto edge = it.Current();
        it.Next();
        BRepAdaptor_Curve curve(edge);
        if (!it.More() && curve.GetType() == GeomAbs_Line) {
            // A single line does not define a plane for the general offset algorithm.
            gp_Vec lateral = gp_Vec(curve.Line().Direction()).Crossed(gp_Vec(normal));
            if (edge.Orientation() == TopAbs_REVERSED) lateral.Reverse();
            if (lateral.Magnitude() <= Precision::Confusion())
                throw std::invalid_argument("The extrusion direction is parallel to a selected line");
            shift += lateral.Normalized() * delta;
        } else {
            BRepOffsetAPI_MakeOffset offset(profile, GeomAbs_Intersection, !BRep_Tool::IsClosed(profile));
            offset.Perform(delta);
            if (!offset.IsDone() || offset.Shape().ShapeType() != TopAbs_WIRE)
                throw std::invalid_argument("Invalid tapered section");
            end = TopoDS::Wire(offset.Shape());
        }
    }
    gp_Trsf move;
    move.SetTranslation(shift);
    return TopoDS::Wire(end.Moved(TopLoc_Location(move)));
}

static TopoDS_Shape sheet_side(const TopoDS_Wire& profile, const gp_Dir& normal,
                               const gp_Dir& dir, double length, double taper) {
    if (taper == 0.)
        return BRepPrimAPI_MakePrism(profile, gp_Vec(dir) * length, true).Shape();
    BRepOffsetAPI_ThruSections builder(false, true, Precision::Confusion());
    builder.SetMutableInput(false);
    builder.AddWire(profile);
    builder.AddWire(end_wire(profile, normal, dir, length, taper));
    builder.Build();
    if (!builder.IsDone()) throw std::invalid_argument("Could not construct tapered walls");
    return builder.Shape();
}

static double wire_length(const TopoDS_Wire& profile, const gp_Pnt& start, const gp_Dir& normal,
                          const gp_Dir& dir, const PamatExtrudeSide& side) {
    if (!side.target) return std::abs(side.length);
    const auto target = extrusion_limit(side);
    const auto [lo, hi] = axial_bounds(target, start, dir);
    const double tol = Precision::Confusion();
    if (hi <= tol) throw std::invalid_argument("Limiting object is behind the extrusion");
    if (side.extent == 1) return std::max(0., lo);
    if (side.extent == 4) return hi;

    // Include isolated tangent contacts, the ends of intersection curves and
    // extrema of coincident patches. Full containment must cover every edge
    // of this chain at one station, including on a bounded sheet with holes.
    auto swept = sheet_side(profile, normal, dir, hi + 10 * tol, side.taper);
    BRepAlgoAPI_Section section(swept, target, false);
    auto contact = boolean_result(section);
    NCollection_List<TopoDS_Shape> walls, limits;
    walls.Append(swept);
    limits.Append(target);
    BRepAlgoAPI_Common common;
    common.SetArguments(walls);
    common.SetTools(limits);
    auto overlap = boolean_result(common);
    std::vector<double> stations;
    for (const auto& portion : {contact, overlap}) {
        for (TopExp_Explorer it(portion, TopAbs_EDGE); it.More(); it.Next()) {
            const auto [first, last] = axial_bounds(it.Current(), start, dir);
            stations.push_back(first);
            stations.push_back(last);
        }
        for (TopExp_Explorer it(portion, TopAbs_VERTEX); it.More(); it.Next()) {
            const auto p = BRep_Tool::Pnt(TopoDS::Vertex(it.Current()));
            stations.push_back(gp_Vec(start, p).Dot(gp_Vec(dir)));
        }
    }
    if (side.extent == 2) {
        if (stations.empty()) throw std::invalid_argument("The curve does not touch the limiting object");
        return std::max(0., *std::min_element(stations.begin(), stations.end()));
    }
    stations.push_back(std::max(0., lo));
    stations.push_back(hi);
    std::sort(stations.begin(), stations.end());
    double previous = -1.;
    for (double height : stations) {
        if (height < -tol || height > hi + tol || height - previous <= tol) continue;
        previous = height;
        NCollection_List<TopoDS_Shape> curves;
        curves.Append(height > tol ? end_wire(profile, normal, dir, height, side.taper) : profile);
        BRepAlgoAPI_Cut remainder;
        remainder.SetArguments(curves);
        remainder.SetTools(limits);
        auto uncovered = boolean_result(remainder);
        if (!TopExp_Explorer(uncovered, TopAbs_EDGE).More()) return std::max(0., height);
    }
    throw std::invalid_argument("The entire curve cannot fit on or inside the limiting object");
}

std::vector<TopoDS_Shape> extrude_wire(const TopoDS_Wire& source, const PamatExtrusion& options) {
    const gp_Dir normal(options.normal[0], options.normal[1], options.normal[2]);
    gp_Pnt start(options.origin[0], options.origin[1], options.origin[2]);
    gp_Trsf tr;
    tr.SetTranslation(gp_Vec(normal) * options.offset);
    start.Transform(tr);
    auto profile = source;
    if (options.offset != 0.) profile.Move(TopLoc_Location(tr));
    const auto& a = options.sides[0];
    const auto& b = options.sides[1];
    const auto d1 = a.length < 0 ? normal.Reversed() : normal;
    const auto d2 = b.length < 0 ? normal.Reversed() : normal;
    const double first = wire_length(profile, start, normal, d1, a);
    const double second = options.two_sides ? wire_length(profile, start, normal, d2, b) : 0.;
    const double tol = Precision::Confusion();
    if (!std::isfinite(first) || first <= tol || !std::isfinite(second) || (options.two_sides && second <= tol))
        throw std::invalid_argument("Extrusion has no forward length");
    if (!options.two_sides) return {sheet_side(profile, normal, d1, first, a.taper)};
    if (d1.IsEqual(d2, Precision::Angular()) && a.taper == b.taper)
        return {sheet_side(profile, normal, d1, std::max(first, second), a.taper)};
    if (a.taper == 0. && b.taper == 0.) {
        // One prism avoids an artificial seam at the start of a two-sided sheet.
        const auto base = end_wire(profile, normal, d2, second, 0.);
        return {sheet_side(base, normal, d1, first + second, 0.)};
    }
    return {sheet_side(profile, normal, d1, first, a.taper), sheet_side(profile, normal, d2, second, b.taper)};
}

extern "C" int pamat_axial_bounds(const PamatShape* body, size_t face_id, const double* origin,
                                  const double* direction, double* bounds, char* error, size_t error_size) {
    return checked([&] {
        const auto& shape = face_id == std::numeric_limits<size_t>::max() ? body->value
                                         : body->named_faces.at(face_id).FindKey(1);
        auto range = axial_bounds(shape, gp_Pnt(origin[0],origin[1],origin[2]),
                                  gp_Dir(direction[0],direction[1],direction[2]));
        bounds[0] = range.first; bounds[1] = range.second;
    }, error, error_size);
}

extern "C" int pamat_extrude_face(const PamatShape* body, size_t face_id, const PamatExtrusion* options,
                                  PamatShape** output, char* error, size_t error_size) {
    if (output) *output = nullptr;
    return checked([&] {
        if (!body || !options || !output) throw std::runtime_error("Invalid extrusion arguments");
        const auto& faces = body->named_faces.at(face_id);
        if (faces.Extent() != 1) throw std::runtime_error("Extrusion profile must resolve to one face");
        const auto& face = TopoDS::Face(faces.FindKey(1));
        TopTools_IndexedMapOfShape boundary;
        TopExp::MapShapes(face, TopAbs_EDGE, boundary);
        std::vector<TopoDS_Edge> edges;
        for (const auto& edge : boundary) edges.push_back(TopoDS::Edge(edge));
        extrude_face(face, edges, *options, output);
    }, error, error_size);
}

using ProfileSink = void (*)(void*, PamatShape*, const size_t*, const size_t*, size_t);

template<typename Build>
static void build_united_profiles(const PamatShape* const* profiles, size_t count,
                                  bool two_sides, bool shared_start, Build build, ProfileSink sink, void* context) {
    if (!profiles || !count || !sink) throw std::invalid_argument("Select at least one profile");
    std::vector<TopoDS_Face> inputs;
    std::vector<TopTools_IndexedMapOfShape> source_edges(count);
    for (size_t i = 0; i < count; ++i) {
        if (!profiles[i] || profiles[i]->value.ShapeType() != TopAbs_FACE)
            throw std::invalid_argument("Profile must be a planar region");
        inputs.push_back(TopoDS::Face(profiles[i]->value));
        TopExp::MapShapes(inputs.back(), TopAbs_EDGE, source_edges[i]);
    }
    if (count == 1) {
        std::vector<TopoDS_Edge> edges;
        for (const auto& edge : source_edges[0]) edges.push_back(TopoDS::Edge(edge));
        PamatShape* raw = build(inputs[0], edges);
        const size_t index = 0, slots = raw->named_faces.size();
        sink(context, raw, &index, &slots, 1);
        return;
    }
    NCollection_List<TopoDS_Shape> arguments, tools;
    arguments.Append(inputs[0]);
    for (size_t i = 1; i < count; ++i) tools.Append(inputs[i]);
    BRepAlgoAPI_Fuse fuse;
    fuse.SetArguments(arguments); fuse.SetTools(tools); fuse.SetNonDestructive(true); fuse.Build();
    if (!fuse.IsDone() || fuse.HasErrors()) throw std::invalid_argument("Could not unite profiles");
    // Remove shared region edges before building the solid. Merge exact collinear and
    // circular boundary fragments, retaining their original source history.
    ShapeUpgrade_UnifySameDomain unify(fuse.Shape(), true, true, false);
    unify.SetSafeInputMode(true); unify.AllowInternalEdges(false); unify.Build();
    TopTools_IndexedMapOfShape union_faces, union_edges;
    TopExp::MapShapes(unify.Shape(), TopAbs_FACE, union_faces);
    TopExp::MapShapes(unify.Shape(), TopAbs_EDGE, union_edges);
    auto descendants = [&](const TopoDS_Shape& source, const TopTools_IndexedMapOfShape& boundary) {
        TopTools_IndexedMapOfShape found;
        auto keep = [&](const TopoDS_Shape& candidate) {
            const int index = boundary.FindIndex(candidate);
            if (index) found.Add(boundary.FindKey(index));
        };
        auto follow = [&](const TopoDS_Shape& candidate) {
            keep(candidate);
            for (const auto& modified : unify.History()->Modified(candidate)) keep(modified);
        };
        follow(source);
        for (const auto& modified : fuse.Modified(source)) follow(modified);
        return found;
    };
    std::vector<std::vector<size_t>> members(union_faces.Extent());
    for (size_t i = 0; i < count; ++i) {
        const auto faces = descendants(inputs[i], union_faces);
        if (faces.IsEmpty()) throw std::invalid_argument("United profile lost a selected region");
        for (const auto& face : faces) members[union_faces.FindIndex(face) - 1].push_back(i);
    }
    // Preserve selection order for disconnected profiles; geometry order is
    // not an identity and is not used to assign their originating regions.
    std::vector<std::pair<size_t, size_t>> order;
    for (size_t i = 0; i < members.size(); ++i) {
        if (members[i].empty()) throw std::invalid_argument("United profile lost region history");
        order.emplace_back(members[i].front(), i);
    }
    std::sort(order.begin(), order.end());
    for (const auto& [first, index] : order) {
        const auto face = TopoDS::Face(union_faces.FindKey(index + 1));
        if (!BRepCheck_Analyzer(face).IsValid()) throw std::invalid_argument("United profile is invalid");
        TopTools_IndexedMapOfShape boundary;
        TopExp::MapShapes(face, TopAbs_EDGE, boundary);
        std::vector<TopoDS_Edge> edges;
        for (const auto& edge : boundary) edges.push_back(TopoDS::Edge(edge));
        std::unique_ptr<PamatShape> result(build(face, edges));
        std::vector<TopTools_IndexedMapOfShape> slots;
        std::vector<std::vector<size_t>> aliases(result->named_faces.size());
        std::vector<size_t> lengths;
        for (const size_t profile : members[index]) {
            const size_t start = slots.size();
            auto append = [&](size_t old) {
                aliases[old].push_back(slots.size());
                slots.push_back(result->named_faces[old]);
            };
            append(0); append(1);
            for (int side = 0; side < (two_sides ? 2 : 1); ++side) {
                for (const auto& source : source_edges[profile]) {
                    const size_t slot = slots.size();
                    slots.emplace_back();
                    for (const auto& edge : descendants(source, union_edges)) {
                        const int part = boundary.FindIndex(edge);
                        if (!part) continue;
                        const size_t old = 2 + side*edges.size() + part - 1;
                        aliases[old].push_back(slot);
                        for (const auto& f : result->named_faces[old]) slots.back().Add(f);
                    }
                }
            }
            if (shared_start) append(2 + 2*edges.size());
            lengths.push_back(slots.size() - start);
        }
        std::map<size_t, std::pair<size_t, std::string>> parts;
        for (const auto& [slot, origin] : result->generated_parts) {
            for (const size_t parent : aliases[origin.first]) {
                parts.emplace(slots.size(), std::make_pair(parent, origin.second));
                slots.push_back(result->named_faces[slot]);
            }
        }
        TopTools_IndexedMapOfShape named;
        for (const auto& slot : slots) for (const auto& f : slot) named.Add(f);
        if (named.Extent() != result->faces.Extent()) throw std::invalid_argument("United profiles lost source-face history");
        result->named_faces = std::move(slots);
        result->generated_parts = std::move(parts);
        result->faces.Clear(); result->selectable_slots.clear();
        result->index_faces();
        sink(context, result.release(), members[index].data(), lengths.data(), lengths.size());
    }
}

extern "C" int pamat_extrude_profiles(const PamatShape* const* profiles, size_t count, const PamatExtrusion* options,
                                      ProfileSink sink, void* context, char* error, size_t error_size) {
    return checked([&] {
        if (!options) throw std::invalid_argument("Extrusion needs extent options");
        build_united_profiles(profiles, count, options->two_sides, options->two_sides,
            [&](const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges) {
                PamatShape* result = nullptr;
                extrude_face(face, edges, *options, &result);
                return result;
            }, sink, context);
    }, error, error_size);
}

extern "C" int pamat_revolve(const PamatShape*, const double*, const double*, double, double, int, PamatShape**, char*, size_t);

extern "C" int pamat_revolve_profiles(const PamatShape* const* profiles, size_t count,
                                       const double* origin, const double* axis, double first, double second, int two_sides,
                                       ProfileSink sink, void* context, char* error, size_t error_size) {
    return checked([&] {
        build_united_profiles(profiles, count, two_sides, false,
            [&](const TopoDS_Face& face, const std::vector<TopoDS_Edge>&) {
                PamatShape profile;
                profile.value = face;
                PamatShape* result = nullptr;
                char detail[1024] = {};
                const int code = pamat_revolve(&profile, origin, axis, first, second, two_sides, &result, detail, sizeof(detail));
                if (code == 2) throw std::invalid_argument(detail);
                if (code || !result) throw std::runtime_error(detail[0] ? detail : "Revolve returned no solid");
                return result;
            }, sink, context);
    }, error, error_size);
}

extern "C" int pamat_extrude(const double* points, size_t count, const PamatExtrusion* options,
                             PamatShape** output, char* error, size_t error_size) {
    if (output) *output = nullptr;
    return checked([&] {
        if (!points || !options || !output || count < 3) {
            throw std::runtime_error("Invalid extrusion arguments");
        }
        BRepBuilderAPI_MakePolygon polygon;
        std::vector<TopoDS_Edge> edges;
        for (size_t i = 0; i < count; ++i) {
            polygon.Add(gp_Pnt(points[3 * i], points[3 * i + 1], points[3 * i + 2]));
            if (i > 0) edges.push_back(polygon.Edge());
        }
        polygon.Close();
        if (!polygon.IsDone()) throw std::runtime_error("Could not construct the profile wire");
        edges.push_back(polygon.Edge());
        BRepBuilderAPI_MakeFace face(polygon.Wire(), true);
        if (!face.IsDone()) throw std::runtime_error("Could not construct the profile face");
        extrude_face(face.Face(), edges, *options, output);
    }, error, error_size);
}

extern "C" int pamat_extrude_circle(const double* center, double radius, const PamatExtrusion* options, PamatShape** output, char* error, size_t error_size) {
    if (output) *output = nullptr;
    return checked([&] {
        if (!center || !options || !output) throw std::runtime_error("Invalid circle arguments");
        const gp_Ax2 axes(gp_Pnt(center[0], center[1], center[2]), gp_Dir(options->normal[0], options->normal[1], options->normal[2]));
        BRepBuilderAPI_MakeEdge edge(gp_Circ(axes, radius));
        BRepBuilderAPI_MakeWire wire(edge.Edge());
        BRepBuilderAPI_MakeFace face(wire.Wire(), true);
        if (!face.IsDone()) throw std::runtime_error("Could not construct the circular profile");
        extrude_face(face.Face(), {edge.Edge()}, *options, output);
    }, error, error_size);
}

