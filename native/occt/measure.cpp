#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepExtrema_ExtPC.hxx>
#include <BRepExtrema_ExtPF.hxx>
#include <BRep_Tool.hxx>
#include <ElCLib.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <cmath>
#include <memory>
#include <optional>

namespace {
void write_point(const gp_Pnt& point, double* output) {
    for (int axis = 0; axis < 3; ++axis) output[axis] = point.Coord(axis + 1);
}

BRepExtrema_DistShapeShape closest(const TopoDS_Shape& first, const TopoDS_Shape& second) {
    BRepExtrema_DistShapeShape distance(first, second);
    if (!distance.IsDone() || distance.NbSolution() == 0)
        throw std::runtime_error("Could not measure the shortest distance");
    return distance;
}

// The maximum between polygonal shapes is attained at a pair of vertices.
TopTools_IndexedMapOfShape polygon_vertices(const TopoDS_Shape& shape) {
    if (shape.ShapeType() == TopAbs_FACE &&
        BRepAdaptor_Surface(TopoDS::Face(shape)).GetType() != GeomAbs_Plane) return {};
    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(shape, TopAbs_EDGE, edges);
    for (const auto& edge : edges) {
        if (BRepAdaptor_Curve(TopoDS::Edge(edge)).GetType() != GeomAbs_Line) return {};
    }
    TopTools_IndexedMapOfShape vertices;
    TopExp::MapShapes(shape, TopAbs_VERTEX, vertices);
    return vertices;
}

gp_Pnt farthest_on_circular_edge(const gp_Pnt& point, const BRepAdaptor_Curve& curve) {
    const double first = curve.FirstParameter(), last = curve.LastParameter();
    gp_Pnt farthest = curve.Value(first);
    const auto consider = [&](const gp_Pnt& candidate) {
        if (point.SquareDistance(candidate) > point.SquareDistance(farthest)) farthest = candidate;
    };
    consider(curve.Value(last));

    // A coaxial point is equidistant from the entire arc. Otherwise,
    // the antipode of its planar projection is the only interior maximum.
    const gp_Circ circle = curve.Circle();
    const gp_Vec offset(circle.Location(), point);
    const double x = offset.Dot(gp_Vec(circle.XAxis().Direction()));
    const double y = offset.Dot(gp_Vec(circle.YAxis().Direction()));
    if (x != 0. || y != 0.) {
        const double u = ElCLib::InPeriod(std::atan2(-y, -x), first, first + curve.Period());
        if (u <= last) consider(curve.Value(u));
    }
    return farthest;
}

std::optional<gp_Pnt> farthest_on_face(const TopoDS_Vertex& vertex, const TopoDS_Face& face) {
    const gp_Pnt point = BRep_Tool::Pnt(vertex);
    std::optional<gp_Pnt> farthest;
    double square = -1.;
    const auto consider = [&](const gp_Pnt& candidate) {
        const double distance = point.SquareDistance(candidate);
        if (distance > square) {
            square = distance;
            farthest = candidate;
        }
    };

    TopTools_IndexedMapOfShape vertices;
    TopExp::MapShapes(face, TopAbs_VERTEX, vertices);
    for (const auto& boundary_vertex : vertices) {
        consider(BRep_Tool::Pnt(TopoDS::Vertex(boundary_vertex)));
    }

    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(face, TopAbs_EDGE, edges);
    for (const auto& boundary_edge : edges) {
        const auto& edge = TopoDS::Edge(boundary_edge);
        if (BRep_Tool::Degenerated(edge)) continue;
        if (!BRep_Tool::IsGeometric(edge)) return std::nullopt;
        const BRepAdaptor_Curve curve(edge);
        if (curve.GetType() == GeomAbs_Line) continue;

        if (curve.GetType() == GeomAbs_Circle) {
            consider(farthest_on_circular_edge(point, curve));
            continue;
        }
        consider(curve.Value(curve.FirstParameter()));
        consider(curve.Value(curve.LastParameter()));
        const BRepExtrema_ExtPC boundary(vertex, edge);
        if (!boundary.IsDone()) return std::nullopt;
        for (int i = 1; i <= boundary.NbExt(); ++i) consider(boundary.Point(i));
    }

    const BRepAdaptor_Surface surface(face);
    // The squared distance along a straight generator is convex.
    if (surface.GetType() == GeomAbs_Plane || surface.GetType() == GeomAbs_Cylinder ||
        surface.GetType() == GeomAbs_Cone || surface.GetType() == GeomAbs_SurfaceOfExtrusion) return farthest;
    if (surface.GetType() == GeomAbs_Sphere &&
        surface.Sphere().Location().SquareDistance(point) <= Precision::SquareConfusion()) return farthest;

    // OCCT filters stationary points against the actual face wires, including holes.
    const BRepExtrema_ExtPF interior(vertex, face, Extrema_ExtFlag_MAX);
    if (!interior.IsDone()) return std::nullopt;
    for (int i = 1; i <= interior.NbExt(); ++i) consider(interior.Point(i));
    return farthest;
}
}

extern "C" int pamat_measure_shape(const PamatShape* body, int kind, size_t index,
    const double* point, PamatShape** output, char* error, size_t error_size) {
    return checked([&] {
        auto result = std::make_unique<PamatShape>();
        if (kind == 0) {
            result->value = BRepBuilderAPI_MakeVertex(gp_Pnt(point[0], point[1], point[2])).Vertex();
        } else if (kind == 3) {
            const auto& faces = body->named_faces.at(index);
            if (faces.Extent() != 1) throw std::invalid_argument("Select one face to measure");
            result->value = faces.FindKey(1);
        } else {
            result->value = construction_subshape(body, kind == 1, index, nullptr, 0);
        }
        *output = result.release();
    }, error, error_size);
}

extern "C" int pamat_measure_sample(const PamatShape* shape, const double* hit,
    double* output, char* error, size_t error_size) {
    return checked([&] {
        if (shape->value.ShapeType() == TopAbs_VERTEX) {
            write_point(BRep_Tool::Pnt(TopoDS::Vertex(shape->value)), output);
        } else {
            const auto point = BRepBuilderAPI_MakeVertex(gp_Pnt(hit[0], hit[1], hit[2])).Vertex();
            write_point(closest(point, shape->value).PointOnShape2(1), output);
        }
    }, error, error_size);
}

extern "C" int pamat_measure_edge_length(const PamatShape* shape, double* output,
    char* error, size_t error_size) {
    return checked([&] {
        const BRepAdaptor_Curve curve(TopoDS::Edge(shape->value));
        *output = GCPnts_AbscissaPoint::Length(curve, curve.FirstParameter(), curve.LastParameter(), 1e-8);
    }, error, error_size);
}

extern "C" int pamat_measure_pair(const PamatShape* first, const PamatShape* second,
    double* shortest, double* longest, bool* has_longest, char* error, size_t error_size) {
    return checked([&] {
        const auto distance = closest(first->value, second->value);
        write_point(distance.PointOnShape1(1), shortest);
        write_point(distance.PointOnShape2(1), shortest + 3);
        const auto a = polygon_vertices(first->value);
        const auto b = polygon_vertices(second->value);
        *has_longest = false;
        if (a.IsEmpty() || b.IsEmpty()) {
            const bool point_first = first->value.ShapeType() == TopAbs_VERTEX;
            const auto& point = point_first ? first->value : second->value;
            const auto& other = point_first ? second->value : first->value;
            if (point.ShapeType() != TopAbs_VERTEX) return;
            const auto& vertex = TopoDS::Vertex(point);
            const gp_Pnt position = BRep_Tool::Pnt(vertex);
            std::optional<gp_Pnt> farthest;
            try {
                if (other.ShapeType() == TopAbs_FACE) {
                    farthest = farthest_on_face(vertex, TopoDS::Face(other));
                } else if (other.ShapeType() == TopAbs_EDGE) {
                    const BRepAdaptor_Curve curve(TopoDS::Edge(other));
                    if (curve.GetType() == GeomAbs_Circle) {
                        farthest = farthest_on_circular_edge(position, curve);
                    }
                }
            } catch (const Standard_Failure&) {
                // Longest is optional. Preserve the shortest result if OCCT
                // cannot evaluate the extrema.
                return;
            }
            if (!farthest) return;
            write_point(position, longest + (point_first ? 0 : 3));
            write_point(*farthest, longest + (point_first ? 3 : 0));
            *has_longest = true;
            return;
        }
        double square = -1.;
        for (const auto& left : a) {
            const gp_Pnt from = BRep_Tool::Pnt(TopoDS::Vertex(left));
            for (const auto& right : b) {
                const gp_Pnt to = BRep_Tool::Pnt(TopoDS::Vertex(right));
                const double candidate = from.SquareDistance(to);
                if (candidate <= square) continue;
                square = candidate;
                write_point(from, longest);
                write_point(to, longest + 3);
            }
        }
        *has_longest = square >= 0.;
    }, error, error_size);
}
