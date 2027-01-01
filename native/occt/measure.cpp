#include "bridge_internal.hxx"
#include "parallel.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <Bnd_Box.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepExtrema_ExtPC.hxx>
#include <BRepExtrema_ExtPF.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRep_Tool.hxx>
#include <ElCLib.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <Precision.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>
#include <gp_Sphere.hxx>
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
    const double* point, PamatShape** output, double* edge_length, double* radius,
    char* error, size_t error_size) {
    return checked([&] {
        auto result = std::make_unique<PamatShape>();
        *edge_length = 0.;
        *radius = 0.;
        if (kind == 0) {
            result->value = BRepBuilderAPI_MakeVertex(gp_Pnt(point[0], point[1], point[2])).Vertex();
        } else if (kind == 3) {
            const auto& faces = body->named_faces.at(index);
            if (faces.Extent() != 1) throw std::invalid_argument("Select one face to measure");
            result->value = faces.FindKey(1);
            const BRepAdaptor_Surface surface(TopoDS::Face(result->value));
            if (surface.GetType() == GeomAbs_Cylinder) *radius = surface.Cylinder().Radius();
        } else {
            result->value = construction_subshape(body, kind == 1, index, nullptr, 0);
            if (kind == 2) {
                const BRepAdaptor_Curve curve(TopoDS::Edge(result->value));
                *edge_length = GCPnts_AbscissaPoint::Length(curve, curve.FirstParameter(), curve.LastParameter(), 1e-8);
                if (curve.GetType() == GeomAbs_Circle) *radius = curve.Circle().Radius();
            }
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

static double common_volume(const TopoDS_Shape& first, const TopoDS_Shape& second, bool complex,
                            bool require_clean = false) {
    BRepAlgoAPI_Common common;
    common.SetNonDestructive(true);
    common.SetRunParallel(complex && pamat::parallel_enabled());
    NCollection_List<TopoDS_Shape> arguments, tools;
    arguments.Append(first);
    tools.Append(second);
    common.SetArguments(arguments);
    common.SetTools(tools);
    common.Build();
    if (!common.IsDone() || common.HasErrors() || (require_clean && common.HasWarnings()))
        throw std::runtime_error("Could not establish the common solid volume");
    double volume = 0.0;
    for (TopExp_Explorer it(common.Shape(), TopAbs_SOLID); it.More(); it.Next())
        volume += validated_volume(it.Current());
    return volume;
}

struct PamatSolidPair {
    const PamatShape* shapes[2];
    const double* frames[2];
    double points[6], gap, volume;
    bool refine, done;
};

// A query needs the placed geometry only. Don't rebuild selectable face maps
// or modify any of the shared definitions while measuring occurrences.
static TopoDS_Shape placed_solid(const PamatShape& source, const double* m) {
    if (!m) return source.value;
    gp_Trsf transform;
    transform.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);
    BRepBuilderAPI_Transform builder(source.value, transform, false);
    if (!builder.IsDone()) throw std::runtime_error("Solid transformation failed");
    return builder.Shape();
}

// Neither a zero distance nor an intersection of the boundary faces alone
// distinguishes touching, containment and positive material interference.
static void measure_solid_pair(PamatSolidPair& pair, bool allow_inner_parallel) {
    const auto first = placed_solid(*pair.shapes[0], pair.frames[0]);
    const auto second = placed_solid(*pair.shapes[1], pair.frames[1]);
    const auto distance = closest(first, second);
    write_point(distance.PointOnShape1(1), pair.points);
    write_point(distance.PointOnShape2(1), pair.points + 3);
    pair.gap = distance.InnerSolution() ? 0.0 : distance.Value();
    if (!std::isfinite(pair.gap)) throw std::runtime_error("Indeterminate solid distance");
    // A broad interval only needs a lower bound. Build the exact common
    // solid at the refined contact bracket or for static inspection.
    if (!pair.refine || pair.gap > Precision::Confusion()) return;
    if (first.IsSame(second)) {
        pair.volume = positive_volume(first);
        return;
    }
    pair.volume = common_volume(first, second, allow_inner_parallel &&
        pair.shapes[0]->faces.Extent() + pair.shapes[1]->faces.Extent() >= 32);
    if (distance.InnerSolution() && pair.volume == 0.0)
        throw std::runtime_error("Indeterminate solid containment");
    if (pair.volume > 0.0) pair.gap = 0.0;
}

extern "C" int pamat_solid_pairs(PamatSolidPair* pairs, size_t count, char* error, size_t error_size) {
    return checked([&] {
        // Keep a single expensive Boolean eligible for parallel execution, but
        // never launch an inner pool when the outer ranges have been split.
        constexpr size_t grain = 2;
        pamat::parallel_ranges(count, grain, [&](size_t begin, size_t end) {
            for (size_t i = begin; i < end; ++i) {
                measure_solid_pair(pairs[i], count < 2 * grain);
                pairs[i].done = true;
            }
        });
    }, error, error_size);
}

// Match the optional joint envelope in Shape::sweep_clear. Ordinary contact
// checks have no joint and supply three actual relative poses.
enum class Envelope : int { Axial, Ball, Slider, Slot };
extern "C" int pamat_sweep_clear(const PamatShape* shaft, const PamatShape* obstacle,
    const double* frames, const double* joint, Envelope envelope, double clearance,
    bool* clear, char* error, size_t error_size) {
    return checked([&] {
        *clear = false;
        const auto empty = [&](const TopoDS_Shape& volume) {
            return common_volume(volume, obstacle->value, obstacle->faces.Extent() >= 32, joint != nullptr) == 0.;
        };
        if (envelope == Envelope::Ball) {
            // All rotations preserve a ball about the actual pivot. Include
            // any center offset in the enclosing radius.
            const gp_Pnt pivot(joint[3], joint[7], joint[11]);
            double radius = 0.;
            for (const auto& face : shaft->faces) {
                const BRepAdaptor_Surface surface(TopoDS::Face(face));
                if (surface.GetType() != GeomAbs_Sphere) return;
                const auto ball = surface.Sphere();
                radius = std::max(radius, ball.Radius() + pivot.Distance(ball.Location()));
            }
            const double* m = frames;
            gp_Trsf pose;
            pose.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);
            const auto center = BRepBuilderAPI_MakeVertex(pivot.Transformed(pose)).Vertex();
            const auto gap = closest(center, obstacle->value);
            *clear = radius > 0. && !gap.InnerSolution() &&
                     gap.Value() > radius + clearance + Precision::Confusion();
            return;
        }
        if (envelope == Envelope::Slider && shaft->faces.Extent() == 6) {
            // Pure translation stays inside the box of both endpoints.
            Bnd_Box box;
            for (int i : {0, 2})
                BRepBndLib::AddOptimal(placed_solid(*shaft, frames + 12*i), box, false, false);
            box.Enlarge(clearance);
            *clear = empty(BRepPrimAPI_MakeBox(box.CornerMin(), box.CornerMax()).Shape());
            return;
        }
        if (shaft->faces.Extent() != 3) {
            // The joint proof omits spin from the frames. A compound crank
            // needs the actual poses from the general contact check below.
            if (joint) return;
            // A crank can rest flush on the housing while its journal passes
            // through a bore. Split off a cylinder enclosing the journal. In
            // a pure spin, both its swept volume and every axial station of
            // the remaining material are invariant.
            if (clearance != 0.) return;
            gp_Trsf poses[3];
            for (int i = 0; i < 3; ++i) {
                const double* m = frames + 12 * i;
                poses[i].SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);
            }
            for (const auto& face : shaft->faces) {
                const BRepAdaptor_Surface surface(TopoDS::Face(face));
                if (surface.GetType() != GeomAbs_Cylinder) continue;
                const auto journal = surface.Cylinder();
                const auto axis = journal.Axis();
                const auto fixed = axis.Transformed(poses[0]);
                bool coaxial = true;
                for (int i = 1; i < 3; ++i) {
                    const auto current = axis.Transformed(poses[i]);
                    if (fixed.Location().Distance(current.Location()) > Precision::Confusion() * 0.1 ||
                        !fixed.Direction().IsEqual(current.Direction(), Precision::Angular()))
                        coaxial = false;
                }
                if (!coaxial) continue;
                gp_Trsf local;
                local.SetTransformation(gp_Ax3(fixed.Location(), fixed.Direction()));
                const auto housing = BRepBuilderAPI_Transform(obstacle->value, local, true).Shape();
                const auto rotor = BRepBuilderAPI_Transform(shaft->value, local * poses[0], true).Shape();
                Bnd_Box plate, bounds;
                BRepBndLib::AddOptimal(housing, plate, false, false);
                BRepBndLib::AddOptimal(rotor, bounds, false, false);
                const double z = bounds.CornerMin().Z();
                const auto tube = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0,0,z), gp_Dir(0,0,1)),
                    journal.Radius(), bounds.CornerMax().Z() - z).Shape();
                if (common_volume(tube, housing, obstacle->faces.Extent() >= 32) != 0.) continue;
                BRepAlgoAPI_Cut cut;
                cut.SetNonDestructive(true);
                cut.SetRunParallel(shaft->faces.Extent() >= 32 && pamat::parallel_enabled());
                NCollection_List<TopoDS_Shape> objects, tools;
                objects.Append(rotor);
                tools.Append(tube);
                cut.SetArguments(objects);
                cut.SetTools(tools);
                cut.Build();
                if (!cut.IsDone() || cut.HasErrors() || cut.HasWarnings()) continue;
                bool separated = true;
                for (TopExp_Explorer it(cut.Shape(), TopAbs_SOLID); it.More(); it.Next()) {
                    Bnd_Box rest;
                    BRepBndLib::AddOptimal(it.Current(), rest, false, false);
                    if (rest.CornerMin().Z() < plate.CornerMax().Z() - Precision::Confusion() &&
                        rest.CornerMax().Z() > plate.CornerMin().Z() + Precision::Confusion()) {
                        separated = false;
                        break;
                    }
                }
                if (separated) {
                    *clear = true;
                    return;
                }
            }
            return;
        }
        std::optional<gp_Cylinder> cylinder;
        std::vector<gp_Pln> caps;
        for (const auto& face : shaft->faces) {
            const BRepAdaptor_Surface surface(TopoDS::Face(face));
            if (surface.GetType() == GeomAbs_Cylinder) cylinder = surface.Cylinder();
            else if (surface.GetType() == GeomAbs_Plane) caps.push_back(surface.Plane());
        }
        if (!cylinder || caps.size() != 2) return;
        const gp_Ax1 axis = cylinder->Axis();
        if (joint) {
            const gp_Lin guide(gp_Pnt(joint[3], joint[7], joint[11]),
                               gp_Dir(joint[2], joint[6], joint[10]));
            if (!axis.Direction().IsParallel(guide.Direction(), Precision::Angular())) return;
            for (const auto& cap : caps) {
                const double station = gp_Vec(axis.Location(), cap.Location()).Dot(axis.Direction());
                const auto center = axis.Location().Translated(gp_Vec(axis.Direction()) * station);
                if (guide.Distance(center) > Precision::Confusion() * 0.1) return;
            }
        }
        gp_Lin line;
        double low = INFINITY, high = -INFINITY;
        const int poses = envelope == Envelope::Slot ? 1 : 3;
        for (int i = 0; i < poses; ++i) {
            const double* m = frames + 12 * i;
            gp_Trsf transform;
            transform.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);
            if (!i) line = gp_Lin(axis.Transformed(transform));
            for (const auto& cap : caps) {
                if (!cap.Axis().Direction().IsParallel(axis.Direction(), Precision::Angular())) return;
                const double station = gp_Vec(axis.Location(), cap.Location()).Dot(axis.Direction());
                const auto center = axis.Location().Translated(gp_Vec(axis.Direction()) * station)
                                          .Transformed(transform);
                if (line.Distance(center) > Precision::Confusion() * 0.1) return;
                const double z = gp_Vec(line.Location(), center).Dot(line.Direction());
                low = std::min(low, z);
                high = std::max(high, z);
            }
        }
        const auto start = line.Location().Translated(gp_Vec(line.Direction()) * (low - clearance));
        const double radius = cylinder->Radius() + clearance, height = high - low + 2. * clearance;
        const auto tube = [&](const gp_Pnt& p) {
            return BRepPrimAPI_MakeCylinder(gp_Ax2(p, line.Direction()), radius, height).Shape();
        };
        if (!empty(tube(start))) return;
        if (envelope == Envelope::Slot) {
            // The pin sweeps two round ends and the prism between them.
            const double* end = frames + 2 * 12;
            const gp_Vec shift(end[3]-frames[3], end[7]-frames[7], end[11]-frames[11]);
            if (shift.SquareMagnitude() == 0.) {
                *clear = true;
                return;
            }
            if (shift.Magnitude() <= Precision::Confusion()) return;
            gp_Ax2 axes(start, line.Direction(), gp_Dir(shift));
            axes.SetLocation(start.Translated(gp_Vec(axes.YDirection()) * -radius));
            if (!empty(tube(start.Translated(shift))) ||
                !empty(BRepPrimAPI_MakeBox(axes, shift.Magnitude(), 2.*radius, height).Shape())) return;
        }
        *clear = true;
    }, error, error_size);
}
