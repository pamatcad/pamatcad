# OCCT 8.0.1 does not poll progress inside its polyhedral self-intersection
# search. Sweep supplies a scoped work budget; all other operations are unchanged.
function(pamat_sweep_patch relative original replacement)
  set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/TKGeomAlgo/${relative}")
  file(READ "${source}" content)
  string(FIND "${content}" "${replacement}" patched)
  if(NOT patched EQUAL -1)
    return()
  endif()
  string(FIND "${content}" "${original}" position)
  if(position EQUAL -1)
    message(FATAL_ERROR "OCCT source changed; review Sweep validation patch: ${relative}")
  endif()
  string(REPLACE "${original}" "${replacement}" content "${content}")
  file(WRITE "${source}" "${content}")
endfunction()

set(package "${OCCT_SOURCE}/src/ModelingAlgorithms/TKGeomAlgo/IntPatch")
configure_file("${CMAKE_CURRENT_LIST_DIR}/../sweep_validation.hxx"
  "${package}/IntPatch_PamatSweepValidation.hxx" COPYONLY)
pamat_sweep_patch("IntPatch/FILES.cmake" "set(OCCT_IntPatch_FILES\n"
  "set(OCCT_IntPatch_FILES\n  IntPatch_PamatSweepValidation.hxx\n")

foreach(name IntPatch_BVHTraversal IntPatch_InterferencePolyhedron)
  pamat_sweep_patch("IntPatch/${name}.cxx" "#include <${name}.hxx>"
    "#include <${name}.hxx>\n#include <IntPatch_PamatSweepValidation.hxx>")
endforeach()
pamat_sweep_patch("Intf/Intf_Interference.cxx" "#include <Intf_Interference.hxx>"
  "#include <Intf_Interference.hxx>\n#include <IntPatch_PamatSweepValidation.hxx>")

# Bound candidate collection before it can allocate a quadratic number of pairs.
pamat_sweep_patch("IntPatch/IntPatch_BVHTraversal.cxx"
  "  // AABB overlap test: reject if boxes don't overlap"
  "  pamat::SweepValidationBudget::Check();\n  // AABB overlap test: reject if boxes don't overlap")
pamat_sweep_patch("IntPatch/IntPatch_BVHTraversal.cxx"
  "  // Store the pair"
  "  pamat::SweepValidationBudget::Check();\n  // Store the pair")
pamat_sweep_patch("IntPatch/IntPatch_InterferencePolyhedron.cxx"
  "  for (const auto& aPair : aPairs)\n  {"
  "  for (const auto& aPair : aPairs)\n  {\n    pamat::SweepValidationBudget::Check();")

# Tangent-zone insertion is nested inside a single triangle comparison; checking
# only the outer pair loop leaves this quadratic work unbounded.
pamat_sweep_patch("Intf/Intf_Interference.cxx"
  "      for (Ilz1 = 1; Ilz1 <= nplz; Ilz1++)\n      {"
  "      for (Ilz1 = 1; Ilz1 <= nplz; Ilz1++)\n      {\n        pamat::SweepValidationBudget::Check();")
pamat_sweep_patch("Intf/Intf_Interference.cxx"
  "  for (ils = 1; ils <= mySLines.Length(); ils++)\n  {"
  "  for (ils = 1; ils <= mySLines.Length(); ils++)\n  {\n    pamat::SweepValidationBudget::Check();")

