#include "bridge_internal.hxx"
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepBndLib.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffsetAPI_MakeDraft.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <Bnd_Box2d.hxx>
#include <BndLib_Add2dCurve.hxx>
#include <IntTools_FaceFace.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomLProp_CurAndInf2d.hxx>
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

PamatShape tapered_profile(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                          const gp_Dir& direction, double length, double taper, const gp_Pnt& start) {
    const double tolerance = 10 * Precision::Confusion();
    const gp_Pln base_plane(start, direction), end_plane(start.Translated(gp_Vec(direction) * length), direction);
    PamatShape result;
    result.named_faces.resize(edges.size() + 2);
    result.named_faces[1].Add(face);
    BRepBuilderAPI_Sewing sewing(tolerance);
    sewing.Add(face);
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
        BRepOffsetAPI_MakeDraft draft(wire, direction, std::abs(taper));
        draft.SetDraft(offset < 0);
        draft.SetOptions(BRepBuilderAPI_RightCorner);
        // Perform takes slant length; the API length is measured along the axis.
        draft.Perform(length / std::cos(taper));
        if (!draft.IsDone()) throw std::invalid_argument("Could not construct tapered profile surfaces");
        const auto shell = draft.Shell();
        sewing.Add(shell);
        for (size_t i = 0; i < edges.size(); ++i)
            for (const auto& generated : draft.Generated(edges[i]))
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
        if (!end_wire.IsDone() || !end_wire.Wire().Closed())
            throw std::invalid_argument("Taper did not produce a closed end boundary");
        const auto loop_cap = BRepBuilderAPI_MakeFace(end_plane, end_wire.Wire(), true).Face();
        if (w == 0) end_cap = loop_cap;
        else end_cap = BRepBuilderAPI_MakeFace(end_cap, TopoDS::Wire(BRepTools::OuterWire(loop_cap).Reversed())).Face();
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
                      const gp_Dir& direction, double length, double taper, const gp_Pnt& start) {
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
    return result;
}

template<class Operation>
TopoDS_Shape boolean_result(Operation& operation) {
    operation.SetNonDestructive(true);
    operation.Build();
    if (!operation.IsDone() || operation.HasErrors()) throw std::runtime_error("Extrusion intersection failed");
    return operation.Shape();
}

double object_length(const TopoDS_Face& face, const std::vector<TopoDS_Edge>& edges,
                     const gp_Pnt& start, const gp_Dir& dir, const PamatExtrudeSide& side) {
    if (!side.target) return std::abs(side.length);
    const auto& body = side.target->value;
    auto [lo, hi] = axial_bounds(body, start, dir);
    const double tol = Precision::Confusion();
    if (hi <= tol) throw std::invalid_argument("Limiting body is behind the extrusion");
    if (side.extent == 1) return std::max(0., lo);
    if (side.extent == 4) return hi;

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
        TopoDS_Shape cap = face;
        if (height > tol) {
            auto probe = side_prism(face, edges, dir, height, side.taper, start);
            cap = probe.named_faces.front().FindKey(1);
        }
        NCollection_List<TopoDS_Shape> caps;
        caps.Append(cap);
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
    auto make = [&](const PamatExtrudeSide& side) {
        const auto dir = side.length < 0 ? normal.Reversed() : normal;
        double length = object_length(face, edges, start, dir, side);
        if (!std::isfinite(length) || length <= Precision::Confusion())
            throw std::invalid_argument("Extrusion has no forward length");
        return side_prism(face, edges, dir, length, side.taper, start);
    };
    auto result = std::make_unique<PamatShape>(make(options.sides[0]));
    if (options.two_sides) {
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
        for (size_t i=2; i<result->named_faces.size(); ++i) append(result->named_faces[i]);
        for (size_t i=2; i<other.named_faces.size(); ++i) append(other.named_faces[i]);
        // Same-direction sides can retain their common starting boundary.
        // It is distinct from the user-visible start cap of a one-sided feature.
        TopTools_IndexedMapOfShape starts = result->named_faces[1];
        for(const auto& face:other.named_faces[1]) starts.Add(face);
        append(starts);
        result->named_faces = std::move(slots);
    }
    validated_volume(result->value);
    result->index_faces();
    *output = result.release();
}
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

