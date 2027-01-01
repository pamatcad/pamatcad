export type { ThreadSettings, ThreadStatus } from "./generated/protocol.js";
export type { FlangePlacement, FlangeReference, SheetRule, ConvertToSolid, RuleOverrides, BaseFlange, EdgeFlange, SheetEdge, Unfold, Refold, BendExtent, BendOverride, BendPosition, BendRelief, Bend, Cutout, CutMode, BendCalculation, BendTableRow, PunchShape, SheetHole, SheetSlot, Punch, SheetRectangularPattern, SheetCircularPattern, SheetMirror, SheetInfo, FlatPattern, FlatBend, SheetExport, SheetDirection, SheetRelief } from "./generated/protocol.js";
export type { HelixRef, HelicalGuide, ConstructionHelix, PitchStation, HelixShape, HelixExtent, Handedness, HelixDefinition, Helix, CoilPath, CoilSection, CoilOrientation, CoilPlacement, Coil, ThreadFit, ThreadEnd, ThreadSize, ThreadFamily, Thread, ThreadSection, ThreadAnnotation } from "./generated/protocol.js";
export type { CamMachine, CamPreset, CamTool, CamFixture, CamSetup, CamHeight, CamTab, CamOperation, CamOverrides, CamStep, CamGroup, CamState, CamSaveSetup, CamSaveStep, CamEdit, CamQuery, CamExport, CamFrame, CamMotion, CamPath, CamSpindle, CamProgram, CamFile, CamAction, CamReference, CamEntry, CamSide, CamKind, CamPurpose, CamGeometry } from "./generated/protocol.js";
export type { Currency, SolidMaterial, MaterialAppearance, MaterialCollection, MaterialSection, MaterialLibrary, MaterialChange, MaterialEdits, PhysicalProperties, PhysicalQuery } from "./generated/protocol.js";
export type { MeasurePick, MeasureGeometry, Measurement } from "./generated/protocol.js";
export type { SpatialTransform, SolidAlign, AlignObjects, AlignGeometry, AlignGuide, AlignMode, AlignReference, AlignSnap, SolidMove, SolidMirror } from "./generated/protocol.js";
export type { RemoveTarget, PartAction, Parts, PartInstance, PartDatum, PartOrigin, MoveSpace } from "./generated/protocol.js";
export { commandCapabilities } from "./generated/protocol.js";
export type { MeshCrossSections, SectionMode, FitMode, FitSelection, FitGeometry, FitGeometryResult } from "./generated/protocol.js";
export { Core } from "./client.js";
export type {
  MeshGenerateRegions, MeshRegenerateRegions, MeshCombineRegions, MeshSplitRegion,
  MeshCreateRegion, MeshReassignTriangles, MeshAssignSurface, MeshRefitRegions, MeshRemoveRegions,
} from "./generated/protocol.js";
export type { MeshRegions, RegionAction, RegionMethod, MeshRecognition, RegionSurface, MeshRegionData, MeshRegion, RegionCircle, MeshSurfaceKind, RegionOrigin } from "./generated/protocol.js";
export type { CutSurface, PinStyle, CutWithPins, SupportOutput, SupportSeparation, SupportSurfaces, SupportCutoffPlane, MembraneSlot, BranchedSlot, BranchDirection, MembraneBottom, BranchedBottom, MembraneSide, BranchedSide, MeshImport, MeshMove, MeshPointsToPlane, MeshPointsToPerpendicularPlane, MeshPointsToParallelPlane, MeshParallelPlanes, MeshPlaneSamples, FittedPlane, MeshTessellate, MeshScaleMultiplier, MeshScaleCoordinates, MeshScaleGuide, MeshScale, MeshCalibrate, MeshDistance, MeshOrient, MeshSimplify, MeshSimplifyMode, MeshDiagnostics, MeshFormat } from "./generated/protocol.js";
export type { ImportSolid, ImportSolidFormat, ImportSolidInputs } from "./generated/protocol.js";
export type { FilletEdge, FilletParameters, FilletRadiusType, FilletChaining, FilletConnection, FilletControlPoint, FilletChain, FilletChainEdge, FilletFeature, FilletPreview, FilletResult } from "./generated/protocol.js";
export type { Shell, ShellWall, ShellDirection, ShellCorners, ShellFeature, ShellPreview, ShellResult } from "./generated/protocol.js";
export type { OffsetFace, OffsetFaceFeature, OffsetFacePreview, OffsetFaceResult } from "./generated/protocol.js";
export type { FeaturePreview, FitDiagnostics, GuideDraft, GuidePanel, GuideSpan, GuideDraftRequest, BodyKind, MeshBoundaryEdge, MeshBoundaryPoint, MeshSurfaceGuide, MeshFitFlatSurface, MeshFitCurvedSurface, MeshGuideNode, MeshFitMethod, MeshFitOffsetMode, CurvedSurfaceInputs, LegacyCurvedSurface, PatchIssue, PatchCondition, SurfacePatch, ExtrudeNormalSource, SurfaceExtrude, SurfaceSweep, SurfaceSweepProfile, SurfaceSweepSection, SurfaceSweepStation, SurfaceSweepParameters, SurfaceRevolve, SurfaceLoft, SurfaceLoftSection, SurfaceTrimCutter, SurfaceTrimMode, SurfaceTrim, SurfaceStitch, SurfaceUnstitch, SurfaceMoveFaces, SurfaceDeleteFaces, SurfaceNormalsMode, SurfaceReverseNormals, SurfaceExtendMode, SurfaceExtendTarget, SurfaceExtend, SurfaceCutByPlane, SurfaceEditControlPoints, SurfaceImport, SurfaceNet, SurfaceGrid, SurfaceFalloff, SurfaceSoftSelection, SurfaceSmoothing, SurfacePoleChange, SurfaceNetInfo, SurfaceProperties } from "./generated/protocol.js";
export type { BooleanMode, SolidBoolean, SplitBody, SplitBodyTool } from "./generated/protocol.js";
export type { ChamferEdge, ChamferEdgeScope, ChamferParameters, ChamferFeature, ChamferPreview, ChamferResult } from "./generated/protocol.js";
export type { ExtrudeFeature } from "./client.js";
export type { BodyProxy, CaptureOptions, ExportOptions, SceneFile } from "./scene.js";
export type { ExportEncoding, ExportMeshQuality, ExportScope, ExportTarget, ShapeFormat, StepSchema } from "./generated/protocol.js";
export { Scene } from "./scene.js";
export { Sketch } from "./sketch.js";
export { Body } from "./solid.js";
export { CoreError, WebSocketTransport } from "./transports/websocket.js";
export type { BatchResults, Method, Parameters, Request, Result, Transport } from "./transport.js";
export type { IntersectSketch, IntersectionSource, PlaneFrame, SketchProxy, SketchRegionProxy, Profiles } from "./generated/protocol.js";
export type { AngleUnit, EvaluatedFormula, Formula, FormulaDimension, FormulaQuantity, FormulaUnit, LengthUnit, SceneUnits, WeightUnit } from "./generated/protocol.js";
export type { TriangleMesh, ProxyFace, ProxyEdge, EdgeRef, BodyRef, CircleParameters, FaceOrigin, FaceRef, FaceProperties, ExtrudeType, ExtrudeStart, ExtrudeExtent, ObjectExtent, SymmetricLength, ExtrudeDirection, ExtrudeMode, ExtrudePreview, TimelineEntry, ExtrudeParameters, LineRef, PlaneRef, ProfileRef, RectangleParameters, RegionRef } from "./generated/protocol.js";


export type { SketchEntityRef, SketchEntity, SketchGeometry, SketchDimension, SketchConstraint, SketchState, SketchSolveStatus, ConstraintKind, ConstraintParameters, DimensionKind, DimensionMode, DimensionParameters, PointParameters, LineParameters, ArcParameters, EllipseParameters, SlotParameters, SplineParameters, DragSketchPointTarget } from "./generated/protocol.js";
export type { ProjectionSource, SketchProjection, VertexRef } from "./generated/protocol.js";
export type { SketchOffset, SketchOffsetMode } from "./generated/protocol.js";

export type { Primitive, GeometryData, RectangleData, CircleData, SketchSupport, TextParameters, SketchCurveEdit, TransformSketchGeometry, ScalarUnit } from "./generated/protocol.js";
export type { BodyVertex, SketchEntityFreedom } from "./generated/protocol.js";
export type { SketchText, SketchTextFrame, TextUpdateParameters } from "./generated/protocol.js";

export type { DimensionAnnotation, AngleBranch, LineDistanceSide, CircularDimensionKind } from "./generated/protocol.js";

export type { ActionHistoryStatus, TimelineStatus, DependencyGraph, DependencyNode, DependencyEdge, CacheBreakdown } from "./generated/protocol.js";

export type { BranchInfo, BranchState, FeatureMetadata, FeatureDiagnostic, RecomputeReport, TimelineAction, TimelineImpact, RelatedFeatures, LogEntry, LogPage } from "./generated/protocol.js";

export type { DocumentParameter, ParameterDraft, ParameterChanges, ParameterTable, ParameterUsage, ParameterRef, FormulaValueRef } from "./generated/protocol.js";

export type { RevolveFeature } from "./client.js";
export type { RevolveParameters, RevolveExtent, RevolveAxis, RevolveLimit, RevolveProfiles, RevolvePreview, RevolveResult, AxisGeometry, GlobalAxis } from "./generated/protocol.js";

export type { SketchPattern, SketchPatternParameters, PatternInstance, PatternDirection, PatternSide, PatternDistanceMode, PatternSideMode, PatternCircularMode, PatternOrientation } from "./generated/protocol.js";

export type { AxisRef, ConstructionAxis, Axes } from "./generated/protocol.js";

export type { SavedArchive, OpenedArchive, SaveScene, OpenScene } from "./generated/protocol.js";

export type { Construction, ConstructionKind, ConstructionPlane, ConstructionPoint, PointRef, PlaneDisplay, ConstructionDefinition, ConstructionGuide, ConstructionGeometry, ConstructionCurve, ConstructionPointInput, ConstructionCircle, ConstructionPath, CreateConstruction, Feature } from "./generated/protocol.js";

export type { SweepFeature } from "./client.js";
export type { SweepParameters, SweepOrientation, SweepSection, SweepPlacement, SweepStation, SweepAlignment, SweepContact, SweepCorrespondence, SweepTransition, SweepPreview, SweepResult } from "./generated/protocol.js";

export type { SolidPattern, SolidPatternLayout, SolidPatternDirection, SolidPatternSources } from "./generated/protocol.js";

export type { Loft, LoftContinuity, LoftEnd, LoftSection, LoftConnection, LoftFeature, LoftPreview, LoftResult } from "./generated/protocol.js";
export type { JointKind, JointPlacement, AssemblyAxis, BallTilt, AssemblyConstraintKind, CollisionMode, AssemblyReach, AssemblyLimit, JointCoordinates, AssemblyReference, ConnectorReference, AssemblyConnector, AssemblyJoint, AssemblyConstraint, AssemblyRigidGroup, AssemblyMotionLink, AssemblyGuidedChain, AssemblyFlexibility, AssemblyPosition, AssemblyCollision, AssemblyMove, DriveCoordinates, AssemblyDrive, AssemblyInterference, AssemblyPair, AssemblyResult } from "./generated/protocol.js";
