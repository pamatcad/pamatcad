use super::Engine;
use crate::{
    error::{CoreError, ErrorCode, Result},
    kernel::{PinMeshSplit, Shape},
    model::{Body, Scene},
    protocol::{
        AxisGeometry, BodyProperties, BodyProxy, BodyRef, FaceRef, Feature, FeaturePreview, FeatureResult, FitDiagnostics,
        HelicalGuide, ModelingRequest, Operation, ProxyQuery, Volume, VolumeUnit,
    },
};

use std::collections::BTreeMap;

pub(super) struct PreviewOverlay {
    revision: String,
    pub(super) mesh_asset: Option<(String, std::sync::Arc<crate::model::mesh::MeshAsset>)>,
    meshes: BTreeMap<String,crate::model::mesh::PlacedMesh>,
    shapes: BTreeMap<String, Shape>,
    face_keys: BTreeMap<String, BTreeMap<usize, Vec<String>>>,
    reusable: Option<ReusablePreview>,
    pin_split: Option<PinMeshSplit>,
    coil: Option<CoilPreview>,
    sweep_draft: bool,
    guides: Option<GuidePreview>,
    sheet: Option<SheetPreview>,
}

// Only the preceding preview of this tool/session can supply retained panels.
// Never put these handles in ProposedChanges or in a document checkpoint.
pub(crate) struct GuidePreview {
    scope: (u64, Option<String>, Option<String>),
    pub cache: crate::kernel::GuideCache,
    pub output: crate::protocol::GuideDraft,
    pub send_all: bool,
}

// Lives only on the current session's preview. Store counts once per body,
// so a second proxy read cannot promote the same revision or spend its budget twice.
struct CoilPreview {
    edit_feature: Option<String>,
    level: i32,
    body_count: usize,
    measured: BTreeMap<String, (i32, usize)>,
}

impl CoilPreview {
    const LIMIT: usize = 50_000;
    const D: i32 = 3;

    fn next_level(&self) -> i32 {
        let level = self.measured.values().map(|&(level, _)| level).max().unwrap_or(self.level);
        let total: usize = self.measured.values().map(|&(_, count)| count).sum();
        let complete = self.measured.len() == self.body_count
            && self.measured.values().all(|&(_, count)| count > 0);
        if complete && total <= Self::LIMIT / 4 && level > 0 {
            level - 1
        } else {
            level
        }
    }
}

struct ReusablePreview {
    document_revision: u64,
    command: Vec<u8>,
    changes: ProposedChanges,
    drive: Option<super::assembly::DrivePreview>,
}

// One immutable pre-operation sheet, owned by this session's current overlay.
// Body and revision are checked against the scoped scene before cloning.
pub(crate) struct SheetPreview {
    revision: u64,
    branch: String,
    cursor: usize,
    edit: Option<String>,
    owner: Option<String>,
    pub input: Option<(BodyRef, u64, crate::sheet_metal::Sheet)>,
}

#[derive(Default)]
pub(crate) struct PreviewData {
    pub(super) drive: Option<super::assembly::DrivePreview>,
    pub sheet: Option<SheetPreview>,
    pub guides: Option<GuidePreview>,
    pub max_point_error_mm: Option<f64>,
    pub fit_diagnostics: Option<FitDiagnostics>,
    pub bend_handle: Option<crate::protocol::PlaneFrame>,
    pub extend_handle: Option<AxisGeometry>,
    pub extend_edges: Option<Vec<usize>>,
    pub pin_split: Option<PinMeshSplit>,
    pub helical_guide: Option<HelicalGuide>,
}

pub(crate) trait ModelingCommand: Clone + serde::Serialize + serde::de::DeserializeOwned {
    const PART_SCOPED: bool = true;
    const REUSE_PREVIEW: bool = false;
    const SHEET_INPUT: bool = false;
    fn provisional(&self) -> bool { false }
    fn check_owner(&self, _scene: &Scene, _owner: Option<&str>) -> Result<()> { Ok(()) }
    fn scene_id(&self) -> Result<&str>;
    fn bind_references(self, scene: &Scene) -> Result<Self> { scene.bind_faces(self) }
    fn operation(self) -> Operation;
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges>;
    fn evaluate_preview(self, scene: &Scene, _data: &mut PreviewData) -> Result<ProposedChanges> {
        self.evaluate(scene)
    }
}

#[derive(Clone)]
pub(crate) struct BodyUpdate {
    pub body: Body,
    pub material_changed: bool,
}

#[derive(Clone)]
pub(crate) struct ProposedChanges {
    pub intersection: Option<crate::sketch::intersect::IntersectionGeometry>,
    pub pattern_tools: Vec<Shape>,
    pub operation: Operation,
    pub created: Vec<Shape>,
    pub updated: Vec<BodyUpdate>,
    pub removed: Vec<BodyRef>,
}

impl ProposedChanges {
    fn check_sheet_edits(&self,scene:&Scene)->Result<()> {
        if matches!(self.operation, Operation::ConvertToSolid{..} | Operation::BaseFlange{..} | Operation::EdgeFlange{..} | Operation::Bend{..} | Operation::Cutout{..} | Operation::SheetHole{..} | Operation::SheetSlot{..} | Operation::Punch{..} | Operation::SheetRectangularPattern{..} | Operation::SheetCircularPattern{..} | Operation::SheetMirror{..} | Operation::Unfold{..} | Operation::Refold{..}) {
            return Ok(())
        }
        for item in self.updated.iter().filter(|change|change.material_changed) {
            if crate::sheet_metal::active_sheet(scene,&item.body.reference){
                return Err(CoreError::new(ErrorCode::InvalidParameter,"This edit would discard sheet metal bends. Use a sheet operation or Convert to Solid first."));
            }
        }
        Ok(())
    }

    fn affected(&self, solid:bool) -> Vec<BodyRef> {
        self.updated
            .iter()
            .filter(|update| update.material_changed && update.body.shape.is_solid()==solid)
            .map(|update| update.body.reference.clone())
            .collect()
    }

    fn preview(self, scene: &Scene, revision: String, data: PreviewData) -> Result<(FeaturePreview, PreviewOverlay)> {
        let PreviewData { sheet, mut guides, max_point_error_mm, fit_diagnostics, pin_split, helical_guide, bend_handle, extend_handle, extend_edges, .. } = data;
        let mut pin_split = pin_split.filter(|_| matches!(self.operation, Operation::CutWithPins { .. }));
        let affected_solids = self.affected(true);
        let affected_surfaces = self.affected(false);
        let (removed_solids,removed_surfaces): (Vec<_>,Vec<_>)=self.removed.into_iter().partition(|b|scene.bodies[&b.id].shape.is_solid());
        let mut new_surfaces=Vec::new();
        let mut shapes = BTreeMap::new();
        let mut face_keys = BTreeMap::<String, BTreeMap<usize, Vec<String>>>::new();
        let mut new_solids = Vec::with_capacity(self.created.len());
        let mut new_solid_properties = Vec::with_capacity(self.created.len());
        for (index, shape) in self.created.into_iter().enumerate() {
            let id = format!("preview-{revision}-{index}");
            if !shape.is_solid() {
                new_surfaces.push(BodyRef{scene_id:scene.data.id.clone(),id:id.clone()});
                shapes.insert(id,shape);
                continue;
            }
            new_solid_properties.push(BodyProperties {
                volume: Volume {
                    value: shape.volume()?,
                    unit: VolumeUnit::CubicMillimetres,
                },
            });
            new_solids.push(BodyRef {
                scene_id: scene.data.id.clone(),
                id: id.clone(),
            });
            shapes.insert(id, shape);
        }
        for update in self
            .updated
            .into_iter()
            .filter(|update| update.material_changed)
        {
            shapes.insert(update.body.reference.id, update.body.shape);
        }
        if let Operation::Chamfer { inputs, .. } = &self.operation {
            for edge in &inputs.edges {
                let Some(reference @ FaceRef::Named { face_key, .. }) = &edge.reference_face else { continue };
                let (body, slot) = scene.resolve_face(reference)?;
                let id = &body.reference.id;
                let Some(shape) = shapes.get(id) else { continue };
                // Carry the selected input face onto its surviving preview fragments.
                for (_, descendants) in shape.inherited_faces.iter().filter(|((owner, source), _)| owner == id && *source == slot) {
                    for descendant in descendants {
                        let keys = face_keys.entry(id.clone()).or_default().entry(*descendant).or_default();
                        if !keys.contains(face_key) { keys.push(face_key.clone()); }
                    }
                }
            }
        }
        if matches!(self.operation, Operation::OffsetFace { .. } | Operation::Shell { .. } | Operation::SurfaceMoveFaces { .. }) {
            // A detached face can be in a different preview body from its source.
            // Keep each input key on the piece that actually inherited the face.
            let descendants: BTreeMap<_,_> = shapes.iter()
                .flat_map(|(id, shape)| shape.inherited_faces.iter()
                    .filter(|(_, output)| !output.is_empty())
                    .map(move |(source, output)| (source, (id, output))))
                .collect();
            for (key, locations) in &scene.face_topology.bindings {
                if locations.len() != 1 { continue; }
                let location = locations.iter().next().unwrap();
                if let Some(&(body, output)) = descendants.get(location) {
                    let keys = face_keys.entry(body.clone()).or_default();
                    for slot in output { keys.entry(*slot).or_default().push(key.clone()); }
                }
            }
        }
        let mesh_asset=self.operation.mesh_asset();
        let meshes=self.operation.placed_meshes(scene,&format!("preview-{revision}"),&revision);
        let (new_meshes,affected_meshes)=self.operation.mesh_refs(scene,&meshes);
        let control_net = if let Operation::SurfaceEditControlPoints { inputs } = &self.operation {
            let (body, slot) = scene.resolve_face(&inputs.face)?;
            // This operation replaces one face and preserves its source slot.
            let edited = shapes.get(&body.reference.id).ok_or_else(|| {
                CoreError::new(ErrorCode::InvalidState, "Control point preview lost the selected body")
            })?;
            Some(edited.control_net(slot)?)
        } else {
            None
        };
        let result = FeaturePreview {
            fit_draft: guides.as_mut().map(|g| std::mem::take(&mut g.output)),
            max_point_error_mm,
            fit_diagnostics,
            control_net,
            bend_handle,
            extend_handle,
            extend_edges,
            helical_guide,
            pin_seam: pin_split.as_ref().map(|split|split.seam.clone()),
            pin_guide: pin_split.as_mut().and_then(|split| split.guide.take()),
            pin_mesh: pin_split.as_mut().filter(|split|!split.preview.is_empty()).map(|split| std::mem::take(&mut split.preview)),
            sketch: self.intersection.map(|geometry| geometry.proxy(
                crate::protocol::SketchRef { scene_id: scene.data.id.clone(), id: format!("preview-{revision}") }, true)),
            new_meshes, affected_meshes,
            operation: self.operation,
            revision: revision.clone(),
            new_solids,
            new_solid_properties,
            affected_solids,
            removed_solids, new_surfaces, affected_surfaces, removed_surfaces,
        };
        Ok((result, PreviewOverlay { revision, sheet, pin_split, mesh_asset, meshes:meshes.into_iter().collect(), shapes, face_keys, reusable: None, coil: None, sweep_draft: false, guides }))
    }
}

impl Engine {
    pub(super) fn proxy_for(&mut self, session: u64, query: ProxyQuery) -> Result<BodyProxy> {
        let placed=if query.preview.unwrap_or(false) {
            self.previews.get(&(session,query.body.scene_id.clone())).and_then(|overlay|overlay.meshes.get(&query.body.id).cloned())
        } else if query.body.id.starts_with("mesh-") {
            self.scene(&query.body.scene_id)?.mesh_bodies().remove(&query.body.id)
        } else {None};
        if let Some(mesh)=placed {
            if query.revision.as_ref().is_some_and(|r|r!=&mesh.revision){return Err(CoreError::new(ErrorCode::InvalidState,"Mesh revision has changed"));}
            return Ok(mesh.proxy(query.body,mesh.revision.clone()));
        }
        let (shape, revision, preview_keys, coil, sweep_draft) = if query.preview.unwrap_or(false) {
            self.previews
                .get_mut(&(session, query.body.scene_id.clone()))
                .and_then(|overlay| Some((
                    overlay.shapes.get(&query.body.id)?,
                    overlay.revision.clone(),
                    overlay.face_keys.get(&query.body.id),
                    overlay.coil.as_mut(),
                    overlay.sweep_draft,
                )))
                .ok_or_else(|| {
                    CoreError::new(
                        ErrorCode::PreviewUnavailable,
                        "No cached preview B-rep for this body",
                    )
                })?
        } else {
            let body = self.body(&query.body)?;
            (&body.shape, body.revision.to_string(), None, None, false)
        };
        if query
            .revision
            .as_ref()
            .is_some_and(|expected| expected != &revision)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Geometry revision has changed",
            ));
        }
        if query.preview.unwrap_or(false) {
            let mut proxy = if sweep_draft {
                // Use the existing coarse display mesh only while checking the sweep.
                let mut level = 5;
                self.artifacts.display_proxy(shape, query.body, revision, Some((&mut level, usize::MAX)))?
            } else if let Some(coil) = coil {
                // Equal shares are independent of request order, including unbatched API reads.
                let limit = CoilPreview::LIMIT / coil.body_count;
                let mut level = coil.measured.get(&query.body.id).map_or(coil.level, |&(level, _)| level);
                let proxy = self.artifacts.display_proxy(shape, query.body, revision, Some((&mut level, limit)))?;
                coil.measured.insert(proxy.body.id.clone(), (level, proxy.triangles.len() / 3));
                proxy
            } else {
                self.artifacts.display_proxy(shape, query.body, revision, None)?
            };
            if let Some(keys) = preview_keys {
                for face in &mut proxy.faces {
                    if let FaceRef::Selected { face_id, .. } = &face.face {
                        if let Some(keys) = keys.get(face_id) { face.face_keys.clone_from(keys); }
                    }
                }
            }
            Ok(proxy)
        }
        else {
            let scene = self.scene(&query.body.scene_id)?;
            let mut proxy = self.artifacts.proxy(self.body(&query.body)?, query.body, revision)?;
            if let Some(doc) = self.timelines.get(&proxy.body.scene_id) {
                proxy.body_number = doc.body_numbers.get(&proxy.body.id).copied();
                proxy.surface_number = doc.surface_numbers.get(&proxy.body.id).copied();
            }
            for face in &mut proxy.faces {
                if let crate::protocol::FaceRef::Selected{body_id,face_id,..} = &face.face {
                    face.face_keys = scene.face_topology.aliases(&(body_id.clone(),*face_id));
                    if let Ok(named) = scene.named_face(body_id,*face_id) { face.face = named; }
                }
            }
            Ok(proxy)
        }
    }

    pub(super) fn execute_modeling<C: ModelingCommand>(
        &mut self,
        session: u64,
        request: ModelingRequest<C>,
    ) -> Result<FeatureResult> {
        self.execute_modeling_with_draft(session, request, None)
    }

    pub(super) fn execute_modeling_with_draft<C: ModelingCommand>(
        &mut self, session: u64, request: ModelingRequest<C>, draft: Option<crate::protocol::GuideDraftRequest>,
    ) -> Result<FeatureResult> {
        let scene_id = request.command.scene_id()?.to_owned();
        let input = if let Some(id) = &request.edit_feature {
            self.scene(&scene_id)?;
            let head = &self.scenes[&scene_id];
            if self.sketch_edits.contains_key(&scene_id) || head.sketches.values().any(|sketch| !sketch.data.completed) {
                return Err(CoreError::new(ErrorCode::InvalidState, "Finish or cancel the sketch before editing a feature"));
            }
            let existing=head.features.get(id).ok_or_else(||CoreError::new(ErrorCode::NotFound,"Feature does not exist in this scene"))?;
            if !existing.data.operation.can_edit_as(&request.command.clone().operation()) {
                return Err(CoreError::new(ErrorCode::InvalidParameter,"Edit the feature using its original command"));
            }
            let boundary = head.timeline.iter().position(|entry| entry.id()==id)
                .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Feature does not exist in this scene"))?;
            if boundary > self.timeline_status(&scene_id)?.cursor {
                return Err(CoreError::new(ErrorCode::InvalidState, "Move the timeline cursor to include this feature before editing it"));
            }
            Some(self.feature_input_boundary(&scene_id, boundary)?)
        } else {
            self.require_creation(&scene_id)?;
            None
        };
        let editing = request.edit_feature.as_ref().and_then(|id| self.scenes[&scene_id].features.get(id));
        let owner = if let Some(feature) = editing {feature.data.owner_part.clone()} else {self.active_parts.get(&(session,scene_id.clone())).cloned()};
        let base = input.as_ref().unwrap_or(self.scene(&scene_id)?);
        let scope = if !C::PART_SCOPED {std::borrow::Cow::Borrowed(base)} else {base.in_part(owner.as_deref())?};
        request.command.check_owner(&scope, owner.as_deref())?;
        let command = request.command.bind_references(&scope)?;
        let scoped = match scope {
            std::borrow::Cow::Owned(scene) => Some(scene),
            std::borrow::Cow::Borrowed(_) => None,
        };
        let preview = request.preview.unwrap_or(false);
        let mut data = PreviewData::default();
        let mut previous_coil = None;
        let command_is_draft = command.provisional();
        if command_is_draft && !preview {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "A sweep draft requires preview mode"));
        }
        let provisional = command_is_draft || draft.as_ref().is_some_and(|d| !d.validate);
        if preview {
            let mut previous = self.previews.remove(&(session, scene_id.clone()));
            if C::SHEET_INPUT {
                if let Some(doc) = self.timelines.get(&scene_id) {
                    let cursor = self.evaluation_cursor(&scene_id, &doc.active);
                    let cached = previous.as_mut().and_then(|p| p.sheet.take());
                    data.sheet = Some(cached.filter(|s| {
                        s.revision == doc.revision && s.branch == doc.active && s.cursor == cursor
                            && s.edit == request.edit_feature && s.owner == owner
                    }).unwrap_or_else(|| SheetPreview {
                        revision: doc.revision, branch: doc.active.clone(), cursor,
                        edit: request.edit_feature.clone(), owner: owner.clone(), input: None,
                    }));
                }
            }
            if let Some(draft) = draft {
                let scope = (self.timelines.get(&scene_id).map_or(0, |doc| doc.revision),
                             request.edit_feature.clone(), owner.clone());
                let previous = previous.filter(|p| p.guides.as_ref().is_some_and(|g| g.scope == scope));
                let send_all = previous.as_ref().is_none_or(|p| Some(&p.revision) != draft.base_revision.as_ref());
                data.guides = Some(GuidePreview {
                    scope, send_all,
                    cache: previous.and_then(|p| p.guides).map(|g| g.cache).unwrap_or_default(),
                    output: crate::protocol::GuideDraft { validated: draft.validate, ..Default::default() },
                });
            } else if let Some(overlay) = previous {
                data.pin_split = overlay.pin_split;
                previous_coil = overlay.coil;
                if request.edit_feature.is_none() {
                    if let Some(cached) = overlay.reusable {
                        if self.timelines.get(&scene_id).is_some_and(|doc| doc.revision == cached.document_revision) {
                            data.drive = cached.drive;
                        }
                    }
                }
            }
        }
        // A live draft never owns an applicable shape, even on an exact command match.
        let reuse_key = if C::REUSE_PREVIEW && !provisional {
            self.timelines.get(&scene_id).and_then(|doc| {
                serde_json::to_vec(&(std::any::type_name::<C>(), &request.edit_feature, &command)).ok().map(|bytes| (doc.revision, bytes))
            })
        } else {
            None
        };
        let session_key = (session, scene_id.clone());
        let reusable = self.previews.get_mut(&session_key).and_then(|overlay| {
            let cached = overlay.reusable.as_ref()?;
            let (revision, bytes) = reuse_key.as_ref()?;
            if cached.document_revision == *revision && cached.command == *bytes {
                overlay.reusable.take()
            } else {
                None
            }
        });
        if !preview {
            if let Some(id) = request.edit_feature {
                let changes = reusable.map(|cached| cached.changes);
                self.rebuild_timeline(&scene_id, None, Some((id.clone(), command.operation())), changes)?;
                return Ok(FeatureResult::Feature(self.scenes[&scene_id].features[&id].data.clone()));
            }
        }
        let changes = if let Some(cached) = reusable {
            cached.changes
        } else {
            let base = input.as_ref().unwrap_or(self.scene(&scene_id)?);
            let source = scoped.as_ref().unwrap_or(base);
            let changes = if preview {
                command.evaluate_preview(source, &mut data)?
            } else {
                command.evaluate(source)?
            };
            self.modeling_evaluations += 1;
            changes
        };
        changes.check_sheet_edits(input.as_ref().unwrap_or(self.scene(&scene_id)?))?;
        self.next_revision += 1;
        if preview {
            let reusable = reuse_key.map(|(document_revision, command)| ReusablePreview {
                document_revision, command, changes: changes.clone(),
                drive: if request.edit_feature.is_none() { data.drive.take() } else { None },
            });
            let source = input.as_ref().unwrap_or(self.scene(&scene_id)?);
            let (result, mut overlay) = changes.preview(source, self.next_revision.to_string(), data)?;
            if matches!(result.operation, Operation::Coil { .. }) && !overlay.shapes.is_empty() {
                let level = previous_coil.filter(|c| c.edit_feature == request.edit_feature)
                    .map_or(CoilPreview::D, |c| c.next_level());
                overlay.coil = Some(CoilPreview {
                    edit_feature: request.edit_feature, level,
                    body_count: overlay.shapes.len(), measured: BTreeMap::new(),
                });
            }
            overlay.sweep_draft = command_is_draft;
            overlay.reusable = reusable;
            self.previews.insert(session_key, overlay);
            return Ok(FeatureResult::Preview(result));
        }
        self.invalidate_previews(&scene_id);
        let feature = if self.timeline_views.contains_key(&scene_id) {
            let mut staged = self.insertion_stage(&scene_id)?;
            let feature = staged.commit_changes(scene_id.clone(), changes, owner)?;
            staged.checkpoint(&scene_id)?;
            self.publish_insertion(&scene_id, staged)?;
            feature
        } else {
            let previous = self.scenes[&scene_id].clone();
            let feature = self.commit_changes(scene_id.clone(), changes, owner)?;
            if let Err(error) = self.checkpoint(&scene_id) {
                self.scenes.insert(scene_id, previous);
                self.trim_cache();
                return Err(error);
            }
            feature
        };
        let tool_name = |op:&Operation| match op {
            Operation::MeshPointsToPlane {..} => Some("Points to Plane"),
            Operation::MeshPointsToPerpendicularPlane {..} => Some("Points to Perpendicular Plane"),
            Operation::MeshPointsToParallelPlane {..} => Some("Points to Parallel Plane"),
            Operation::MeshParallelPlanes {..} => Some("Parallel Planes"),
            Operation::MeshCrossSections {..} => Some("Cross Sections"),
            Operation::Construction{definition,..}=>Some(definition.name()),Operation::Helix{..}=>Some("Helix"),
            Operation::Coil{..}=>Some("Coil"),Operation::Thread{..}=>Some("Thread"),_=>None
        };
        if let Some(name)=tool_name(&feature.operation) {
            let doc = self.timelines.get_mut(&scene_id).unwrap();
            let prefix = format!("{name} ");
            // Count shared feature IDs once across branches. Renaming a feature
            // must not make its number available to the next creation.
            let count = doc.operations.values().filter(|operation| tool_name(operation)==Some(name)).count();
            let next = doc.metadata.values().filter_map(|m| m.name.as_ref())
                .filter_map(|name| name.strip_prefix(&prefix)?.parse::<usize>().ok())
                .max().unwrap_or(0).saturating_add(1).max(count);
            doc.metadata.insert(feature.id.clone(), crate::protocol::FeatureMetadata {
                name: Some(format!("{prefix}{next}")), color: None,
            });
        }
        Ok(FeatureResult::Feature(feature))
    }

    // Evaluation has validated every proposed body before IDs are assigned or the scene is updated.
    fn commit_changes(&mut self, scene_id: String, changes: ProposedChanges, owner: Option<String>) -> Result<Feature> {
        self.commit_recomputed(scene_id, changes, None, owner)
    }

    pub(super) fn commit_recomputed(
        &mut self,
        scene_id: String,
        changes: ProposedChanges,
        previous: Option<&Feature>,
        owner: Option<String>,
    ) -> Result<Feature> {
        changes.check_sheet_edits(&self.scenes[&scene_id])?;
        let affected_solids = changes.affected(true);
        let affected_surfaces = changes.affected(false);
        let (removed_solids,removed_surfaces): (Vec<_>,Vec<_>)=changes.removed.into_iter().partition(|b|self.scenes[&scene_id].bodies[&b.id].shape.is_solid());
        let mut new_surfaces=Vec::new();
        let mut bodies = Vec::new();
        let mut new_solids = Vec::with_capacity(changes.created.len());
        for (index, shape) in changes.created.into_iter().enumerate() {
            let reference = BodyRef {
                scene_id: scene_id.clone(),
                id: previous
                    .and_then(|f| {
                        if let (Some(old), Some(new)) = (f.operation.copy_keys(), changes.operation.copy_keys()) {
                            new.get(index).and_then(|key| old.iter().position(|old_key| old_key == key)).and_then(|i| f.new_solids.get(i))
                        } else if shape.is_solid() { f.new_solids.get(new_solids.len()) } else {f.new_surfaces.get(new_surfaces.len())}
                    })
                    .map(|b| b.id.clone())
                    .unwrap_or_else(|| self.id("body")),
            };
            if shape.is_solid(){new_solids.push(reference.clone());}else{new_surfaces.push(reference.clone());}
            bodies.push(Body {
                reference: reference.clone(),
                shape,
                created_at: reference
                    .id
                    .rsplit('-')
                    .next()
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(self.next_id),
                revision: self.next_revision,
            });
        }
        let id=previous.map(|f| f.id.clone()).unwrap_or_else(||self.id("feature"));
        let scene=&self.scenes[&scene_id];
        let meshes=changes.operation.placed_meshes(scene,&id,&self.next_revision.to_string());
        let (new_meshes,affected_meshes)=changes.operation.mesh_refs(scene,&meshes);
        let mut operation=changes.operation;
        if let Operation::AssemblyJoint { result:Some(result),.. }=&mut operation {
            if let Some(q)=result.coordinates.remove("$new"){result.coordinates.insert(id.clone(),q);}
        }
        let feature = Feature {
            new_meshes,affected_meshes,
            owner_part: owner,
            id,
            operation,
            new_solids,
            affected_solids,
            removed_solids, new_surfaces, affected_surfaces, removed_surfaces,
        };
        let scene = self.scenes.get_mut(&scene_id).unwrap();
        bodies.extend(changes.updated.into_iter().map(|update| update.body));
        if matches!(feature.operation, Operation::Unfold { .. }) {
            for body in &mut bodies {
                if let Some(sheet)=body.shape.sheet.get_mut() {
                    std::rc::Rc::make_mut(sheet).bind_unfold(&feature.id);
                }
            }
        }
        let mut remapped = BTreeMap::<(String, usize), Vec<(String, usize)>>::new();
        for removed in feature.removed_solids.iter().chain(&feature.removed_surfaces) {
            for slot in 0..scene.bodies[&removed.id].shape.slot_count() {
                remapped.insert((removed.id.clone(), slot), Vec::new());
            }
        }
        for body in &mut bodies {
            for (source, faces) in std::mem::take(&mut body.shape.inherited_faces) {
                remapped.entry(source).or_default().extend(
                    faces
                        .into_iter()
                        .map(|slot| (body.reference.id.clone(), slot)),
                );
            }
        }
        let next_topology = scene.face_topology.updated(scene, &feature, &bodies, &remapped)?;
        scene.install_part_geometry(&feature)?;
        // Keep the history flattened: split/rejoin chains must not form cycles when
        // a surviving body ID is reused. Each entry points directly at current faces.
        for descendants in scene.face_successors.values_mut() {
            *descendants = descendants
                .iter()
                .flat_map(|face| {
                    remapped
                        .get(face)
                        .cloned()
                        .unwrap_or_else(|| vec![face.clone()])
                })
                .collect();
            descendants.sort();
            descendants.dedup();
        }
        for (source, mut descendants) in remapped {
            descendants.sort();
            descendants.dedup();
            scene.face_successors.entry(source).or_insert(descendants);
        }
        for removed in feature.removed_solids.iter().chain(&feature.removed_surfaces) {
            scene.bodies.remove(&removed.id);
        }
        let mut faces_by_body = std::collections::BTreeMap::new();
        let mut fillet_faces = BTreeMap::new();
        let mut chamfer_faces = BTreeMap::new();
        for mut body in bodies {
            body.revision = self.next_revision;
            if !body.shape.fillet_faces.is_empty() { fillet_faces.insert(body.reference.id.clone(), std::mem::take(&mut body.shape.fillet_faces)); }
            if !body.shape.chamfer_faces.is_empty() { chamfer_faces.insert(body.reference.id.clone(), std::mem::take(&mut body.shape.chamfer_faces)); }
            faces_by_body.insert(
                body.reference.id.clone(),
                std::mem::take(&mut body.shape.profile_slots),
            );
            scene.bodies.insert(body.reference.id.clone(), body);
        }
        scene.face_topology = next_topology;
        scene.install_construction(&feature);
        scene.install_removal(&feature);
        scene.timeline.push(feature.timeline_entry());
        scene.features.insert(
            feature.id.clone(),
            std::rc::Rc::new(crate::model::StoredFeature {
                data: feature.clone(),
                tool_revision: self.next_revision,
                intersection: changes.intersection,
                pattern_tools: changes.pattern_tools,
                faces_by_body,
                fillet_faces,
                chamfer_faces,
            }),
        );
        Ok(feature)
    }
}
