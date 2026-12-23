#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif
typedef struct PamatShape PamatShape;
typedef struct {
    const PamatShape* target;
    size_t target_face;  // SIZE_MAX selects the whole body.
    double length;       // Signed along the profile normal, or resolved bounding reach.
    double taper;        // Outward angle in radians.
    int extent;          // 0 fixed, 1 closest, 2 touch, 3 intersect, 4 farthest.
} PamatExtrudeSide;
typedef struct {
    double normal[3];
    double origin[3];
    double offset;
    PamatExtrudeSide sides[2];
    int two_sides;
} PamatExtrusion;
int pamat_extrude(const double* points, size_t count, const PamatExtrusion* options,
                  PamatShape** output, char* error, size_t error_size);
int pamat_extrude_circle(const double* center, double radius, const PamatExtrusion* options,
                         PamatShape** output, char* error, size_t error_size);
int pamat_extrude_face(const PamatShape* body, size_t face_id, const PamatExtrusion* options,
                       PamatShape** output, char* error, size_t error_size);
// Union selected sketch faces before extrusion. Each result owns consecutive
// face-slot groups for the original profile indices reported by the sink.
int pamat_extrude_profiles(const PamatShape* const* profiles, size_t count, const PamatExtrusion* options,
                          void (*sink)(void*, PamatShape*, const size_t*, const size_t*, size_t),
                          void* context, char* error, size_t error_size);
int pamat_axial_bounds(const PamatShape* body, size_t face_id, const double* origin,
                       const double* normal, double* bounds, char* error, size_t error_size);
int pamat_face_properties(const PamatShape* body, size_t face_id, double* properties,
                          int* surface_type, char* error, size_t error_size);
// A partition borrows its target and tool shapes until freed. Group indices refer
// to the corresponding input array. The arrays in a group live with the partition.
typedef struct PamatPartition PamatPartition;
typedef struct {
    const size_t* targets;
    size_t target_count;
    const size_t* tools;
    size_t tool_count;
} PamatCellGroup;
enum PamatBooleanMode { PAMAT_NEW_BODY, PAMAT_CUT, PAMAT_JOIN, PAMAT_INTERSECT, PAMAT_AUTO, PAMAT_PATTERN_JOIN };
int pamat_partition(const PamatShape* const* targets, size_t target_count,
                    const PamatShape* const* tools, size_t tool_count, int mode,
                    PamatPartition** output, size_t* group_count, int* resolved_mode,
                    char* error, size_t error_size);
PamatCellGroup pamat_partition_group(const PamatPartition* partition, size_t index);
int pamat_pattern_join_order(const PamatPartition* partition, const PamatShape* first,
                             const PamatShape* seed);
// No results means complete consumption or no effect (see material_changed). The sink owns each
// result. Largest fragment comes first; slots follow survivor, other targets, then tools.
int pamat_partition_result(PamatPartition* partition, size_t group, size_t survivor,
                           void (*sink)(void*, PamatShape*), void* context,
                           int* material_changed, char* error, size_t error_size);
void pamat_partition_free(PamatPartition* partition);
typedef struct {
    const PamatShape* body;
    size_t slot;
    double origin[3], normal[3];
} PamatSplitTool;
int pamat_split_body(const PamatShape* target, const PamatSplitTool* tools, size_t count,
                     void (*sink)(void*, PamatShape*), void* context, char* error, size_t error_size);
size_t pamat_face_count(const PamatShape* shape, size_t face_id);
size_t pamat_face_slots(const PamatShape* shape);
void pamat_face_parts(const PamatShape* shape, void (*sink)(void*, size_t, size_t, const char*), void* context);
int pamat_face_ids(const PamatShape* shape, size_t first, size_t count, void (*sink)(void*, size_t), void* context,
                   char* error, size_t error_size);
int pamat_face_frame(const PamatShape* shape, size_t face_id, double* frame, char* error, size_t error_size);
int pamat_face_by_normal(const PamatShape* shape, const double* normal, size_t* count, size_t* face_id,
                         char* error, size_t error_size);
int pamat_physical_properties(const PamatShape* shape, double* output, char* error, size_t error_size);
int pamat_volume(const PamatShape* shape, double* output, char* error, size_t error_size);
typedef void (*PamatBytes)(void* context, const unsigned char* data, size_t length);
int pamat_read_solid(const unsigned char* data, size_t length, int step, double scale,
                    void (*sink)(void*, PamatShape*), void* context, char* error, size_t error_size);
typedef void (*PamatMeshSurface)(void* context, const double* surface);
typedef void (*PamatTriangle)(void* context, const double* xyz);
int pamat_write_step(const PamatShape* const* shapes, size_t count, PamatBytes sink, void* context,
                     char* error, size_t error_size);
int pamat_write_step_assembly(const PamatShape* const* shapes, const char* const* names,
                              const int* parents, size_t count, int ap242, PamatBytes sink,
                              void* context, char* error, size_t error_size);
int pamat_write_brep(const PamatShape* const* shapes, size_t count, int binary, PamatBytes sink,
                     void* context, char* error, size_t error_size);
int pamat_mesh(const PamatShape* shape, PamatTriangle sink, void* context, char* error, size_t error_size);
int pamat_mesh_for_export(const PamatShape* shape, double linear, double angular,
                          PamatTriangle sink, PamatMeshSurface surface, void* context, char* error, size_t error_size);
typedef void (*PamatProxyFace)(void*, size_t face_id, size_t nodes, const float* xyz,
                               const float* normals, size_t triangles, const uint32_t* indices, const size_t* edges, size_t edge_count);
typedef void (*PamatProxyEdge)(void*, size_t edge_id, size_t points, const float* xyz, int closed);
void* pamat_proxy_cache_new(void);
void pamat_proxy_cache_free(void* cache);
size_t pamat_proxy_cache_bytes(const void* cache);
int pamat_proxy(const PamatShape* shape, void* cache, size_t cache_budget, int* coil_level, size_t triangle_limit,
                PamatProxyFace face_sink, PamatProxyEdge edge_sink,
                void* context, char* error, size_t error_size);
int pamat_vertices(const PamatShape* shape, void (*sink)(void*, size_t, const double*), void* context, char* error, size_t error_size);
void pamat_shape_free(PamatShape* shape);
#ifdef __cplusplus
}
#endif

