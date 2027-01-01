use super::*;
use super::modeling::ProposedChanges;
use crate::sketch::{DragGoal, LINEAR_TOLERANCE};
fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
impl Engine {
    pub(super) fn validate_sketch_name(
        &self,
        scene: &str,
        id: &str,
        name: Option<&str>,
    ) -> Result<()> {
        if let Some(name) = name {
            if name.trim().is_empty()
                || self
                    .scenes.get(scene).ok_or_else(|| invalid("Scene does not exist"))?
                    .sketches
                    .values()
                    .any(|s| s.data.id != id && s.data.name.as_deref() == Some(name))
            {
                return Err(invalid(
                    "Sketch name must be nonempty and unique in the scene",
                ));
            }
        }
        Ok(())
    }
    pub(super) fn external_dimensions(
        &self,
        reference: &SketchRef,
    ) -> Result<BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>> {
        let mut values = BTreeMap::new();
        let scene = self.formula_scene(&reference.scene_id)?;
        for sketch in scene.sketches.values() {
            if sketch.data.id == reference.id {
                continue;
            }
            for d in sketch.dimensions.values() {
                let value = (sketch.entity_ref(&d.id).into(), d.computed.clone());
                for name in
                    std::iter::once(sketch.data.id.as_str()).chain(sketch.data.name.as_deref())
                {
                    for dimension in
                        std::iter::once(d.id.as_str()).chain(d.parameters.name.as_deref())
                    {
                        values.insert(
                            format!("sketches[{name}]dimension[{dimension}]"),
                            value.clone(),
                        );
                    }
                }
                values.insert(format!("{}{}", sketch.data.id, d.id), value);
            }
        }
        for p in scene.parameters.values() {
            let value = (FormulaValueRef::Parameter(ParameterRef {scene_id:reference.scene_id.clone(),parameter_id:p.id.clone()}),p.computed.clone());
            values.insert(p.name.clone(), value.clone());
            values.insert(format!("parameters[{}]", p.name), value);
        }
        Ok(values)
    }
    pub(super) fn update_sketch<T>(
        &mut self,
        reference: &SketchRef,
        action: impl FnOnce(&mut Sketch) -> Result<T>,
    ) -> Result<T> {
        self.update_sketch_for(0, false, reference, action)
    }
    pub(super) fn view_sketch(&self, session: u64, query: &SketchViewQuery) -> Result<&Sketch> {
        if query.preview.unwrap_or(false) {
            self.sketch_previews
                .get(&(session, query.sketch.scene_id.clone()))
                .filter(|s| s.data.id == query.sketch.id)
                .ok_or_else(|| {
                    CoreError::new(ErrorCode::PreviewUnavailable, "No cached sketch preview")
                })
        } else {
            self.sketch(&query.sketch)
        }
    }
    pub(super) fn update_sketch_for<T>(
        &mut self,
        session: u64,
        preview: bool,
        reference: &SketchRef,
        action: impl FnOnce(&mut Sketch) -> Result<T>,
    ) -> Result<T> {
        self.update_sketch_checked(session, preview, reference, action, |_, _| Ok(()), &[])
    }
    fn update_sketch_checked<T>(
        &mut self,
        session: u64,
        preview: bool,
        reference: &SketchRef,
        action: impl FnOnce(&mut Sketch) -> Result<T>,
        validate: impl FnOnce(&Sketch, &T) -> Result<()>,
        drag: &[DragGoal],
    ) -> Result<T> {
        self.require_sketch_writable(reference)?;
        if preview {
            self.sketch_previews
                .remove(&(session, reference.scene_id.clone()));
        }
        let units = self.scene(&reference.scene_id)?.data.units;
        let external = self.external_dimensions(reference)?;
        let mut sketch = self.sketch(reference)?.clone();
        sketch.pattern_axes = self.scene(&reference.scene_id)?.data.construction.axes.iter().map(|axis| (axis.reference.id.clone(), axis.geometry.clone())).collect();
        sketch.ensure_editable()?;
        let result = action(&mut sketch)?;
        if sketch.auto_recompute {
            if !drag.is_empty() {
                sketch.solve_drag(units, &external, drag)?;
            } else {
                sketch.solve(units, &external)?;
            }
        } else {
            sketch.status.state = SketchSolveState::Stale;
            sketch.validate_geometry()?;
        }
        validate(&sketch, &result)?;
        self.validate_dimension_dependencies(&sketch)?;
        sketch.revision += 1;
        if preview {
            self.sketch_previews
                .insert((session, reference.scene_id.clone()), sketch);
            return Ok(result);
        }
        *self.sketch_mut(reference)? = sketch;
        self.invalidate_previews(&reference.scene_id);
        Ok(result)
    }
    fn validate_dimension_dependencies(&self, candidate: &Sketch) -> Result<()> {
        let scene = self.formula_scene(&candidate.data.scene_id)?;
        fn visit(
            id: &str,
            scene: &Scene,
            candidate: &Sketch,
            path: &mut Vec<String>,
            done: &mut std::collections::BTreeSet<String>,
        ) -> Result<()> {
            if path.iter().any(|p| p == id) {
                return Err(invalid("Cross-sketch dimension dependency cycle"));
            }
            if !done.insert(id.to_owned()) {
                return Ok(());
            }
            let sketch = if id == candidate.data.id {
                candidate
            } else {
                scene
                    .sketches
                    .get(id)
                    .ok_or_else(|| invalid("Referenced sketch does not exist"))?
            };
            path.push(id.to_owned());
            for projection in sketch.projections.values() {
                if let ProjectionSource::SketchCurve(curve) = &projection.source {
                    visit(&curve.sketch_id, scene, candidate, path, done)?;
                }
            }
            let dependencies = sketch
                .dimensions
                .values()
                .flat_map(|d| d.dependencies.iter().cloned())
                .chain(
                    sketch
                        .texts
                        .values()
                        .flat_map(|t| match &t.parameters.size {
                            Formula::Evaluated(e) => e.references.as_slice(),
                            _ => &[],
                        })
                        .map(|r| r.reference()),
                ).chain(sketch.offset_dependencies()).chain(sketch.pattern_dependencies());
            for reference in dependencies {
                let Some(r) = reference.dimension() else { continue; };
                let source = if r.sketch_id == candidate.data.id {
                    candidate
                } else {
                    scene
                        .sketches
                        .get(&r.sketch_id)
                        .ok_or_else(|| invalid("Referenced sketch does not exist"))?
                };
                if !source.dimensions.contains_key(&r.id) {
                    return Err(invalid("Cannot remove a referenced dimension"));
                }
                if r.sketch_id != id {
                    visit(&r.sketch_id, scene, candidate, path, done)?;
                }
            }
            path.pop();
            Ok(())
        }
        // Evaluated formulas carry their dependencies in the shared wire representation.
        // Walk that representation so new modeling commands do not need sketch-specific hooks.
        fn check_formulas(value: &serde_json::Value, candidate: &Sketch) -> Result<()> {
            match value {
                serde_json::Value::Object(fields) => {
                    if fields.contains_key("expression")
                        && fields.contains_key("computed")
                        && fields.contains_key("dimension")
                    {
                        if let Ok(formula) =
                            serde_json::from_value::<EvaluatedFormula<FormulaUnit>>(value.clone())
                        {
                            for reference in formula.references {
                                let value = reference.reference();
                                let Some(r) = value.dimension() else { continue; };
                                if r.sketch_id == candidate.data.id
                                    && !candidate.dimensions.contains_key(&r.id)
                                {
                                    return Err(invalid("Cannot remove a dimension referenced by a timeline feature"));
                                }
                            }
                        }
                    }
                    for child in fields.values() {
                        check_formulas(child, candidate)?;
                    }
                }
                serde_json::Value::Array(items) => {
                    for child in items {
                        check_formulas(child, candidate)?;
                    }
                }
                _ => (),
            }
            Ok(())
        }
        for feature in scene.features.values() {
            let value = serde_json::to_value(&feature.data.operation)
                .map_err(|_| invalid("Cannot read feature formula dependencies"))?;
            check_formulas(&value, candidate)?;
        }
        let mut done = std::collections::BTreeSet::new();
        for id in scene.sketches.keys() {
            visit(id, &scene, candidate, &mut vec![], &mut done)?;
        }
        Ok(())
    }
    pub(super) fn recompute_sketch(&mut self, r: &SketchRef) -> Result<()> {
        self.require_sketch_writable(r)?;
        let external = self.external_dimensions(r)?;
        let units = self.scene(&r.scene_id)?.data.units;
        let mut sketch = self.sketch(r)?.clone();
        sketch.display_digest.take();
        sketch.pattern_axes = self.scene(&r.scene_id)?.data.construction.axes.iter().map(|axis| (axis.reference.id.clone(), axis.geometry.clone())).collect();
        sketch.solve(units, &external)?;
        self.validate_dimension_dependencies(&sketch)?;
        sketch.revision += 1;
        *self.sketch_mut(r)? = sketch;
        self.invalidate_previews(&r.scene_id);
        Ok(())
    }
    pub(super) fn find_sketch(&self, input: SketchFind) -> Result<SketchData> {
        if input.id.is_some() == input.name.is_some() {
            return Err(invalid("Find a sketch by either ID or name"));
        }
        self.scene(&input.scene_id)?
            .sketches
            .values()
            .find(|s| {
                input.id.as_ref() == Some(&s.data.id)
                    || (input.name.is_some() && input.name == s.data.name)
            })
            .map(|s| s.data.clone())
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Sketch not found"))
    }
    pub(super) fn edit_sketch(&mut self, input: SketchQuery) -> Result<SketchData> {
        let id = &input.sketch.scene_id;
        self.scene(id)?;
        let head = &self.scenes[id];
        if self.sketch_edits.contains_key(id) || head.sketches.values().any(|s| !s.data.completed) {
            return Err(CoreError::new(ErrorCode::InvalidState, "Finish or cancel the active sketch edit first"));
        }
        if !self.timelines[id].sketches.contains_key(&input.sketch.id) { return Err(CoreError::new(ErrorCode::NotFound, "Sketch does not exist in this scene")); }
        let after = head.timeline.iter().position(|entry| matches!(entry, TimelineEntry::Sketch {id} if id == &input.sketch.id))
            .ok_or_else(|| invalid("Sketch has no completed timeline entry"))? + 1;
        let mut view = self.feature_input_boundary(id, after)?;
        let mut working = view.sketches.get(&input.sketch.id).unwrap_or(&self.timelines[id].sketches[&input.sketch.id]).clone();
        working.saved = Some(Box::new(working.clone()));
        working.display_digest.take();
        working.data.completed = false;
        let data = working.data.clone();
        view.sketches.insert(data.id.clone(), working);
        let previous_view = self.timeline_views.insert(id.clone(), view);
        self.sketch_edits.insert(id.clone(), super::timeline::SketchEdit {sketch: data.id.clone(), previous_view});
        self.invalidate_previews(id);
        self.trim_cache();
        Ok(data)
    }
    pub(super) fn cancel_sketch(&mut self, input: SketchQuery) -> Result<()> {
        self.require_sketch_writable(&input.sketch)?;
        self.sketch(&input.sketch)?.ensure_editable()?;
        if let Some(edit) = self.sketch_edits.remove(&input.sketch.scene_id) {
            self.timeline_views.remove(&input.sketch.scene_id);
            if let Some(previous) = edit.previous_view {
                self.timeline_views.insert(input.sketch.scene_id.clone(), previous);
            }
        } else {
            let scene = self.scenes.get_mut(&input.sketch.scene_id).unwrap();
            let sketch = scene.sketches.remove(&input.sketch.id).unwrap();
            if let Some(saved) = sketch.saved { scene.sketches.insert(input.sketch.id, *saved); }
        }
        self.invalidate_previews(&input.sketch.scene_id);
        self.trim_cache();
        Ok(())
    }
    pub(super) fn complete_sketch(&mut self, input: SketchQuery) -> Result<SketchData> {
        self.require_sketch_writable(&input.sketch)?;
        self.sketch(&input.sketch)?.ensure_editable()?;
        let mut sketch = self.sketch(&input.sketch)?.clone();
        sketch.pattern_axes = self.scene(&input.sketch.scene_id)?.data.construction.axes.iter().map(|axis| (axis.reference.id.clone(), axis.geometry.clone())).collect();
        sketch.solve(
            self.scene(&input.sketch.scene_id)?.data.units,
            &self.external_dimensions(&input.sketch)?,
        )?;
        self.validate_dimension_dependencies(&sketch)?;
        for operation in self.timelines[&input.sketch.scene_id].operations.values() {
            match operation {
                Operation::SurfaceLoft { inputs, .. } => for section in &inputs.sections {
                    if let SurfaceLoftSection::Profile { profile: ProfileRef::Region(r), .. } = section {
                        sketch.retain_profile(r);
                    }
                },
                Operation::Loft { inputs, .. } => for section in &inputs.sections { if let LoftSection::Profile { profile: ProfileRef::Region(r), .. } = section { sketch.retain_profile(r); } },
                Operation::Sweep { inputs, parameters, .. } => {
                    for region in inputs.profile.regions() { sketch.retain_profile(region); }
                    if let SweepSection::Sections { sections } = &parameters.section { for section in sections { if let ProfileRef::Region(r) = &section.profile { sketch.retain_profile(r); } } }
                },
                Operation::Extrude { inputs, .. } => for region in inputs.profile.regions() { sketch.retain_profile(region); },
                Operation::SurfaceExtrude { inputs } => for region in &inputs.regions { sketch.retain_profile(region); },
                Operation::SurfaceSweep { inputs } => {
                    let mut retain = |p: &SurfaceSweepProfile| {
                        if let SurfaceSweepProfile::Profile(ProfileRef::Region(r)) = p { sketch.retain_profile(r); }
                    };
                    retain(&inputs.profile);
                    if let Some(SurfaceSweepSection::Sections { sections }) = inputs.parameters.as_ref().and_then(|p| p.section.as_ref()) {
                        for section in sections { retain(&section.profile); }
                    }
                    for p in &inputs.additional_profiles { if let ProfileRef::Region(r) = p { sketch.retain_profile(r); } }
                }
                Operation::SurfaceRevolve { inputs, .. } => for region in &inputs.regions { sketch.retain_profile(region); },
                Operation::Revolve { inputs, .. } => match &inputs.profile {
                    RevolveProfiles::Region(region) => sketch.retain_profile(region),
                    RevolveProfiles::Regions(regions) => for region in regions { sketch.retain_profile(region); },
                    _ => {},
                },
                _ => {},
            }
        }
        sketch.complete()?;
        sketch.saved = None;
        if !self
            .scene(&input.sketch.scene_id)?
            .timeline
            .iter()
            .any(|e| matches!(e,TimelineEntry::Sketch{id}if id==&sketch.data.id))
        {
            let data = sketch.data.clone();
            if self.timeline_views.contains_key(&data.scene_id) {
                let mut staged = self.insertion_stage(&data.scene_id)?;
                let scene = staged.scenes.get_mut(&data.scene_id).unwrap();
                scene.timeline.push(TimelineEntry::Sketch { id: data.id.clone() });
                scene.sketches.insert(data.id.clone(), sketch);
                staged.checkpoint(&data.scene_id)?;
                self.publish_insertion(&data.scene_id, staged)?;
                return Ok(data);
            }
            let scene = self.scenes.get_mut(&data.scene_id).unwrap();
            scene.timeline.push(TimelineEntry::Sketch {
                id: data.id.clone(),
            });
            scene.sketches.insert(data.id.clone(), sketch);
            self.checkpoint(&data.scene_id)?;
            self.invalidate_previews(&data.scene_id);
            return Ok(data);
        }
        self.rebuild_with_sketch(sketch)
    }

    pub(super) fn sketch_settings(&mut self, input: SketchSettings) -> Result<SketchState> {
        self.validate_sketch_name(
            &input.sketch.scene_id,
            &input.sketch.id,
            input.name.as_deref(),
        )?;
        self.update_sketch(&input.sketch, |sketch| {
            if let Some(name) = input.name {
                sketch.data.name = Some(name);
            }
            if let Some(auto) = input.auto_recompute {
                sketch.auto_recompute = auto;
            }
            Ok(())
        })?;
        Ok(self.sketch(&input.sketch)?.state())
    }
    pub(super) fn add_sketch_dimension(&mut self, input: AddDimension) -> Result<SketchDimension> {
        let units = self.scene(&input.sketch.scene_id)?.data.units;
        let before = self.sketch(&input.sketch)?.status.degrees_of_freedom;
        let id = self.update_sketch(&input.sketch, |sketch| {
            for r in input
                .parameters
                .points
                .iter()
                .chain(&input.parameters.curves)
                .chain(input.parameters.line.iter())
                .chain(input.parameters.curve.iter())
            {
                sketch.check_reference(r)?;
            }
            sketch.validate_dimension(input.kind, &input.parameters)?;
            if input.parameters.name.as_ref().is_some_and(|name| {
                name.trim().is_empty()
                    || sketch
                        .dimensions
                        .values()
                        .any(|d| d.parameters.name.as_ref() == Some(name))
            }) {
                return Err(invalid(
                    "Dimension name must be nonempty and unique in the sketch",
                ));
            }
            let id = sketch.id("dimension");
            let unit = units.unit(if input.kind == DimensionKind::Angle {
                FormulaDimension::Angle
            } else {
                FormulaDimension::Length
            });
            sketch.dimensions.insert(
                id.clone(),
                SketchDimension {
                    id: id.clone(),
                    kind: input.kind,
                    parameters: input.parameters,
                    computed: FormulaQuantity { value: 0., unit },
                    dependencies: vec![],
                },
            );
            crate::sketch::capture_line_distance_sides(sketch)?;
            Ok(id)
        })?;
        if self.sketch(&input.sketch)?.auto_recompute
            && self.sketch(&input.sketch)?.status.degrees_of_freedom == before
        {
            self.update_sketch(&input.sketch, |sketch| {
                let d = sketch.dimensions.get_mut(&id).unwrap();
                d.parameters.mode = DimensionMode::Driven;
                d.parameters.value = None;
                d.parameters.line_distance_side = None;
                Ok(())
            })?;
        }
        Ok(self.sketch(&input.sketch)?.dimensions[&id].clone())
    }
    pub(super) fn update_sketch_dimension(
        &mut self,
        input: UpdateDimension,
    ) -> Result<SketchDimension> {
        // Presentation-only edits do not solve, change geometry revisions, or invalidate proxies.
        if let Some(annotation) = &input.annotation {
            if annotation.position.iter().any(|v| !v.is_finite()) {
                return Err(invalid("Dimension annotation coordinates must be finite"));
            }
        }
        let update_presentation = |d: &mut SketchDimension| -> Result<()> {
            if let Some(kind) = input.display_kind {
                if !matches!(d.kind, DimensionKind::Radius | DimensionKind::Diameter) {
                    return Err(invalid("Display kind requires a radius or diameter dimension"));
                }
                d.parameters.display_kind = Some(kind);
            }
            if let Some(annotation) = &input.annotation {
                d.parameters.annotation = Some(annotation.clone());
            }
            Ok(())
        };
        if (input.annotation.is_some() || input.display_kind.is_some())
            && input.value.is_none() && input.name.is_none() && input.mode.is_none()
        {
            let sketch = self.sketch_mut(&input.sketch)?;
            sketch.ensure_editable()?;
            let d = sketch.dimensions.get_mut(&input.id)
                .ok_or_else(|| invalid("Dimension does not exist"))?;
            update_presentation(d)?;
            return Ok(d.clone());
        }
        self.update_sketch(&input.sketch, |sketch| {
            if input.name.as_ref().is_some_and(|name| {
                name.trim().is_empty()
                    || sketch
                        .dimensions
                        .values()
                        .any(|d| d.id != input.id && d.parameters.name.as_ref() == Some(name))
            }) {
                return Err(invalid("Dimension name must be nonempty and unique"));
            }
            let d = sketch
                .dimensions
                .get_mut(&input.id)
                .ok_or_else(|| invalid("Dimension does not exist"))?;
            update_presentation(d)?;
            if let Some(value) = input.value {
                d.parameters.value = Some(value);
                sketch.bindings.remove(&input.id);
            }
            if let Some(name) = input.name {
                d.parameters.name = Some(name);
            }
            if let Some(mode) = input.mode {
                d.parameters.mode = mode;
                if mode == DimensionMode::Driven {
                    d.parameters.line_distance_side = None;
                }
                if mode == DimensionMode::Driving && d.parameters.value.is_none() {
                    d.parameters.value =
                        Some(Formula::Number(d.computed.value * d.computed.unit.scale()));
                }
            }
            crate::sketch::capture_line_distance_sides(sketch)?;
            Ok(())
        })?;
        Ok(self.sketch(&input.sketch)?.dimensions[&input.id].clone())
    }
    pub(super) fn remove_sketch_items(
        &mut self,
        mut input: RemoveSketchItems,
    ) -> Result<SketchState> {
        self.update_sketch(&input.sketch, |sketch| {
            let mut ids = vec![];
            let patterns=input.ids.iter().filter(|id|sketch.patterns.contains_key(*id)).cloned().collect::<std::collections::BTreeSet<_>>();
            for id in &patterns {sketch.remove_pattern(id)?;}
            input.ids.retain(|id|!patterns.contains(id));
            for id in &input.ids {sketch.ensure_pattern_editable(id)?;}
            let offsets = input.ids.iter().filter_map(|id| sketch.offset_owner(id).map(|o| o.id.clone()))
                .collect::<std::collections::BTreeSet<_>>();
            let mut removed_offset_items = std::collections::BTreeSet::new();
            for id in offsets {
                let offset = sketch.offsets.remove(&id).unwrap();
                let fixed = format!("{id}-fixed");
                sketch.constraints.remove(&fixed); sketch.fixed.remove(&fixed);
                removed_offset_items.insert(id); removed_offset_items.insert(fixed);
                for r in offset.sides.into_iter().flatten() {
                    removed_offset_items.insert(r.id.clone()); ids.push(r.id);
                }
            }
            for id in &input.ids {
                if removed_offset_items.contains(id) { continue; }
                if sketch.texts.contains_key(id) {
                    if let Some(frame) = &sketch.texts[id].frame {
                        ids.extend(frame.references().iter().map(|r| r.id.clone()));
                    }
                    let geometry = sketch.explode_text(id)?;
                    ids.extend(
                        geometry
                            .points
                            .iter()
                            .chain(&geometry.curves)
                            .map(|r| r.id.clone()),
                    );
                } else if let Some(projection) = sketch.projections.remove(id) {
                    ids.extend(projection.entities.into_iter().map(|r| r.id));
                    let fixed = format!("{id}-fixed");
                    sketch.constraints.remove(&fixed);
                    sketch.fixed.remove(&fixed);
                } else {
                    sketch.ensure_text_outline_editable(id)?;
                    sketch.ensure_text_frame_editable(id)?;
                    if sketch.entities.get(id).is_some_and(|e| e.projected)
                        || sketch
                            .projections
                            .keys()
                            .any(|p| id == &format!("{p}-fixed"))
                    {
                        return Err(invalid(
                            "Projected geometry is read-only; remove its projection",
                        ));
                    }
                    ids.push(id.clone());
                }
            }
            input.ids = ids;
            sketch.ensure_pattern_inputs_survive(&input.ids.iter().cloned().collect())?;
            sketch.spline_removal(&mut input.ids)?;
            sketch.ensure_pattern_inputs_survive(&input.ids.iter().cloned().collect())?;
            if sketch.offsets.values().any(|o| o.sources.iter().any(|r| input.ids.contains(&r.id))) {
                return Err(invalid("Remove dependent offsets before deleting their source curves"));
            }
            let curve_points = input
                .ids
                .iter()
                .filter_map(|id| match &sketch.entities.get(id)?.geometry {
                    SketchGeometry::Line { from, to } => Some(vec![from.clone(), to.clone()]),
                    SketchGeometry::Arc {
                        center, from, to, ..
                    } => Some(vec![center.clone(), from.clone(), to.clone()]),
                    _ => None,
                })
                .flatten()
                .collect::<Vec<_>>();
            if !curve_points.is_empty() {
                let remaining = sketch
                    .entities
                    .values()
                    .filter(|e| {
                        !input.ids.contains(&e.reference.id)
                            && !matches!(e.geometry, SketchGeometry::Point { .. })
                    })
                    .map(|e| e.reference.clone())
                    .collect::<Vec<_>>();
                let used = sketch.selected_entities(&remaining)?;
                for id in curve_points {
                    if id != "origin" && !used.contains(&id) && !input.ids.contains(&id) {
                        input.ids.push(id);
                    }
                }
            }
            if input
                .ids
                .iter()
                .any(|id| id == "origin" || id == "origin-fixed")
            {
                return Err(invalid("Cannot remove the sketch origin"));
            }
            for id in &input.ids {
                if sketch.dimensions.values().any(|d| {
                    !input.ids.contains(&d.id)
                        && d.dependencies
                            .iter()
                            .any(|r| r.dimension().is_some_and(|r| r.sketch_id == sketch.data.id && r.id == *id))
                }) {
                    return Err(invalid("Cannot remove a referenced dimension"));
                }
                if sketch.entities.values().any(|e| {
                    !input.ids.contains(&e.reference.id)
                        && match &e.geometry {
                            SketchGeometry::Line { from, to } => from == id || to == id,
                            SketchGeometry::Arc {
                                center, from, to, ..
                            } => center == id || from == id || to == id,
                            SketchGeometry::Circle { center, .. }
                            | SketchGeometry::Ellipse { center, .. } => center == id,
                            SketchGeometry::Spline { points, .. } => points.contains(id),
                            _ => false,
                        }
                }) {
                    return Err(invalid("Cannot remove a point still used by a curve"));
                }
                let found = sketch.entities.remove(id).is_some()
                    | sketch.dimensions.remove(id).is_some()
                    | sketch.constraints.remove(id).is_some();
                if !found {
                    return Err(invalid("Sketch item does not exist"));
                }
                sketch.fixed.remove(id);
                sketch.bindings.remove(id);
            }
            sketch.ellipse_axes.retain(|id, axes| {
                for axis in axes {
                    if axis.as_ref().is_some_and(|id| input.ids.contains(id)) {
                        *axis = None;
                    }
                }
                !input.ids.contains(id)
            });
            sketch.constraints.retain(|_, c| {
                !c.parameters
                    .points
                    .iter()
                    .chain(&c.parameters.curves)
                    .any(|r| input.ids.contains(&r.id))
            });
            sketch.dimensions.retain(|_, d| {
                !d.parameters
                    .points
                    .iter()
                    .chain(&d.parameters.curves)
                    .chain(d.parameters.line.iter())
                    .chain(d.parameters.curve.iter())
                    .any(|r| input.ids.contains(&r.id))
            });
            Ok(())
        })?;
        Ok(self.sketch(&input.sketch)?.state())
    }
    pub(super) fn drag_sketch_geometry(
        &mut self,
        input: DragSketchGeometry,
    ) -> Result<SketchState> {
        let (reference, entity) = match &input {
            DragSketchGeometry::Point(input) => (&input.sketch, &input.point),
            DragSketchGeometry::Spline { sketch, spline, .. } => (sketch, spline),
            DragSketchGeometry::Line { sketch, line, .. } => (sketch, line),
            DragSketchGeometry::Circle { sketch, circle, .. } => (sketch, circle),
            DragSketchGeometry::Curve { sketch, curve, .. } => (sketch, curve),
        };
        let sketch = self.sketch(reference)?;
        sketch.check_reference(entity)?;
        sketch.ensure_text_outline_editable(&entity.id)?;
        sketch.ensure_offset_editable(&entity.id)?;
        sketch.ensure_pattern_editable(&entity.id)?;
        // Frame helpers are constraint references. Only the center can be dragged,
        // moving the text as a rigid object instead of deforming its rectangle.
        if let Some(text) = sketch.text_frame_owner(&entity.id) {
            if entity.id != text.frame.as_ref().unwrap().center.id {
                return Err(invalid("Text frame geometry cannot be dragged independently; drag the text or its center"));
            }
        }
        let entity = &sketch.entities[&entity.id];
        if entity.projected {
            return Err(invalid("Projected geometry is read-only"));
        }
        let mut targets = match (&input, &entity.geometry) {
            (DragSketchGeometry::Spline { spline, points, .. }, SketchGeometry::Spline { .. }) => {
                let mut expected: std::collections::BTreeSet<_> = sketch
                    .selected_entities(std::slice::from_ref(spline))?
                    .into_iter()
                    .filter(|id| matches!(sketch.entities[id].geometry, SketchGeometry::Point { .. }))
                    .collect();
                let mut goals = Vec::with_capacity(points.len());
                for target in points {
                    sketch.check_reference(&target.point)?;
                    if !expected.remove(&target.point.id) {
                        return Err(invalid("Spline drag requires each defining point and tangent tip exactly once"));
                    }
                    goals.push(DragGoal::Point(target.point.id.clone(), target.position));
                }
                if !expected.is_empty() {
                    return Err(invalid("Spline drag requires every defining point and tangent tip"));
                }
                goals
            }
            (DragSketchGeometry::Spline { .. }, _) => return Err(invalid("Select a spline to drag")),
            (DragSketchGeometry::Point(input), SketchGeometry::Point { .. }) => {
                vec![DragGoal::Point(input.point.id.clone(), input.position)]
            }
            (
                DragSketchGeometry::Line { from, to, .. },
                SketchGeometry::Line { from: a, to: b },
            ) => {
                vec![
                    DragGoal::Point(a.clone(), *from),
                    DragGoal::Point(b.clone(), *to),
                ]
            }
            (
                DragSketchGeometry::Circle {
                    circle, position, ..
                }
                | DragSketchGeometry::Curve {
                    curve: circle,
                    position,
                    ..
                },
                SketchGeometry::Circle { .. } | SketchGeometry::Arc { .. },
            ) => vec![DragGoal::CircularEdge(circle.id.clone(), *position)],
            (DragSketchGeometry::Circle { .. } | DragSketchGeometry::Curve { .. }, _) => {
                return Err(invalid("Select a circle or arc to drag"))
            }
            (DragSketchGeometry::Point(_), _) => return Err(invalid("Select a point to drag")),
            (DragSketchGeometry::Line { .. }, _) => return Err(invalid("Select a line to drag")),
        };
        if let DragSketchGeometry::Point(input) = &input {
            let nodes = sketch.spline_handles();
            if let Some((_, handles)) = nodes.get(&input.point.id) {
                let origin = sketch.point_position(&input.point.id)?;
                for handle in handles {
                    let position = sketch.point_position(&handle.id)?;
                    targets.push(DragGoal::Point(
                        handle.id.clone(),
                        std::array::from_fn(|i| position[i] + input.position[i] - origin[i]),
                    ));
                }
            } else if let Some((point, (_, handles))) = nodes.iter().find(|(_, (mode, handles))| {
                *mode == SplineHandleMode::Aligned
                    && handles.len() == 2
                    && handles.contains(&input.point)
            }) {
                let center = sketch.point_position(point)?;
                let other = handles.iter().find(|r| **r != input.point).unwrap();
                let tip = sketch.point_position(&other.id)?;
                let length = (tip[0] - center[0]).hypot(tip[1] - center[1]);
                let direction = std::array::from_fn::<_, 2, _>(|i| input.position[i] - center[i]);
                let distance = direction[0].hypot(direction[1]);
                if distance > LINEAR_TOLERANCE {
                    // Rotate the other handle without coupling the two lengths.
                    // These remain drag goals; permanent constraints take priority.
                    targets.push(DragGoal::Point(point.clone(), center));
                    targets.push(DragGoal::Point(
                        other.id.clone(),
                        std::array::from_fn(|i| center[i] - direction[i] * length / distance),
                    ));
                }
            }
        }
        self.update_sketch_checked(
            0,
            false,
            reference,
            |sketch| {
                for goal in &targets {
                    let (id, target) = match goal {
                        DragGoal::Point(id, target) | DragGoal::CircularEdge(id, target) => {
                            (id, target)
                        }
                    };
                    if !target.iter().all(|v| v.is_finite()) {
                        return Err(invalid("Drag coordinates must be finite"));
                    }
                    if !sketch.auto_recompute {
                        if let Some(text) = sketch.text_frame_owner(id).cloned() {
                            let old = sketch.point_position(id)?;
                            let mut parameters = text.parameters;
                            for i in 0..2 {
                                parameters.origin[i] += target[i] - old[i];
                            }
                            sketch.update_text(&text.id, parameters)?;
                            continue;
                        }
                        let radius = match &sketch.entities[id].geometry {
                            SketchGeometry::Circle { center, .. }
                            | SketchGeometry::Arc { center, .. } => {
                                let c = sketch.point_position(center)?;
                                Some((target[0] - c[0]).hypot(target[1] - c[1]))
                            }
                            _ => None,
                        };
                        match &mut sketch.entities.get_mut(id).unwrap().geometry {
                            SketchGeometry::Point { position } => *position = *target,
                            SketchGeometry::Circle { radius: r, .. }
                            | SketchGeometry::Arc { radius: r, .. } => *r = radius.unwrap(),
                            _ => (),
                        }
                        // Manual radius/center edits keep the arc's endpoint representation coherent.
                        let arcs: Vec<_> = sketch
                            .entities
                            .values()
                            .filter_map(|entity| {
                                if let SketchGeometry::Arc {
                                    center,
                                    from,
                                    to,
                                    radius,
                                    start,
                                    end,
                                } = &entity.geometry
                                {
                                    if &entity.reference.id == id || center == id {
                                        return Some((
                                            center.clone(),
                                            from.clone(),
                                            to.clone(),
                                            *radius,
                                            *start,
                                            *end,
                                        ));
                                    }
                                }
                                None
                            })
                            .collect();
                        for (center, from, to, radius, start, end) in arcs {
                            let c = sketch.point_position(&center)?;
                            for (point, angle) in [(from, start), (to, end)] {
                                if let SketchGeometry::Point { position } =
                                    &mut sketch.entities.get_mut(&point).unwrap().geometry
                                {
                                    *position =
                                        [c[0] + radius * angle.cos(), c[1] + radius * angle.sin()];
                                }
                            }
                        }
                    }
                }
                Ok(())
            },
            |_, _| Ok(()),
            &targets,
        )?;
        Ok(self.sketch(reference)?.state())
    }
}

impl Engine {
    fn rebuild_with_sketch(&mut self, candidate: Sketch) -> Result<SketchData> {
        let scene_id = candidate.data.scene_id.clone();
        let id = candidate.data.id.clone();
        self.rebuild_timeline(&scene_id, Some(candidate), None, None)?;
        Ok(self.scenes[&scene_id].sketches[&id].data.clone())
    }

    pub(super) fn rebuild_timeline(&mut self, scene_id: &str, candidate: Option<Sketch>, replacement: Option<(String, Operation)>, preview: Option<ProposedChanges>) -> Result<()> {
        let preview = replacement.as_ref().and_then(|(id, _)| preview.map(|changes| (id.clone(), changes)));
        let branch = self.timelines[scene_id].active.clone();
        let mut definitions = self.branch_definitions(scene_id, &branch)?;
        // Applying the operation being edited explicitly advances through that
        // operation, just as adding a new operation does. No successor runs.
        let through = replacement.as_ref().and_then(|(id, _)| definitions.timeline.iter().position(|e| e.id() == id))
            .map_or(self.timeline_status(scene_id)?.cursor, |i| self.evaluation_cursor(scene_id, &branch).max(i + 1));
        let mut changed = std::collections::BTreeSet::new();
        if let Some(candidate) = candidate {
            changed.insert(candidate.data.id.clone());
            definitions.sketches.insert(candidate.data.id.clone(), candidate);
        }
        if let Some((id, mut operation)) = replacement {
            let previous = &definitions.features.get(&id).ok_or_else(|| invalid("Feature is unavailable"))?.data.operation;
            if let (Some(existing), Some(output_keys)) = (previous.copy_keys(), operation.copy_keys_mut()) {
                *output_keys = existing.to_vec();
            }
            let old = serde_json::to_value(previous).unwrap();
            let new = serde_json::to_value(&operation).unwrap();
            for group in ["inputs", "parameters"] {
                let keys: std::collections::BTreeSet<_> = old[group].as_object().into_iter().flat_map(|m| m.keys())
                    .chain(new[group].as_object().into_iter().flat_map(|m| m.keys())).collect();
                for field in keys {
                    let display = |v: &serde_json::Value| {
                        let v = v.get("expression").unwrap_or(v);
                        if v.is_null() {"default".into()} else {v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string())}
                    };
                    let before = display(&old[group][field]); let after = display(&new[group][field]);
                    if before != after { self.log_timeline(scene_id, &branch, Some(&id), "info", format!("Requested {id} {field}: {before} → {after}")); }
                }
            }
            let feature = &mut std::rc::Rc::make_mut(definitions.features.get_mut(&id).unwrap()).data;
            feature.operation = operation;
            if let Some(entry) = definitions.timeline.iter_mut().find(|entry| entry.id() == id) {
                *entry = feature.timeline_entry();
            }
            changed.insert(id);
        }
        for id in &changed { self.log_timeline(scene_id, &branch, Some(id), "info", format!("Updating shared definition {id}")); }
        let (mut rebuilt, report) = self.evaluate_timeline(scene_id, &branch, &definitions, through, None, preview)?;
        if let Some(diagnostic) = report.diagnostics.iter().find(|d|
            changed.contains(&d.feature) && matches!(d.kind.as_str(), "failed" | "blocked")
        ) {
            return Err(CoreError::new(ErrorCode::InvalidState, diagnostic.message.clone()));
        }
        // Publish valid replacements even when a downstream feature needs repair.
        for id in &changed {
            if let Some(evaluated) = rebuilt.scenes[scene_id].features.get(id) {
                std::rc::Rc::make_mut(definitions.features.get_mut(id).unwrap()).data.operation = evaluated.data.operation.clone();
            }
        }
        self.publish_shared_definitions(scene_id, &definitions, &changed);
        self.publish_branch_result(scene_id, &branch, &definitions, &mut rebuilt, &report);
        Ok(())
    }

    pub(super) fn evaluate_timeline(&mut self, scene_id: &str, branch: &str, definitions: &Scene, through: usize, force_after: Option<usize>, preview: Option<(String, ProposedChanges)>)
        -> Result<(Engine, RecomputeReport)> {
        self.evaluate_timeline_with_progress(scene_id, branch, definitions, through, force_after, preview, &[], &mut |_| {})
    }

    pub(super) fn evaluate_timeline_with_progress(
        &mut self, scene_id: &str, branch: &str, definitions: &Scene, through: usize,
        force_after: Option<usize>, mut preview: Option<(String, ProposedChanges)>,
        updated_branches: &[String],
        on_step: &mut dyn FnMut(&TimelineEntry),
    ) -> Result<(Engine, RecomputeReport)> {
        use super::modeling::ModelingCommand;
        let graph = Self::graph_for_scene(definitions, self.histories.get(scene_id));
        // Only branches evaluated in this parameter change have the same canonical
        // definitions and inputs. A common ordered prefix has identical checkpoints.
        let (source, shared) = updated_branches.iter().map(|key| {
            let other = &self.timelines[scene_id].branches[key];
            let count = definitions.timeline.iter().take(through.min(other.history.through()))
                .zip(&other.info.entries).take_while(|(a, b)| a.id() == b.id()).count();
            (key.as_str(), count)
        }).max_by_key(|(_, count)| *count).unwrap_or(("", 0));
        let mut scene = if shared > 0 {
            self.branch_checkpoint(scene_id, Some(source), shared)?
        } else {
            Scene::new(scene_id.to_owned(), definitions.data.name.clone(), definitions.data.units)
        };
        scene.apply_plane_displays(&definitions.data.construction.plane_displays);
        scene.parameters = definitions.parameters.clone();
        let mut rebuilt = Engine {next_id: self.next_id, next_revision: self.next_revision, glyph_cache: self.glyph_cache.clone(), ..Engine::default()};
        rebuilt.scenes.insert(scene_id.to_owned(), scene);
        let mut report = RecomputeReport {branch: branch.into(), success: false, evaluated: vec![], reused: vec![], diagnostics: vec![]};
        self.log_timeline(scene_id, branch, None, "info", if force_after.is_some() {"Replay started"} else {"Recalculation started"});
        let positions: BTreeMap<_,_> = definitions.timeline.iter().enumerate().map(|(i,e)| (e.id(),i)).collect();
        let owners: BTreeMap<_, _> = graph.nodes.iter().filter_map(|node|
            node.feature.as_deref().map(|feature| (node.id.as_str(), feature))
        ).collect();
        let mut inputs = BTreeMap::<_, Vec<_>>::new();
        for edge in &graph.edges {
            if let (Some(&source), Some(&target)) = (owners.get(edge.source.as_str()), owners.get(edge.target.as_str())) {
                if source != target {
                    inputs.entry(target).or_default().push((source, edge));
                }
            }
        }
        let mut unavailable = std::collections::BTreeSet::new();
        if shared > 0 {
            let other = &self.timelines[scene_id].branches[source];
            rebuilt.histories.insert(scene_id.into(), other.history.clone().prefix(shared));
            report.diagnostics.extend(other.info.diagnostics.iter().filter(|d|
                positions.get(d.feature.as_str()).is_some_and(|&index| index < shared)
            ).cloned());
            for entry in &definitions.timeline[..shared] {
                if report.diagnostics.iter().any(|d| d.feature == entry.id() && matches!(d.kind.as_str(), "failed" | "blocked")) {
                    unavailable.insert(entry.id());
                } else {
                    report.reused.push(entry.id().into());
                }
            }
            self.log_timeline(scene_id, branch, None, "info", format!("Shared {shared} timeline steps with {source}"));
        }
        for (index, entry) in definitions.timeline.iter().take(through).enumerate().skip(shared) {
            on_step(entry);
            let id = entry.id();
            let mut dependencies = inputs.get(id).into_iter().flatten();
            let forward = dependencies.clone().find(|(source, _)| positions[source] >= index);
            // A dynamic target query can still run against the bodies that exist.
            let blocked = dependencies.find(|(source, edge)| edge.role != "queryMember" && unavailable.contains(source));
            let (kind, path, input_error) = if let Some((source, edge)) = forward {
                ("failed", Some(edge.input_path.clone()), Some(format!("{id} needs {source} before it ({})", edge.input_path)))
            } else if let Some((source, edge)) = blocked {
                ("blocked", Some(edge.input_path.clone()), Some(format!("Blocked by {source}")))
            } else {
                ("failed", None, None)
            };
            let before = rebuilt.scenes[scene_id].clone();
            let (reusable, reason) = self.evaluation_status(scene_id, entry, &graph, &definitions, &rebuilt.scenes[scene_id]);
            let forced = force_after.is_some_and(|after| index >= after);
            let reuse = !forced && reusable;
            let result = (|| -> Result<()> {
                if let Some(message) = input_error {
                    return Err(CoreError::new(ErrorCode::InvalidState, message));
                }
                if reuse {
                    self.reuse_evaluation(scene_id, entry, &mut rebuilt)?;
                    if let TimelineEntry::Sketch {id} = entry {
                        let sketch = rebuilt.scenes.get_mut(scene_id).unwrap().sketches.get_mut(id).unwrap();
                        let definition = &definitions.sketches[id];
                        sketch.data.name = definition.data.name.clone();
                        for (id, dimension) in &mut sketch.dimensions { dimension.parameters.name = definition.dimensions[id].parameters.name.clone(); }
                    }
                    return Ok(());
                }
                match entry {
                    TimelineEntry::Sketch {id} => {
                        let mut sketch = definitions.sketches.get(id).ok_or_else(|| invalid("Missing sketch definition"))?.clone();
                        sketch.saved = None;
                        let support = sketch.data.plane.clone();
                        rebuilt.scenes.get_mut(scene_id).unwrap().sketches.insert(id.clone(), sketch);
                        let strict = matches!(support, SketchSupport::Face(FaceRef::Named{..})|SketchSupport::Plane(_));
                        let frame = match support { SketchSupport::Plane(p) => rebuilt.scenes[scene_id].plane(&p).map(|p|p.frame), SketchSupport::Face(f) => rebuilt.face_frame(&f) };
                        if strict { if let Err(error) = &frame { return Err(error.clone()); } }
                        let sketch = rebuilt.scenes.get_mut(scene_id).unwrap().sketches.get_mut(id).unwrap();
                        match frame {
                            Ok(frame) => { sketch.frame = frame; sketch.status.warnings.retain(|w| !w.starts_with("Sketch support")); },
                            Err(error) => {
                                let warning = format!("Sketch support is unavailable; using the cached plane: {}", error.message);
                                sketch.status.warnings.retain(|w| !w.starts_with("Sketch support")); sketch.status.warnings.push(warning);
                            }
                        }
                        rebuilt.refresh_projections(&SketchRef {scene_id: scene_id.into(), id: id.clone()})?;
                        let sketch = rebuilt.scenes.get_mut(scene_id).unwrap().sketches.get_mut(id).unwrap();
                        // Re-evaluating the same canonical sketch with new inputs must
                        // produce a newer revision than its previously evaluated result.
                        let previous = self.histories.get(scene_id).and_then(|h| h.sketch_revision(id)).unwrap_or(0);
                        sketch.revision = sketch.revision.max(previous + 1);
                        sketch.data.completed = false; sketch.complete()?;
                        rebuilt.scenes.get_mut(scene_id).unwrap().timeline.push(entry.clone());
                    }
                    TimelineEntry::Extrude {id} | TimelineEntry::Revolve {id} | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet {id} | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
                        | TimelineEntry::MeshGenerateRegions {id}
                        | TimelineEntry::MeshRegenerateRegions {id}
                        | TimelineEntry::MeshCombineRegions {id}
                        | TimelineEntry::MeshSplitRegion {id}
                        | TimelineEntry::MeshCreateRegion {id}
                        | TimelineEntry::MeshReassignTriangles {id}
                        | TimelineEntry::MeshAssignSurface {id}
                        | TimelineEntry::MeshRefitRegions {id}
                        | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id,..} => {
                        let previous = &definitions.features.get(id).ok_or_else(|| invalid("Missing feature definition"))?.data;
                        // The preview was evaluated at this exact checkpoint. Any rebuilt
                        // predecessor requires evaluating against the new prefix instead.
                        let changes = match &preview {
                            Some((feature_id, _)) if feature_id == id && report.evaluated.is_empty() && unavailable.is_empty() => {
                                preview.take().unwrap().1
                            }
                            _ => {
                                let base = rebuilt.scene(scene_id)?;
                                let changes = if matches!(previous.operation,Operation::AssemblyConnector {..} | Operation::AssemblyJoint {..} | Operation::AssemblyConstraint {..} | Operation::AssemblyRigidGroup {..} | Operation::AssemblyMotionLink {..} | Operation::AssemblyGuidedChain {..} | Operation::AssemblyFlexibility {..} | Operation::AssemblyPosition {..} | Operation::AssemblyMove {..} | Operation::AssemblyDrive {..} | Operation::Align {..} | Operation::Part {..} | Operation::Remove {..}) {previous.operation.clone().evaluate(base)?} else {previous.operation.clone().evaluate(base.in_part(previous.owner_part.as_deref())?.as_ref())?};
                                rebuilt.modeling_evaluations += 1;
                                changes
                            }
                        };
                        rebuilt.next_revision += 1;
                        rebuilt.commit_recomputed(scene_id.to_owned(), changes, Some(previous),previous.owner_part.clone())?;
                    }
                    TimelineEntry::Branch {..} => rebuilt.scenes.get_mut(scene_id).unwrap().timeline.push(entry.clone()),
                }
                Ok(())
            })().and_then(|_| rebuilt.checkpoint(scene_id));
            if let Err(error) = result {
                // Keep the entry and its input state, with no outputs from this attempt.
                let mut checkpoint = before;
                checkpoint.timeline.push(entry.clone());
                rebuilt.scenes.insert(scene_id.to_owned(), checkpoint);
                rebuilt.checkpoint(scene_id)?;
                unavailable.insert(id);
                report.diagnostics.push(FeatureDiagnostic {
                    feature: id.into(), kind: kind.into(), input_path: path, message: error.message,
                });
                continue;
            }
            if reuse { report.reused.push(id.into()); } else { report.evaluated.push(id.into()); }
            self.log_timeline(scene_id, branch, Some(id), "info", if reuse {format!("Reused {id}: inputs unchanged")} else {format!("Recomputed {id}: {}",if forced {"explicit replay"} else {&reason})});
            if let TimelineEntry::Sketch {id} = entry {
                let sketch = &rebuilt.scenes[scene_id].sketches[id];
                for warning in &sketch.status.warnings {
                    if warning.starts_with("Sketch support") { report.diagnostics.push(FeatureDiagnostic {feature:id.clone(),kind:"missingReference".into(),input_path:Some("support".into()),message:warning.clone()}); }
                }
                for projection in sketch.projections.values() {
                    if let Some(warning) = &projection.warning { report.diagnostics.push(FeatureDiagnostic {feature:id.clone(),kind:"missingReference".into(),input_path:Some(format!("projections.{}",projection.id)),message:warning.clone()}); }
                }
            }
        }
        for diagnostic in &report.diagnostics {
            let level = if diagnostic.kind == "failed" { "error" } else { "warning" };
            self.log_timeline(scene_id, branch, Some(&diagnostic.feature), level, &diagnostic.message);
        }
        self.log_timeline(scene_id, branch, None, "info", format!("Complete: {} features evaluated; {} reused{}", report.evaluated.len(), report.reused.len(), if report.diagnostics.is_empty() {""} else {"; references need repair"}));
        report.success = unavailable.is_empty();
        Ok((rebuilt, report))
    }

}

impl super::modeling::ModelingCommand for Operation {
    fn scene_id(&self) -> Result<&str> {
        match self {
            Operation::Remove { .. } => Err(invalid("Remove requires a scene")),
            Operation::AssemblyConnector { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyJoint { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyConstraint { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyRigidGroup { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyMotionLink { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyGuidedChain { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyFlexibility { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyPosition { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyMove { inputs, .. } => inputs.scene_id(),
            Operation::AssemblyDrive { inputs, .. } => inputs.scene_id(),
            Operation::Part { inputs, .. } => inputs.scene_id(),
            Operation::MeshImport { inputs,.. } => inputs.scene_id(),
            Operation::MeshMove { inputs,.. } => inputs.scene_id(),
            Operation::MeshPointsToPlane { inputs,.. } => inputs.scene_id(),
            Operation::MeshPointsToPerpendicularPlane { inputs,.. } => inputs.scene_id(),
            Operation::MeshPointsToParallelPlane { inputs,.. } => inputs.scene_id(),
            Operation::MeshCrossSections { inputs,.. } => inputs.scene_id(),
            Operation::MeshParallelPlanes { inputs,.. } => inputs.scene_id(),
            Operation::MeshRegions { inputs } => inputs.scene_id(),
            Operation::MeshGenerateRegions { inputs } => inputs.scene_id(),
            Operation::MeshRegenerateRegions { inputs } => inputs.scene_id(),
            Operation::MeshCombineRegions { inputs } => inputs.scene_id(),
            Operation::MeshSplitRegion { inputs } => inputs.scene_id(),
            Operation::MeshCreateRegion { inputs } => inputs.scene_id(),
            Operation::MeshReassignTriangles { inputs } => inputs.scene_id(),
            Operation::MeshAssignSurface { inputs } => inputs.scene_id(),
            Operation::MeshRefitRegions { inputs } => inputs.scene_id(),
            Operation::MeshRemoveRegions { inputs } => inputs.scene_id(),
            Operation::MeshSimplify { inputs,.. } => inputs.scene_id(),
            Operation::MeshOrient { inputs,.. } => inputs.scene_id(),
            Operation::MeshCalibrate { inputs,.. } => inputs.scene_id(),
            Operation::MeshScale { inputs,.. } => inputs.scene_id(),
            Operation::CutWithPins { inputs,.. } => inputs.scene_id(),
            Operation::MembraneSlot { inputs,.. } => inputs.scene_id(),
            Operation::BranchedSlot { inputs,.. } => inputs.scene_id(),
            Operation::MembraneBottom { inputs,.. } => inputs.scene_id(),
            Operation::BranchedBottom { inputs,.. } => inputs.scene_id(),
            Operation::MembraneSide { inputs,.. } => inputs.scene_id(),
            Operation::BranchedSide { inputs,.. } => inputs.scene_id(),
            Operation::MeshTessellate { inputs,.. } => inputs.scene_id(),
            Operation::ImportSolid { inputs } => inputs.scene_id(),
            Operation::Align { inputs, .. } => Ok(&inputs.scene_id),
            Operation::Move { inputs, .. } => Ok(&inputs.scene_id),
            Operation::Mirror { inputs, .. } => Ok(&inputs.scene_id),
            Operation::Pattern { parameters, .. } => Ok(&parameters.scene_id),
            Operation::Fillet { inputs, .. } => inputs.edges.first().map(|e| e.edge.scene_id.as_str()).ok_or_else(|| invalid("Missing fillet edges")),
            Operation::Shell { inputs } => inputs.scene_id(),
            Operation::OffsetFace { inputs } => inputs.scene_id(),
            Operation::MeshFitFlatSurface { inputs } => inputs.scene_id(),
            Operation::MeshFitCurvedSurface { inputs } => inputs.scene_id(),
            Operation::BaseFlange { inputs } => inputs.scene_id(),
            Operation::EdgeFlange { inputs } => inputs.scene_id(),
            Operation::Bend { inputs } => inputs.scene_id(),
            Operation::ConvertToSolid { inputs } => inputs.scene_id(),
            Operation::Cutout { inputs } => inputs.scene_id(),
            Operation::SheetHole { inputs } => inputs.scene_id(),
            Operation::SheetSlot { inputs } => inputs.scene_id(),
            Operation::Punch { inputs } => inputs.scene_id(),
            Operation::SheetRectangularPattern { inputs } => inputs.scene_id(),
            Operation::SheetCircularPattern { inputs } => inputs.scene_id(),
            Operation::SheetMirror { inputs } => inputs.scene_id(),
            Operation::Unfold { inputs } => inputs.scene_id(),
            Operation::Refold { inputs } => inputs.scene_id(),
            Operation::SurfacePatch { inputs } => inputs.scene_id(),
            Operation::SurfaceExtrude { inputs } => inputs.scene_id(),
            Operation::SurfaceSweep { inputs } => inputs.scene_id(),
            Operation::SurfaceRevolve { inputs, .. } => inputs.scene_id(),
            Operation::SurfaceLoft { inputs, .. } => inputs.scene_id(),
            Operation::SurfaceTrim { inputs } => inputs.scene_id(),
            Operation::SurfaceStitch { inputs } => inputs.scene_id(),
            Operation::SurfaceUnstitch { inputs } => inputs.scene_id(),
            Operation::SurfaceMoveFaces { inputs } => inputs.scene_id(),
            Operation::SurfaceDeleteFaces { inputs } => inputs.scene_id(),
            Operation::SurfaceReverseNormals { inputs } => inputs.scene_id(),
            Operation::SurfaceExtend { inputs } => inputs.scene_id(),
            Operation::SurfaceCutByPlane { inputs } => inputs.scene_id(),
            Operation::SurfaceEditControlPoints { inputs } => inputs.scene_id(),
            Operation::SurfaceImport { inputs } => inputs.scene_id(),
            Operation::SplitBody { inputs } => inputs.scene_id(),
            Operation::Boolean { inputs } => inputs.scene_id(),
            Operation::Chamfer { inputs, .. } => inputs.edges.first().map(|e| e.edge.scene_id.as_str()).ok_or_else(|| invalid("Missing chamfer edges")),
            Operation::IntersectSketch { inputs, .. } => inputs.scene_id(),
            Operation::Construction { .. } => Err(invalid("Construction operations require a scene")),
            Operation::Loft { inputs, .. } => inputs.scene_id(),
            Operation::Helix {inputs,..} => Ok(&inputs.scene_id), Operation::Coil {inputs} => Ok(&inputs.scene_id), Operation::Thread{inputs,..}=>Ok(inputs.face.scene_id()),
            Operation::Sweep { inputs, .. } => inputs.scene_id(),
            Operation::Revolve { inputs, .. } => inputs.profile.scene_id().ok_or_else(|| invalid("Missing revolve profile")),
            Operation::Extrude { inputs, .. } => match &inputs.profile {
                Profiles::Face(f) => Ok(f.scene_id()),
                Profiles::Faces(f) => f
                    .first()
                    .map(|f| f.scene_id())
                    .ok_or_else(|| invalid("Missing profile")),
                p => p
                    .regions()
                    .first()
                    .map(|r| r.scene_id.as_str())
                    .ok_or_else(|| invalid("Missing profile")),
            },
        }
    }
    fn operation(self) -> Operation { self }
    fn evaluate(self, scene: &Scene) -> Result<super::modeling::ProposedChanges> {
        match self {
            Operation::Remove { target, .. } => scene.evaluate_removal(target),
            Operation::AssemblyConnector { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyJoint { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyConstraint { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyRigidGroup { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyMotionLink { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyGuidedChain { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyFlexibility { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyPosition { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyMove { inputs, .. } => inputs.evaluate(scene),
            Operation::AssemblyDrive { mut inputs, result } => {
                // A recorded Drive with no policy used the original implicit
                // stop at zero clearance. Only a new request inherits defaults.
                if result.is_some() && inputs.collision.is_none() {
                    inputs.collision = Some(AssemblyCollision { mode: CollisionMode::Stop, clearance: None });
                }
                inputs.evaluate(scene)
            }
            Operation::Part { inputs, .. } => inputs.evaluate(scene),
            Operation::MeshImport { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshMove { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshPointsToPlane { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshPointsToPerpendicularPlane { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshPointsToParallelPlane { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshCrossSections { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshParallelPlanes { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshGenerateRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshRegenerateRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshCombineRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshSplitRegion { inputs } => inputs.evaluate(scene),
            Operation::MeshCreateRegion { inputs } => inputs.evaluate(scene),
            Operation::MeshReassignTriangles { inputs } => inputs.evaluate(scene),
            Operation::MeshAssignSurface { inputs } => inputs.evaluate(scene),
            Operation::MeshRefitRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshRemoveRegions { inputs } => inputs.evaluate(scene),
            Operation::MeshSimplify { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshOrient { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshCalibrate { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshScale { inputs,.. } => inputs.evaluate(scene),
            Operation::CutWithPins { inputs,.. } => inputs.evaluate(scene),
            Operation::MembraneSlot { inputs,.. } => inputs.evaluate(scene),
            Operation::BranchedSlot { inputs,.. } => inputs.evaluate(scene),
            Operation::MembraneBottom { inputs,.. } => inputs.evaluate(scene),
            Operation::BranchedBottom { inputs,.. } => inputs.evaluate(scene),
            Operation::MembraneSide { inputs,.. } => inputs.evaluate(scene),
            Operation::BranchedSide { inputs,.. } => inputs.evaluate(scene),
            Operation::MeshTessellate { inputs,.. } => inputs.evaluate(scene),
            Operation::ImportSolid { inputs } => inputs.evaluate(scene),
            Operation::Align { inputs, .. } => inputs.evaluate(scene),
            Operation::Move { inputs, .. } => inputs.evaluate(scene),
            Operation::Mirror { inputs, .. } => inputs.evaluate(scene),
            Operation::Pattern { parameters, .. } => (*parameters).evaluate(scene),
            Operation::Fillet { inputs, parameters } => Fillet { edges: inputs.edges, parameters }.evaluate(scene),
            Operation::Shell { inputs } => inputs.evaluate(scene),
            Operation::OffsetFace { inputs } => inputs.evaluate(scene),
            Operation::MeshFitFlatSurface { inputs } => inputs.evaluate(scene),
            Operation::MeshFitCurvedSurface { inputs } => inputs.evaluate(scene),
            Operation::BaseFlange { inputs } => inputs.evaluate(scene),
            Operation::EdgeFlange { inputs } => inputs.evaluate(scene),
            Operation::Bend { inputs } => inputs.evaluate(scene),
            Operation::ConvertToSolid { inputs } => inputs.evaluate(scene),
            Operation::Cutout { inputs } => inputs.evaluate(scene),
            Operation::SheetHole { inputs } => inputs.evaluate(scene),
            Operation::SheetSlot { inputs } => inputs.evaluate(scene),
            Operation::Punch { inputs } => inputs.evaluate(scene),
            Operation::SheetRectangularPattern { inputs } => inputs.evaluate(scene),
            Operation::SheetCircularPattern { inputs } => inputs.evaluate(scene),
            Operation::SheetMirror { inputs } => inputs.evaluate(scene),
            Operation::Unfold { inputs } => inputs.evaluate(scene),
            Operation::Refold { inputs } => inputs.evaluate(scene),
            Operation::SurfacePatch { inputs } => inputs.evaluate(scene),
            Operation::SurfaceExtrude { inputs } => inputs.evaluate(scene),
            Operation::SurfaceSweep { inputs } => inputs.evaluate(scene),
            Operation::SurfaceRevolve { inputs, .. } => inputs.evaluate(scene),
            Operation::SurfaceLoft { inputs, .. } => inputs.evaluate(scene),
            Operation::SurfaceTrim { inputs } => inputs.evaluate(scene),
            Operation::SurfaceStitch { inputs } => inputs.evaluate(scene),
            Operation::SurfaceUnstitch { inputs } => inputs.evaluate(scene),
            Operation::SurfaceMoveFaces { inputs } => inputs.evaluate(scene),
            Operation::SurfaceDeleteFaces { inputs } => inputs.evaluate(scene),
            Operation::SurfaceReverseNormals { inputs } => inputs.evaluate(scene),
            Operation::SurfaceExtend { inputs } => inputs.evaluate(scene),
            Operation::SurfaceCutByPlane { inputs } => inputs.evaluate(scene),
            Operation::SurfaceEditControlPoints { inputs } => inputs.evaluate(scene),
            Operation::SurfaceImport { inputs } => inputs.evaluate(scene),
            Operation::SplitBody { inputs } => inputs.evaluate(scene),
            Operation::Boolean { inputs } => inputs.evaluate(scene),
            Operation::Chamfer { inputs, parameters } => Chamfer { edges: inputs.edges, parameters, edge_scope: inputs.edge_scope }.evaluate(scene),
            Operation::IntersectSketch { inputs, .. } => inputs.evaluate(scene),
            Operation::Construction { definition, .. } => CreateConstruction {scene_id:scene.data.id.clone(),definition:*definition}.evaluate(scene),
            Operation::Loft { mut inputs, connections, .. } => {
                // Older automatic circle lofts used equal angular steps. Preserve
                // that correspondence on replay without turning Auto into a user
                // offset. A fresh Loft or an explicit edit has no saved rows.
                let uniform = inputs.sections.len() == 2 && connections.len() == 2
                    && inputs.rails.is_empty()
                    && inputs.sections.iter().all(|s| matches!(s, LoftSection::Profile { offset: None, points, .. } if points.is_empty()))
                    && connections.iter().flatten().all(|p| p.source == p.parameter);
                if uniform { if let LoftSection::Profile { offset, .. } = &mut inputs.sections[0] { *offset = Some(0); } }
                let mut changes = inputs.evaluate(scene)?;
                if uniform {
                    if let Operation::Loft { inputs, .. } = &mut changes.operation {
                        if let LoftSection::Profile { offset, .. } = &mut inputs.sections[0] { *offset = None; }
                    }
                }
                Ok(changes)
            }
            Operation::Helix {inputs,..} => inputs.evaluate(scene), Operation::Coil {inputs} => inputs.evaluate(scene), Operation::Thread{inputs,..}=>inputs.evaluate(scene),
            Operation::Sweep { inputs, parameters, .. } => Sweep { draft: None, profile: inputs.profile, path: inputs.path, targets: inputs.targets, parameters }.evaluate(scene),
            Operation::Revolve { inputs, parameters, .. } => Revolve { profile:inputs.profile, axis:inputs.axis, targets:inputs.targets, parameters }.evaluate(scene),
            Operation::Extrude {
                inputs, parameters, ..
            } => Extrude {
                profile: inputs.profile,
                targets: inputs.targets,
                parameters,
            }
            .evaluate(scene),
        }
    }
}
impl Engine {
    fn projected_curves(&self, r: &SketchRef, source: &ProjectionSource, faces: &mut Vec<FaceRef>) -> Result<Vec<(i32, Vec<f64>)>> {
        if matches!(source, ProjectionSource::SketchCurve(curve) if curve.sketch_id == r.id) {
            return Err(invalid("Project a curve from another completed sketch"));
        }
        self.scene(&r.scene_id)?.projection_geometry(source, faces, self.sketch(r)?.frame)
    }
    pub(super) fn project_geometry(&mut self, input: ProjectGeometry) -> Result<SketchProjection> {
        let input = self.scene(&input.sketch.scene_id)?.bind_faces(input)?;
        let mut faces = vec![];
        let curves = self.projected_curves(&input.sketch, &input.source, &mut faces)?;
        self.update_sketch(&input.sketch, |sketch| {
            sketch.set_projection(input.id, input.source, faces, curves)
        })
    }
    pub(super) fn update_sketch_support(
        &mut self,
        input: UpdateSketchSupport,
    ) -> Result<SketchState> {
        let input = self.scene(&input.sketch.scene_id)?.bind_faces(input)?;
        if input.plane.scene_id() != input.sketch.scene_id {
            return Err(invalid("Sketch support belongs to another scene"));
        }
        let frame = match &input.plane {
            SketchSupport::Plane(p) => {
                if !self.scene(&p.scene_id)?.has_plane(p) {
                    return Err(invalid("Construction plane does not exist"));
                }
                self.scene(&p.scene_id)?.plane(p)?.frame
            }
            SketchSupport::Face(f) => self.face_frame(f)?,
        };
        let previous = self.sketch(&input.sketch)?.clone();
        self.update_sketch(&input.sketch, |s| {
            s.data.plane = input.plane;
            s.frame = frame;
            s.status
                .warnings
                .retain(|w| !w.starts_with("Sketch support"));
            Ok(())
        })?;
        if let Err(error) = self.refresh_projections(&input.sketch) {
            *self.sketch_mut(&input.sketch)? = previous;
            return Err(error);
        }
        Ok(self.sketch(&input.sketch)?.state())
    }
    pub(super) fn refresh_projections(&mut self, r: &SketchRef) -> Result<()> {
        // Legacy dimensions take their side from the saved geometry before
        // references move. Measuring after refresh can choose the opposite side.
        crate::sketch::capture_line_distance_sides(self.sketch_mut(r)?)?;
        let projections = self
            .sketch(r)?
            .projections
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for mut projection in projections {
            let curves = self.projected_curves(r, &projection.source, &mut projection.faces);
            if matches!(projection.source, ProjectionSource::Face(FaceRef::Named{..})) {
                if let Err(error) = &curves { return Err(error.clone()); }
            }
            let mut sketch = self.sketch(r)?.clone();
        sketch.pattern_axes = self.scene(&r.scene_id)?.data.construction.axes.iter().map(|axis| (axis.reference.id.clone(), axis.geometry.clone())).collect();
            let completed = sketch.data.completed;
            sketch.data.completed = false;
            let updated = curves.and_then(|curves| {
                sketch.set_projection(
                    Some(projection.id.clone()),
                    projection.source.clone(),
                    projection.faces.clone(),
                    curves,
                )
            });
            if let Err(error) = updated {
                sketch = self.sketch(r)?.clone();
                sketch.projections.get_mut(&projection.id).unwrap().warning =
                    Some(format!("Using cached projection: {}", error.message));
            }
            sketch.data.completed = completed;
            *self.sketch_mut(r)? = sketch;
        }
        self.recompute_sketch(r)
    }
}
impl Engine {
    pub(super) fn transform_sketch(
        &mut self,
        session: u64,
        input: TransformSketchGeometry,
    ) -> Result<Vec<SketchEntityRef>> {
        let scene = self.formula_scene(&input.sketch.scene_id)?;
        let angle = input
            .angle
            .as_ref()
            .map(|f| {
                scene.evaluate_formula(f, scene.data.units.angle, Some(&input.sketch)).map(|e| {
                    (e.computed.value * FormulaUnit::Angle(e.computed.unit).scale()).to_radians()
                })
            })
            .transpose()?
            .unwrap_or(0.);
        let scale = input
            .scale
            .as_ref()
            .map(|f| {
                scene
                    .evaluate_formula(f, FormulaUnit::Scalar(ScalarUnit::Scalar), Some(&input.sketch))
                    .map(|e| e.computed.value)
            })
            .transpose()?
            .unwrap_or(1.);
        self.update_sketch_checked(
            session,
            input.preview.unwrap_or(false),
            &input.sketch.clone(),
            |s| {
                let refs = s.transform(input, angle, scale)?;
                Ok((refs, s.clone()))
            },
            |s, (refs, requested)| s.validate_transform(requested, refs),
            &[],
        )
        .map(|(refs, _)| refs)
    }
}
impl Engine {
    pub(super) fn modify_sketch_curves(
        &mut self,
        session: u64,
        input: ModifySketchCurves,
    ) -> Result<SketchEditResult> {
        self.require_sketch_writable(&input.sketch)?;
        if let SketchCurveEdit::OffsetAnnotation { id, side, position } = &input.operation {
            if !input.curves.is_empty() || *side > 1 || position.iter().any(|v| !v.is_finite()) {
                return Err(invalid("Offset annotation requires a valid side, finite position and no curve operands"));
            }
            let update = |sketch: &mut Sketch| -> Result<()> {
                sketch.ensure_editable()?;
                let offset = sketch.offsets.get_mut(id).ok_or_else(|| invalid("Offset does not exist"))?;
                if *side == 1 && offset.mode != SketchOffsetMode::Independent {
                    return Err(invalid("A second offset annotation requires independent sides"));
                }
                offset.annotations[*side] = Some(DimensionAnnotation { position: *position });
                Ok(())
            };
            // Placement has the same non-solving semantics as ordinary dimension annotations.
            if input.preview.unwrap_or(false) {
                let key = (session, input.sketch.scene_id.clone());
                let mut sketch = self.sketch_previews.get(&key)
                    .filter(|s| s.data.id == input.sketch.id).unwrap_or(self.sketch(&input.sketch)?).clone();
                update(&mut sketch)?;
                self.sketch_previews.insert(key, sketch);
            } else {
                let sketch = self.sketch_mut(&input.sketch)?;
                update(sketch)?;
            }
            return Ok(SketchEditResult { created: vec![], removed: vec![], removed_constraints: vec![], removed_dimensions: vec![] });
        }
        if let SketchCurveEdit::Offset { id, mode, distance1, distance2, annotations } = &input.operation {
            let units = self.scene(&input.sketch.scene_id)?.data.units;
            let external = self.external_dimensions(&input.sketch)?;
            let mode = mode.unwrap_or(if distance2.is_some() { SketchOffsetMode::Independent } else { SketchOffsetMode::OneSided });
            return self.update_sketch_for(session, input.preview.unwrap_or(false), &input.sketch, |s| {
                s.set_offset(id.clone(), input.curves.clone(), mode, distance1.clone(), distance2.clone(), annotations.clone(), units, &external)
            });
        }
        let scene = self.formula_scene(&input.sketch.scene_id)?;
        let length = |f: &Formula<LengthUnit>| {
            scene
                .evaluate_formula(f, scene.data.units.length, Some(&input.sketch))
                .map(|e| e.computed.value * FormulaUnit::Length(e.computed.unit).scale())
        };
        let radius_formula = match &input.operation {
            SketchCurveEdit::Fillet { radius, .. } => Some(match radius {
                Formula::Number(n) => Formula::Number(*n),
                Formula::Expression(s) => Formula::Expression(s.clone()),
                Formula::Evaluated(e) => Formula::Evaluated(EvaluatedFormula {
                    expression: e.expression.clone(),
                    dimension: e.dimension,
                    implicit_unit: e.implicit_unit.map(Into::into),
                    computed: FormulaQuantity { value: e.computed.value, unit: e.computed.unit.into() },
                    references: e.references.clone(),
                }),
            }),
            _ => None,
        };
        if let SketchCurveEdit::Fillet {
            dimension: Some(id),
            radius,
        } = &input.operation
        {
            if length(radius)? <= 0. {
                return Err(invalid("Fillet radius must be positive"));
            }
            return self.update_sketch_for(
                session,
                input.preview.unwrap_or(false),
                &input.sketch,
                |s| {
                    let d = s
                        .dimensions
                        .get_mut(id)
                        .ok_or_else(|| invalid("Fillet radius dimension does not exist"))?;
                    if d.kind != DimensionKind::Radius
                        || !input
                            .curves
                            .iter()
                            .any(|r| d.parameters.curve.as_ref() == Some(r))
                    {
                        return Err(invalid("Select the arc belonging to this radius dimension"));
                    }
                    d.parameters.value = radius_formula;
                    d.parameters.mode = DimensionMode::Driving;
                    s.bindings.remove(id);
                    Ok(SketchEditResult {
                        created: vec![],
                        removed: vec![],
                        removed_constraints: vec![],
                        removed_dimensions: vec![],
                    })
                },
            );
        }
        let (operation, values) = match &input.operation {
            SketchCurveEdit::Split {
                position,
                tolerance,
            } => {
                let tolerance = tolerance.unwrap_or(1e-7);
                if !tolerance.is_finite()
                    || tolerance <= 0.
                    || position.is_some_and(|p| p.iter().any(|v| !v.is_finite()))
                {
                    return Err(invalid(
                        "Split needs a finite position and positive tolerance",
                    ));
                }
                (
                    0,
                    position.map_or(vec![0.], |p| vec![tolerance, p[0], p[1]]),
                )
            }
            SketchCurveEdit::Remove { position } => (4, position.to_vec()),
            SketchCurveEdit::Offset { .. } | SketchCurveEdit::OffsetAnnotation { .. } => unreachable!(),
            SketchCurveEdit::Rounding { radius } | SketchCurveEdit::Fillet { radius, .. } => {
                let radius = length(radius)?;
                if radius <= 0. {
                    return Err(invalid("Rounding radius must be positive"));
                }
                (2, vec![radius])
            }
        };
        self.update_sketch_for(
            session,
            input.preview.unwrap_or(false),
            &input.sketch,
            |s| s.modify_curves(&input.curves, operation, &values, radius_formula),
        )
    }
}

impl Engine {
    pub(super) fn fit_geometry(
        &mut self,
        session: u64,
        input: FitGeometry,
    ) -> Result<FitGeometryResult> {
        let scene = self.scene(&input.sketch.scene_id)?;
        let section = scene.plane(&input.section)?;
        let paths = input.samples(section, self.sketch(&input.sketch)?.frame)?;
        let mut max_deviation_mm = 0.;
        let fits = self.update_sketch_checked(
            session,
            input.preview.unwrap_or(false),
            &input.sketch,
            |s| s.fit_paths(&input, paths),
            |s, fits| {
                for (curve, samples) in fits {
                    let error = s.fit_deviation(curve, samples)?;
                    if !error.is_finite() || error > input.tolerance_mm {
                        return Err(invalid(&format!(
                            "Fit deviation {error:.6} mm exceeds tolerance"
                        )));
                    }
                    max_deviation_mm = f64::max(max_deviation_mm, error);
                }
                Ok(())
            },
            &[],
        )?;
        Ok(FitGeometryResult {
            curves: fits.into_iter().map(|(curve, _)| curve).collect(),
            max_deviation_mm,
        })
    }
}
