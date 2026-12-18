#include <BRepMesh_Triangulator.hxx>
#include <gp.hxx>

// Triangulate the oriented boundary wires without introducing new vertices.
// Indices in the callback refer to the caller's packed array of XY pairs.
extern "C" bool pamat_support_cap(const double* xy, const size_t* sizes, size_t count,
                                  void* out, void (*emit)(void*, int, int, int)) {
    try {
        NCollection_DynamicArray<gp_XYZ> points;
        NCollection_List<NCollection_Sequence<int>> wires;
        for (size_t i = 0; i < count; ++i) {
            NCollection_Sequence<int> wire;
            for (size_t j = 0; j < sizes[i]; ++j, xy += 2) {
                wire.Append(points.Length());
                points.Append(gp_XYZ(xy[0], xy[1], 0));
            }
            wires.Append(wire);
        }
        NCollection_List<Poly_Triangle> triangles;
        BRepMesh_Triangulator triangulator(points, wires, gp::DZ());
        if (!triangulator.Perform(triangles)) return false;
        for (const auto& t : triangles) emit(out, t(1)-1, t(2)-1, t(3)-1);
        return true;
    } catch (...) { return false; }
}
