#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <gp_Pln.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <Standard_Failure.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>
#include <cmath>
#include <cstdio>
#include <exception>
#include <limits>
#include <memory>
#include <stdexcept>
#include <vector>
#include <Precision.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#ifndef __EMSCRIPTEN__
#include <OSD_ThreadPool.hxx>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <thread>

#include <charconv>
#include <cstring>

namespace {
struct ThreadPolicy {
    const unsigned logical = std::max(1u, std::thread::hardware_concurrency());
    unsigned ceiling = logical;
    bool enabled = true;
    unsigned spare = 2;

    ThreadPolicy() {
        const char* setting = std::getenv("PAMATCAD_THREADS");
        if (setting && *setting) {
            unsigned cap = 0;
            const auto parsed = std::from_chars(setting, setting + std::strlen(setting), cap);
            if (parsed.ec == std::errc{} && !*parsed.ptr && cap > 0)
                ceiling = std::min(cap, logical);
        }
        const auto& pool = OSD_ThreadPool::DefaultPool(limit());
        if (pool->NbThreads() != limit()) pool->Init(limit());
        pool->SetNbDefaultThreadsToLaunch(limit());
#ifdef PAMATCAD_SWEEP_BENCHMARK
        if (std::getenv("PAMATCAD_SWEEP_PROFILE"))
            std::fprintf(stderr, "PAMATCAD_SWEEP_POOL %d\n", pool->NbThreads());
#endif
    }

    int limit() const {
        return enabled && logical > spare ? static_cast<int>(std::min(logical - spare, ceiling)) : 1;
    }
};

ThreadPolicy& thread_policy() {
    static ThreadPolicy policy;
    return policy;
}
}

bool pamat::parallel_enabled() {
    return thread_policy().limit() > 1;
}
#endif

extern "C" int pamat_performance(bool update, bool enabled, unsigned spare, unsigned* info,
                                  char* error, size_t size) {
    return checked([&] {
#ifdef __EMSCRIPTEN__
        info[0] = info[1] = info[2] = 1;
        info[3] = 0;
        info[4] = 2;
#else
        auto& policy = thread_policy();
        const auto& pool = OSD_ThreadPool::DefaultPool();
        if (update) {
            auto next = policy;
            next.enabled = enabled;
            next.spare = spare;
            const int count = next.limit();
            if (pool->NbThreads() != count) {
                pool->Init(count);
                pool->SetNbDefaultThreadsToLaunch(count);
            }
            policy.enabled = enabled;
            policy.spare = spare;
        }
        info[0] = policy.logical;
        info[1] = policy.ceiling;
        info[2] = pool->NbThreads();
        info[3] = policy.enabled;
        info[4] = policy.spare;
#endif
    }, error, size);
}

// Transient addresses only: Rust replaces adjacent face slots with semantic
// origins before canonicalizing a boundary. No geometric measurements name faces.
extern "C" int pamat_face_boundary(const PamatShape* shape, size_t slot, int profile_order,
    void (*sink)(void*, size_t, size_t, const size_t*, size_t), void* context,
    char* error, size_t error_size) {
    return checked([&] {
        const auto& matches = shape->named_faces.at(slot);
        if(matches.Extent()!=1) throw std::invalid_argument("Face boundary needs one face");
        const auto face = TopoDS::Face(matches(1));
        if (shape->edge_faces.IsEmpty()) {
            decltype(shape->edge_faces) indexed;
            for (int f = 1; f <= shape->faces.Extent(); ++f) {
                TopTools_IndexedMapOfShape edges;
                TopExp::MapShapes(shape->faces(f), TopAbs_EDGE, edges);
                for (const auto& edge : edges) {
                    const int index = indexed.Add(edge, std::vector<int>{});
                    indexed.ChangeFromIndex(index).push_back(f);
                }
            }
            shape->edge_faces.Exchange(indexed);
        }
        const int face_index = shape->faces.FindIndex(face);
        const auto outer = BRepTools::OuterWire(face);
        std::vector<TopoDS_Wire> wires{outer};
        for(TopExp_Explorer it(face, TopAbs_WIRE);it.More();it.Next())
            if(!it.Current().IsSame(outer)) wires.push_back(TopoDS::Wire(it.Current()));
        std::vector<std::vector<TopoDS_Edge>> loops;
        if(profile_order) {
            loops.emplace_back(); TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(face,TopAbs_EDGE,edges);
            for(const auto& edge:edges) loops.back().push_back(TopoDS::Edge(edge));
        } else for(const auto& wire:wires) {
            loops.emplace_back();
            for(BRepTools_WireExplorer it(wire,face);it.More();it.Next()) loops.back().push_back(it.Current());
        }
        for(size_t w=0;w<loops.size();++w) {
            size_t e=0;
            for(const auto& edge:loops[w]) {
                std::vector<size_t> neighbors;
                if (const auto* owners = shape->edge_faces.Seek(edge)) {
                    for (int f : *owners) {
                        if (f != face_index) neighbors.push_back(shape->selectable_slots[f]);
                    }
                }
                sink(context,w,e++,neighbors.data(),neighbors.size());
            }
        }
    },error,error_size);
}

double positive_volume(const TopoDS_Shape& shape) {
    GProp_GProps properties;
    BRepGProp::VolumeProperties(shape, properties, true, false, false);
    const double value = properties.Mass();
    if (!std::isfinite(value) || value <= 0) {
        throw std::runtime_error("Solid has no positive finite volume");
    }
    return value;
}

TopoDS_Shape single_solid(const TopoDS_Shape& shape, const char* operation) {
    TopTools_IndexedMapOfShape solids, all_faces, solid_faces;
    TopExp::MapShapes(shape, TopAbs_SOLID, solids);
    if (solids.Extent() != 1)
        throw std::invalid_argument(std::string(operation) + " did not produce one valid solid");
    TopExp::MapShapes(shape, TopAbs_FACE, all_faces);
    TopExp::MapShapes(solids(1), TopAbs_FACE, solid_faces);
    if (all_faces.Extent() != solid_faces.Extent())
        throw std::invalid_argument(std::string(operation) + " left disconnected faces");
    return solids(1);
}

double validated_volume(const TopoDS_Shape& solid) {
    if (solid.IsNull() || solid.ShapeType() != TopAbs_SOLID ||
        !BRepCheck_Analyzer(solid, true).IsValid()) {
        throw std::runtime_error("Operation did not produce a valid solid");
    }
    return positive_volume(solid);
}

static gp_Dir outward_normal(const TopoDS_Face& face, const gp_Pln& plane) {
    gp_Dir normal = plane.Axis().Direction();
    if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
    return normal;
}

// A joined periodic Sweep wall has internal knots where derivative changes
// used to coincide with face boundaries. Integrate across those spans.
static bool needs_span_integration(const BRepAdaptor_Surface& surface) {
    return surface.GetType() == GeomAbs_BSplineSurface && surface.IsVPeriodic() &&
           surface.UContinuity() == GeomAbs_C0;
}

extern "C" int pamat_face_properties(const PamatShape* body, size_t face_id, double* properties,
                                      int* surface_type, char* error, size_t error_size) {
    return checked([&] {
        const auto& face = TopoDS::Face(body->named_faces.at(face_id).FindKey(1));
        GProp_GProps props;
        const BRepAdaptor_Surface surface(face);
        if (needs_span_integration(surface)) BRepGProp::SurfaceProperties(face, props, 1e-9);
        else BRepGProp::SurfaceProperties(face, props);
        properties[0] = props.Mass();
        const gp_Pnt center = props.CentreOfMass();
        for (int i = 1; i <= 3; ++i) properties[i] = center.Coord(i);
        switch (surface.GetType()) {
            case GeomAbs_Plane: *surface_type = 1; break;
            case GeomAbs_Cylinder: *surface_type = 2; break;
            case GeomAbs_Cone: *surface_type = 3; break;
            default: *surface_type = 0;
        }
    }, error, error_size);
}

extern "C" size_t pamat_face_count(const PamatShape* shape, size_t face_id) {
    return face_id < shape->named_faces.size() ? shape->named_faces[face_id].Extent() : 0;
}

extern "C" size_t pamat_face_slots(const PamatShape* shape) {
    return shape->named_faces.size();
}

extern "C" void pamat_face_parts(const PamatShape* shape,
                                 void (*sink)(void*, size_t, size_t, const char*), void* context) {
    for (const auto& [slot, origin] : shape->generated_parts)
        sink(context, slot, origin.first, origin.second.c_str());
}

// Assign selectable descendants before publishing the shape, so rendering or picking cannot
// change the slot layout inherited by the next modeling command.
void PamatShape::index_faces() {
    edge_faces.Clear();
    TopExp::MapShapes(value, TopAbs_FACE, faces);
    const size_t unassigned = named_faces.size();
    selectable_slots.assign(faces.Extent() + 1, unassigned);
    for (size_t id = 0; id < unassigned; ++id) {
        const auto& descendants = named_faces[id];
        if (descendants.Extent() == 1 && !historical_slots.count(id)) {
            const int index = faces.FindIndex(descendants.FindKey(1));
            if (index && selectable_slots[index] == unassigned) selectable_slots[index] = id;
        }
    }
    for (int index = 1; index <= faces.Extent(); ++index) {
        if (selectable_slots[index] == unassigned) {
            selectable_slots[index] = named_faces.size();
            named_faces.emplace_back().Add(faces.FindKey(index));
        }
    }
}

extern "C" int pamat_face_ids(const PamatShape* shape, size_t first, size_t count,
                              void (*sink)(void*, size_t), void* context,
                              char* error, size_t error_size) {
    return checked([&] {
        if (count == std::numeric_limits<size_t>::max()) {
            for (int i = 1; i <= shape->faces.Extent(); ++i) sink(context, shape->selectable_slots[i]);
            return;
        }
        const size_t size = shape->named_faces.size();
        if (first > size || count > size - first) throw std::runtime_error("Invalid face slot range");
        TopTools_IndexedMapOfShape descendants;
        for (size_t i = first; i < first + count; ++i) {
            for (const auto& face : shape->named_faces[i]) descendants.Add(face);
        }
        for (const auto& face : descendants) sink(context, shape->selectable_slots.at(shape->faces.FindIndex(face)));
    }, error, error_size);
}

extern "C" int pamat_face_by_normal(const PamatShape* shape, const double* direction, size_t* count,
                                    size_t* face_id, char* error, size_t error_size) {
    return checked([&] {
        const gp_Dir wanted(direction[0], direction[1], direction[2]);
        *count = 0;
        TopoDS_Face match;
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(shape->value, TopAbs_FACE, faces);
        for (int i = 1; i <= faces.Extent(); ++i) {
            const auto& face = TopoDS::Face(faces.FindKey(i));
            BRepAdaptor_Surface surface(face);
            if (surface.GetType() == GeomAbs_Plane &&
                outward_normal(face, surface.Plane()).IsEqual(wanted, Precision::Angular())) {
                ++*count;
                match = face;
            }
        }
        if (*count != 1) return;
        *face_id = shape->selectable_slots.at(shape->faces.FindIndex(match));
    }, error, error_size);
}

extern "C" int pamat_face_frame(const PamatShape* shape, size_t face_id, double* frame, char* error, size_t error_size) {
    return checked([&] {
        const auto& descendants = shape->named_faces.at(face_id);
        if (descendants.Extent() != 1) throw std::runtime_error("Sketch support must resolve to one face");
        const auto& face = TopoDS::Face(descendants.FindKey(1));
        BRepAdaptor_Surface surface(face);
        if (surface.GetType() != GeomAbs_Plane) throw std::runtime_error("Sketch support is not planar");
        const gp_Pln plane = surface.Plane();
        const gp_Vec n(outward_normal(face, plane));
        // Project the body origin and X axis onto the face. Use Y on a face normal to X.
        const gp_Vec origin = n * gp_Vec(gp_Pnt(0, 0, 0), plane.Location()).Dot(n);
        const gp_Vec axis = std::abs(n.X()) < 1.0 - 1e-12 ? gp_Vec(1, 0, 0) : gp_Vec(0, 1, 0);
        const gp_Vec u = (axis - n * axis.Dot(n)).Normalized();
        const gp_Vec vectors[] = {origin, u, n.Crossed(u), n};
        for (size_t i = 0; i < 4; ++i) {
            frame[3 * i] = vectors[i].X();
            frame[3 * i + 1] = vectors[i].Y();
            frame[3 * i + 2] = vectors[i].Z();
        }
    }, error, error_size);
}

// Only compute these integrals for an explicit properties query, never for a preview.
extern "C" int pamat_physical_properties(const PamatShape* shape, double* output, char* error, size_t error_size) {
    return checked([&] {
        if (!shape || !output) throw std::runtime_error("Invalid shape handle");
        Bnd_Box bounds;
        BRepBndLib::AddOptimal(shape->value, bounds, false, false);
        const gp_Vec extent(bounds.CornerMin(), bounds.CornerMax());
        GProp_GProps volume, surface;
        BRepGProp::VolumeProperties(shape->value, volume, 1e-9, true);
        BRepGProp::SurfaceProperties(shape->value, surface, 1e-9);
        if (!(volume.Mass() > 0) || !(surface.Mass() > 0))
            throw std::runtime_error("Could not measure solid properties");
        const gp_Pnt center = volume.CentreOfMass();
        for (int i = 0; i < 3; ++i) {
            output[i] = extent.Coord(i + 1);
            output[3 + i] = center.Coord(i + 1);
        }
        output[6] = surface.Mass();
        for (int i = 0; i < 7; ++i)
            if (!std::isfinite(output[i])) throw std::runtime_error("Non-finite solid property");
    }, error, error_size);
}

extern "C" int pamat_volume(const PamatShape* shape, double* output, char* error, size_t error_size) {
    return checked([&] {
        if (!shape || !output) throw std::runtime_error("Invalid shape handle");
        if (shape->verified_volume) {
            *output = *shape->verified_volume;
            return;
        }
        for (TopExp_Explorer it(shape->value, TopAbs_FACE); it.More(); it.Next()) {
            const auto type = BRepAdaptor_Surface(TopoDS::Face(it.Current())).GetType();
            if (type == GeomAbs_Plane || type == GeomAbs_Cylinder || type == GeomAbs_Cone ||
                type == GeomAbs_Sphere || type == GeomAbs_Torus) continue;

            // Integrate trimmed spline faces adaptively for repeatable volume
            // after replay. Use the shortest extent as the plane normal so
            // long spline walls contribute to the integral along a transverse axis.
            Bnd_Box bounds;
            BRepBndLib::Add(shape->value, bounds, false);
            const gp_Pnt min = bounds.CornerMin();
            const gp_Pnt max = bounds.CornerMax();
            const gp_Vec extent(min, max);
            gp_Dir normal(0, 0, 1);
            if (extent.X() < extent.Z() || extent.Y() < extent.Z()) {
                normal = extent.X() <= extent.Y() ? gp_Dir(1, 0, 0) : gp_Dir(0, 1, 0);
            }
            const gp_Pln reference_plane(min.Translated(extent * 0.5), normal);
            GProp_GProps properties;
            bool useSpans = false;
            for (; it.More(); it.Next()) {
                if (needs_span_integration(BRepAdaptor_Surface(TopoDS::Face(it.Current())))) {
                    useSpans = true;
                    break;
                }
            }
            const double estimate = BRepGProp::VolumePropertiesGK(
                shape->value, properties, reference_plane, 1e-9, true, useSpans);
            const double volume = properties.Mass();
            if (estimate < 0. || !std::isfinite(volume) || volume <= 0.)
                throw std::runtime_error("Could not measure a positive finite solid volume");
            *output = volume;
            return;
        }
        *output = positive_volume(shape->value);
    }, error, error_size);
}

extern "C" void pamat_shape_free(PamatShape* shape) {
    delete shape;
}


extern "C" int pamat_pattern_copy(const PamatShape* source, const double* pose,
    PamatShape** output, char* error, size_t error_size) {
    return checked([&] {
        gp_Trsf transform;
        const gp_Pnt origin(pose[0], pose[1], pose[2]);
        transform.SetRotation(gp_Ax1(origin, gp_Dir(pose[3], pose[4], pose[5])), pose[6]);
        transform.SetTranslationPart(transform.TranslationPart() + gp_XYZ(pose[7], pose[8], pose[9]));
        const TopLoc_Location location(transform);
        auto copy = std::make_unique<PamatShape>();
        copy->value = source->value.Moved(location);
        copy->historical_slots = source->historical_slots;
        copy->generated_parts = source->generated_parts;
        for (const auto& slot : source->named_faces) {
            auto& moved = copy->named_faces.emplace_back();
            for (const auto& face : slot) moved.Add(face.Moved(location));
        }
        copy->index_faces();
        *output = copy.release();
    }, error, error_size);
}

extern "C" int pamat_transform_solid(const PamatShape* source, const double* m,
    PamatShape** output, char* error, size_t error_size) {
    return checked([&] {
        gp_Trsf transform;
        transform.SetValues(m[0],m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9],m[10],m[11]);
        BRepBuilderAPI_Transform builder(source->value, transform, false);
        if (!builder.IsDone()) throw std::runtime_error("Solid transformation failed");
        auto copy = std::make_unique<PamatShape>();
        copy->value = builder.Shape();
        copy->generated_parts = source->generated_parts;
        copy->historical_slots = source->historical_slots;
        for (const auto& source_slot : source->named_faces) {
            auto& target_slot = copy->named_faces.emplace_back();
            for (const auto& face : source_slot) target_slot.Add(builder.ModifiedShape(face));
        }
        copy->index_faces();
        *output = copy.release();
    }, error, error_size);
}
