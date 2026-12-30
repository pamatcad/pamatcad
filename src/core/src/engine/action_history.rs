use super::{
    branches::DocumentTimeline,
    modeling::ModelingCommand,
    timeline::{SketchEdit, TimelineHistory},
    *,
};
use std::{collections::VecDeque, rc::Rc};

const LIMIT: usize = 100;
const FINISH_SKETCH: &str = "Finish sketch";

pub(super) struct Version {
    scene: Scene,
    document: DocumentTimeline,
    history: Option<TimelineHistory>,
    view: Option<Scene>,
    edit: Option<SketchEdit>,
}

impl Version {
    pub(super) fn histories(&self) -> impl Iterator<Item = &TimelineHistory> {
        self.history.iter().chain(
            self.document
                .branches
                .values()
                .map(|branch| &branch.history),
        )
    }

    fn draft(&self) -> Option<&Sketch> {
        self.view
            .as_ref()
            .unwrap_or(&self.scene)
            .sketches
            .values()
            .find(|sketch| !sketch.data.completed)
    }
}

struct Entry {
    label: &'static str,
    before: Rc<Version>,
    after: Rc<Version>,
    document_changed: bool,
}

struct Gesture {
    owner: u64,
    sketch: String,
    label: Option<&'static str>,
    before: Rc<Version>,
}

#[derive(Default)]
pub(super) struct ActionHistory {
    undo: VecDeque<Entry>,
    redo: Vec<Entry>,
    // Draft edits have their own redo path until a changed draft is published.
    sketch_future: Vec<Entry>,
    gesture: Option<Gesture>,
    sketch_versions: BTreeMap<String, (u64, u64)>,
}

struct Action<'a> {
    scene: &'a str,
    sketch: Option<&'a str>,
    label: &'static str,
    document_changed: bool,
    restore_head: bool,
}

#[cfg(feature = "api-schema")]
impl Request {
    /// Reuse the history description for an upcoming desktop operation.
    pub fn editor_label(&self) -> Option<&'static str> {
        action(self).map(|action| action.label)
    }

    /// Load a proposed operation in the same editor tools as a timeline feature.
    pub fn editor_operation(&self) -> Option<Operation> {
        Some(match self {
            Self::SolidExtrude(input) => input.command.clone().operation(),
            Self::SolidRevolve(input) => input.command.clone().operation(),
            Self::SolidLoft(input) => input.command.clone().operation(),
            Self::SolidSweep(input) => input.command.clone().operation(),
            Self::SolidFillet(input) => input.command.clone().operation(),
            Self::SolidChamfer(input) => input.command.clone().operation(),
            Self::SolidShell(input) => input.command.clone().operation(),
            Self::SolidOffsetFace(input) => input.command.clone().operation(),
            Self::SolidBoolean(input) => input.command.clone().operation(),
            Self::MeshFitFlatSurface(input) => input.command.clone().operation(),
            Self::MeshFitCurvedSurface(input) => input.command.clone().operation(),
            Self::BaseFlange(input) => input.command.clone().operation(),
            Self::EdgeFlange(input) => input.command.clone().operation(),
            Self::Bend(input) => input.command.clone().operation(),
            Self::ConvertToSolid(input) => input.command.clone().operation(),
            Self::Cutout(input) => input.command.clone().operation(),
            Self::SheetHole(input) => input.command.clone().operation(),
            Self::SheetSlot(input) => input.command.clone().operation(),
            Self::Punch(input) => input.command.clone().operation(),
            Self::SheetRectangularPattern(input) => input.command.clone().operation(),
            Self::SheetCircularPattern(input) => input.command.clone().operation(),
            Self::SheetMirror(input) => input.command.clone().operation(),
            Self::Unfold(input) => input.command.clone().operation(),
            Self::Refold(input) => input.command.clone().operation(),
            Self::SurfacePatch(input) => input.command.clone().operation(),
            Self::SurfaceExtrude(input) => input.command.clone().operation(),
            Self::SurfaceSweep(input) => input.command.clone().operation(),
            Self::SurfaceRevolve(input) => input.command.clone().operation(),
            Self::SurfaceLoft(input) => input.command.clone().operation(),
            Self::SurfaceTrim(input) => input.command.clone().operation(),
            Self::SurfaceStitch(input) => input.command.clone().operation(),
            Self::SurfaceUnstitch(input) => input.command.clone().operation(),
            Self::SurfaceMoveFaces(input) => input.command.clone().operation(),
            Self::SurfaceDeleteFaces(input) => input.command.clone().operation(),
            Self::SurfaceReverseNormals(input) => input.command.clone().operation(),
            Self::SurfaceExtend(input) => input.command.clone().operation(),
            Self::SurfaceCutByPlane(input) => input.command.clone().operation(),
            Self::SurfaceEditControlPoints(input) => input.command.clone().operation(),
            Self::SurfaceImport(input) => input.command.clone().operation(),
            Self::SolidSplitBody(input) => input.command.clone().operation(),
            Self::SolidAlign(input) => input.command.clone().operation(),
            Self::SolidMove(input) => input.command.clone().operation(),
            Self::SolidMirror(input) => input.command.clone().operation(),
            Self::SolidPattern(input) => input.command.clone().operation(),
            Self::ConstructionHelix(input) => input.command.clone().operation(),
            Self::SolidCoil(input) => input.command.clone().operation(),
            Self::SolidThread(input) => input.command.clone().operation(),
            Self::SketchIntersect(input) => input.command.clone().operation(),
            Self::ConstructionCreate(input) => input.command.clone().operation(),
            Self::CutWithPins(input) => input.command.clone().operation(),
            Self::MembraneSlot(input) => input.command.clone().operation(),
            Self::BranchedSlot(input) => input.command.clone().operation(),
            Self::MembraneBottom(input) => input.command.clone().operation(),
            Self::BranchedBottom(input) => input.command.clone().operation(),
            Self::MembraneSide(input) => input.command.clone().operation(),
            Self::BranchedSide(input) => input.command.clone().operation(),
            Self::MeshTessellate(input) => input.command.clone().operation(),
            Self::MeshPointsToPlane(input) => input.command.clone().operation(),
            Self::MeshPointsToPerpendicularPlane(input) => input.command.clone().operation(),
            Self::MeshPointsToParallelPlane(input) => input.command.clone().operation(),
            Self::MeshCrossSections(input) => input.command.clone().operation(),
            Self::MeshParallelPlanes(input) => input.command.clone().operation(),
            Self::MeshRegions(input) => input.command.clone().operation(),
            Self::MeshGenerateRegions(input) => input.command.clone().operation(),
            Self::MeshRegenerateRegions(input) => input.command.clone().operation(),
            Self::MeshCombineRegions(input) => input.command.clone().operation(),
            Self::MeshSplitRegion(input) => input.command.clone().operation(),
            Self::MeshCreateRegion(input) => input.command.clone().operation(),
            Self::MeshReassignTriangles(input) => input.command.clone().operation(),
            Self::MeshAssignSurface(input) => input.command.clone().operation(),
            Self::MeshRefitRegions(input) => input.command.clone().operation(),
            Self::MeshRemoveRegions(input) => input.command.clone().operation(),
            Self::MeshSimplify(input) => input.command.clone().operation(),
            Self::MeshOrient(input) => input.command.clone().operation(),
            Self::MeshCalibrate(input) => input.command.clone().operation(),
            Self::MeshScale(input) => input.command.clone().operation(),
            Self::MeshMove(input) => input.command.clone().operation(),
            Self::AssemblyConnector(input) => input.command.clone().operation(),
            Self::AssemblyJoint(input) => input.command.clone().operation(),
            Self::AssemblyConstraint(input) => input.command.clone().operation(),
            Self::AssemblyRigidGroup(input) => input.command.clone().operation(),
            Self::AssemblyMotionLink(input) => input.command.clone().operation(),
            Self::AssemblyGuidedChain(input) => input.command.clone().operation(),
            Self::AssemblyFlexibility(input) => input.command.clone().operation(),
            Self::AssemblyPosition(input) => input.command.clone().operation(),
            Self::AssemblyMove(input) => input.command.clone().operation(),
            Self::AssemblyDrive(input) => input.command.clone().operation(),
            Self::PartApply(input) => input.command.clone().operation(),
            _ => return None,
        })
    }

    /// Identify changes that an editor sharing this engine should display.
    pub fn editor_change(&self) -> Option<(&str, bool)> {
        if let Some(action) = action(self) {
            return Some((action.scene, action.document_changed));
        }
        match self {
            Self::MeshMove(input) if input.preview != Some(true) => Some((&input.command.scene_id, true)),
            Self::MeshImport(input) if input.preview != Some(true) => Some((&input.command.scene_id, true)),
            Self::SceneUndo(input) | Self::SceneRedo(input) | Self::SceneClose(input) => {
                Some((&input.scene_id, false))
            }
            Self::SketchEdit(input)
            | Self::SketchGestureFinish(input)
            | Self::SketchGestureCancel(input) => Some((&input.sketch.scene_id, false)),
            Self::TimelineSeek(input) => Some((&input.scene_id, false)),
            Self::BranchActivate(input) => Some((&input.scene_id, true)),
            Self::TimelineRecompute(input) => Some((&input.scene_id, true)),
            Self::TimelineReplay(input) => Some((&input.scene_id, true)),
            _ => None,
        }
    }
}

fn model_action<'a, C: ModelingCommand>(
    input: &'a ModelingRequest<C>,
    create: &'static str,
    edit: &'static str,
) -> Option<Action<'a>> {
    if input.preview == Some(true) {
        return None;
    }
    Some(Action {
        scene: input.command.scene_id().ok()?,
        sketch: None,
        label: if input.edit_feature.is_some() {
            edit
        } else {
            create
        },
        document_changed: true,
        restore_head: input.edit_feature.is_some(),
    })
}

fn sketch_action<'a>(
    reference: &'a SketchRef,
    label: &'static str,
    document_changed: bool,
) -> Action<'a> {
    Action {
        scene: &reference.scene_id,
        sketch: Some(&reference.id),
        label,
        document_changed,
        restore_head: false,
    }
}

fn action(request: &Request) -> Option<Action<'_>> {
    let (scene, label, document_changed) = match request {
        Request::CamSetup(i) => (&*i.scene_id, "CAM setup", true),
        Request::CamContour(i) => (&*i.scene_id, "Contour", true),
        Request::CamPocket(i) => (&*i.scene_id, "Pocket", true),
        Request::CamEdit(i) => (&*i.scene_id, "Edit CAM sequence", true),
        Request::SceneRemove(input) => (&*input.scene_id, "Remove", true),
        Request::MeshPointsToPlane(input) => return model_action(input, "Points to Plane", "Edit Points to Plane"),
        Request::MeshPointsToPerpendicularPlane(input) => return model_action(input, "Points to Perpendicular Plane", "Edit Points to Perpendicular Plane"),
        Request::MeshPointsToParallelPlane(input) => return model_action(input, "Points to Parallel Plane", "Edit Points to Parallel Plane"),
        Request::MeshCrossSections(input) => return model_action(input, "Cross Sections", "Edit Cross Sections"),
        Request::MeshParallelPlanes(input) => return model_action(input, "Parallel Planes", "Edit Parallel Planes"),
        Request::MeshRegions(input) => return model_action(input, "Regions", "Edit Regions"),
        Request::MeshGenerateRegions(input) => return model_action(input, "Generate Regions", "Edit Generate Regions"),
        Request::MeshRegenerateRegions(input) => return model_action(input, "Regenerate Selected", "Edit Regenerate Selected"),
        Request::MeshCombineRegions(input) => return model_action(input, "Combine Groups", "Edit Combine Groups"),
        Request::MeshSplitRegion(input) => return model_action(input, "Split Group", "Edit Split Group"),
        Request::MeshCreateRegion(input) => return model_action(input, "Create Group", "Edit Create Group"),
        Request::MeshReassignTriangles(input) => return model_action(input, "Reassign Triangles", "Edit Reassign Triangles"),
        Request::MeshAssignSurface(input) => return model_action(input, "Assign Surface", "Edit Assign Surface"),
        Request::MeshRefitRegions(input) => return model_action(input, "Refit Groups", "Edit Refit Groups"),
        Request::MeshRemoveRegions(input) => return model_action(input, "Remove Regions", "Edit Remove Regions"),
        Request::MeshSimplify(input) => return model_action(input, "Simplify Mesh", "Edit Simplify Mesh"),
        Request::MeshOrient(input) => return model_action(input, "Orient", "Edit Orient"),
        Request::MeshCalibrate(input) => return model_action(input, "Calibrate", "Edit Calibrate"),
        Request::MeshScale(input) => return model_action(input, "Scale", "Edit Scale"),
        Request::CutWithPins(input) => return model_action(input, "Cut with Pins", "Edit Cut with Pins"),
        Request::MembraneSlot(input) => return model_action(input, "Membrane Slot Support", "Edit Membrane Slot Support"),
        Request::BranchedSlot(input) => return model_action(input, "Branched Slot Support", "Edit Branched Slot Support"),
        Request::MembraneBottom(input) => return model_action(input, "Membrane Bottom Support", "Edit Membrane Bottom Support"),
        Request::BranchedBottom(input) => return model_action(input, "Branched Bottom Support", "Edit Branched Bottom Support"),
        Request::MembraneSide(input) => return model_action(input, "Membrane Side Support", "Edit Membrane Side Support"),
        Request::BranchedSide(input) => return model_action(input, "Branched Side Support", "Edit Branched Side Support"),
        Request::MeshTessellate(input) => return model_action(input, "Tessellate", "Edit Tessellate"),
        Request::AssemblyConnector(input) => return model_action(input,"Assembly Connector","Edit Connector"),
        Request::AssemblyJoint(input) => return model_action(input,"Assembly Joint","Edit Joint"),
        Request::AssemblyConstraint(input) => return model_action(input,"Assembly Constraint","Edit Constraint"),
        Request::AssemblyRigidGroup(input) => return model_action(input,"Assembly RigidGroup","Edit RigidGroup"),
        Request::AssemblyMotionLink(input) => return model_action(input,"Assembly Motion Link","Edit Motion Link"),
        Request::AssemblyGuidedChain(input) => return model_action(input,"Assembly Guided Chain","Edit Guided Chain"),
        Request::AssemblyFlexibility(input) => return model_action(input,"Assembly Flexibility","Edit Flexibility"),
        Request::AssemblyPosition(input) => return model_action(input,"Assembly Position","Edit Position"),
        Request::AssemblyMove(input) => return model_action(input,"Assembly Move","Edit Move"),
        Request::AssemblyDrive(input) => return model_action(input,"Assembly Drive","Edit Drive"),
        Request::PartApply(input) => return model_action(input,"Part","Edit Part"),
        Request::SolidExtrude(input) => return model_action(input, "Extrude", "Edit Extrude"),
        Request::SolidRevolve(input) => return model_action(input, "Revolve", "Edit Revolve"),
        Request::SolidLoft(input) => return model_action(input, "Loft", "Edit Loft"),
        Request::ConstructionHelix(input) => return model_action(input, "Helix", "Edit Helix"),
            Request::SolidCoil(input) => return model_action(input, "Coil", "Edit Coil"),
            Request::SolidThread(input) => return model_action(input, "Thread", "Edit Thread"),
            Request::SolidSweep(input) => return model_action(input, "Sweep", "Edit Sweep"),
        Request::SolidFillet(input) => return model_action(input, "Fillet", "Edit Fillet"),
        Request::SolidShell(input) => return model_action(input, "Shell", "Edit Shell"),
        Request::SolidOffsetFace(input) => return model_action(input, "Offset Face", "Edit Offset Face"),
        Request::SolidBoolean(input) => return model_action(input, "Boolean", "Edit Boolean"),
        Request::MeshFitFlatSurface(input) => return model_action(input, "Fit Flat Surface", "Edit Fit Flat Surface"),
        Request::MeshFitCurvedSurface(input) => return model_action(input, "Fit Curved Surface", "Edit Fit Curved Surface"),
        Request::BaseFlange(input) => return model_action(input, "Base Flange", "Edit Base Flange"),
        Request::EdgeFlange(input) => return model_action(input, "Edge Flange", "Edit Edge Flange"),
        Request::Bend(input) => return model_action(input, "Bend", "Edit Bend"),
        Request::ConvertToSolid(input) => return model_action(input, "Convert to Solid", "Edit Convert to Solid"),
        Request::Cutout(input) => return model_action(input, "Cutout", "Edit Cutout"),
        Request::SheetHole(input) => return model_action(input, "Hole", "Edit Hole"),
        Request::SheetSlot(input) => return model_action(input, "Slot", "Edit Slot"),
        Request::Punch(input) => return model_action(input, "Punch", "Edit Punch"),
        Request::SheetRectangularPattern(input) => return model_action(input, "Rectangular Pattern", "Edit Rectangular Pattern"),
        Request::SheetCircularPattern(input) => return model_action(input, "Circular Pattern", "Edit Circular Pattern"),
        Request::SheetMirror(input) => return model_action(input, "Mirror", "Edit Mirror"),
        Request::Unfold(input) => return model_action(input, "Unfold", "Edit Unfold"),
        Request::Refold(input) => return model_action(input, "Refold", "Edit Refold"),
        Request::SurfacePatch(input) => return model_action(input, "Surface Patch", "Edit Surface Patch"),
        Request::SurfaceExtrude(input) => return model_action(input, "Surface Extrude", "Edit Surface Extrude"),
        Request::SurfaceSweep(input) => return model_action(input, "Surface Sweep", "Edit Surface Sweep"),
        Request::SurfaceRevolve(input) => return model_action(input, "Surface Revolve", "Edit Surface Revolve"),
        Request::SurfaceLoft(input) => return model_action(input, "Surface Loft", "Edit Surface Loft"),
        Request::SurfaceTrim(input) => return model_action(input, "Surface Trim", "Edit Surface Trim"),
        Request::SurfaceStitch(input) => return model_action(input, "Surface Stitch", "Edit Surface Stitch"),
        Request::SurfaceUnstitch(input) => return model_action(input, "Surface Unstitch", "Edit Surface Unstitch"),
        Request::SurfaceMoveFaces(input) => return model_action(input, "Move Faces", "Edit Move Faces"),
        Request::SurfaceDeleteFaces(input) => return model_action(input, "Delete Faces", "Edit Delete Faces"),
        Request::SurfaceReverseNormals(input) => return model_action(input, "Surface Reverse Normals", "Edit Surface Reverse Normals"),
        Request::SurfaceExtend(input) => return model_action(input, "Surface Extend", "Edit Surface Extend"),
        Request::SurfaceCutByPlane(input) => return model_action(input, "Surface Cut By Plane", "Edit Surface Cut By Plane"),
        Request::SurfaceEditControlPoints(input) => return model_action(input, "Surface Edit Control Points", "Edit Surface Edit Control Points"),
        Request::SurfaceImport(input) => return model_action(input, "Surface Import", "Edit Surface Import"),
        Request::SolidSplitBody(input) => return model_action(input, "Split Body", "Edit Split Body"),
        Request::SolidChamfer(input) => return model_action(input, "Chamfer", "Edit Chamfer"),
        Request::SolidImport(input) => (&*input.scene_id, "Import Solid", true),
        Request::SolidAlign(input) => return model_action(input, "Align", "Edit Align"),
        Request::SolidMove(input) => return model_action(input, "Move", "Edit Move"),
        Request::SolidMirror(input) => return model_action(input, "Mirror", "Edit Mirror"),
        Request::SolidPattern(input) => return model_action(input, "Pattern", "Edit Pattern"),
        Request::SketchIntersect(input) => return model_action(input, "Intersect Sketch", "Edit Intersect Sketch"),
        Request::ConstructionCreate(input) => {
            return model_action(
                input,
                "Create construction geometry",
                "Edit construction geometry",
            )
        }
        Request::SketchCreate(input) => (input.plane.scene_id(), "Create sketch", false),
        Request::ConstructionResize(input) => {
            (&*input.plane.scene_id, "Resize construction plane", true)
        }
        Request::ParametersChange(input) if !input.preview => {
            (&*input.scene_id, "Change parameters", true)
        }
        Request::BranchCreate(input) => (&*input.scene_id, "Create branch", true),
        Request::TimelineMutation(input) if input.apply => {
            (&*input.scene_id, "Change timeline", true)
        }
        Request::BodySetMaterial(input) => (&*input.body.scene_id, "Change material", true),
        Request::FeatureMetadataUpdate(input) => {
            (&*input.scene_id, "Change feature properties", true)
        }
        Request::PrimitiveAdd(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Draw sketch geometry", false))
        }
        Request::SketchTextUpdate(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Edit sketch text", false))
        }
        Request::SketchTextExplode(input) => {
            return Some(sketch_action(&input.sketch, "Explode sketch text", false))
        }
        Request::SketchFitGeometry(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Fit Geometry", false))
        }
        Request::SketchPatternAdd(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Add sketch pattern", false))
        }
        Request::SketchPatternUpdate(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Edit sketch pattern", false))
        }
        Request::SketchComplete(input) => {
            return Some(sketch_action(&input.sketch, FINISH_SKETCH, true))
        }
        Request::SketchCancel(input) => {
            return Some(sketch_action(&input.sketch, "Cancel sketch", false))
        }
        Request::SketchSettings(input) => {
            return Some(sketch_action(
                &input.sketch,
                "Change sketch settings",
                false,
            ))
        }
        Request::SketchRecompute(input) => {
            return Some(sketch_action(&input.sketch, "Recompute sketch", false))
        }
        Request::SketchConstraintAdd(input) => {
            return Some(sketch_action(&input.sketch, "Add sketch constraint", false))
        }
        Request::SketchDimensionAdd(input) => {
            return Some(sketch_action(&input.sketch, "Add sketch dimension", false))
        }
        Request::SketchDimensionUpdate(input) => {
            return Some(sketch_action(
                &input.sketch,
                "Change sketch dimension",
                false,
            ))
        }
        Request::SketchRemove(input) => {
            return Some(sketch_action(&input.sketch, "Remove sketch items", false))
        }
        Request::SketchModifyCurves(input) if input.preview != Some(true) => {
            return Some(sketch_action(&input.sketch, "Modify sketch curves", false))
        }
        Request::SketchTransform(input) if input.preview != Some(true) => {
            return Some(sketch_action(
                &input.sketch,
                "Transform sketch geometry",
                false,
            ))
        }
        Request::SketchConstruction(input) => {
            return Some(sketch_action(
                &input.sketch,
                "Change sketch line type",
                false,
            ))
        }
        Request::SketchProject(input) => {
            return Some(sketch_action(&input.sketch, "Project geometry", false))
        }
        Request::SketchSplineJoin(input) => {
            return Some(sketch_action(&input.sketch, "Join splines", false))
        }
        Request::SketchSplineHandleMode(input) => {
            return Some(sketch_action(&input.sketch, "Change spline handle", false))
        }
        Request::SketchSupportUpdate(input) => {
            return Some(sketch_action(&input.sketch, "Change sketch support", false))
        }
        Request::SketchDrag(input) => {
            let reference = match input {
                DragSketchGeometry::Point(input) => &input.sketch,
                DragSketchGeometry::Spline { sketch, .. }
                | DragSketchGeometry::Line { sketch, .. }
                | DragSketchGeometry::Circle { sketch, .. }
                | DragSketchGeometry::Curve { sketch, .. } => sketch,
            };
            return Some(sketch_action(reference, "Move sketch geometry", false));
        }
        _ => return None,
    };
    Some(Action {
        scene,
        sketch: None,
        label,
        document_changed,
        restore_head: false,
    })
}

fn equal_sketches(a: &Sketch, b: &Sketch) -> bool {
    let comparable = |sketch: &Sketch| {
        let mut state = sketch.state();
        state.revision = 0;
        serde_json::to_value(state).expect("serializable sketch state")
    };
    comparable(a) == comparable(b)
}

fn equal_drafts(before: &Version, after: &Version) -> bool {
    match (before.draft(), after.draft()) {
        (Some(a), Some(b)) => equal_sketches(a, b),
        (None, None) => true,
        _ => false,
    }
}

fn matching_finish(entries: &[Entry], draft: &Sketch) -> bool {
    entries.last().is_some_and(|entry| {
        entry.label == FINISH_SKETCH
            && entry
                .before
                .draft()
                .is_some_and(|saved| equal_sketches(saved, draft))
    })
}

impl Engine {
    fn action_version(&self, id: &str) -> Option<Rc<Version>> {
        let mut document = self.timelines.get(id)?.clone();
        document.log.clear();
        Some(Rc::new(Version {
            scene: self.scenes.get(id)?.clone(),
            document,
            history: self.histories.get(id).cloned(),
            view: self.timeline_views.get(id).cloned(),
            edit: self.sketch_edits.get(id).cloned(),
        }))
    }

    pub(super) fn action_versions(&self) -> impl Iterator<Item = &Version> {
        self.action_histories
            .values()
            .flat_map(|history| {
                history
                    .undo
                    .iter()
                    .chain(&history.redo)
                    .chain(&history.sketch_future)
                    .flat_map(|entry| [entry.before.as_ref(), entry.after.as_ref()])
                    .chain(
                        history
                            .gesture
                            .iter()
                            .map(|gesture| gesture.before.as_ref()),
                    )
            })
            .chain(self.action_before.as_deref())
    }

    fn action_status(&self, id: &str, document_changed: bool) -> Result<ActionHistoryStatus> {
        let scene = self.scene(id)?;
        let history = self.action_histories.get(id);
        Ok(ActionHistoryStatus {
            undo: history.and_then(|h| h.undo.back()).map(|e| e.label.into()),
            redo: history.and_then(|h| h.redo.last()).map(|e| e.label.into()),
            active_sketch: scene
                .sketches
                .values()
                .find(|s| !s.data.completed)
                .map(|s| s.data.clone()),
            document_changed,
        })
    }

    fn record_action(
        &mut self,
        id: &str,
        before: Rc<Version>,
        label: &'static str,
        document_changed: bool,
    ) {
        let after = self.action_version(id).expect("existing document");
        if !document_changed && equal_drafts(&before, &after) {
            return;
        }
        let history = self.action_histories.entry(id.into()).or_default();
        for draft in [before.draft(), after.draft()].into_iter().flatten() {
            let (id, revision) = history
                .sketch_versions
                .entry(draft.data.id.clone())
                .or_default();
            *id = (*id).max(draft.next_id);
            *revision = (*revision).max(draft.revision);
        }
        let editing_same_draft = !document_changed
            && before
                .draft()
                .zip(after.draft())
                .is_some_and(|(a, b)| a.data.id == b.data.id);
        if !editing_same_draft {
            history.sketch_future.clear();
        } else if history.sketch_future.is_empty()
            && matching_finish(&history.redo, before.draft().unwrap())
        {
            history.sketch_future = std::mem::take(&mut history.redo);
        }
        history.redo.clear();
        history.undo.push_back(Entry {
            label,
            before,
            after,
            document_changed,
        });
        if history.undo.len() + history.sketch_future.len() > LIMIT {
            history.undo.pop_front();
        }
        self.trim_cache();
    }

    fn restore_action_version(&mut self, id: &str, version: &Version) {
        let mut document = version.document.clone();
        let current = &self.timelines[id];
        document.revision = current.revision + 1;
        document.log = current.log.clone();
        document.sequence = current.sequence;
        self.timelines.insert(id.into(), document);
        self.scenes.insert(id.into(), version.scene.clone());
        self.histories.remove(id);
        if let Some(history) = &version.history {
            self.histories.insert(id.into(), history.clone());
        }
        self.timeline_views.remove(id);
        if let Some(view) = &version.view {
            self.timeline_views.insert(id.into(), view.clone());
        }
        self.sketch_edits.remove(id);
        if let Some(edit) = &version.edit {
            self.sketch_edits.insert(id.into(), edit.clone());
        }
        if let Some(draft) = (if version.view.is_some() {
            self.timeline_views.get_mut(id)
        } else {
            self.scenes.get_mut(id)
        })
        .and_then(|scene| scene.sketches.values_mut().find(|s| !s.data.completed))
        {
            let (next_id, revision) = self
                .action_histories
                .get_mut(id)
                .unwrap()
                .sketch_versions
                .entry(draft.data.id.clone())
                .or_default();
            draft.next_id = draft.next_id.max(*next_id);
            *revision = draft.revision.max(*revision) + 1;
            draft.revision = *revision;
        }
        self.invalidate_previews(id);
    }

    fn travel_actions(&mut self, id: &str, redo: bool) -> Result<ActionHistoryStatus> {
        self.scene(id)?;
        if self
            .action_histories
            .get(id)
            .is_some_and(|h| h.gesture.is_some())
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Finish or cancel the sketch gesture first",
            ));
        }
        let history = self.action_histories.entry(id.into()).or_default();
        let entry = if redo {
            history.redo.pop()
        } else {
            history.undo.pop_back()
        };
        let Some(entry) = entry else {
            return self.action_status(id, false);
        };
        self.restore_action_version(id, if redo { &entry.after } else { &entry.before });
        let changed = entry.document_changed;
        let history = self.action_histories.get_mut(id).unwrap();
        if changed
            || self.scenes[id].sketches.values().all(|s| s.data.completed)
                && !self.sketch_edits.contains_key(id)
        {
            history.sketch_future.clear();
        }
        if redo {
            history.undo.push_back(entry);
        } else {
            history.redo.push(entry);
        }
        self.trim_cache();
        self.action_status(id, changed)
    }

    fn finish_from_history(&mut self, reference: &SketchRef) -> Result<Option<SketchData>> {
        let id = &reference.scene_id;
        let Some(history) = self.action_histories.get(id) else {
            return Ok(None);
        };
        if history.redo.is_empty() && history.sketch_future.is_empty() {
            return Ok(None);
        }
        let draft = self.sketch(reference)?;
        if draft.data.completed {
            return Ok(None);
        }
        let use_future = matching_finish(&history.sketch_future, draft);
        if !use_future && !matching_finish(&history.redo, draft) {
            return Ok(None);
        }
        if use_future {
            let history = self.action_histories.get_mut(id).unwrap();
            history.redo = std::mem::take(&mut history.sketch_future);
        }
        self.travel_actions(id, true)?;
        Ok(Some(self.sketch(reference)?.data.clone()))
    }

    fn begin_action_gesture(&mut self, session: u64, reference: &SketchRef) -> Result<()> {
        self.require_sketch_writable(reference)?;
        self.sketch(reference)?.ensure_editable()?;
        let before = self
            .action_version(&reference.scene_id)
            .expect("existing document");
        let history = self
            .action_histories
            .entry(reference.scene_id.clone())
            .or_default();
        if history.gesture.is_some() {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "A sketch gesture is already active",
            ));
        }
        history.gesture = Some(Gesture {
            owner: session,
            sketch: reference.id.clone(),
            label: None,
            before,
        });
        Ok(())
    }

    fn end_action_gesture(
        &mut self,
        session: u64,
        reference: &SketchRef,
        cancel: bool,
    ) -> Result<()> {
        let id = &reference.scene_id;
        let history = self
            .action_histories
            .get_mut(id)
            .ok_or_else(|| CoreError::new(ErrorCode::InvalidState, "No active sketch gesture"))?;
        if !history
            .gesture
            .as_ref()
            .is_some_and(|g| g.owner == session && g.sketch == reference.id)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "No active sketch gesture for this session",
            ));
        }
        let gesture = history.gesture.take().unwrap();
        if cancel {
            self.restore_action_version(id, &gesture.before);
        } else if let Some(label) = gesture.label {
            self.record_action(id, gesture.before, label, false);
        }
        Ok(())
    }

    pub(super) fn cancel_session_gestures(&mut self, session: u64) {
        let refs: Vec<_> = self
            .action_histories
            .iter()
            .filter_map(|(id, h)| {
                let gesture = h.gesture.as_ref().filter(|g| g.owner == session)?;
                Some(SketchRef {
                    scene_id: id.clone(),
                    id: gesture.sketch.clone(),
                })
            })
            .collect();
        for reference in refs {
            let _ = self.end_action_gesture(session, &reference, true);
        }
    }

    pub(super) fn execute_with_history(
        &mut self,
        session: u64,
        request: Request,
        progress: Option<super::OpenProgress>,
    ) -> Result<Response> {
        match request {
            Request::SceneOpen(input) => return self.open_archive(input, progress).map(Response::SceneOpen),
            Request::SceneHistoryStatus(input) => {
                return self
                    .action_status(&input.scene_id, false)
                    .map(Response::SceneHistoryStatus)
            }
            Request::SceneUndo(input) => {
                return self
                    .travel_actions(&input.scene_id, false)
                    .map(Response::SceneUndo)
            }
            Request::SceneRedo(input) => {
                return self
                    .travel_actions(&input.scene_id, true)
                    .map(Response::SceneRedo)
            }
            Request::SketchGestureBegin(input) => {
                return self
                    .begin_action_gesture(session, &input.sketch)
                    .map(Response::SketchGestureBegin)
            }
            Request::SketchGestureFinish(input) => {
                return self
                    .end_action_gesture(session, &input.sketch, false)
                    .map(Response::SketchGestureFinish)
            }
            Request::SketchGestureCancel(input) => {
                return self
                    .end_action_gesture(session, &input.sketch, true)
                    .map(Response::SketchGestureCancel)
            }
            _ => {}
        }
        let Some(action) = action(&request) else {
            return self.dispatch(session, request);
        };
        if let Some(gesture) = self
            .action_histories
            .get(action.scene)
            .and_then(|h| h.gesture.as_ref())
        {
            if gesture.owner != session
                || action.sketch != Some(&gesture.sketch)
                || action.document_changed
                || matches!(request, Request::SketchCancel(_))
            {
                return Err(CoreError::new(
                    ErrorCode::InvalidState,
                    "Finish or cancel the sketch gesture first",
                ));
            }
            let (id, label) = (action.scene.to_owned(), action.label);
            let result = self.dispatch(session, request);
            if result.is_ok() {
                self.action_histories
                    .get_mut(&id)
                    .unwrap()
                    .gesture
                    .as_mut()
                    .unwrap()
                    .label
                    .get_or_insert(label);
            }
            return result;
        }
        if let Request::SketchComplete(input) = &request {
            if let Some(sketch) = self.finish_from_history(&input.sketch)? {
                return Ok(Response::SketchComplete(sketch));
            }
        }
        let (id, label, changed, restore_head) = (
            action.scene.to_owned(),
            action.label,
            action.document_changed,
            action.restore_head,
        );
        self.action_before = self.action_version(&id);
        if restore_head {
            if let Some(before) = &mut self.action_before {
                Rc::get_mut(before).expect("newly captured version").view = None;
            }
        }
        let result = self.dispatch(session, request);
        let before = self.action_before.take();
        if let (Ok(_), Some(before)) = (&result, before) {
            let unchanged_feature = restore_head
                && serde_json::to_value(&before.document.operations).ok()
                    == serde_json::to_value(&self.timelines[&id].operations).ok();
            if !unchanged_feature {
                self.record_action(&id, before, label, changed);
            }
        }
        result
    }
}
