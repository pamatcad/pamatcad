#include "parallel.hxx"
#include <array>
#include <cmath>
#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepLib_ToolTriangulatedShape.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <BRep_Builder.hxx>
#include <BinTools.hxx>
#include <BinTools_SurfaceSet.hxx>
#include <BinTools_CurveSet.hxx>
#include <BinTools_Curve2dSet.hxx>
#include <TopoDS_Iterator.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <algorithm>
#include <iterator>
#include <unordered_map>
#include <sstream>
#include <memory>
#include <cstdlib>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopTools_ListOfShape.hxx>

#ifndef __EMSCRIPTEN__
// Match PlacedMesh::proxy: transform in double precision and accumulate
// area-weighted normals in source order. Bound the scratch space per batch.
extern "C"
#if defined(__GNUC__) && !defined(__clang__)
__attribute__((optimize("fp-contract=off")))
#endif
bool pamat_mesh_proxy(const double (*points)[3], size_t vertices,
                                 const uint32_t (*faces)[3], size_t count,
                                 const double (*matrix)[4], float* xyz, float* normals) noexcept {
#ifdef __clang__
#pragma clang fp contract(off)
#endif
    try {
        if (!pamat::parallel_enabled()) return false;
        using Triple = std::array<double,3>;
        std::vector<Triple> positions(vertices), sums(vertices);
        pamat::parallel_ranges(vertices,8192,[&](size_t begin,size_t end) {
            for (size_t i=begin;i<end;++i) {
                const auto p=points[i];
                for (int j=0;j<3;++j) {
                    const auto m=matrix[j];
                    positions[i][j]=p[0]*m[0]+p[1]*m[1]+p[2]*m[2]+m[3];
                    xyz[3*i+j]=float(positions[i][j]);
                }
            }
        });
        std::vector<Triple> area(std::min<size_t>(count,65536));
        for (size_t first=0;first<count;first+=area.size()) {
            const size_t n=std::min(count-first,area.size());
            pamat::parallel_ranges(n,4096,[&](size_t begin,size_t end) {
                for (size_t i=begin;i<end;++i) {
                    const auto t=faces[first+i];
                    const auto& a=positions.at(t[0]);
                    const auto& b=positions.at(t[1]);
                    const auto& c=positions.at(t[2]);
                    for (int j=0;j<3;++j) {
                        const int u=(j+1)%3,v=(j+2)%3;
                        area[i][j]=(b[u]-a[u])*(c[v]-a[v])-(b[v]-a[v])*(c[u]-a[u]);
                    }
                }
            });
            for (size_t i=0;i<n;++i)
                for (auto v:faces[first+i])
                    for (int j=0;j<3;++j) sums[v][j]+=area[i][j];
        }
        pamat::parallel_ranges(vertices,8192,[&](size_t begin,size_t end) {
            for (size_t i=begin;i<end;++i) {
                const auto& n=sums[i];
                const double length=std::sqrt(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]);
                for (int j=0;j<3;++j) normals[3*i+j]=length>0 ? float(n[j]/length) : 0.f;
            }
        });
        return true;
    } catch (...) {
        // The caller can still build this display with the serial implementation.
        return false;
    }
}
#endif

template<typename Point>
static void append_xyz(std::vector<float>& target, const Point& point) {
    for (int axis = 1; axis <= 3; ++axis)
        target.push_back(static_cast<float>(point.Coord(axis)));
}

namespace {
// The deflection sampler can accept a whole S-bend when its end tangents
// nearly agree. Check both sides of the midpoint against the finite chord.
void refine_spline_chord(const BRepAdaptor_Curve& curve, double u, const gp_Pnt& a,
                         double v, const gp_Pnt& b, double tolerance2,
                         std::vector<float>& xyz, int depth = 0) {
    const double mid = u + (v - u) * .5;
    if (mid == u || mid == v || depth >= 24) return;
    const gp_Vec chord(a, b);
    const double length2 = chord.SquareMagnitude();
    const auto middle = curve.Value(mid);
    const auto outside = [&](const gp_Pnt& p) {
        const gp_Vec delta(a, p);
        const double t = length2 > 0. ? std::clamp(delta.Dot(chord) / length2, 0., 1.) : 0.;
        return (delta - chord * t).SquareMagnitude() > tolerance2;
    };
    if (!outside(middle) && !outside(curve.Value(u + (mid - u) * .5)) &&
        !outside(curve.Value(mid + (v - mid) * .5))) return;
    refine_spline_chord(curve, u, a, mid, middle, tolerance2, xyz, depth + 1);
    append_xyz(xyz, middle);
    refine_spline_chord(curve, mid, middle, v, b, tolerance2, xyz, depth + 1);
}

struct ProxyMeshCache {
    size_t bytes = 0;
    int coil_level = -1;
    std::unordered_map<std::string, TopoDS_Face> faces;
};

// A face name can survive geometry and trim changes. Use exact binary data
// for the face's own surface, wires, and edge curves. Adjacent faces can change
// the other pcurves carried by an edge without changing this face's trim.
std::string face_mesh_key(const TopoDS_Shape& shape) {
    const auto face = TopoDS::Face(shape);
    std::ostringstream bytes(std::ios::binary);
    BinTools_SurfaceSet surfaces;
    BinTools_CurveSet curves;
    BinTools_Curve2dSet trims;
    const auto surface = BRep_Tool::Surface(face);
    if (surface.IsNull()) return {};
    surfaces.Add(surface);
    BinTools::PutInteger(bytes, face.Orientation());
    BinTools::PutBool(bytes, BRep_Tool::NaturalRestriction(face));
    BinTools::PutReal(bytes, BRep_Tool::Tolerance(face));
    const auto location = face.Location().Transformation();
    for (int row = 1; row <= 3; ++row)
        for (int column = 1; column <= 4; ++column)
            BinTools::PutReal(bytes, location.Value(row, column));
    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(face, TopAbs_EDGE, edges);
    for (TopoDS_Iterator wire(face); wire.More(); wire.Next()) {
        if (wire.Value().ShapeType() != TopAbs_WIRE) return {};
        BinTools::PutInteger(bytes, wire.Value().Orientation());
        for (TopoDS_Iterator item(wire.Value()); item.More(); item.Next()) {
            const auto edge = TopoDS::Edge(item.Value());
            BinTools::PutInteger(bytes, edges.FindIndex(edge));
            BinTools::PutInteger(bytes, edge.Orientation());
            BinTools::PutBool(bytes, BRep_Tool::Degenerated(edge));
            BinTools::PutBool(bytes, BRep_Tool::SameParameter(edge));
            BinTools::PutBool(bytes, BRep_Tool::SameRange(edge));
            BinTools::PutReal(bytes, BRep_Tool::Tolerance(edge));
            double first = 0, last = 0;
            const auto curve = BRep_Tool::Curve(edge, first, last);
            BinTools::PutInteger(bytes, curve.IsNull() ? 0 : curves.Add(curve));
            BinTools::PutReal(bytes, first);
            BinTools::PutReal(bytes, last);
            first = last = 0;
            const auto trim = BRep_Tool::CurveOnSurface(edge, face, first, last);
            BinTools::PutInteger(bytes, trim.IsNull() ? 0 : trims.Add(trim));
            BinTools::PutReal(bytes, first);
            BinTools::PutReal(bytes, last);
            for (TopoDS_Iterator vertex(edge); vertex.More(); vertex.Next()) {
                const auto point = TopoDS::Vertex(vertex.Value());
                const auto position = BRep_Tool::Pnt(point);
                BinTools::PutInteger(bytes, point.Orientation());
                BinTools::PutReal(bytes, position.X());
                BinTools::PutReal(bytes, position.Y());
                BinTools::PutReal(bytes, position.Z());
                BinTools::PutReal(bytes, BRep_Tool::Tolerance(point));
            }
            BinTools::PutInteger(bytes, -1);
        }
        BinTools::PutInteger(bytes, -1);
    }
    BinTools::PutInteger(bytes, -1);
    surfaces.Write(bytes);
    curves.Write(bytes);
    trims.Write(bytes);
    return std::move(bytes).str();
}

bool seed_face_mesh(const TopoDS_Face& source, const TopoDS_Face& target) {
    TopLoc_Location source_location;
    const auto mesh = BRep_Tool::Triangulation(source, source_location);
    if (mesh.IsNull()) return false;
    TopTools_IndexedMapOfShape old_edges, new_edges;
    TopExp::MapShapes(source, TopAbs_EDGE, old_edges);
    TopExp::MapShapes(target, TopAbs_EDGE, new_edges);
    if (old_edges.Extent() != new_edges.Extent()) return false;
    struct EdgeMesh {
        occ::handle<Poly_PolygonOnTriangulation> first, second;
    };
    std::vector<EdgeMesh> polygons;
    for (const auto& shape : old_edges) {
        const auto edge = TopoDS::Edge(shape);
        const auto first = BRep_Tool::PolygonOnTriangulation(edge, mesh, source_location);
        const auto second = BRep_Tool::PolygonOnTriangulation(TopoDS::Edge(edge.Reversed()), mesh, source_location);
        if (!BRep_Tool::Degenerated(edge) && first.IsNull()) return false;
        polygons.push_back({first.IsNull() ? first : first->Copy(), first == second || second.IsNull() ?
                            occ::handle<Poly_PolygonOnTriangulation>() : second->Copy()});
    }
    const auto reused = mesh->Copy();
    BRep_Builder builder;
    builder.UpdateFace(target, reused);
    for (int i = 1; i <= new_edges.Extent(); ++i) {
        const auto& polygon = polygons[i - 1];
        const auto edge = TopoDS::Edge(new_edges(i));
        if (polygon.first.IsNull()) continue;
        if (polygon.second.IsNull()) builder.UpdateEdge(edge, polygon.first, reused, target.Location());
        else builder.UpdateEdge(edge, polygon.first, polygon.second, reused, target.Location());
    }
    return true;
}

// The incremental mesher may replace a seed. Verify the resulting two face
// polygons at a shared edge so a partial reuse cannot leave a viewport crack.
bool matching_mesh_boundaries(const TopoDS_Shape& solid) {
    NCollection_IndexedDataMap<TopoDS_Shape, TopTools_ListOfShape, TopTools_ShapeMapHasher> adjacency;
    TopExp::MapShapesAndUniqueAncestors(solid, TopAbs_EDGE, TopAbs_FACE, adjacency);
    for (int i = 1; i <= adjacency.Extent(); ++i) {
        const auto edge = TopoDS::Edge(adjacency.FindKey(i));
        const auto& faces = adjacency.FindFromIndex(i);
        if (faces.Extent() < 2 || BRep_Tool::Degenerated(edge)) continue;
        TopLoc_Location first_location;
        const auto first_mesh = BRep_Tool::Triangulation(TopoDS::Face(faces.First()), first_location);
        if (first_mesh.IsNull()) return false;
        const auto first = BRep_Tool::PolygonOnTriangulation(edge, first_mesh, first_location);
        if (first.IsNull()) return false;
        const auto first_point = [&](int j) {
            return first_mesh->Node(first->Node(j)).Transformed(first_location.Transformation());
        };
        for (const auto& shape : faces) {
            TopLoc_Location location;
            const auto mesh = BRep_Tool::Triangulation(TopoDS::Face(shape), location);
            if (mesh.IsNull()) return false;
            const auto polygon = BRep_Tool::PolygonOnTriangulation(edge, mesh, location);
            if (polygon.IsNull() || polygon->NbNodes() != first->NbNodes()) return false;
            const auto point = [&](int j) { return mesh->Node(polygon->Node(j)).Transformed(location.Transformation()); };
            const int count = polygon->NbNodes();
            const double tolerance = std::max(Precision::Confusion(), BRep_Tool::Tolerance(edge));
            const auto matches = [&](bool reverse) {
                for (int j = 1; j <= count; ++j)
                    if (first_point(j).SquareDistance(point(reverse ? count + 1 - j : j)) > tolerance * tolerance)
                        return false;
                return true;
            };
            if (!matches(false) && !matches(true)) return false;
        }
    }
    return true;
}
}

extern "C" void* pamat_proxy_cache_new(void) {
    return new (std::nothrow) ProxyMeshCache;
}

extern "C" void pamat_proxy_cache_free(void* cache) {
    delete static_cast<ProxyMeshCache*>(cache);
}

extern "C" size_t pamat_proxy_cache_bytes(const void* cache) {
    return static_cast<const ProxyMeshCache*>(cache)->bytes;
}

extern "C" int pamat_proxy(const PamatShape* shape, void* cache_handle, size_t cache_budget,
                           int* coil_level, size_t triangle_limit,
                           PamatProxyFace face_sink, PamatProxyEdge edge_sink,
                           void* context, char* error, size_t error_size) {
    return checked([&] {
        auto* cache = static_cast<ProxyMeshCache*>(cache_handle);
        int level = coil_level ? *coil_level : -1;
        if (coil_level && (level < 0 || size_t(level) >= std::size(coil_mesh_levels)))
            throw std::invalid_argument("Invalid Coil display level");
        BRepBuilderAPI_Copy copy(shape->value, false, false);
        double deflection;
        std::vector<std::string> keys;
        size_t matched = 0, seeded = 0;
        bool remeshed = false;
        const bool profiling = std::getenv("PAMATCAD_PROXY_PROFILE") != nullptr;
        std::vector<occ::handle<Poly_Triangulation>> seeds;
        if (profiling) seeds.resize(shape->faces.Extent());
        if (cache && cache_budget) {
            try {
                keys.reserve(shape->faces.Extent());
                for (const auto& face : shape->faces) keys.push_back(face_mesh_key(face));
            } catch (const Standard_Failure&) {
                keys.clear();
            }
        }
        try {
            // OCCT checks the achieved deflection. Isolate angular quality too.
            if (!keys.empty() && cache->coil_level == level)
                for (int f = 1; f <= shape->faces.Extent(); ++f) {
                    if (keys[f - 1].empty()) continue;
                    const auto old = cache->faces.find(keys[f - 1]);
                    if (old == cache->faces.end()) continue;
                    ++matched;
                    const auto target = TopoDS::Face(copy.ModifiedShape(shape->faces(f)));
                    if (seed_face_mesh(old->second, target)) {
                        ++seeded;
                        if (profiling) {
                            TopLoc_Location location;
                            seeds[f - 1] = BRep_Tool::Triangulation(target, location);
                        }
                    }
                }
            deflection = mesh_for_display(copy.Shape(), shape->faces.Extent() - seeded, level);
            if (seeded && !matching_mesh_boundaries(copy.Shape()))
                throw std::runtime_error("Cached face meshes no longer share matching edge samples");
        } catch (const Standard_Failure&) {
            if (!matched) throw;
            remeshed = true;
            copy.Perform(shape->value, false, false);
            deflection = mesh_for_display(copy.Shape(), shape->faces.Extent(), level);
        } catch (const std::runtime_error&) {
            if (!matched) throw;
            remeshed = true;
            copy.Perform(shape->value, false, false);
            deflection = mesh_for_display(copy.Shape(), shape->faces.Extent(), level);
        }

        // Check before computing normals or publishing any face. Clear the
        // display copy on retry or OCCT can keep a finer triangulation.
        bool edges_only = false;
        if (coil_level) {
            for (;;) {
                size_t triangles = 0;
                for (const auto& original : shape->faces) {
                    TopLoc_Location location;
                    const auto mesh = BRep_Tool::Triangulation(TopoDS::Face(copy.ModifiedShape(original)), location);
                    if (mesh.IsNull()) throw std::runtime_error("Coil preview face has no triangulation");
                    triangles += mesh->NbTriangles();
                }
                if (profiling)
                    std::fprintf(stderr, "Coil preview: level %d, %zu triangles, limit %zu\n", level, triangles, triangle_limit);
                if (triangles <= triangle_limit) break;
                if (size_t(level + 1) == std::size(coil_mesh_levels)) {
                    edges_only = true;
                    break;
                }
                ++level;
                if (level < 3 && triangles > 2 * triangle_limit) level = 3;
                BRepTools::Clean(copy.Shape(), true);
                deflection = mesh_for_display(copy.Shape(), shape->faces.Extent(), level);
            }
            *coil_level = level;
        }

        ProxyMeshCache next;
        next.coil_level = level;
        size_t reused = 0;
        TopTools_IndexedMapOfShape edges;
        TopExp::MapShapes(shape->value, TopAbs_EDGE, edges);
        for (int f = 1; !edges_only && f <= shape->faces.Extent(); ++f) {
            const auto& original = shape->faces.FindKey(f);
            const auto face = TopoDS::Face(copy.ModifiedShape(original));
            TopLoc_Location location;
            const auto mesh = BRep_Tool::Triangulation(face, location);
            if (mesh.IsNull()) throw std::runtime_error("Proxy face has no triangulation");
            if (profiling && mesh == seeds[f - 1]) ++reused;
            BRepLib_ToolTriangulatedShape::ComputeNormals(face, mesh);
            const bool reversed = original.Orientation() == TopAbs_REVERSED;
            std::vector<float> xyz, normals;
            std::vector<uint32_t> indices;
            for (int i = 1; i <= mesh->NbNodes(); ++i) {
                append_xyz(xyz, mesh->Node(i).Transformed(location.Transformation()));
                auto normal = mesh->Normal(i).Transformed(location.Transformation());
                if (reversed) normal.Reverse();
                append_xyz(normals, normal);
            }
            for (int i = 1; i <= mesh->NbTriangles(); ++i) {
                int a, b, c;
                mesh->Triangle(i).Get(a, b, c);
                if (reversed) std::swap(b, c);
                for (int n : {a, b, c}) indices.push_back(static_cast<uint32_t>(n - 1));
            }
            TopTools_IndexedMapOfShape boundary;
            TopExp::MapShapes(original, TopAbs_EDGE, boundary);
            std::vector<size_t> edge_ids;
            for (const auto& edge : boundary) {
                const auto& e = TopoDS::Edge(edge);
                if (BRep_Tool::Degenerated(e)) continue;
                // A periodic seam is internal to the face, so it is not a sheet boundary.
                if (shape->value.ShapeType() != TopAbs_SOLID && BRep_Tool::IsClosed(e, TopoDS::Face(original))) continue;
                edge_ids.push_back(edges.FindIndex(edge) - 1);
            }
            if (!keys.empty() && !keys[f - 1].empty()) {
                auto& key = keys[f - 1];
                const size_t cost = key.size() + 512 + size_t(mesh->NbNodes()) * 64 + size_t(mesh->NbTriangles()) * 12;
                if (cost <= cache_budget - next.bytes && next.faces.emplace(std::move(key), face).second)
                    next.bytes += cost;
            }
            face_sink(context, shape->selectable_slots[f], mesh->NbNodes(), xyz.data(), normals.data(),
                      mesh->NbTriangles(), indices.data(), edge_ids.data(), edge_ids.size());
        }

        for (int i = 1; i <= edges.Extent(); ++i) {
            const auto& edge = TopoDS::Edge(edges.FindKey(i));
            if (BRep_Tool::Degenerated(edge)) continue;
            BRepAdaptor_Curve curve(edge);
            GCPnts_QuasiUniformDeflection line(curve, deflection);
            if (!line.IsDone() || line.NbPoints() < 2) throw std::runtime_error("Could not sample proxy edge");
            const bool closed = BRep_Tool::IsClosed(edge);
            const bool spline = curve.GetType() == GeomAbs_BSplineCurve || curve.GetType() == GeomAbs_BezierCurve;
            std::vector<float> xyz;
            xyz.reserve(3 * line.NbPoints());
            for (int j = 1; j < line.NbPoints(); ++j) {
                append_xyz(xyz, line.Value(j));
                if (spline)
                    refine_spline_chord(curve, line.Parameter(j), line.Value(j), line.Parameter(j + 1),
                                        line.Value(j + 1), deflection * deflection, xyz);
            }
            if (!closed) append_xyz(xyz, line.Value(line.NbPoints()));
            edge_sink(context, i - 1, xyz.size() / 3, xyz.data(), closed);
        }
        if (profiling)
            std::fprintf(stderr, "Display mesh: %zu matched, %zu seeded, %zu reused of %d faces, fallback %d, cache %zu bytes\n",
                         matched, seeded, reused, shape->faces.Extent(), remeshed, next.bytes);
        if (cache) *cache = std::move(next);
    }, error, error_size);
}

extern "C" int pamat_vertices(const PamatShape* shape, void (*sink)(void*, size_t, const double*), void* context, char* error, size_t error_size) {
    return checked([&] {
        TopTools_IndexedMapOfShape vertices;
        TopExp::MapShapes(shape->value, TopAbs_VERTEX, vertices);
        for(int i=1; i<=vertices.Extent(); ++i) {
            const auto p=BRep_Tool::Pnt(TopoDS::Vertex(vertices.FindKey(i)));
            const double xyz[]={p.X(),p.Y(),p.Z()};
            sink(context,i-1,xyz);
        }
    },error,error_size);
}
