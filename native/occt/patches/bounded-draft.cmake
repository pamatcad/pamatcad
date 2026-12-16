# OCCT 8.0.1 intersects infinite cone carriers while drafting a finite prism.
# Its tangent-boundary search can overflow its sample count and never return:
# https://github.com/Open-Cascade-SAS/OCCT/issues/1740
# Restrict parallel cones to the source solid's axial bounds for intersection
# only. The resulting faces retain their original exact conical surfaces.
set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/TKOffset/Draft/Draft_Modification_1.cxx")
file(READ "${source}" content)
set(original "i2s.Perform(S1, S2, Precision::Confusion(), true, false, false);")
set(replacement [=[// PamatCAD: bound parallel-cone intersection searches to the finite solid.
            occ::handle<Geom_Surface> intersect1 = S1, intersect2 = S2;
            const auto cone1 = occ::down_cast<Geom_ConicalSurface>(S1);
            const auto cone2 = occ::down_cast<Geom_ConicalSurface>(S2);
            if (!cone1.IsNull() && !cone2.IsNull()
                && cone1->Axis().Direction().IsParallel(cone2->Axis().Direction(), Precision::Angular()))
            {
              Bnd_Box bounds;
              BRepBndLib::AddOptimal(myShape, bounds, false, false);
              if (bounds.IsVoid() || bounds.IsOpen())
                throw Standard_ConstructionError("Draft requires finite cone bounds");
              const auto lo = bounds.CornerMin(), hi = bounds.CornerMax();
              auto bounded = [&](const occ::handle<Geom_ConicalSurface>& cone) -> occ::handle<Geom_Surface> {
                double first = RealLast(), last = -RealLast();
                for (double x : {lo.X(), hi.X()})
                  for (double y : {lo.Y(), hi.Y()})
                    for (double z : {lo.Z(), hi.Z()})
                    {
                      const double v = gp_Vec(cone->Location(), gp_Pnt(x, y, z))
                                           .Dot(cone->Axis().Direction()) / std::cos(cone->SemiAngle());
                      first = std::min(first, v);
                      last = std::max(last, v);
                    }
                // Leave an additional axial span at each end for recomputing
                // vertices; do not constrain the intersection to old edge bounds.
                const double margin = std::max(last - first, 10 * Precision::Confusion());
                return new Geom_RectangularTrimmedSurface(cone, first - margin, last + margin, false);
              };
              intersect1 = bounded(cone1);
              intersect2 = bounded(cone2);
            }
            i2s.Perform(intersect1, intersect2, Precision::Confusion(), true, false, false);]=])
string(FIND "${content}" "${replacement}" patched)
if(patched EQUAL -1)
  string(FIND "${content}" "${original}" position)
  if(position EQUAL -1)
    message(FATAL_ERROR "OCCT draft source changed; review the bounded-intersection patch")
  endif()
  string(REPLACE "${original}" "${replacement}" content "${content}")
  string(REPLACE "#include <BRepTools.hxx>"
    "#include <BRepTools.hxx>\n#include <BRepBndLib.hxx>\n#include <Bnd_Box.hxx>" content "${content}")
endif()
set(notice "// Modified by PamatCAD on 2026-12-03 to bound cone intersections during drafting.\n")
string(FIND "${content}" "${notice}" marked)
if(marked EQUAL -1)
  string(PREPEND content "${notice}")
endif()
if(patched EQUAL -1 OR marked EQUAL -1)
  file(WRITE "${source}" "${content}")
endif()
