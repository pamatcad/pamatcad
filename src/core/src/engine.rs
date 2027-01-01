pub(crate) mod modeling;
mod manufacturing;
mod sketching;
mod timeline;
mod dependencies;
mod branches;
mod parameters;
mod persistence;
mod construction;
mod action_history;
mod import;
mod mesh;
mod remove;
mod assembly;
mod parts;
mod measure;
mod materials;

use crate::{
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
    sketch::{Frame, Sketch},
};
use std::collections::BTreeMap;

/// Receives the replayed timeline type (None for cached steps), one-based step and total.
pub type OpenProgress = Box<dyn Fn(Option<&str>, usize, usize) + Send>;

#[derive(Default)]
pub struct Engine {
    materials: materials::PersonalLibrary,
    active_parts: BTreeMap<(u64,String),String>,
    scenes: BTreeMap<String, Scene>,
    timelines: BTreeMap<String, branches::DocumentTimeline>,
    next_id: u64,
    next_revision: u64,
    histories: BTreeMap<String, timeline::TimelineHistory>,
    timeline_views: BTreeMap<String, Scene>,
    action_histories: BTreeMap<String, action_history::ActionHistory>,
    action_before: Option<std::rc::Rc<action_history::Version>>,
    sketch_edits: BTreeMap<String, timeline::SketchEdit>,
    artifacts: timeline::ArtifactCache,
    modeling_evaluations: u64,
    suppress_timeline_log: bool,
    previews: BTreeMap<(u64, String), modeling::PreviewOverlay>,
    sketch_previews: BTreeMap<(u64, String), Sketch>,
    glyph_cache: std::rc::Rc<std::cell::RefCell<crate::sketch::GlyphCache>>,
}

impl Engine {
    pub fn scene_catalog(&self) -> impl Iterator<Item = &SceneData> {
        self.scenes.values().map(|scene| &scene.data)
    }

    fn id(&mut self, kind: &str) -> String {
        self.next_id += 1;
        format!("{kind}-{}", self.next_id)
    }

    fn scene(&self, id: &str) -> Result<&Scene> {
        self.timeline_views.get(id).or_else(|| self.scenes.get(id))
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Scene does not exist"))
    }

    fn sketch(&self, reference: &SketchRef) -> Result<&Sketch> {
        self.scene(&reference.scene_id)?
            .sketches
            .get(&reference.id)
            .ok_or_else(|| {
                CoreError::new(ErrorCode::NotFound, "Sketch does not exist in this scene")
            })
    }

    pub(crate) fn display_digest(&self, reference: &SketchRef) -> Option<&std::cell::OnceCell<String>> {
        let scene = self.scene(&reference.scene_id).ok()?;
        // Linked copies use a placement/source ID. Intersections live in features.
        if reference.id.contains('/') || scene.features.contains_key(&reference.id) {
            return None;
        }
        let sketch = scene.sketches.get(&reference.id)?;
        (sketch.data.completed && sketch.projections.is_empty()).then_some(&sketch.display_digest)
    }

    fn require_sketch_writable(&self, reference: &SketchRef) -> Result<()> {
        if let Some(edit) = self.sketch_edits.get(&reference.scene_id) {
            if edit.sketch != reference.id {
                return Err(CoreError::new(ErrorCode::InvalidState, "Finish or cancel the active sketch edit first"));
            }
            Ok(())
        } else {
            self.require_head(&reference.scene_id)
        }
    }

    fn sketch_mut(&mut self, reference: &SketchRef) -> Result<&mut Sketch> {
        self.require_sketch_writable(reference)?;
        let scenes = if self.sketch_edits.contains_key(&reference.scene_id) {
            &mut self.timeline_views
        } else {
            &mut self.scenes
        };
        scenes.get_mut(&reference.scene_id).and_then(|scene| scene.sketches.get_mut(&reference.id))
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Sketch does not exist in this scene"))
    }

    // Parameter definitions remain document-wide, while geometry reads use the displayed boundary.
    fn formula_scene(&self, id: &str) -> Result<std::borrow::Cow<'_, Scene>> {
        if let Some(edit) = self.sketch_edits.get(id) {
            let mut scene = self.branch_definitions(id, &self.timelines[id].active)?;
            scene.sketches.insert(edit.sketch.clone(), self.timeline_views[id].sketches[&edit.sketch].clone());
            Ok(std::borrow::Cow::Owned(scene))
        } else {
            Ok(std::borrow::Cow::Borrowed(self.scene(id)?))
        }
    }

    fn body(&self, reference: &BodyRef) -> Result<&Body> {
        self.scene(&reference.scene_id)?
            .bodies
            .get(&reference.id)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Body does not exist in this scene"))
    }

    fn face_frame(&self, face: &FaceRef) -> Result<Frame> {
        let (body, slot) = self.scene(face.scene_id())?.resolve_face(face)?;
        body.shape.face_frame(slot)
    }

    pub fn execute(&mut self, request: Request) -> Result<Response> {
        self.execute_for(0, request)
    }

    pub fn end_session(&mut self, session: u64) {
        self.active_parts.retain(|(owner,_),_|*owner!=session);
        self.cancel_session_gestures(session);
        self.previews.retain(|(owner, _), _| *owner != session);
        self.sketch_previews
            .retain(|(owner, _), _| *owner != session);
    }

    fn invalidate_previews(&mut self, scene: &str) {
        self.previews.retain(|(_, id), _| id != scene);
        self.sketch_previews.retain(|(_, id), _| id != scene);
    }

    pub fn execute_for(&mut self, session: u64, request: Request) -> Result<Response> {
        self.execute_with_progress(session, request, None)
    }

    pub fn execute_with_progress(&mut self, session: u64, request: Request, progress: Option<OpenProgress>) -> Result<Response> {
        // The editor and background exports can own separate engines in the
        // same process. Resize the shared OCCT pool only between operations.
        static POOL: std::sync::RwLock<()> = std::sync::RwLock::new(());
        if let Request::Performance(query) = request {
            let mib = query.cache_mib.unwrap_or(self.artifacts.document_mib);
            if mib > 512 {
                return Err(CoreError::new(ErrorCode::InvalidParameter, "Cache per document must be 0 to 512 MiB"));
            }
            let collect = query.collect_cache == Some(true) || mib != self.artifacts.document_mib;
            let status = {
                let _idle = POOL.write().unwrap_or_else(|e| e.into_inner());
                crate::kernel::performance(query, mib)?
            };
            self.artifacts.document_mib = mib;
            if collect {
                self.trim_cache();
            }
            return Ok(Response::Performance(status));
        }
        let _active = POOL.read().unwrap_or_else(|e| e.into_inner());
        self.execute_with_history(session, request, progress)
    }

    fn dispatch(&mut self, session: u64, request: Request) -> Result<Response> {
        match request {
            Request::Performance(_) => unreachable!("Handled before document history"),
            Request::CamState(i) => self.cam_state(&i.scene_id).map(Response::CamState),
            Request::CamSetup(i) => self.cam_setup(i).map(Response::CamSetup),
            Request::CamContour(i) => self.cam_step(i,CamKind::Contour).map(Response::CamContour),
            Request::CamPocket(i) => self.cam_step(i,CamKind::Pocket).map(Response::CamPocket),
            Request::CamEdit(i) => self.cam_edit(i).map(Response::CamEdit),
            Request::CamGenerate(i) => self.cam_generate(i).map(Response::CamGenerate),
            Request::CamGenerateGcode(i) => {
                let program=self.cam_generate(CamQuery{scene_id:i.scene_id,setup:i.setup,steps:i.steps})?;
                crate::cam::post(program,i.source,i.split).map(Response::CamGenerateGcode)
            }
            Request::SceneHistoryStatus(_) | Request::SceneUndo(_) | Request::SceneRedo(_)
            | Request::SketchGestureBegin(_) | Request::SketchGestureFinish(_) | Request::SketchGestureCancel(_) => unreachable!(),
            Request::SceneSave(input) => self.save_archive(input).map(Response::SceneSave),
            Request::SceneOpen(_) => unreachable!("Handled before document history"),
            Request::SheetRules(input) => {
                self.scene(&input.scene_id)?;
                Ok(Response::SheetRules(crate::sheet_metal::rules()?))
            }
            Request::SheetInfo(body) => Ok(Response::SheetInfo(
                crate::sheet_metal::info(self.scene(&body.scene_id)?, &body)?)),
            Request::SheetFlatPattern(body) => Ok(Response::SheetFlatPattern(
                crate::sheet_metal::flat(self.scene(&body.scene_id)?, &body)?)),
            Request::SheetExportDxf(input) => Ok(Response::SheetExportDxf(
                crate::sheet_metal::export(self.scene(&input.body.scene_id)?, input)?)),
            Request::SceneExport(input) => Ok(Response::SceneExport(
                self.scene(&input.scene_id)?
                    .export(&input)?,
            )),
            Request::SceneCapture(input) => Ok(Response::SceneCapture(
                self.scene(&input.scene_id)?.capture(&input)?,
            )),
            Request::SceneCreate(input) => {
                if let Some(material) = &input.default_material {
                    material.validate()?;
                }
                let scene = Scene::new(
                    self.id("scene"),
                    input.name,
                    input.units.unwrap_or_default(),
                );
                let data = scene.data.clone();
                let mut timeline = branches::DocumentTimeline::new(scene.clone());
                if let Some(material) = input.default_material {
                    timeline.default_material = material;
                }
                self.timelines.insert(data.id.clone(), timeline);
                self.scenes.insert(data.id.clone(), scene);
                Ok(Response::SceneCreate(data))
            }
            Request::PartActivate(input) => {
                let key = (session,input.scene_id.clone());
                let scene = self.scene(&input.scene_id)?;
                if let Some(part) = input.part {
                    if !scene.parts().definitions.contains_key(&part) { return Err(CoreError::new(ErrorCode::NotFound,"Part does not exist")); }
                    self.active_parts.insert(key,part);
                } else {self.active_parts.remove(&key);}
                self.invalidate_previews(&input.scene_id);
                Ok(Response::PartActivate(()))
            }
            Request::SceneRemove(input) => self.remove_objects(input).map(Response::SceneRemove),
            Request::PartsList(input) => Ok(Response::PartsList(self.scene(&input.scene_id)?.parts())),
            Request::AssemblyConnector(input) => self.execute_modeling(session, input).map(Response::AssemblyConnector),
            Request::AssemblyJoint(input) => self.execute_modeling(session, input).map(Response::AssemblyJoint),
            Request::AssemblyConstraint(input) => self.execute_modeling(session, input).map(Response::AssemblyConstraint),
            Request::AssemblyRigidGroup(input) => self.execute_modeling(session, input).map(Response::AssemblyRigidGroup),
            Request::AssemblyMotionLink(input) => self.execute_modeling(session, input).map(Response::AssemblyMotionLink),
            Request::AssemblyGuidedChain(input) => self.execute_modeling(session, input).map(Response::AssemblyGuidedChain),
            Request::AssemblyFlexibility(input) => self.execute_modeling(session, input).map(Response::AssemblyFlexibility),
            Request::AssemblyPosition(input) => self.execute_modeling(session, input).map(Response::AssemblyPosition),
            Request::AssemblyMove(input) => self.execute_modeling(session, input).map(Response::AssemblyMove),
            Request::AssemblyDrive(input) => self.execute_modeling(session, input).map(Response::AssemblyDrive),
            Request::AssemblyInspect(input) => assembly::inspect(self.scene(&input.scene_id)?).map(Response::AssemblyInspect),
            Request::AssemblyInterference(input) => assembly::interference(self.scene(&input.scene_id)?, input).map(Response::AssemblyInterference),
            Request::PartApply(input) => {
                if matches!(&input.command.action, PartAction::Create { objects, .. } if objects.is_empty()) {
                    return Err(CoreError::new(ErrorCode::InvalidParameter, "Select at least one object for the Part"));
                }
                self.execute_modeling(session, input).map(Response::PartApply)
            }
            Request::ConstructionList(input) => {
                let scene=self.scene(&input.scene_id)?;
                let mut objects=scene.data.construction.clone();
                // Reattach to the surviving wall after downstream rigid moves.
                for feature in scene.features.values() {
                    let Operation::Thread{inputs,section:Some(section)}=&feature.data.operation else {continue};
                    let Some(mut annotation)=section.annotation.clone() else {continue};
                    let Ok((body,slot))=scene.resolve_face(&inputs.face) else {continue};
                    if let Ok(wall)=body.shape.thread_face(slot) {
                        annotation.attach(&wall);
                        objects.thread_annotations.push(annotation);
                    }
                }
                if let Some(doc)=self.timelines.get(&input.scene_id){
                    for p in &mut objects.planes{if let Some(name)=doc.metadata.get(&p.reference.id).and_then(|m|m.name.as_ref()){p.name=name.clone();}}
                    for a in &mut objects.axes{if let Some(name)=doc.metadata.get(&a.reference.id).and_then(|m|m.name.as_ref()){a.name=name.clone();}}
                    for p in &mut objects.helices{if let Some(name)=doc.metadata.get(&p.reference.id).and_then(|m|m.name.as_ref()){p.name=name.clone();}}
                    for p in &mut objects.points{if let Some(name)=doc.metadata.get(&p.reference.id).and_then(|m|m.name.as_ref()){p.name=name.clone();}}
                }
                Ok(Response::ConstructionList(objects))
            },
            Request::ConstructionCreate(input) => self.execute_modeling(session, input).map(Response::ConstructionCreate),
            Request::ConstructionResize(input) => self.resize_construction_plane(input).map(Response::ConstructionResize),
            Request::ParametersList(input) => self.list_parameters(input).map(Response::ParametersList),
            Request::ParametersChange(input) => self.change_parameters(input).map(Response::ParametersChange),
            Request::SceneEvaluateFormula(input) => {
                let units = self.scene(&input.scene_id)?.data.units;
                let unit = input.unit.unwrap_or_else(|| units.unit(input.expected_dimension));
                if unit.dimension() != input.expected_dimension {
                    return Err(CoreError::new(ErrorCode::InvalidParameter, "Formula unit has the wrong dimension"));
                }
                let result = self.formula_scene(&input.scene_id)?
                    .evaluate_formula(&input.expression, unit, input.sketch.as_ref())?;
                Ok(Response::SceneEvaluateFormula(result))
            }
            Request::SceneClose(query) => {
                self.active_parts.retain(|(_,id),_|id!=&query.scene_id);
                self.scenes
                    .remove(&query.scene_id)
                    .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Scene does not exist"))?;
                self.invalidate_previews(&query.scene_id);
                self.histories.remove(&query.scene_id);
                self.timelines.remove(&query.scene_id);
                self.timeline_views.remove(&query.scene_id);
                self.sketch_edits.remove(&query.scene_id);
                self.action_histories.remove(&query.scene_id);
                self.trim_cache();
                self.artifacts.clear_display_mesh();
                Ok(Response::SceneClose(()))
            }
            Request::SketchCreate(input) => {
                let input = self.scene(input.plane.scene_id())?.bind_faces(input)?;
                self.require_creation(input.plane.scene_id())?;
                let frame = match &input.plane {
                    SketchSupport::Plane(plane) => {
                        if !self.scene(&plane.scene_id)?.has_plane(plane) {
                            return Err(CoreError::new(
                                ErrorCode::NotFound,
                                "Construction plane does not exist",
                            ));
                        }
                        self.scene(&plane.scene_id)?.plane(plane)?.frame
                    }
                    SketchSupport::Face(face) => self.face_frame(face)?,
                };
                let mut sketch = Sketch::new(
                    self.id("sketch"),
                    input.plane,
                    frame,
                    self.glyph_cache.clone(),
                );
                sketch.data.owner_part = self.active_parts.get(&(session,sketch.data.scene_id.clone())).cloned();
                sketch.data.name = input.name;
                self.validate_sketch_name(
                    &sketch.data.scene_id,
                    &sketch.data.id,
                    sketch.data.name.as_deref(),
                )?;
                let data = sketch.data.clone();
                if let Some(previous_view) = self.timeline_views.get(&data.scene_id).cloned() {
                    let mut working = previous_view.clone();
                    working.sketches.insert(data.id.clone(), sketch);
                    self.timeline_views.insert(data.scene_id.clone(), working);
                    self.sketch_edits.insert(data.scene_id.clone(), timeline::SketchEdit {
                        sketch: data.id.clone(), previous_view: Some(previous_view),
                    });
                } else {
                    self.scenes.get_mut(&data.scene_id).unwrap().sketches.insert(data.id.clone(), sketch);
                }
                self.invalidate_previews(&data.scene_id);
                Ok(Response::SketchCreate(data))
            }
            Request::SketchIntersect(input) => self.execute_modeling(session, input).map(Response::SketchIntersect),
            Request::SketchGetProxy(query) if !query.preview.unwrap_or(false) &&
                self.scene(&query.sketch.scene_id)?.features.contains_key(&query.sketch.id) => {
                let scene = self.scene(&query.sketch.scene_id)?;
                let geometry = scene.intersection(&query.sketch.id)
                    .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "3D sketch does not exist"))?;
                Ok(Response::SketchGetProxy(geometry.proxy(query.sketch, query.regions.unwrap_or(true))))
            }
            Request::SketchGetProxy(query) => Ok(Response::SketchGetProxy(
                self.view_sketch(
                    session,
                    &SketchViewQuery {
                        sketch: query.sketch,
                        preview: query.preview,
                    },
                )?
                .proxy(query.regions.unwrap_or(true))?,
            )),
            Request::PrimitiveAdd(mut input) => {
                if let Primitive::Text(p) = &mut input.primitive {
                    let scene = self.formula_scene(&input.sketch.scene_id)?;
                    let evaluated = scene.evaluate_formula(&p.size, scene.data.units.length, Some(&input.sketch))?;
                    p.size = Formula::Evaluated(evaluated);
                }
                let data = self.update_sketch_for(
                    session,
                    input.preview.unwrap_or(false),
                    &input.sketch,
                    |sketch| sketch.add_primitive(input.primitive),
                )?;
                Ok(Response::PrimitiveAdd(data))
            }
            Request::SketchTextUpdate(input) => {
                let mut parameters = self
                    .sketch(&input.sketch)?
                    .texts
                    .get(&input.id)
                    .ok_or_else(|| {
                        CoreError::new(ErrorCode::NotFound, "Text object does not exist")
                    })?
                    .parameters
                    .clone();
                macro_rules! apply_fields {
                    ($($field:ident),*) => { $(if let Some(value) = input.parameters.$field { parameters.$field = value; })* };
                }
                apply_fields!(
                    text,
                    origin,
                    size,
                    font_base64,
                    font_index,
                    font_family,
                    weight,
                    italic,
                    horizontal,
                    vertical,
                    guide,
                    construction
                );
                let scene = self.formula_scene(&input.sketch.scene_id)?;
                parameters.size = Formula::Evaluated(
                    scene.evaluate_formula(&parameters.size, scene.data.units.length, Some(&input.sketch))?,
                );
                self.update_sketch_for(
                    session,
                    input.preview.unwrap_or(false),
                    &input.sketch,
                    |sketch| sketch.update_text(&input.id, parameters).map(|_| ()),
                )?;
                let text = self
                    .view_sketch(
                        session,
                        &SketchViewQuery {
                            sketch: input.sketch,
                            preview: input.preview,
                        },
                    )?
                    .texts[&input.id]
                    .clone();
                Ok(Response::SketchTextUpdate(text))
            }
            Request::SketchFitGeometry(input) => self.fit_geometry(session, input).map(Response::SketchFitGeometry),
            Request::SketchPatternAdd(input) => {
                let units=self.scene(&input.sketch.scene_id)?.data.units;
                let external=self.external_dimensions(&input.sketch)?;
                let preview=input.preview.unwrap_or(false);
                let id=self.update_sketch_for(session,preview,&input.sketch,|s|s.set_pattern(None,input.parameters,units,&external))?;
                let state=self.view_sketch(session,&SketchViewQuery{sketch:input.sketch,preview:Some(preview)})?;
                Ok(Response::SketchPatternAdd(state.patterns[&id].clone()))
            }
            Request::SketchPatternUpdate(input) => {
                let units=self.scene(&input.sketch.scene_id)?.data.units;
                let external=self.external_dimensions(&input.sketch)?;
                let preview=input.preview.unwrap_or(false);
                let id=self.update_sketch_for(session,preview,&input.sketch,|s|s.set_pattern(Some(input.id),input.parameters,units,&external))?;
                let state=self.view_sketch(session,&SketchViewQuery{sketch:input.sketch,preview:Some(preview)})?;
                Ok(Response::SketchPatternUpdate(state.patterns[&id].clone()))
            }
            Request::SketchTextExplode(input) => {
                let geometry =
                    self.update_sketch(&input.sketch, |sketch| sketch.explode_text(&input.id))?;
                Ok(Response::SketchTextExplode(geometry))
            }
            Request::SketchComplete(input) => {
                self.complete_sketch(input).map(Response::SketchComplete)
            }
            Request::SketchFind(input) => self.find_sketch(input).map(Response::SketchFind),
            Request::SketchState(input) => Ok(Response::SketchState(
                self.view_sketch(session, &input)?.state(),
            )),
            Request::SketchEdit(input) => self.edit_sketch(input).map(Response::SketchEdit),
            Request::SketchCancel(input) => self.cancel_sketch(input).map(Response::SketchCancel),
            Request::SketchSettings(input) => {
                self.sketch_settings(input).map(Response::SketchSettings)
            }
            Request::SketchRecompute(input) => {
                self.sketch(&input.sketch)?.ensure_editable()?;
                self.recompute_sketch(&input.sketch)?;
                Ok(Response::SketchRecompute(
                    self.sketch(&input.sketch)?.status.clone(),
                ))
            }
            Request::SketchConstraintAdd(input) => {
                let sketch = self.sketch(&input.sketch)?;
                sketch.ensure_editable()?;
                if let Some(existing) = sketch.matching_constraint(input.kind, &input.parameters)? {
                    return Ok(Response::SketchConstraintAdd(existing));
                }
                self.update_sketch(&input.sketch, |sketch| {
                    sketch.add_constraint(input.kind, input.parameters)
                })
                .map(Response::SketchConstraintAdd)
            }
            Request::SketchDimensionAdd(input) => self
                .add_sketch_dimension(input)
                .map(Response::SketchDimensionAdd),
            Request::SketchDimensionUpdate(input) => self
                .update_sketch_dimension(input)
                .map(Response::SketchDimensionUpdate),
            Request::SketchRemove(input) => {
                self.remove_sketch_items(input).map(Response::SketchRemove)
            }
            Request::SketchModifyCurves(input) => self
                .modify_sketch_curves(session, input)
                .map(Response::SketchModifyCurves),
            Request::SketchTransform(input) => self
                .transform_sketch(session, input)
                .map(Response::SketchTransform),
            Request::SketchConstruction(input) => {
                self.update_sketch(&input.sketch, |s| {
                    let mut entities = input.entities.clone();
                    for reference in &entities {
                        s.ensure_text_frame_editable(&reference.id)?;
                        if s.spline_helper(&reference.id) {
                            s.ensure_pattern_editable(&reference.id)?;
                        }
                        if !input.construction {
                            s.ensure_spline_helper_editable(&reference.id)?;
                        }
                    }
                    let owners = entities
                        .iter()
                        .filter_map(|r| s.text_owner(&r.id).map(|t| t.id.clone()))
                        .collect::<std::collections::BTreeSet<_>>();
                    for id in owners {
                        let text = s.texts.get_mut(&id).unwrap();
                        text.parameters.construction = input.construction;
                        entities.extend(
                            text.geometry
                                .points
                                .iter()
                                .chain(&text.geometry.curves)
                                .cloned(),
                        );
                    }
                    let mut selected = s.selected_entities(&entities)?;
                    selected.retain(|id| id != "origin" && !s.spline_helper(id));
                    for id in &selected {
                        s.entities.get_mut(id).unwrap().construction = input.construction;
                    }
                    for instance in s.patterns.values_mut().flat_map(|p| &mut p.instances) {
                        for (source, output) in &instance.entities {
                            if selected.contains(&output.id) {
                                instance.construction_overrides.insert(source.clone(), input.construction);
                            }
                        }
                    }
                    Ok(())
                })?;
                Ok(Response::SketchConstruction(
                    self.sketch(&input.sketch)?.state(),
                ))
            }
            Request::SketchProject(input) => {
                self.project_geometry(input).map(Response::SketchProject)
            }
            Request::SketchSplineJoin(input) => {
                self.update_sketch(&input.sketch, |s| s.join_splines(&input.from, &input.to))?;
                Ok(Response::SketchSplineJoin(
                    self.sketch(&input.sketch)?.state(),
                ))
            }
            Request::SketchSplineHandleMode(input) => {
                self.update_sketch(&input.sketch, |s| {
                    s.set_spline_handle_mode(&input.point, input.mode)
                })?;
                Ok(Response::SketchSplineHandleMode(
                    self.sketch(&input.sketch)?.state(),
                ))
            }
            Request::SketchSupportUpdate(input) => self
                .update_sketch_support(input)
                .map(Response::SketchSupportUpdate),
            Request::SketchDrag(input) => {
                self.drag_sketch_geometry(input).map(Response::SketchDrag)
            }
            Request::TimelineStatus(input) => self.timeline_status(&input.scene_id).map(Response::TimelineStatus),
            Request::FeatureGet(input) => {
                self.scene(&input.scene_id)?;
                self.scenes[&input.scene_id].features.get(&input.id)
                    .map(|feature| {
                        let mut data = feature.data.clone();
                        if let Some(operation) = self.timelines[&input.scene_id].operations.get(&input.id) {
                            // Keep this branch's evaluated formula values when its definition
                            // is current; only overlay an actually changed shared definition.
                            let version = |operation: &Operation| dependencies::fingerprint(&serde_json::to_value(operation).unwrap());
                            if version(operation) != version(&data.operation) { data.operation = operation.clone(); }
                        }
                        Response::FeatureGet(data)
                    })
                    .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Feature does not exist in this scene"))
            },
            Request::FeatureFaces(input) => self.scene(&input.scene_id)?.generated_feature_faces(&input.id).map(Response::FeatureFaces),
            Request::TimelineSeek(input) => self.seek_timeline(input).map(Response::TimelineSeek),
            Request::DependencyGraph(input) => self.branch_graph(input).map(Response::DependencyGraph),
            Request::CacheBreakdown(input) => self.cache_breakdown(&input.scene_id).map(Response::CacheBreakdown),
            Request::CacheConfigure(input) => self.configure_cache(input).map(Response::CacheConfigure),
            Request::BranchCreate(input) => self.create_branch(input).map(Response::BranchCreate),
            Request::BranchActivate(input) => self.activate_branch(input).map(Response::BranchActivate),
            Request::TimelineRecompute(input) => self.recompute_branches(input).map(Response::TimelineRecompute),
            Request::TimelineReplay(input) => self.replay_branch(input).map(Response::TimelineReplay),
            Request::TimelineMutation(input) => self.mutate_timeline(input).map(Response::TimelineMutation),
            Request::FeatureMetadataUpdate(input) => self.feature_metadata(input).map(Response::FeatureMetadataUpdate),
            Request::RelatedFeatures(input) => self.related_features(input).map(Response::RelatedFeatures),
            Request::SceneLog(input) => self.read_log(input).map(Response::SceneLog),
            Request::TimelineList(input) => Ok(Response::TimelineList(
                { self.scene(&input.scene_id)?; self.scenes[&input.scene_id].timeline.clone() },
            )),
            Request::RegionsAll(input) => Ok(Response::RegionsAll(
                self.sketch(&input.sketch)?.all_regions()?,
            )),
            Request::RegionOnly(input) => Ok(Response::RegionOnly(
                self.sketch(&input.sketch)?.only_region()?,
            )),
            Request::SolidAlign(input) => self.execute_modeling(session, input).map(Response::SolidAlign),
            Request::SolidMove(input) => self.execute_modeling(session, input).map(Response::SolidMove),
            Request::SolidMirror(input) => self.execute_modeling(session, input).map(Response::SolidMirror),
            Request::SolidPattern(input) => {
                if matches!(input.command.layout, SolidPatternLayout::Transform { .. }) {
                    return Err(CoreError::new(ErrorCode::InvalidParameter, "Use solid.move or solid.mirror for body placement"));
                }
                self.execute_modeling(session,input).map(Response::SolidPattern)
            },
            Request::SolidFillet(input) => self.execute_modeling(session,input).map(Response::SolidFillet),
            Request::SolidShell(input) => self.execute_modeling(session,input).map(Response::SolidShell),
            Request::SolidOffsetFace(input) => self.execute_modeling(session,input).map(Response::SolidOffsetFace),
            Request::SolidBoolean(input) => self.execute_modeling(session,input).map(Response::SolidBoolean),
            Request::MeshFitFlatSurface(input) => self.execute_modeling(session,input).map(Response::MeshFitFlatSurface),
            Request::MeshFitCurvedSurface(mut input) => {
                let draft = match &mut input.command {
                    CurvedSurfaceInputs::Guides(fit) => {
                        if fit.draft.is_some() && (input.preview != Some(true) ||
                            !matches!(fit.method, Some(MeshFitMethod::CurveNetwork))) {
                            return Err(CoreError::new(ErrorCode::InvalidParameter, "Draft updates require a Curve network preview"));
                        }
                        fit.draft.take()
                    }
                    CurvedSurfaceInputs::Legacy(_) if input.edit_feature.is_some() => None,
                    CurvedSurfaceInputs::Legacy(_) => return Err(CoreError::new(ErrorCode::InvalidParameter,
                        "New curved surfaces require guide lines. Point-only inputs can only edit an existing point fit")),
                };
                self.execute_modeling_with_draft(session,input,draft).map(Response::MeshFitCurvedSurface)
            }
            Request::BaseFlange(input) => self.execute_modeling(session,input).map(Response::BaseFlange),
            Request::EdgeFlange(input) => self.execute_modeling(session,input).map(Response::EdgeFlange),
            Request::Bend(input) => self.execute_modeling(session,input).map(Response::Bend),
            Request::ConvertToSolid(input) => self.execute_modeling(session,input).map(Response::ConvertToSolid),
            Request::Cutout(input) => self.execute_modeling(session,input).map(Response::Cutout),
            Request::SheetHole(input) => self.execute_modeling(session,input).map(Response::SheetHole),
            Request::SheetSlot(input) => self.execute_modeling(session,input).map(Response::SheetSlot),
            Request::Punch(input) => self.execute_modeling(session,input).map(Response::Punch),
            Request::SheetRectangularPattern(input) => self.execute_modeling(session,input).map(Response::SheetRectangularPattern),
            Request::SheetCircularPattern(input) => self.execute_modeling(session,input).map(Response::SheetCircularPattern),
            Request::SheetMirror(input) => self.execute_modeling(session,input).map(Response::SheetMirror),
            Request::Unfold(input) => self.execute_modeling(session,input).map(Response::Unfold),
            Request::Refold(input) => self.execute_modeling(session,input).map(Response::Refold),
            Request::SurfacePatch(input) => self.execute_modeling(session,input).map(Response::SurfacePatch),
            Request::SurfaceExtrude(input) => self.execute_modeling(session,input).map(Response::SurfaceExtrude),
            Request::SurfaceSweep(input) => self.execute_modeling(session,input).map(Response::SurfaceSweep),
            Request::SurfaceRevolve(input) => self.execute_modeling(session,input).map(Response::SurfaceRevolve),
            Request::SurfaceLoft(input) => self.execute_modeling(session,input).map(Response::SurfaceLoft),
            Request::SurfaceTrim(input) => self.execute_modeling(session,input).map(Response::SurfaceTrim),
            Request::SurfaceStitch(input) => self.execute_modeling(session,input).map(Response::SurfaceStitch),
            Request::SurfaceUnstitch(input) => self.execute_modeling(session,input).map(Response::SurfaceUnstitch),
            Request::SurfaceMoveFaces(input) => self.execute_modeling(session,input).map(Response::SurfaceMoveFaces),
            Request::SurfaceDeleteFaces(input) => self.execute_modeling(session,input).map(Response::SurfaceDeleteFaces),
            Request::SurfaceReverseNormals(input) => self.execute_modeling(session,input).map(Response::SurfaceReverseNormals),
            Request::SurfaceExtend(input) => self.execute_modeling(session,input).map(Response::SurfaceExtend),
            Request::SurfaceCutByPlane(input) => self.execute_modeling(session,input).map(Response::SurfaceCutByPlane),
            Request::SurfaceEditControlPoints(input) => self.execute_modeling(session,input).map(Response::SurfaceEditControlPoints),
            Request::SurfaceImport(input) => self.execute_modeling(session,input).map(Response::SurfaceImport),
            Request::SurfaceNetQuery(q) => {
                let (body,slot)=self.scene(q.face.scene_id())?.resolve_face(&q.face)?;
                body.shape.control_net(slot).map(Response::SurfaceNetQuery)
            }
            Request::SurfaceProperties(q) => self.body(&q.body)?.shape.surface_properties().map(Response::SurfaceProperties),
            Request::SolidSplitBody(input) => self.execute_modeling(session,input).map(Response::SolidSplitBody),
            Request::SolidChamfer(input) => self.execute_modeling(session,input).map(Response::SolidChamfer),
            Request::MeshImport(input) => self.import_mesh(session,input).map(Response::MeshImport),
            Request::MeshMove(input) => self.execute_modeling(session,input).map(Response::MeshMove),
            Request::MeshPointsToPlane(input) => self.execute_modeling(session,input).map(Response::MeshPointsToPlane),
            Request::MeshPointsToPerpendicularPlane(input) => self.execute_modeling(session,input).map(Response::MeshPointsToPerpendicularPlane),
            Request::MeshPointsToParallelPlane(input) => self.execute_modeling(session,input).map(Response::MeshPointsToParallelPlane),
            Request::MeshParallelPlanes(input) if input.preview != Some(true) && input.command.planes.len() < 2 =>
                Err(CoreError::new(ErrorCode::InvalidParameter, "Add at least two planes")),
            Request::MeshCrossSections(input) => self.execute_modeling(session,input).map(Response::MeshCrossSections),
            Request::MeshParallelPlanes(input) => self.execute_modeling(session,input).map(Response::MeshParallelPlanes),
            Request::MeshRegions(input) => self.execute_modeling(session,input).map(Response::MeshRegions),
            Request::MeshGenerateRegions(input) => self.execute_modeling(session,input).map(Response::MeshGenerateRegions),
            Request::MeshRegenerateRegions(input) => self.execute_modeling(session,input).map(Response::MeshRegenerateRegions),
            Request::MeshCombineRegions(input) => self.execute_modeling(session,input).map(Response::MeshCombineRegions),
            Request::MeshSplitRegion(input) => self.execute_modeling(session,input).map(Response::MeshSplitRegion),
            Request::MeshCreateRegion(input) => self.execute_modeling(session,input).map(Response::MeshCreateRegion),
            Request::MeshReassignTriangles(input) => self.execute_modeling(session,input).map(Response::MeshReassignTriangles),
            Request::MeshAssignSurface(input) => self.execute_modeling(session,input).map(Response::MeshAssignSurface),
            Request::MeshRefitRegions(input) => self.execute_modeling(session,input).map(Response::MeshRefitRegions),
            Request::MeshRemoveRegions(input) => self.execute_modeling(session,input).map(Response::MeshRemoveRegions),
            Request::MeshSimplify(input) => self.execute_modeling(session,input).map(Response::MeshSimplify),
            Request::MeshOrient(input) => self.execute_modeling(session,input).map(Response::MeshOrient),
            Request::MeshCalibrate(input) => self.execute_modeling(session,input).map(Response::MeshCalibrate),
            Request::MeshScale(input) => self.execute_modeling(session,input).map(Response::MeshScale),
            Request::CutWithPins(input) => self.execute_modeling(session,input).map(Response::CutWithPins),
            Request::MembraneSlot(input) => self.execute_modeling(session,input).map(Response::MembraneSlot),
            Request::BranchedSlot(input) => self.execute_modeling(session,input).map(Response::BranchedSlot),
            Request::MembraneBottom(input) => self.execute_modeling(session,input).map(Response::MembraneBottom),
            Request::BranchedBottom(input) => self.execute_modeling(session,input).map(Response::BranchedBottom),
            Request::MembraneSide(input) => self.execute_modeling(session,input).map(Response::MembraneSide),
            Request::BranchedSide(input) => self.execute_modeling(session,input).map(Response::BranchedSide),
            Request::MeshTessellate(input) => self.execute_modeling(session,input).map(Response::MeshTessellate),
            Request::SolidImport(input) => self.import_solid(session,input).map(Response::SolidImport),
            Request::SolidLoft(input) => self.execute_modeling(session, input).map(Response::SolidLoft),
            Request::ConstructionHelix(input) => self.execute_modeling(session, input).map(Response::ConstructionHelix),
            Request::SolidCoil(input) => self.execute_modeling(session, input).map(Response::SolidCoil),
            Request::SolidThread(input) => self.execute_modeling(session, input).map(Response::SolidThread),
            Request::ThreadCatalog(_) => Ok(Response::ThreadCatalog(crate::solid::thread::catalog())),
            Request::SolidSweep(input) => self.execute_modeling(session,input).map(Response::SolidSweep),
            Request::SolidRevolve(input) => self.execute_modeling(session,input).map(Response::SolidRevolve),
            Request::SolidExtrude(input) => self
                .execute_modeling(session, input)
                .map(Response::SolidExtrude),
            Request::BodiesAll(input) => Ok(Response::BodiesAll(
                self.scene(&input.scene_id)?
                    .bodies
                    .values()
                    .map(|body| body.reference.clone())
                    .chain(self.scene(&input.scene_id)?.mesh_bodies().into_keys().map(|id|BodyRef{scene_id:input.scene_id.clone(),id}))
                    .collect(),
            )),
            Request::ExtrudeFacesAll(input) => Ok(Response::ExtrudeFacesAll(
                self.scene(input.profile.scene_id())?
                    .feature_faces_for(&input,"extrude")?,
            )),
            Request::ExtrudeFaceOnly(input) => {
                let matches = self
                    .scene(input.profile.scene_id())?
                    .feature_faces_for(&input,"extrude")?;
                match matches.as_slice() {
                    [face] => Ok(Response::ExtrudeFaceOnly(face.clone())),
                    [] => Err(CoreError::new(
                        ErrorCode::NotFound,
                        "No surviving face matches this extrusion selector",
                    )),
                    _ => Err(CoreError::new(
                        ErrorCode::AmbiguousFace,
                        "Multiple faces match this extrusion selector",
                    )),
                }
            }
            Request::SweepFacesAll(input) => Ok(Response::SweepFacesAll(self.scene(input.profile.scene_id())?.feature_faces_for(&input, "sweep")?)),
            Request::SweepFaceOnly(input) => {
                let faces = self.scene(input.profile.scene_id())?.feature_faces_for(&input, "sweep")?;
                match faces.as_slice() {
                    [face] => Ok(Response::SweepFaceOnly(face.clone())),
                    [] => Err(CoreError::new(ErrorCode::NotFound, "No surviving Sweep face matches the selector")),
                    _ => Err(CoreError::new(ErrorCode::AmbiguousFace, "Multiple Sweep faces match the selector")),
                }
            }
            Request::RevolveFacesAll(input) => Ok(Response::RevolveFacesAll(
                self.scene(input.profile.scene_id())?
                    .feature_faces_for(&input,"revolve")?,
            )),
            Request::RevolveFaceOnly(input) => {
                let matches = self
                    .scene(input.profile.scene_id())?
                    .feature_faces_for(&input,"revolve")?;
                match matches.as_slice() {
                    [face] => Ok(Response::RevolveFaceOnly(face.clone())),
                    [] => Err(CoreError::new(
                        ErrorCode::NotFound,
                        "No surviving face matches this revolve selector",
                    )),
                    _ => Err(CoreError::new(
                        ErrorCode::AmbiguousFace,
                        "Multiple faces match this revolve selector",
                    )),
                }
            }
            Request::SceneMeasure(input) => Ok(Response::SceneMeasure(
                measure::measure(self.scene(&input.scene_id)?, input.items)?,
            )),
            Request::FaceProperties(face) => {
                let (body, slot) = self.scene(face.scene_id())?.resolve_face(&face)?;
                Ok(Response::FaceProperties(body.shape.face_properties(slot)?))
            }
            Request::FacesAll(input) => {
                let ids = self.body(&input.body)?.shape.face_ids(None)?;
                Ok(Response::FacesAll(
                    ids.into_iter().map(|slot| self.scene(&input.body.scene_id)?.named_face(&input.body.id,slot)).collect::<Result<_>>()?,
                ))
            }
            Request::FaceOnly(input) => {
                let face = match input {
                    FaceQuery::Origin { body, origin } => {
                        let face = FaceRef::Origin {
                            scene_id: body.scene_id,
                            body_id: body.id,
                            origin,
                        };
                        self.face_frame(&face)?;
                        face
                    }
                    FaceQuery::Normal { body, normal } => {
                        let face_id = self.body(&body)?.shape.face_by_normal(normal)?;
                        self.scene(&body.scene_id)?.named_face(&body.id,face_id)?
                    }
                };
                Ok(Response::FaceOnly(face))
            }
            Request::BodyGet(input) => {
                if input.body.id.starts_with("mesh-") && self.scene(&input.body.scene_id)?.mesh_bodies().contains_key(&input.body.id) {
                    Ok(Response::BodyGet(input.body))
                }else{Ok(Response::BodyGet(self.body(&input.body)?.reference.clone()))}
            }
            Request::MaterialsCollections(_) => Ok(Response::MaterialsCollections(self.materials.library())),
            Request::MaterialsEdit(input) => self.materials.edit(input).map(Response::MaterialsEdit),
            Request::MaterialsList(query) => {
                self.scene(&query.scene_id)?;
                Ok(Response::MaterialsList(materials::catalog()))
            }
            Request::BodySetMaterial(input) => self.set_material(input).map(Response::BodySetMaterial),
            Request::BodyPhysicalProperties(query) => self.physical_properties(query).map(Response::BodyPhysicalProperties),
            Request::BodyRevisions(query) => {
                let scene = self.scene(&query.scene_id)?;
                let materials = self.material_map(scene);
                let default = &self.timelines[&query.scene_id].default_material;
                Ok(Response::BodyRevisions(scene.bodies
                    .values()
                    .map(|b| BodyRevision {
                        kind:b.shape.kind(),
                        material: b.shape.is_solid().then(|| materials.get(&b.reference.id).copied().unwrap_or(default).clone()),
                        body: b.reference.clone(),
                        revision: b.revision.to_string(),
                    }).chain(self.scene(&query.scene_id)?.mesh_bodies().into_iter().map(|(id,m)|BodyRevision{kind:BodyKind::Mesh,material:None,body:BodyRef{id,scene_id:query.scene_id.clone()},revision:m.revision}))
                    .collect(),
                ))
            }
            Request::SceneGetProxyFor(query) => {
                let result = self.proxy_for(session, query);
                self.trim_cache();
                result.map(Response::SceneGetProxyFor)
            },
            Request::SceneDiscardPreview(query) => {
                self.scene(&query.scene_id)?;
                self.sketch_previews
                    .remove(&(session, query.scene_id.clone()));
                self.previews.remove(&(session, query.scene_id));
                Ok(Response::SceneDiscardPreview(()))
            }
            Request::BodyVertices(input) => {
                let body = self.body(&input.body)?;
                Ok(Response::BodyVertices(
                    body.shape
                        .vertices(&body.reference, &body.revision.to_string())?,
                ))
            }
            Request::BodyMesh(input) => Ok(Response::BodyMesh(
                if input.body.id.starts_with("mesh-") {
                    self.scene(&input.body.scene_id)?.mesh_bodies().get(&input.body.id).ok_or_else(|| CoreError::new(ErrorCode::NotFound,"Mesh body no longer exists"))?.triangles()
                } else {self.body(&input.body)?.shape.triangle_mesh()?}
            )),
            Request::BodyProperties(input) => Ok(Response::BodyProperties(BodyProperties {
                volume: Volume {
                    value: self.body(&input.body)?.shape.volume()?,
                    unit: VolumeUnit::CubicMillimetres,
                },
            })),
        }
    }
}
