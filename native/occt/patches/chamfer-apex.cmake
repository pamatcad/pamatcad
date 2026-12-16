# OCCT 8.0.2 leaves the plane UV of a collapsed chamfer contact unset.
# SplitKPart classifies that UV before trimming the cone at its apex.
set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/TKFillet/ChFiKPart/ChFiKPart_ComputeData_ChPlnCyl.cxx")
file(READ "${source}" content)
set(original [=[    GCir2dPln = new Geom2d_Circle(cir2dPln);
  }

  // pcurve on the chamfer]=])
set(replacement [=[    GCir2dPln = new Geom2d_Circle(cir2dPln);
  }
  else if (plandab)
  {
    Data->Set2dPoints(pt2dPln, pt2dPln, Data->Get2dPoints(true, 2), Data->Get2dPoints(false, 2));
  }
  else
  {
    Data->Set2dPoints(Data->Get2dPoints(true, 1), Data->Get2dPoints(false, 1), pt2dPln, pt2dPln);
  }

  // pcurve on the chamfer]=])
string(FIND "${content}" "${replacement}" patched)
if(patched EQUAL -1)
  string(FIND "${content}" "${original}" position)
  if(position EQUAL -1)
    message(FATAL_ERROR "OCCT plane-cylinder chamfer source changed; review the apex patch")
  endif()
  string(REPLACE "${original}" "${replacement}" content "${content}")
endif()
set(notice "// Modified by PamatCAD on 2026-12-09 to set the plane UV at a chamfer apex.\n")
string(FIND "${content}" "${notice}" marked)
if(marked EQUAL -1)
  string(PREPEND content "${notice}")
endif()
if(patched EQUAL -1 OR marked EQUAL -1)
  file(WRITE "${source}" "${content}")
endif()
