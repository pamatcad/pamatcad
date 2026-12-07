#pragma once
#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <Bnd_BoundSortBox.hxx>
#include <Precision.hxx>
#include <TopoDS.hxx>
#include <array>
#include <cmath>

namespace {
struct PatternFaceBounds {
    Bnd_Box box;
    std::array<bool, 3> transverse{};
    int plane_axis = -1;

    explicit PatternFaceBounds(const TopoDS_Face& face) {
        BRepBndLib::AddOptimal(face, box, false, false);
        const BRepAdaptor_Surface surface(face);
        const auto kind = surface.GetType();
        if (kind == GeomAbs_Plane) {
            const auto normal = surface.Plane().Axis().Direction();
            for (int k = 0; k < 3; ++k) {
                if (normal.IsParallel(gp_Dir(k == 0, k == 1, k == 2), Precision::Angular()))
                    plane_axis = k;
                else transverse[k] = true;
            }
        } else if (kind == GeomAbs_Cylinder || kind == GeomAbs_Cone) {
            const auto axis = kind == GeomAbs_Cone ? surface.Cone().Axis() : surface.Cylinder().Axis();
            // Every surface normal has the same absolute axial component. Where
            // a box-plane normal cannot match it, only the face boundary can touch.
            const double axial = kind == GeomAbs_Cone ? std::abs(std::sin(surface.Cone().SemiAngle())) : 0.;
            for (int k = 0; k < 3; ++k)
                transverse[k] = std::abs(std::abs(axis.Direction().Coord(k + 1)) - axial) > Precision::Angular();
        }
    }
};

// Axes on which the open intervals are disjoint, up to OCCT's geometric tolerance.
unsigned separating_axes(const Bnd_Box& a, const Bnd_Box& b) {
    const auto lo = a.CornerMin(), hi = a.CornerMax();
    const auto other_lo = b.CornerMin(), other_hi = b.CornerMax();
    unsigned mask = 0;
    for (int k = 0; k < 3; ++k) {
        if (hi.Coord(k + 1) <= other_lo.Coord(k + 1) + Precision::Confusion() ||
            other_hi.Coord(k + 1) <= lo.Coord(k + 1) + Precision::Confusion())
            mask |= 1U << k;
    }
    return mask;
}

bool pattern_contact_only(const PamatShape& target, const PamatShape* const* tools, size_t count) {
    std::vector<std::vector<PatternFaceBounds>> faces(count + 1);
    occ::handle<NCollection_HArray1<Bnd_Box>> boxes = new NCollection_HArray1<Bnd_Box>(1, static_cast<int>(count + 1));
    for (size_t i = 0; i <= count; ++i) {
        for (const auto& face : (i ? tools[i - 1] : &target)->faces) {
            const auto& bounds = faces[i].emplace_back(TopoDS::Face(face));
            boxes->ChangeValue(i + 1).Add(bounds.box);
        }
    }
    Bnd_BoundSortBox nearby;
    nearby.Initialize(boxes);
    BRepClass3d_SolidClassifier classifier(target.value);
    for (size_t i = 1; i <= count; ++i) {
        const auto& box = boxes->Value(i + 1);
        auto search = box;
        search.Enlarge(search.GetGap() + Precision::Confusion());
        for (const int index : nearby.Compare(search)) {
            const size_t j = index - 1;
            if (j >= i) continue;
            if (!separating_axes(box, boxes->Value(index))) {
                // A plate carrying the original seed can enclose a copy's box
                // in its bounds. Its boundary must stay outside the open box,
                // and a point inside the box must lie outside the target solid.
                if (j != 0) return false;
                for (const auto& face : faces[0])
                    if (!separating_axes(box, face.box)) return false;
                classifier.Perform(gp_Pnt((box.CornerMin().XYZ() + box.CornerMax().XYZ()) * 0.5), Precision::Confusion());
                if (classifier.State() != TopAbs_OUT) return false;
            }
            for (const auto& a : faces[i]) for (const auto& b : faces[j]) {
                if (a.box.Distance(b.box) > Precision::Confusion()) continue;
                const auto axes = separating_axes(a.box, b.box);
                bool boundary_contact = false;
                for (int k = 0; k < 3; ++k) {
                    if ((axes & (1U << k)) && (a.transverse[k] || b.transverse[k] ||
                        (a.plane_axis == k && b.plane_axis == k))) {
                        boundary_contact = true;
                        break;
                    }
                }
                // GlueShift splits coincident faces and processes edges, but
                // omits the intersection of two face interiors.
                if (!boundary_contact) return false;
            }
        }
    }
    return true;
}
}
