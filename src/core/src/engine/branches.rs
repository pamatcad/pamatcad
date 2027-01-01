use super::*;
use std::collections::{BTreeSet, VecDeque};

#[derive(Clone)]
pub(super) struct Branch {
    pub info: BranchInfo,
    pub scene: Scene,
    pub history: timeline::TimelineHistory,
    pub cursor: usize,
}
#[derive(Clone)]
pub(super) struct DocumentTimeline {
    pub cam: std::rc::Rc<CamState>,
    pub active: String,
    pub revision: u64,
    pub branches: BTreeMap<String, Branch>,
    // Definitions are shared; each branch's scene/history stores evaluated results.
    pub sketches: BTreeMap<String, Sketch>,
    pub parameters: BTreeMap<String, DocumentParameter>,
    pub operations: BTreeMap<String, Operation>,
    pub default_material: SolidMaterial,
    pub materials: BTreeMap<String, SolidMaterial>,
    pub metadata: BTreeMap<String, FeatureMetadata>,
    // Retain both sequences when objects are removed or converted.
    pub body_numbers: BTreeMap<String, usize>,
    pub surface_numbers: BTreeMap<String, usize>,
    pub log: VecDeque<LogEntry>,
    pub sequence: u32,
}
impl DocumentTimeline {
    pub(super) fn number_outputs<'a>(&mut self, features: impl Iterator<Item = &'a Feature> + Clone) {
        for (solid, numbers) in [(true, &mut self.body_numbers), (false, &mut self.surface_numbers)] {
            let mut new: Vec<_> = features.clone()
                .flat_map(|f| if solid { &f.new_solids } else { &f.new_surfaces })
                .filter(|b| !numbers.contains_key(&b.id)).collect();
            // IDs are allocated monotonically, including for multi-output features.
            new.sort_by_key(|b| b.id.rsplit('-').next().and_then(|n| n.parse::<u64>().ok()));
            for body in new {
                let number = numbers.len() + 1;
                numbers.entry(body.id.clone()).or_insert(number);
            }
        }
    }

    pub fn new(scene: Scene) -> Self {
        let branch = Branch {
            info: BranchInfo {
                id: "main".into(),
                name: "Main".into(),
                parent: None,
                fork: None,
                state: BranchState::UpToDate,
                changed: vec![],
                entries: vec![],
                diagnostics: vec![],
            },
            scene,
            history: Default::default(),
            cursor: 0,
        };
        Self {
            cam: Default::default(),
            active: "main".into(),
            revision: 0,
            branches: BTreeMap::from([("main".into(), branch)]),
            sketches: BTreeMap::new(),
            parameters: BTreeMap::new(),
            operations: BTreeMap::new(),
            default_material: SolidMaterial::default(),
            materials: BTreeMap::new(),
            metadata: BTreeMap::new(),
            body_numbers: BTreeMap::new(),
            surface_numbers: BTreeMap::new(),
            log: VecDeque::new(),
            sequence: 0,
        }
    }
}
impl Engine {
    pub(super) fn evaluation_cursor(&self, id: &str, branch: &str) -> usize {
        let doc = &self.timelines[id];
        if doc.active == branch {
            self.timeline_views.get(id).map_or(self.scenes[id].timeline.len(), |s| s.timeline.len())
        } else {
            doc.branches[branch].cursor
        }
    }
    pub(super) fn sync_active_branch(&mut self, id: &str) {
        let Some(doc) = self.timelines.get_mut(id) else {
            return;
        };
        let scene = &self.scenes[id];
        doc.number_outputs(scene.features.values().map(|f| &f.data));
        let branch = doc.branches.get_mut(&doc.active).unwrap();
        branch.scene = scene.clone();
        branch.history = self.histories.get(id).cloned().unwrap_or_default();
        branch.info.entries = scene.timeline.clone();
        branch.cursor = self
            .timeline_views
            .get(id)
            .map_or(scene.timeline.len(), |view| view.timeline.len());
        for (id, sketch) in &scene.sketches {
            if sketch.data.completed && !doc.sketches.contains_key(id) && scene.timeline.iter().any(|entry|matches!(entry,TimelineEntry::Sketch {id:source} if source==id)) {
                doc.sketches
                    .entry(id.clone())
                    .or_insert_with(|| sketch.clone());
            }
        }
        for (id, feature) in &scene.features {
            doc.operations
                .entry(id.clone())
                .or_insert_with(|| feature.data.operation.clone());
        }
        doc.revision += 1;
    }
    pub(super) fn log_timeline(
        &mut self,
        scene: &str,
        branch: &str,
        feature: Option<&str>,
        level: &str,
        message: impl Into<String>,
    ) {
        if self.suppress_timeline_log {
            return;
        }
        let Some(doc) = self.timelines.get_mut(scene) else {
            return;
        };
        doc.sequence += 1;
        doc.log.push_back(LogEntry {
            sequence: doc.sequence,
            branch: branch.into(),
            feature: feature.map(str::to_owned),
            level: level.into(),
            message: message.into().replace(['\n', '\r'], " "),
        });
        while doc.log.len() > 10_000 {
            doc.log.pop_front();
        }
    }
    pub(super) fn read_log(&self, input: LogQuery) -> Result<LogPage> {
        self.scene(&input.scene_id)?;
        let doc = &self.timelines[&input.scene_id];
        Ok(LogPage {
            next: doc.sequence,
            truncated: doc
                .log
                .front()
                .is_some_and(|e| input.after.saturating_add(1) < e.sequence),
            entries: doc
                .log
                .iter()
                .filter(|e| e.sequence > input.after)
                .cloned()
                .collect(),
        })
    }
    pub(super) fn branch_definitions(&self, id: &str, branch: &str) -> Result<Scene> {
        self.scene(id)?;
        let doc = &self.timelines[id];
        let branch = doc
            .branches
            .get(branch)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Branch does not exist"))?;
        let mut scene = branch.scene.clone();
        scene.timeline = branch.info.entries.clone();
        scene.parameters = doc.parameters.clone();
        for entry in &scene.timeline {
            match entry {
                TimelineEntry::Sketch { id } => {
                    if let Some(definition) = doc.sketches.get(id) {
                        scene.sketches.insert(id.clone(), definition.clone());
                    }
                }
                TimelineEntry::Extrude { id } | TimelineEntry::Revolve { id } | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet { id } | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
                    | TimelineEntry::MeshGenerateRegions {id}
                    | TimelineEntry::MeshRegenerateRegions {id}
                    | TimelineEntry::MeshCombineRegions {id}
                    | TimelineEntry::MeshSplitRegion {id}
                    | TimelineEntry::MeshCreateRegion {id}
                    | TimelineEntry::MeshReassignTriangles {id}
                    | TimelineEntry::MeshAssignSurface {id}
                    | TimelineEntry::MeshRefitRegions {id}
                    | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id, .. } => {
                    if let Some(definition) = doc.operations.get(id) {
                        if let Some(feature) = scene.features.get_mut(id) {
                            std::rc::Rc::make_mut(feature).data.operation = definition.clone();
                        }
                    }
                }
                TimelineEntry::Branch { .. } => {}
            }
        }
        scene
            .sketches
            .retain(|id, _| scene.timeline.iter().any(|e| e.id() == id));
        scene
            .features
            .retain(|id, _| scene.timeline.iter().any(|e| e.id() == id));
        Ok(scene)
    }
    pub(super) fn branch_graph(&self, input: DependencyQuery) -> Result<DependencyGraph> {
        self.scene(&input.scene_id)?;
        let doc = &self.timelines[&input.scene_id];
        let branch = input.branch.as_deref().unwrap_or(&doc.active);
        let mut graph = Self::graph_for_scene(&self.branch_definitions(&input.scene_id, branch)?, Some(&doc.branches[branch].history));
        for node in &mut graph.nodes {
            if let Some(metadata) = doc.metadata.get(&node.id) {
                if let Some(name) = &metadata.name {
                    node.label = name.clone();
                }
            }
            if node.kind == "branch" {
                if let Some(branch) = doc.branches.get(&node.id) {
                    node.label = branch.info.name.clone();
                }
            }
            if node.kind == "sketch" {
                node.diagnostics
                    .retain(|d| !d.starts_with("Sketch support"));
                if let Some(sketch) = doc.branches[branch].scene.sketches.get(&node.id) {
                    node.diagnostics
                        .extend(sketch.status.warnings.iter().cloned());
                    node.diagnostics.extend(
                        sketch
                            .projections
                            .values()
                            .filter_map(|p| p.warning.clone()),
                    );
                }
            }
            for diagnostic in doc.branches[branch]
                .info
                .diagnostics
                .iter()
                .filter(|d| d.feature == node.id)
            {
                node.diagnostics.push(diagnostic.message.clone());
            }
            node.diagnostics.sort();
            node.diagnostics.dedup();
        }
        Ok(graph)
    }
    fn require_idle_timeline(&self, id: &str) -> Result<()> {
        let scene = self.scene(id)?;
        if self.sketch_edits.contains_key(id)
            || scene.sketches.values().any(|s| !s.data.completed)
            || self.previews.keys().any(|(_, s)| s == id)
            || self.sketch_previews.keys().any(|(_, s)| s == id)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Finish or cancel the active edit or preview first",
            ));
        }
        Ok(())
    }
    pub(super) fn create_branch(&mut self, input: BranchCreate) -> Result<BranchInfo> {
        self.require_idle_timeline(&input.scene_id)?;
        let doc = &self.timelines[&input.scene_id];
        let name = input.name.trim();
        if name.is_empty() || doc.branches.values().any(|b| b.info.name == name) {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Branch name must be nonempty and unique",
            ));
        }
        let parent = doc.active.clone();
        let after = match &input.after {
            None => 0,
            Some(id) => {
                self.scenes[&input.scene_id]
                    .timeline
                    .iter()
                    .position(|e| e.id() == id)
                    .ok_or_else(|| {
                        CoreError::new(ErrorCode::NotFound, "Branch point does not exist")
                    })?
                    + 1
            }
        };
        if after > doc.branches[&doc.active].history.through() {
            return Err(CoreError::new(ErrorCode::InvalidState, "Move the timeline cursor to the branch point before branching"));
        }
        let parent_branch = &doc.branches[&parent];
        let diagnostics: Vec<_> = parent_branch.info.diagnostics.iter().filter(|d|
            parent_branch.info.entries.iter().take(after).any(|e| e.id() == d.feature)
        ).cloned().collect();
        let definitions = self.branch_definitions(&input.scene_id, &parent)?;
        let mut scene = self.checkpoint_scene(&input.scene_id, after)?;
        self.sync_active_branch(&input.scene_id);
        let id = self.id("branch");
        let history = self
            .histories
            .get(&input.scene_id)
            .cloned()
            .unwrap_or_default()
            .prefix(after);
        scene
            .timeline
            .push(TimelineEntry::Branch { id: id.clone() });
        let info = BranchInfo {
            id: id.clone(),
            name: name.into(),
            parent: Some(parent),
            fork: input.after,
            state: if diagnostics.is_empty() { BranchState::UpToDate } else { BranchState::NeedsRepair },
            changed: vec![],
            entries: scene.timeline.clone(),
            diagnostics,
        };
        let branch = Branch {
            info: info.clone(),
            scene: scene.clone(),
            history: history.clone(),
            cursor: scene.timeline.len(),
        };
        let doc = self.timelines.get_mut(&input.scene_id).unwrap();
        doc.branches.insert(id.clone(), branch);
        doc.active = id.clone();
        self.scenes.insert(input.scene_id.clone(), scene);
        self.histories.insert(input.scene_id.clone(), history);
        self.timeline_views.remove(&input.scene_id);
        self.checkpoint(&input.scene_id)?;
        if info.diagnostics.iter().any(|d| matches!(d.kind.as_str(), "failed" | "blocked")) {
            let evaluated = self.scenes[&input.scene_id].clone();
            let head = self.scenes.get_mut(&input.scene_id).unwrap();
            for entry in head.timeline.iter().take(after) {
                if let Some(feature) = definitions.features.get(entry.id()) {
                    head.features.entry(entry.id().into()).or_insert_with(|| feature.clone());
                }
                if let Some(sketch) = definitions.sketches.get(entry.id()) {
                    head.sketches.entry(entry.id().into()).or_insert_with(|| sketch.clone());
                }
            }
            self.timeline_views.insert(input.scene_id.clone(), evaluated);
            self.sync_active_branch(&input.scene_id);
        }
        self.log_timeline(
            &input.scene_id,
            &id,
            Some(&id),
            "info",
            format!("Created branch {}", info.name),
        );
        Ok(info)
    }
    pub(super) fn activate_branch(&mut self, input: BranchQuery) -> Result<TimelineStatus> {
        self.require_idle_timeline(&input.scene_id)?;
        if let Some(branch) = self.timelines[&input.scene_id].branches.get(&input.branch) {
            if branch.cursor > branch.history.through() {
                self.recompute_branch(&input.scene_id, &input.branch, None, branch.cursor, false, &[])?;
            }
        }
        let branch = self.timelines[&input.scene_id]
            .branches
            .get(&input.branch)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Branch does not exist"))?
            .clone();
        self.sync_active_branch(&input.scene_id);
        self.scenes.insert(input.scene_id.clone(), branch.scene);
        self.histories
            .insert(input.scene_id.clone(), branch.history);
        self.timelines.get_mut(&input.scene_id).unwrap().active = input.branch;
        self.timeline_views.remove(&input.scene_id);
        if branch.cursor < self.scenes[&input.scene_id].timeline.len() || branch.info.diagnostics.iter().any(|d| matches!(d.kind.as_str(), "failed" | "blocked")) {
            let view = self.checkpoint_scene(&input.scene_id, branch.cursor)?;
            self.timeline_views.insert(input.scene_id.clone(), view);
        }
        self.trim_cache();
        self.timeline_status(&input.scene_id)
    }
    pub(super) fn publish_shared_definitions(
        &mut self,
        id: &str,
        definitions: &Scene,
        changed: &BTreeSet<String>,
    ) {
        let doc = self.timelines.get_mut(id).unwrap();
        let mut effective = BTreeSet::new();
        for key in changed {
            if let Some(sketch) = definitions.sketches.get(key) {
                let version = |s: &Sketch| {
                    (
                        super::dependencies::fingerprint(&serde_json::to_value(s.state()).unwrap()),
                        s.data.name.clone(),
                        s.dimensions
                            .values()
                            .map(|d| d.parameters.name.clone())
                            .collect::<Vec<_>>(),
                    )
                };
                if doc
                    .sketches
                    .get(key)
                    .is_none_or(|old| version(old) != version(sketch))
                {
                    effective.insert(key.clone());
                }
                doc.sketches.insert(key.clone(), sketch.clone());
            }
            if let Some(feature) = definitions.features.get(key) {
                let version = |operation: &Operation| {
                    super::dependencies::fingerprint(&serde_json::to_value(operation).unwrap())
                };
                if doc
                    .operations
                    .get(key)
                    .is_none_or(|old| version(old) != version(&feature.data.operation))
                {
                    effective.insert(key.clone());
                }
                doc.operations
                    .insert(key.clone(), feature.data.operation.clone());
            }
        }
        for branch in doc
            .branches
            .values_mut()
        {
            let inherited: Vec<_> = effective
                .iter()
                .filter(|id| branch.info.entries.iter().any(|e| e.id() == *id))
                .cloned()
                .collect();
            if inherited.is_empty() {
                continue;
            }
            branch.info.changed.extend(inherited);
            branch.info.changed.sort();
            branch.info.changed.dedup();
            branch.info.state = BranchState::Stale;
            branch.info.diagnostics.clear();
            if let Some(first) = branch.info.entries.iter().position(|e| effective.contains(e.id())) {
                branch.history.invalidate_after(first);
            }
        }
        if let Some(first) = doc.branches[&doc.active].info.entries.iter().position(|e| effective.contains(e.id())) {
            if let Some(history) = self.histories.get_mut(id) { history.invalidate_after(first); }
        }
        doc.revision += 1;
    }
    pub(super) fn recompute_branches(
        &mut self,
        input: TimelineRecompute,
    ) -> Result<Vec<RecomputeReport>> {
        self.require_idle_timeline(&input.scene_id)?;
        let doc = &self.timelines[&input.scene_id];
        let branches = match input.scope.as_str() {
            "active" => vec![doc.active.clone()],
            "all" => doc.branches.keys().cloned().collect(),
            "selected" if !input.branches.is_empty() => input.branches,
            _ => {
                return Err(CoreError::new(
                    ErrorCode::InvalidParameter,
                    "Choose active, selected branches, or all",
                ))
            }
        };
        let branches: BTreeSet<_> = branches.into_iter().collect();
        if branches.iter().any(|id| !doc.branches.contains_key(id)) {
            return Err(CoreError::new(ErrorCode::NotFound, "Branch does not exist"));
        }
        let mut reports = vec![];
        for branch in branches {
            let cursor = self.evaluation_cursor(&input.scene_id, &branch);
            reports.push(self.recompute_branch(&input.scene_id, &branch, None, cursor, input.through_head, &[])?);
        }
        Ok(reports)
    }
    pub(super) fn replay_branch(&mut self, input: TimelineReplay) -> Result<RecomputeReport> {
        self.require_idle_timeline(&input.scene_id)?;
        let scene = self.branch_definitions(&input.scene_id, &input.branch)?;
        let after = match input.after {
            None => 0,
            Some(id) => {
                scene
                    .timeline
                    .iter()
                    .position(|e| e.id() == id)
                    .ok_or_else(|| {
                        CoreError::new(ErrorCode::NotFound, "Replay boundary does not exist")
                    })?
                    + 1
            }
        };
        self.recompute_branch(&input.scene_id, &input.branch, Some(after), scene.timeline.len(), false, &[])
    }
    pub(super) fn recompute_branch(
        &mut self,
        id: &str,
        branch: &str,
        force_after: Option<usize>,
        cursor: usize,
        through_head: bool,
        updated_branches: &[String],
    ) -> Result<RecomputeReport> {
        let definitions = self.branch_definitions(id, branch)?;
        let through = if through_head { definitions.timeline.len() } else { cursor };
        let history = self.timelines[id].branches[branch].history.clone();
        let active_history = self.histories.insert(id.into(), history);
        let evaluated = self.evaluate_timeline_with_progress(
            id, branch, &definitions, through, force_after, None, updated_branches, &mut |_| {},
        );
        if let Some(history) = active_history {
            self.histories.insert(id.into(), history);
        } else {
            self.histories.remove(id);
        }
        let (mut rebuilt, mut report) = evaluated?;
        let previous = &self.timelines[id].branches[branch];
        if report.success && report.evaluated.is_empty() && force_after.is_none() {
            report.diagnostics.extend(previous.info.diagnostics.iter().filter(|d|
                definitions.timeline.iter().skip(through).any(|entry| entry.id() == d.feature)
            ).cloned());
        }
        // Restore the displayed prefix from the new checkpoints before publishing.
        // A failed restore must leave the original branch and cursor intact.
        let view = if cursor < through && self.timelines[id].active == branch {
            Some(rebuilt.checkpoint_scene(id, cursor)?)
        } else {
            None
        };
        self.publish_branch_result(id, branch, &definitions, &mut rebuilt, &report);
        if cursor < through {
            self.timelines.get_mut(id).unwrap().branches.get_mut(branch).unwrap().cursor = cursor;
            if let Some(view) = view {
                self.timeline_views.insert(id.into(), view);
                self.trim_cache();
            }
        }
        Ok(report)
    }
    pub(super) fn publish_branch_result(
        &mut self,
        id: &str,
        branch: &str,
        definitions: &Scene,
        rebuilt: &mut Engine,
        report: &RecomputeReport,
    ) {
        self.next_id = rebuilt.next_id;
        self.next_revision = rebuilt.next_revision;
        let mut evaluated = rebuilt.scenes.remove(id).unwrap();
        let through = evaluated.timeline.len();
        let linked_sketches = evaluated.parts().linked_sketches;
        evaluated.sketches.retain(|key, _| linked_sketches.contains_key(key) || evaluated.timeline.iter().any(|e| e.id() == key));
        let mut history = rebuilt.histories.remove(id).unwrap_or_default();
        let stored = &self.timelines[id];
        history.retain_suffix(&stored.branches[branch].history, definitions, report.success && report.evaluated.is_empty());
        let mut scene = definitions.clone();
        scene.data.construction = evaluated.data.construction.clone();
        scene.bodies = evaluated.bodies.clone();
        scene.sketches.extend(evaluated.sketches.clone());
        for object in evaluated.removed_objects() { scene.sketches.remove(object); }
        scene.features.extend(evaluated.features.clone());
        scene.face_successors = evaluated.face_successors.clone();
        scene.face_topology.bindings = evaluated.face_topology.bindings.clone();
        scene.face_topology.definitions.extend(evaluated.face_topology.definitions.clone());
        let mut canonical = scene.clone();
        canonical.sketches = definitions.sketches.clone();
        for (key, feature) in &mut canonical.features {
            if let Some(definition) = definitions.features.get(key) {
                std::rc::Rc::make_mut(feature).data.operation = definition.data.operation.clone();
            }
        }
        history.rekey(&canonical);
        let doc = self.timelines.get_mut(id).unwrap();
        doc.number_outputs(evaluated.features.values().map(|f| &f.data));
        let data = doc.branches.get_mut(branch).unwrap();
        data.scene = scene.clone();
        data.history = history.clone();
        data.cursor = through;
        data.info.entries = scene.timeline.clone();
        data.info.changed.clear();
        data.info.diagnostics = report.diagnostics.clone();
        data.info.state = if history.through() < scene.timeline.len() {
            BranchState::Stale
        } else if report.diagnostics.is_empty() {
            BranchState::UpToDate
        } else {
            BranchState::NeedsRepair
        };
        doc.revision += 1;
        if doc.active == branch {
            self.scenes.insert(id.into(), scene.clone());
            self.histories.insert(id.into(), history);
            if through < scene.timeline.len() || report.diagnostics.iter().any(|d| matches!(d.kind.as_str(), "failed" | "blocked")) {
                self.timeline_views.insert(id.into(), evaluated);
            } else {
                self.timeline_views.remove(id);
            }
            self.sketch_edits.remove(id);
        }
        self.adopt_artifacts(rebuilt);
        self.invalidate_previews(id);
        self.trim_cache();
    }
    pub(super) fn feature_metadata(
        &mut self,
        mut input: FeatureMetadataUpdate,
    ) -> Result<FeatureMetadata> {
        let scene = self.scene(&input.scene_id)?;
        let object = scene.bodies.contains_key(&input.id) || scene.sketches.contains_key(&input.id)
            || (input.id.starts_with("mesh-") && scene.mesh_bodies().contains_key(&input.id))
            || scene.is_member_construction(&input.id)
            || input.id.split_once("/region/").is_some_and(|(sketch, _)| {
                let region = &input.id[sketch.len() + 1..];
                scene.sketches.get(sketch).is_some_and(|s| s.regions.iter().any(|r| r.reference.id == region))
            });
        let doc = self.timelines.get_mut(&input.scene_id).unwrap();
        // The root branch has an ID but no fork entry in the timeline.
        let is_branch = doc.branches.contains_key(&input.id);
        if !object && !is_branch
            && !doc
                .branches
                .values()
                .any(|b| b.info.entries.iter().any(|e| e.id() == input.id))
        {
            return Err(CoreError::new(
                ErrorCode::NotFound,
                "Feature does not exist",
            ));
        }
        if input
            .metadata
            .name
            .as_ref()
            .is_some_and(|s| s.trim().is_empty())
            || input.metadata.color.as_ref().is_some_and(|s| {
                s.len() != 7
                    || !s.starts_with('#')
                    || !s[1..].bytes().all(|c| c.is_ascii_hexdigit())
            })
        {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Use a nonempty name and a #RRGGBB color",
            ));
        }
        if let (true, Some(name)) = (is_branch, &mut input.metadata.name) {
            *name = name.trim().to_owned();
            if doc
                .branches
                .values()
                .any(|b| b.info.id != input.id && b.info.name == *name)
            {
                return Err(CoreError::new(
                    ErrorCode::InvalidParameter,
                    "Branch name must be unique",
                ));
            }
            if let Some(branch) = doc.branches.get_mut(&input.id) {
                branch.info.name = name.clone();
            }
        }
        doc.metadata.insert(input.id, input.metadata.clone());
        doc.revision += 1;
        Ok(input.metadata)
    }
    pub(super) fn related_features(&self, input: RelatedQuery) -> Result<RelatedFeatures> {
        let graph = self.branch_graph(DependencyQuery {
            scene_id: input.scene_id,
            branch: None,
        })?;
        let mut producers = BTreeSet::new();
        let mut roots: Vec<String> = graph
            .nodes
            .iter()
            .filter(|n| n.id == input.id || n.outputs.iter().any(|b| b.id == input.id))
            .map(|n| n.id.clone())
            .collect();
        if roots.is_empty() {
            return Err(CoreError::new(
                ErrorCode::NotFound,
                "Body, parameter or feature does not exist",
            ));
        }
        // A dimension belongs to the sketch's simultaneous solve. Include geometry
        // consumers of that solve without inventing a graph cycle inside the solver.
        if let Some(owner) = graph
            .nodes
            .iter()
            .find(|n| n.id == input.id && n.kind == "parameter")
            .and_then(|n| n.feature.clone())
        {
            roots.push(owner);
        }
        let consumers: BTreeSet<_> = roots
            .iter()
            .flat_map(|id| graph.affected.get(id).into_iter().flatten().cloned())
            .collect();
        let mut pending = roots.clone();
        while let Some(id) = pending.pop() {
            if producers.insert(id.clone()) {
                pending.extend(graph.inputs.get(&id).into_iter().flatten().cloned());
            }
        }
        roots.extend(producers.iter().cloned());
        roots.extend(consumers.iter().cloned());
        let to_features = |ids: Vec<String>| -> Vec<String> {
            ids.iter()
                .filter_map(|id| {
                    graph
                        .nodes
                        .iter()
                        .find(|n| &n.id == id)
                        .and_then(|n| n.feature.clone())
                })
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect()
        };
        Ok(RelatedFeatures {
            features: to_features(roots),
            producers: to_features(producers.into_iter().collect()),
            consumers: to_features(consumers.into_iter().collect()),
        })
    }
}

impl Engine {
    pub(super) fn mutate_timeline(&mut self, input: TimelineMutation) -> Result<TimelineImpact> {
        self.require_idle_timeline(&input.scene_id)?;
        let id = &input.scene_id;
        let doc = &self.timelines[id];
        let revision = doc.revision.to_string();
        let mut impact = TimelineImpact {
            allowed: true,
            revision: revision.clone(),
            conflicts: vec![],
            branches: vec![],
        };
        let mut paths = BTreeMap::new();
        let deleting_branch =
            matches!(input.action, TimelineAction::Delete) && doc.branches.contains_key(&input.id);
        for (key, branch) in &doc.branches {
            if !branch.info.entries.iter().any(|e| e.id() == input.id) {
                continue;
            }
            let definitions = self.branch_definitions(id, key)?;
            let graph = Self::graph_for_scene(&definitions, Some(&self.timelines[id].branches[key].history));
            let mut path = branch.info.entries.clone();
            let affected = match &input.action {
                TimelineAction::Move { before } => {
                    if before.as_ref() == Some(&input.id) {
                        impact
                            .conflicts
                            .push("A feature cannot be moved before itself".into());
                    }
                    let entry = path.remove(path.iter().position(|e| e.id() == input.id).unwrap());
                    let position = match before {
                        None => Some(path.len()),
                        Some(before) => path.iter().position(|e| e.id() == before),
                    };
                    if let Some(position) = position {
                        path.insert(position, entry);
                    } else {
                        impact.conflicts.push(format!(
                            "{}: destination is outside this shared branch path",
                            branch.info.name
                        ));
                    }
                    let positions: BTreeMap<_, _> =
                        path.iter().enumerate().map(|(i, e)| (e.id(), i)).collect();
                    for edge in &graph.edges {
                        let owner = |node: &str| {
                            graph
                                .nodes
                                .iter()
                                .find(|n| n.id == node)
                                .and_then(|n| n.feature.as_deref())
                        };
                        if let (Some(source), Some(target)) =
                            (owner(&edge.source), owner(&edge.target))
                        {
                            if source != target
                                && positions
                                    .get(source)
                                    .zip(positions.get(target))
                                    .is_some_and(|(s, t)| s >= t)
                            {
                                impact.conflicts.push(format!(
                                    "{}: {target} needs {source} ({})",
                                    branch.info.name, edge.role
                                ));
                            }
                        }
                    }
                    let mut reordered = definitions.clone();
                    reordered.timeline = path.clone();
                    let next_graph = Self::graph_for_scene(&reordered, Some(&self.timelines[id].branches[key].history));
                    let mut affected = BTreeSet::from([input.id.clone()]);
                    for dependencies in [&graph, &next_graph] {
                        affected.extend(dependencies.affected.get(&input.id).into_iter().flatten()
                            .filter_map(|id| dependencies.nodes.iter().find(|n| &n.id == id)
                                .and_then(|n| n.feature.clone())));
                    }
                    affected.into_iter().collect()
                }
                TimelineAction::Delete => {
                    let mut remove = BTreeSet::from([input.id.clone()]);
                    if deleting_branch {
                        let start = path.iter().position(|e| e.id() == input.id).unwrap();
                        remove.extend(path[start..].iter().map(|e| e.id().to_owned()));
                    } else {
                        remove.extend(
                            graph
                                .affected
                                .get(&input.id)
                                .into_iter()
                                .flatten()
                                .filter_map(|id| {
                                    graph
                                        .nodes
                                        .iter()
                                        .find(|n| &n.id == id)
                                        .and_then(|n| n.feature.clone())
                                }),
                        );
                    }
                    path.retain(|e| !remove.contains(e.id()));
                    remove.into_iter().collect()
                }
            };
            impact.branches.push(BranchImpact {
                branch: key.clone(),
                features: affected,
            });
            paths.insert(key.clone(), path);
        }
        if paths.is_empty() {
            return Err(CoreError::new(
                ErrorCode::NotFound,
                "Feature does not exist",
            ));
        }
        if matches!(input.action, TimelineAction::Move { .. }) {
            for (key, path) in &paths {
                let branch = &doc.branches[key];
                if let Some(parent) = &branch.info.parent {
                    let parent_path = paths
                        .get(parent)
                        .unwrap_or(&doc.branches[parent].info.entries);
                    let fork = branch
                        .info
                        .fork
                        .as_ref()
                        .and_then(|id| parent_path.iter().position(|e| e.id() == id))
                        .map_or(0, |i| i + 1);
                    let marker = path.iter().position(|e| e.id() == key).unwrap_or(0);
                    if path[..marker]
                        .iter()
                        .map(TimelineEntry::id)
                        .ne(parent_path[..fork].iter().map(TimelineEntry::id))
                    {
                        impact.conflicts.push(format!(
                            "{}: move crosses or changes the shared fork at {}",
                            branch.info.name,
                            branch.info.fork.as_deref().unwrap_or("start")
                        ));
                    }
                }
            }
        }
        impact.conflicts.sort();
        impact.conflicts.dedup();
        impact.allowed = impact.conflicts.is_empty();
        if !input.apply {
            return Ok(impact);
        }
        if input.expected_revision.as_deref() != Some(&revision) {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Timeline changed; inspect the affected features again",
            ));
        }
        if !impact.allowed {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                impact.conflicts.join("; "),
            ));
        }
        let prune = |doc: &mut DocumentTimeline| {
            let live: BTreeSet<_> = doc.branches.values()
                .flat_map(|b| b.info.entries.iter().map(|e| e.id().to_owned()))
                .collect();
            doc.sketches.retain(|key, _| live.contains(key));
            doc.operations.retain(|key, _| live.contains(key));
            let outputs: BTreeSet<_> = doc.branches.values().flat_map(|b| b.scene.features.values())
                .filter(|f| live.contains(&f.data.id))
                .flat_map(|f| f.data.new_solids.iter().chain(&f.data.new_surfaces).chain(&f.data.new_meshes))
                .map(|body| &body.id).collect();
            doc.metadata.retain(|key, _| live.contains(key) || doc.branches.contains_key(key)
                || outputs.contains(key)
                || key.split_once(":plane:").or_else(|| key.split_once('/'))
                    .is_some_and(|(parent, _)| live.contains(parent)));
        };
        if deleting_branch {
            let removed: BTreeSet<_> = paths.keys().cloned().collect();
            let mut fallback = doc.active.clone();
            while removed.contains(&fallback) {
                fallback = doc.branches[&fallback]
                    .info
                    .parent
                    .clone()
                    .unwrap_or_else(|| "main".into());
            }
            if removed.contains(&doc.active) {
                self.activate_branch(BranchQuery {
                    scene_id: id.clone(),
                    branch: fallback,
                })?;
            }
            let doc = self.timelines.get_mut(id).unwrap();
            doc.branches.retain(|key, _| !removed.contains(key));
            prune(doc);
            doc.revision += 1;
            let active = doc.active.clone();
            self.log_timeline(
                id,
                &active,
                Some(&input.id),
                "info",
                format!(
                    "Deleted branch {} and {} dependent branch(es)",
                    input.id,
                    removed.len().saturating_sub(1)
                ),
            );
            self.trim_cache();
            return Ok(impact);
        }
        // Prepare every affected branch before publishing any of them.
        let counters = (self.next_id, self.next_revision);
        let mut prepared = vec![];
        for (branch, path) in &paths {
            let mut definitions = self.branch_definitions(id, branch)?;
            definitions.timeline = path.clone();
            definitions
                .sketches
                .retain(|key, _| path.iter().any(|e| e.id() == key));
            definitions
                .features
                .retain(|key, _| path.iter().any(|e| e.id() == key));
            let old = self.histories.insert(
                id.clone(),
                self.timelines[id].branches[branch].history.clone(),
            );
            let through = self.evaluation_cursor(id, branch).min(definitions.timeline.len());
            let result = self.evaluate_timeline(id, branch, &definitions, through, None, None);
            if let Some(history) = old {
                self.histories.insert(id.clone(), history);
            } else {
                self.histories.remove(id);
            }
            match result {
                Ok((rebuilt, report)) => {
                    self.next_id = rebuilt.next_id;
                    self.next_revision = rebuilt.next_revision;
                    prepared.push((branch.clone(), definitions, rebuilt, report));
                }
                Err(error) => {
                    (self.next_id, self.next_revision) = counters;
                    return Err(error);
                }
            }
        }
        (self.next_id, self.next_revision) = counters;
        for (branch, definitions, mut rebuilt, report) in prepared {
            self.publish_branch_result(id, &branch, &definitions, &mut rebuilt, &report);
        }
        let doc = self.timelines.get_mut(id).unwrap();
        if matches!(input.action, TimelineAction::Delete) {
            for (branch, path) in &paths {
                if let Some(index) = path.iter().position(|e| e.id() == branch) {
                    doc.branches.get_mut(branch).unwrap().info.fork =
                        index.checked_sub(1).map(|i| path[i].id().to_owned());
                }
            }
            prune(doc);
        }
        let active = doc.active.clone();
        self.log_timeline(
            id,
            &active,
            Some(&input.id),
            "info",
            format!(
                "{} {} across {} branch(es)",
                if matches!(input.action, TimelineAction::Delete) {
                    "Deleted"
                } else {
                    "Moved"
                },
                input.id,
                impact.branches.len()
            ),
        );
        Ok(impact)
    }
}

impl Engine {
    // Repair tools need current upstream definitions even when the branch's last
    // successful result is stale. Preparing this boundary does not publish it.
    pub(super) fn feature_input_boundary(&mut self, id: &str, after: usize) -> Result<Scene> {
        let branch = self.timelines[id].active.clone();
        if after > self.evaluation_cursor(id, &branch) {
            return Err(CoreError::new(ErrorCode::InvalidState, "Move the timeline cursor to this feature before editing it"));
        }
        if self.histories.get(id).is_some_and(|h| after <= h.through()) {
            return self.checkpoint_scene(id, after);
        }
        let mut definitions = self.branch_definitions(id, &branch)?;
        definitions.timeline.truncate(after);
        let suppressed = self.suppress_timeline_log;
        self.suppress_timeline_log = true;
        let result = self.evaluate_timeline(id, &branch, &definitions, after, None, None);
        self.suppress_timeline_log = suppressed;
        let (mut rebuilt, _) = result?;
        self.modeling_evaluations += rebuilt.modeling_evaluations;
        let mut scene = rebuilt.scenes.remove(id).unwrap();
        scene
            .sketches
            .retain(|key, _| scene.timeline.iter().any(|e| e.id() == key));
        Ok(scene)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn log_retains_latest_ten_thousand_lines_per_document() {
        let mut engine = Engine::default();
        for id in ["a", "b"] {
            let scene = Scene::new(id.into(), None, SceneUnits::default());
            engine
                .timelines
                .insert(id.into(), DocumentTimeline::new(scene.clone()));
            engine.scenes.insert(id.into(), scene);
        }
        for i in 0..10_005 {
            engine.log_timeline("a", "main", None, "info", format!("record {i}\ncontinued"));
        }
        engine.log_timeline("b", "main", None, "error", "other document");
        let page = engine
            .read_log(LogQuery {
                scene_id: "a".into(),
                after: 0,
            })
            .unwrap();
        assert_eq!(page.entries.len(), 10_000);
        assert!(page.truncated);
        assert_eq!(page.entries[0].sequence, 6);
        assert_eq!(page.next, 10_005);
        assert!(page.entries.iter().all(|e| !e.message.contains('\n')));
        let tail = engine
            .read_log(LogQuery {
                scene_id: "a".into(),
                after: 10_002,
            })
            .unwrap();
        assert_eq!(tail.entries.len(), 3);
        assert!(!tail.truncated);
        assert_eq!(
            engine
                .read_log(LogQuery {
                    scene_id: "b".into(),
                    after: 0
                })
                .unwrap()
                .entries
                .len(),
            1
        );
    }
}
