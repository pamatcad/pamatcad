# OCCT does not poll progress inside its polyhedral self-intersection
# search. Sweep supplies a scoped work budget; all other operations are unchanged.
function(pamat_sweep_patch relative original replacement)
  set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/TKGeomAlgo/${relative}")
  file(READ "${source}" content)
  string(FIND "${content}" "${replacement}" patched)
  if(patched EQUAL -1)
    string(FIND "${content}" "${original}" position)
    if(position EQUAL -1)
      message(FATAL_ERROR "OCCT source changed; review Sweep validation patch: ${relative}")
    endif()
    string(REPLACE "${original}" "${replacement}" content "${content}")
  endif()
  if(relative MATCHES "[.]cmake$")
    set(prefix "#")
  else()
    set(prefix "//")
  endif()
  set(notice "${prefix} Modified by PamatCAD on 2026-12-05 to bound sweep validation work.\n")
  string(FIND "${content}" "${notice}" marked)
  if(marked EQUAL -1)
    string(PREPEND content "${notice}")
  endif()
  if(patched EQUAL -1 OR marked EQUAL -1)
    file(WRITE "${source}" "${content}")
  endif()
endfunction()

set(package "${OCCT_SOURCE}/src/ModelingAlgorithms/TKGeomAlgo/IntPatch")
configure_file("${CMAKE_CURRENT_LIST_DIR}/../sweep_validation.hxx"
  "${package}/IntPatch_PamatSweepValidation.hxx" COPYONLY)
pamat_sweep_patch("IntPatch/FILES.cmake" "set(OCCT_IntPatch_FILES\n"
  "set(OCCT_IntPatch_FILES\n  IntPatch_PamatSweepValidation.hxx\n")

# Wrap only synchronous launches made within a validation. Keep OCCT public
# headers and the global pool layout unchanged.
set(pool "../../FoundationClasses/TKernel/OSD/OSD_ThreadPool.cxx")
pamat_sweep_patch("${pool}" "#include <OSD_ThreadPool.hxx>"
  "#include <OSD_ThreadPool.hxx>\n#include \"../../../ModelingAlgorithms/TKGeomAlgo/IntPatch/IntPatch_PamatSweepValidation.hxx\"")
pamat_sweep_patch("${pool}" "  run(theJob);\n  wait();"
  [=[  if (auto* aBudget = pamat::SweepValidationBudget::Current())
  {
    struct ValidationJob final : JobInterface
    {
      JobInterface& job;
      pamat::SweepValidationBudget* budget;
      ValidationJob(JobInterface& j, pamat::SweepValidationBudget* b) : job(j), budget(b) {}
      void Perform(int index) override
      {
        pamat::SweepValidationBudget::Worker scope(budget);
        job.Perform(index);
      }
    } aJob(theJob, aBudget);
    run(aJob);
    wait();
    return;
  }
  run(theJob);
  wait();]=])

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

