#include <meshoptimizer.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <numeric>
#include <vector>

namespace {
using Index = unsigned int;
using Point = std::array<double, 3>;
struct Edge {
    Index a, b, face;
};

Point normal(const double* points, const Index* triangle) {
    const auto a = points + 3 * triangle[0];
    const auto b = points + 3 * triangle[1];
    const auto c = points + 3 * triangle[2];
    Point n{};
    for (int i = 0; i < 3; ++i) {
        const int j = (i + 1) % 3, k = (i + 2) % 3;
        n[i] = (b[j] - a[j]) * (c[k] - a[k]) - (c[j] - a[j]) * (b[k] - a[k]);
    }
    const double length = std::sqrt(std::inner_product(n.begin(), n.end(), n.begin(), 0.));
    if (length > 0) for (auto& x : n) x /= length;
    return n;
}

// Count edge incidences once for both the protection mask and diagnostics.
// Components share an edge, so touching at a single scan point does not join them.
void inspect(const double* points, const Index* indices, Index faces, Index* stats,
             std::vector<unsigned char>* locks = nullptr, bool boundaries = false,
             double angle = 0, bool prune = false) {
    std::vector<Edge> edges;
    edges.reserve(3 * faces);
    std::vector<Index> parent(faces);
    std::iota(parent.begin(), parent.end(), 0);
    auto root = [&](Index f) {
        while (parent[f] != f) {
            parent[f] = parent[parent[f]];
            f = parent[f];
        }
        return f;
    };
    for (Index f = 0; f < faces; ++f) {
        const auto tri = indices + 3 * f;
        for (int j = 0; j < 3; ++j) {
            const Index a = tri[j], b = tri[(j + 1) % 3];
            edges.push_back({std::min(a,b), std::max(a,b), f});
        }
    }
    std::sort(edges.begin(), edges.end(), [](const Edge& a, const Edge& b) {
        return a.a != b.a ? a.a < b.a : a.b < b.b;
    });
    stats[0] = stats[1] = 0;
    stats[2] = faces;
    constexpr unsigned char boundaryMarker = 1 << 1;
    const double threshold = std::cos(angle * 3.141592653589793 / 180.);
    for (size_t i = 0; i < edges.size();) {
        const Edge e = edges[i];
        size_t end = i + 1;
        while (end < edges.size() && edges[end].a == e.a && edges[end].b == e.b) {
            const auto a = root(e.face), b = root(edges[end++].face);
            if (a != b) {
                parent[b] = a;
                --stats[2];
            }
        }
        const auto count = end - i;
        if (count == 1) ++stats[0];
        if (count > 2) ++stats[1];
        if (boundaries && count != 2 && locks) {
            (*locks)[e.a] = (*locks)[e.b] = boundaryMarker;
        }
        if (angle > 0 && count == 2) {
            const auto a = normal(points, indices + 3 * e.face);
            const auto b = normal(points, indices + 3 * edges[i+1].face);
            if (std::inner_product(a.begin(), a.end(), b.begin(), 0.) <= threshold && locks) {
                (*locks)[e.a] |= meshopt_SimplifyVertex_Lock;
                (*locks)[e.b] |= meshopt_SimplifyVertex_Lock;
            }
        }
        i = end;
    }
    if (locks && !prune && stats[2] > 1) {
        // Even without SimplifyPrune, edge collapses can erase whole islands.
        // Anchor one triangle per component and keep tiny shells intact.
        std::vector<Index> sizes(faces);
        for (Index f = 0; f < faces; ++f) ++sizes[root(f)];
        for (Index f = 0; f < faces; ++f) {
            const auto component = root(f);
            if (component != f && sizes[component] > 4) continue;
            for (int j = 0; j < 3; ++j)
                (*locks)[indices[3*f+j]] |= meshopt_SimplifyVertex_Lock;
        }
    }
    if (boundaries && locks) {
        // Keep the adjacent strip at open and non-manifold edges intact.
        for (const auto& e : edges) {
            if ((*locks)[e.a] & boundaryMarker) (*locks)[e.b] |= meshopt_SimplifyVertex_Lock;
            if ((*locks)[e.b] & boundaryMarker) (*locks)[e.a] |= meshopt_SimplifyVertex_Lock;
        }
        for (auto& lock : *locks) if (lock) lock = meshopt_SimplifyVertex_Lock;
    }
}
} // namespace

extern "C" size_t pamatcad_simplify(double* points, size_t vertices, Index* indices,
    size_t faces, size_t target, size_t minimum, bool uniform, bool boundaries,
    double angle, double tolerance, bool optimize, bool prune, Index* stats) {
    try {
        std::vector<unsigned char> locks(vertices);
        inspect(points, indices, faces, stats, &locks, boundaries, angle, prune);
        if (target == faces) {
            std::copy_n(stats, 3, stats + 3);
            return faces;
        }
        Point origin{points[0], points[1], points[2]};
        std::vector<float> positions(vertices * 3);
        std::vector<Index> result(faces * 3);
        unsigned flags = (uniform ? meshopt_SimplifyRegularize : 0)
                       | (boundaries ? meshopt_SimplifyLockBorder : 0)
                       | (tolerance > 0 ? meshopt_SimplifyErrorAbsolute : 0)
                       | (prune ? meshopt_SimplifyPrune : 0);
        const float error = tolerance > 0 ? float(tolerance) : 1.f;
        size_t count = 0;
        for (int attempt = 0; attempt < 5; ++attempt) {
            for (size_t i = 0; i < positions.size(); ++i) {
                positions[i] = float(points[i] - origin[i % 3]);
                if (!std::isfinite(positions[i])) return 0;
            }
            if (optimize) {
                std::copy_n(indices, faces * 3, result.data());
                count = meshopt_simplifyWithUpdate(result.data(), faces * 3, positions.data(),
                    vertices, 3 * sizeof(float), nullptr, 0, nullptr, 0, locks.data(),
                    target * 3, error, flags, nullptr) / 3;
            } else {
                count = meshopt_simplifyWithAttributes(result.data(), indices, faces * 3,
                    positions.data(), vertices, 3 * sizeof(float), nullptr, 0, nullptr, 0,
                    locks.data(), target * 3, error, flags, nullptr) / 3;
            }
            // Edge collapses can remove several triangles in a single step.
            if (count >= minimum) break;
            target = std::min(faces, target + (minimum - count) * (1u << attempt));
        }
        if (count < minimum || count > faces) return 0;
        if (optimize) {
            for (size_t i = 0; i < positions.size(); ++i)
                if (!locks[i/3]) points[i] = positions[i] + origin[i % 3];
        }
        std::copy_n(result.data(), count * 3, indices);
        inspect(points, indices, count, stats + 3);
        return count;
    } catch (...) {
        return 0;
    }
}
