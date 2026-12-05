# OCCT 8.0.1 loses the sign of the U-origin rotation when surface axes reverse.
# For coincident cylinders this can move a boundary by pi and prevent merging.
# Reflection and rotation are independent: measure the rotation in the reference
# surface's oriented XY frame, including when either parameter is mirrored.
set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/TKShHealing/ShapeUpgrade/ShapeUpgrade_UnifySameDomain.cxx")
file(READ "${source}" content)
set(original [=[    if (!X_Reverse && !Y_Reverse)
    {
      gp_Dir DirRef = VdirRefSurf;
      if (!AxisOfRefSurf.Direct())
      {
        DirRef.Reverse();
      }
      anAngle = XdirRefSurf.AngleWithRef(XdirSurfFace, DirRef);
    }
    else
    {
      anAngle = XdirRefSurf.Angle(XdirSurfFace);
    }]=])
set(replacement [=[    // PamatCAD: retain the signed rotation when parameter axes are mirrored.
    gp_Dir DirRef = VdirRefSurf;
    if (!AxisOfRefSurf.Direct())
    {
      DirRef.Reverse();
    }
    anAngle = XdirRefSurf.AngleWithRef(XdirSurfFace, DirRef);]=])
string(FIND "${content}" "${replacement}" patched)
if(NOT patched EQUAL -1)
  return()
endif()
string(FIND "${content}" "${original}" position)
if(position EQUAL -1)
  message(FATAL_ERROR "OCCT unifier source changed; review the signed-frame patch")
endif()
string(REPLACE "${original}" "${replacement}" content "${content}")
file(WRITE "${source}" "${content}")
