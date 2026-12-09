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
if(NOT patched EQUAL -1)
  return()
endif()
string(FIND "${content}" "${original}" position)
if(position EQUAL -1)
  message(FATAL_ERROR "OCCT plane-cylinder chamfer source changed; review the apex patch")
endif()
string(REPLACE "${original}" "${replacement}" content "${content}")
file(WRITE "${source}" "${content}")
