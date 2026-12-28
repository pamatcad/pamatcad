#pragma once
#include "bridge.h"
#include <Standard_Failure.hxx>
#include <TopoDS_Shape.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <NCollection_IndexedDataMap.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <cstdio>
#include <exception>
#include <stdexcept>
#include <vector>
#include <set>
#include <map>
#include <memory>
#include <optional>
#include <string>

struct PamatShape {
    TopoDS_Shape value;
    // Cap slots come first (end 1, then start or end 2), followed by source edges
    // for each side. Booleans update the descendants without moving the slots.
    std::vector<TopTools_IndexedMapOfShape> named_faces;
    // Transient generation history: slot -> (source slot, parameter partition).
    std::map<size_t, std::pair<size_t, std::string>> generated_parts;
    // Cross-body ancestors cannot be used as unambiguous selectable face IDs.
    std::set<size_t> historical_slots;
    TopTools_IndexedMapOfShape faces;
    // Built on the engine thread at the first face-boundary query.
    mutable NCollection_IndexedDataMap<TopoDS_Shape, std::vector<int>, TopTools_ShapeMapHasher> edge_faces;
    std::vector<size_t> selectable_slots; // Indexed by the one-based face map.
    // Set only after final cleanup verifies this immutable solid. New shapes
    // (including Boolean results and restored B-reps) start unmeasured.
    std::optional<double> verified_volume;
    void index_faces();
};

std::unique_ptr<PamatShape> fillet_contours(const PamatShape& body, const std::map<size_t, double>& radii);
namespace pamat {
#ifdef __EMSCRIPTEN__
constexpr bool parallel_enabled() { return false; }
#else
bool parallel_enabled();
#endif
bool separated_coil(const TopoDS_Shape& solid, const std::vector<TopTools_IndexedMapOfShape>& faces,
                    bool check_rectangle);
}
// Linear multiplier and angle in radians. A through D, then overflow retries.
struct CoilMeshQuality { double scale, angle; };
inline constexpr CoilMeshQuality coil_mesh_levels[] = {
    {1., 0.12}, {1., 0.24}, {2., 0.24}, {3., 0.30},
    {5., 0.45}, {8., 0.65}, {13., 0.90}, {21., 1.20},
};
double mesh_for_display(const TopoDS_Shape& copy, size_t unseeded_faces, int coil_level = -1);
TopoDS_Shape single_solid(const TopoDS_Shape& shape, const char* operation);
void check_offset_radius(const TopoDS_Face& face, double distance, const char* operation);
TopoDS_Shape classify_surface(const TopoDS_Shape& part);
double validated_volume(const TopoDS_Shape& solid);
double positive_volume(const TopoDS_Shape& shape);

template <typename Operation>
static int checked(Operation operation, char* error, size_t error_size) noexcept {
    try {
        // Even serial OCCT algorithms can create the default pool on first use.
        pamat::parallel_enabled();
        operation();
        return 0;
    } catch (const Standard_Failure& failure) {
        const char* message = failure.GetMessageString();
        std::snprintf(error, error_size, "%s", message ? message : "OCCT failure");
    } catch (const std::invalid_argument& failure) {
        std::snprintf(error, error_size, "%s", failure.what());
        return 2;
    } catch (const std::exception& failure) {
        std::snprintf(error, error_size, "%s", failure.what());
    } catch (...) {
        std::snprintf(error, error_size, "Unknown OCCT failure");
    }
    return 1;
}


class TopoDS_Wire;
class gp_Pnt;
std::vector<gp_Pnt> index_path(const std::vector<TopoDS_Edge>& edges, std::vector<std::pair<size_t,size_t>>& ends,
                               std::vector<std::vector<size_t>>& incident, std::vector<double>& lengths);
std::vector<TopoDS_Shape> extrude_wire(const TopoDS_Wire& profile, const PamatExtrusion& options);
std::vector<std::vector<TopoDS_Edge>> connected_paths(const std::vector<TopoDS_Edge>& edges);
std::vector<std::pair<size_t,bool>> order_path(const std::vector<TopoDS_Edge>& edges,bool reverse,bool* closed,double* length);
void sample_path(const std::vector<TopoDS_Edge>& edges,bool reverse,bool tangent,bool strict,
    const double* distances,size_t samples,double* poses,double* length,bool* closed);
TopoDS_Shape construction_subshape(const PamatShape* body,bool vertex,size_t id,const size_t* slots,size_t count);
