# OCCT 8.0.1 guide laws: use supported D0 evaluation, retain the guide point
# for automatic sizing, and keep the same contact branch between stations.
function(pamat_patch relative original replacement)
  set(source "${OCCT_SOURCE}/src/ModelingAlgorithms/${relative}")
  file(READ "${source}" content)
  string(FIND "${content}" "${replacement}" patched)
  if(NOT patched EQUAL -1)
    return()
  endif()
  string(FIND "${content}" "${original}" position)
  if(position EQUAL -1)
    message(FATAL_ERROR "OCCT source changed; review guide patch: ${relative}")
  endif()
  string(REPLACE "${original}" "${replacement}" content "${content}")
  file(WRITE "${source}" "${content}")
endfunction()
# Contact has no D1/D2 implementation; AC D2 also has an incorrect binormal.
pamat_patch("TKBool/BRepFill/BRepFill_PipeShell.cxx"
  "if (myTrihedron == GeomFill_IsDiscreteTrihedron)"
  [=[if (myTrihedron == GeomFill_IsDiscreteTrihedron
      || myTrihedron == GeomFill_IsGuideAC || myTrihedron == GeomFill_IsGuidePlan
      || myTrihedron == GeomFill_IsGuideACWithContact
      || myTrihedron == GeomFill_IsGuidePlanWithContact)]=])
pamat_patch("TKGeomAlgo/GeomFill/GeomFill_GuideTrihedronPlan.cxx"
  "Pprime = myTrimG->Value(Res); // pt sur courbe guide"
  "Pprime = myTrimG->Value(Res); // pt sur courbe guide\n    myCurPointOnGuide = Pprime;")
# Several section/guide intersections can have effectively zero distance.
# Selecting by floating-point distance alone randomly flips contact rotations.
pamat_patch("TKGeomAlgo/GeomFill/GeomFill_LocationGuide.cxx"
  [=[      double MinDist = RealLast();
      int    jref    = 0;
      for (int j = 1; j <= DistMini.NbExt(); j++)
      {
        double aDist = DistMini.SquareDistance(j);
        if (aDist < MinDist)
        {
          MinDist = aDist;
          jref    = j;
        }
      }]=]
  [=[      double MinDist = RealLast(), MinAngle = RealLast();
      int jref = 0;
      for (int j = 1; j <= DistMini.NbExt(); j++)
      {
        const double aDist = DistMini.SquareDistance(j);
        Extrema_POnCurv candidateCurve;
        Extrema_POnSurf candidateSurface;
        DistMini.Points(j, candidateCurve, candidateSurface);
        double angle, section;
        candidateSurface.Parameter(angle, section);
        InGoodPeriod(CurAngle, 2 * M_PI, angle);
        const double difference = std::abs(angle - CurAngle);
        if (aDist < MinDist - Precision::SquareConfusion()
            || (std::abs(aDist - MinDist) <= Precision::SquareConfusion()
                && difference < MinAngle))
        {
          MinDist = aDist;
          MinAngle = difference;
          jref = j;
        }
      }]=])
# The root solver can terminate at a minimum without reaching contact.
pamat_patch("TKGeomAlgo/GeomFill/GeomFill_LocationGuide.cxx"
  "    if (Result.IsDone())"
  "    math_Vector residual(1, 3);\n    if (Result.IsDone() && E.Value(Result.Root(), residual) && residual.Norm() <= 10 * Precision::Confusion())")
