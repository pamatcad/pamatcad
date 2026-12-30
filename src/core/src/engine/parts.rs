use super::modeling::{BodyUpdate, ModelingCommand, ProposedChanges};
use crate::model::output::{occurrences, within};
use crate::model::placement::{compose, inverse, placed_frame, vector, IDENTITY};
use crate::{
    error::{CoreError, ErrorCode, Result},
    model::Scene,
    protocol::*,
};
use std::collections::BTreeSet;

fn translation(origin: [f64; 3]) -> PlacementMatrix {
    let mut m = IDENTITY;
    for i in 0..3 {
        m[i][3] = origin[i];
    }
    m
}

pub(super) fn shape_bounds(shape: &crate::kernel::Shape) -> Result<[[f64; 3]; 2]> {
    let mut corners = [[0.; 3]; 2];
    for (i, plane) in [Plane::Yz, Plane::Xz, Plane::Xy].into_iter().enumerate() {
        let frame = PlaneFrame::builtin(plane);
        let limits = shape.axial_bounds(None, frame)?;
        corners[0][i] = limits[0] * frame.normal[i];
        corners[1][i] = limits[1] * frame.normal[i];
    }
    Ok(corners)
}

impl Scene {
    pub(crate) fn in_part(&self, owner: Option<&str>) -> Result<std::borrow::Cow<'_, Scene>> {
        if owner.is_none()
            && !self
                .timeline
                .iter()
                .any(|e| matches!(e, TimelineEntry::Part { .. }))
        {
            return Ok(std::borrow::Cow::Borrowed(self));
        }
        let parts = self.parts();
        if owner.is_some_and(|id| !parts.definitions.contains_key(id)) {
            return Err(CoreError::new(
                ErrorCode::NotFound,
                "Modeling Part no longer exists",
            ));
        }
        if self
            .bodies
            .keys()
            .all(|id| parts.owners.get(id).map(String::as_str) == owner)
        {
            return Ok(std::borrow::Cow::Borrowed(self));
        }
        let mut scene = self.clone();
        scene
            .bodies
            .retain(|id, _| parts.owners.get(id).map(String::as_str) == owner);
        Ok(std::borrow::Cow::Owned(scene))
    }

    pub(crate) fn parts(&self) -> Parts {
        let mut parts = Parts::default();
        for entry in &self.timeline {
            if let Some(feature)=self.features.get(entry.id()) {
                if let Some(result)=feature.data.operation.assembly_result() {
                    for (path,&m) in &result.placements {
                        let Some((parent,id))=path.rsplit_once('|') else{continue};
                        if let Some(item)=parts.instances.get_mut(id){
                            if parent.is_empty(){item.placement=m;}
                            else if m!=item.placement{parts.placements.insert(path.clone(),m);}
                            else{parts.placements.remove(path);}
                        }
                    }
                    if let Operation::AssemblyFlexibility {inputs,..}=&feature.data.operation{
                        let key=format!("|{}",inputs.path.join("|"));
                        parts.flexible.retain(|p|p!=&key);
                        if inputs.flexible{parts.flexible.push(key);}
                    }
                    continue;
                }
            }
            if let TimelineEntry::Remove { id, target } = entry {
                if let Some(feature) = self.features.get(id) {
                    if let Operation::Remove { objects, .. } = &feature.data.operation {
                        if let RemoveTarget::Part { occurrence } = target {
                            if let Some(instance) = occurrence.rsplit('|').next().and_then(|key| parts.instances.get(key)) {
                                parts.related_features.entry(instance.part.clone()).or_default().push(id.clone());
                            }
                            parts.remove_occurrence(occurrence);
                            parts.owners.retain(|_, owner| parts.definitions.contains_key(owner));
                        }
                        for object in objects {
                            if let Some(owner) = parts.owners.remove(object) {
                                parts.related_features.entry(owner).or_default().push(id.clone());
                            }
                            parts.linked_sketches.remove(object);
                        }
                    }
                }
                continue;
            }
            let TimelineEntry::Part { id } = entry else {
                if let Some(sketch) = self.sketches.get(entry.id()) {
                    if let Some(owner) = &sketch.data.owner_part {
                        parts
                            .related_features
                            .entry(owner.clone())
                            .or_default()
                            .push(entry.id().into());
                        parts.owners.insert(entry.id().into(), owner.clone());
                    }
                } else if let Some(feature) = self.features.get(entry.id()) {
                    if let Operation::Align { inputs, resolved: Some(matrix), .. } = &feature.data.operation {
                        if let AlignObjects::Instances { instances } = &inputs.objects {
                            for source in instances {
                                if let Some(item) = parts.instances.get(source) {
                                    let related = parts.related_features.entry(item.part.clone()).or_default();
                                    if related.last().map(String::as_str) != Some(entry.id()) { related.push(entry.id().into()); }
                                }
                            }
                            parts.place_instances(entry.id(), instances, *matrix, inputs.copy);
                        }
                    }
                    if let Some(owner) = &feature.data.owner_part {
                        parts
                            .related_features
                            .entry(owner.clone())
                            .or_default()
                            .push(entry.id().into());
                        parts.owners.insert(entry.id().into(), owner.clone());
                        if let Operation::MeshCrossSections { resolved, .. } | Operation::MeshParallelPlanes { resolved, .. } | Operation::MeshOrient { planes: resolved, .. } = &feature.data.operation {
                            for plane in resolved {
                                parts.owners.insert(parallel_plane_id(entry.id(), plane.key), owner.clone());
                            }
                        }
                        for body in feature.data.new_solids.iter().chain(&feature.data.new_surfaces).chain(&feature.data.new_meshes) {
                            parts.owners.insert(body.id.clone(), owner.clone());
                        }
                    }
                }
                continue;
            };
            let Some(stored) = self.features.get(id) else {
                continue;
            };
            let Operation::Part { inputs, .. } = &stored.data.operation else {
                continue;
            };
            let mut related = BTreeSet::new();
            for object in inputs.action.references() {
                if parts.definitions.contains_key(object) {
                    related.insert(object.to_owned());
                }
                if let Some(instance) = parts.instances.get(object) {
                    related.insert(instance.part.clone());
                }
                if let Some(owner) = parts.owners.get(object) {
                    related.insert(owner.clone());
                }
            }
            if matches!(inputs.action, PartAction::Create { .. }) {
                related.insert(id.clone());
            }
            for part in related {
                parts
                    .related_features
                    .entry(part)
                    .or_default()
                    .push(id.clone());
            }
            match &inputs.action {
                PartAction::Create {
                    name,
                    parent,
                    objects,
                    origin,
                    resolved,
                    ..
                } => {
                    let placement =
                        resolved.unwrap_or_else(|| translation(origin.unwrap_or_default()));
                    for object in objects {
                        parts.owners.insert(object.clone(), id.clone());
                    }
                    parts.definitions.insert(id.clone(), name.clone());
                    parts.instances.insert(
                        id.clone(),
                        PartInstance {
                            placement,
                            part: id.clone(),
                            parent: parent.clone(),
                            grounded: false,
                        },
                    );
                }
                PartAction::Instance { part, parent } => {
                    parts.instances.insert(
                        id.clone(),
                        PartInstance {
                            placement: IDENTITY,
                            part: part.clone(),
                            parent: parent.clone(),
                            grounded: false,
                        },
                    );
                }
                PartAction::Place {
                    instances,
                    copy,
                    resolved: Some(matrix),
                    ..
                } => {
                    parts.place_instances(id, instances, *matrix, *copy);
                }
                PartAction::Place { .. } => {}
                PartAction::Rename { part, name } => {
                    parts.definitions.insert(part.clone(), name.clone());
                }
                PartAction::Ground { instance, grounded } => {
                    if let Some(item) = parts.instances.get_mut(instance) {
                        item.grounded = *grounded;
                    }
                }
                PartAction::MoveSketches {
                    sketches,
                    copy: true,
                    ..
                } => {
                    for source in sketches {
                        parts
                            .linked_sketches
                            .insert(format!("{id}/{source}"), source.clone());
                        if let Some(owner) = parts.owners.get(source).cloned() {
                            parts.owners.insert(format!("{id}/{source}"), owner);
                        }
                    }
                }
                PartAction::MoveSketches { .. } => {}
                PartAction::Transfer {
                    objects,
                    destination,
                    ..
                } => {
                    for object in objects {
                        if let Some(part) = destination {
                            parts.owners.insert(object.clone(), part.clone());
                        } else {
                            parts.owners.remove(object);
                        }
                    }
                }
            }
        }
        parts
    }
}

impl Parts {
    fn place_instances(&mut self, id: &str, instances: &[String], matrix: PlacementMatrix, copy: bool) {
        for source in instances {
            if let Some(item) = self.instances.get(source) {
                let mut placed = item.clone();
                placed.placement = compose(matrix, placed.placement);
                let key = if copy {
                    placed.grounded = false;
                    format!("{id}/{source}")
                } else {
                    source.clone()
                };
                self.instances.insert(key, placed);
            }
        }
    }

    pub(crate) fn world(&self, owner: Option<&String>, path: Option<&Vec<String>>) -> Result<PlacementMatrix> {
        let invalid = || {
            CoreError::new(
                ErrorCode::InvalidParameter,
                "The selected instance path does not lead to this Part",
            )
        };
        let mut world = IDENTITY;
        if let Some(path) = path {
            let mut parent = None;
            if !self.removed_occurrences.is_empty() {
                let key = format!("|{}", path.join("|"));
                if self.removed_occurrences.iter().any(|removed| within(&key, removed)) {
                    return Err(invalid());
                }
            }
            let mut prefix = String::new();
            for id in path {
                prefix.push('|');
                prefix.push_str(id);
                let item = self.instances.get(id).ok_or_else(invalid)?;
                if item.parent.as_ref() != parent {
                    return Err(invalid());
                }
                world = compose(world, self.placements.get(&prefix).copied().unwrap_or(item.placement));
                parent = Some(&item.part);
            }
            if parent != owner {
                return Err(invalid());
            }
        } else {
            let mut parent = owner;
            let mut default_path = String::new();
            while let Some(id) = parent {
                if !self.removed_occurrences.is_empty() || !self.placements.is_empty() {
                    default_path = format!("|{id}{default_path}");
                }
                let Some(item) = self.instances.get(id) else { break };
                world = compose(item.placement, world);
                parent = item.parent.as_ref();
            }
            if !self.placements.is_empty() && parent.is_none() {
                if let Some(live) = occurrences(self).get(&default_path) {return Ok(live.world);}
            }
            // After removing the original occurrence, only infer a replacement
            // placement when there is exactly one surviving path.
            if parent.is_some() || self.removed_occurrences.iter().any(|path| within(&default_path, path)) {
                let live = occurrences(self);
                let mut candidates = live.values().filter(|o| Some(o.part) == owner.map(String::as_str));
                world = candidates.next().ok_or_else(invalid)?.world;
                if candidates.next().is_some() { return Err(invalid()); }
            }
        }
        Ok(world)
    }
}

impl Scene {
    fn install_member_frames<'a>(
        &mut self,
        placements: impl Iterator<Item = (&'a String, PlacementMatrix)>,
    ) -> Result<()> {
        for (id, m) in placements {
            if let Some(sketch) = self.sketches.get(id) {
                self.sketches.insert(id.clone(), sketch.placed(m, id)?);
            }
            let objects = &mut self.data.construction;
            if let Some(p) = objects.planes.iter_mut().find(|p| &p.reference.id == id) {
                p.frame = placed_frame(m, p.frame);
            }
            if let Some(a) = objects.axes.iter_mut().find(|a| &a.reference.id == id) {
                a.geometry.origin = vector(m, a.geometry.origin, true);
                a.geometry.direction = vector(m, a.geometry.direction, false);
            }
            if let Some(p) = objects.points.iter_mut().find(|p| &p.reference.id == id) {
                p.position = vector(m, p.position, true);
            }
        }
        Ok(())
    }

    fn place_member_body(
        &self,
        id: &String,
        m: PlacementMatrix,
        updated: &mut Vec<BodyUpdate>,
    ) -> Result<()> {
        if let Some(source) = self.bodies.get(id) {
            let mut body = source.clone();
            body.shape = source.shape.transformed(&m)?;
            for slot in 0..source.shape.slot_count() {
                body.shape.inherited_faces.push((
                    (id.clone(), slot),
                    body.shape.face_ids(Some(slot..slot + 1))?,
                ));
            }
            updated.push(BodyUpdate {
                body,
                material_changed: true,
            });
        }
        Ok(())
    }

    fn member_center(&self, objects: &[String]) -> Result<[f64; 3]> {
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        for id in objects {
            let mut include = |point: [f64; 3]| {
                for i in 0..3 {
                    low[i] = low[i].min(point[i]);
                    high[i] = high[i].max(point[i]);
                }
            };
            if let Some(body) = self.bodies.get(id) {
                shape_bounds(&body.shape)?.into_iter().for_each(include);
            } else if let Some(sketch) = self.sketches.get(id).filter(|s| s.data.completed) {
                use crate::sketch::types::SketchGeometry;
                if sketch.entities.is_empty() {
                    include(sketch.frame.origin);
                }
                for entity in sketch.entities.values() {
                    match &entity.geometry {
                        SketchGeometry::Point { position } => {
                            include(sketch.frame.point(*position))
                        }
                        // The sketch already contains both endpoint entities.
                        SketchGeometry::Line { .. } => {}
                        _ => {
                            let shape = crate::kernel::sketch::construction_curve(
                                sketch,
                                &entity.reference.id,
                            )?;
                            for corner in shape_bounds(&shape)? {
                                include(corner);
                            }
                        }
                    }
                }
            } else {
                let c = &self.data.construction;
                let origin = c
                    .planes
                    .iter()
                    .find(|p| &p.reference.id == id)
                    .map(|p| p.frame.origin)
                    .or_else(|| {
                        c.axes
                            .iter()
                            .find(|a| &a.reference.id == id)
                            .map(|a| a.geometry.origin)
                    })
                    .or_else(|| {
                        c.points
                            .iter()
                            .find(|p| &p.reference.id == id)
                            .map(|p| p.position)
                    });
                if !self.is_member_construction(id) {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Select a body, finished sketch or custom construction object",
                    ));
                }
                include(origin.ok_or_else(|| {
                    CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Construction geometry is missing",
                    )
                })?);
            }
        }
        Ok(std::array::from_fn(|i| (low[i] + high[i]) * 0.5))
    }

    pub(crate) fn install_part_geometry(&mut self, feature: &Feature) -> Result<()> {
        let Operation::Part { inputs, .. } = &feature.operation else {
            return Ok(());
        };
        let mut sketches = Vec::new();
        match &inputs.action {
            PartAction::MoveSketches {
                sketches: sources,
                copy,
                resolved: Some(m),
                ..
            } => {
                for id in sources {
                    let target = if *copy {
                        format!("{}/{id}", feature.id)
                    } else {
                        id.clone()
                    };
                    let sketch = self.sketches.get(id).ok_or_else(|| {
                        CoreError::new(ErrorCode::NotFound, "Source sketch is missing")
                    })?;
                    sketches.push((target.clone(), sketch.placed(*m, &target)?));
                }
            }
            PartAction::Transfer {
                placements: Some(placements),
                ..
            } => {
                self.install_member_frames(placements.iter().map(|(id, m)| (id, *m)))?;
            }
            PartAction::Create {
                objects,
                origin: Some(origin),
                resolved,
                ..
            } => {
                let into = inverse(resolved.unwrap_or_else(|| translation(*origin)));
                self.install_member_frames(objects.iter().map(|id| (id, into)))?;
            }
            _ => {}
        }
        self.sketches.extend(sketches);
        Ok(())
    }
}

impl ModelingCommand for PartCommand {
    const PART_SCOPED: bool = false;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::Part { inputs: self, assembly:None }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let parts = scene.parts();
        let invalid = |message| CoreError::new(ErrorCode::InvalidParameter, message);
        let definition = |id: &str| {
            parts
                .definitions
                .contains_key(id)
                .then_some(())
                .ok_or_else(|| invalid("Part does not exist"))
        };
        let mut updated = vec![];
        match &mut self.action {
            PartAction::Create {
                name,
                parent,
                objects,
                origin,
                frame,
                resolved,
            } => {
                // Older documents created an empty definition at the parent origin.
                *origin = None;
                *resolved = None;
                if !objects.is_empty() {
                    if objects.iter().collect::<BTreeSet<_>>().len() != objects.len()
                        || objects
                            .iter()
                            .any(|id| parts.owners.get(id) != parent.as_ref())
                    {
                        return Err(invalid("Select distinct objects from the active Part"));
                    }
                    let placement = match frame {
                        None | Some(PartOrigin::GeometryCenter) => {
                            translation(scene.member_center(objects)?)
                        }
                        Some(setting) => {
                            // Validate membership just as for a centered Part.
                            scene.member_center(objects)?;
                            let m = setting.placement(scene, &parts, parent.as_ref())?;
                            *resolved = Some(m);
                            m
                        }
                    };
                    *origin = Some(placement.map(|row| row[3]));
                    let into = inverse(placement);
                    for id in objects.iter() {
                        scene.place_member_body(id, into, &mut updated)?;
                    }
                }
                if name.trim().is_empty() {
                    return Err(invalid("Enter a Part name"));
                }
                if let Some(id) = parent {
                    definition(id)?;
                }
            }
            PartAction::Instance { part, parent } => {
                definition(part)?;
                if let Some(id) = parent {
                    definition(id)?;
                    let mut pending = vec![id.as_str()];
                    let mut visited = BTreeSet::new();
                    while let Some(ancestor) = pending.pop() {
                        if ancestor == part {
                            return Err(invalid("A Part cannot contain itself"));
                        }
                        if visited.insert(ancestor) {
                            pending.extend(
                                parts
                                    .instances
                                    .values()
                                    .filter(|i| i.part == ancestor)
                                    .filter_map(|i| i.parent.as_deref()),
                            );
                        }
                    }
                }
            }
            PartAction::Place {
                instances,
                transform,
                copy,
                resolved,
                context,
                space,
                pivot_reference,
            } => {
                if instances.is_empty()
                    || instances.iter().collect::<BTreeSet<_>>().len() != instances.len()
                {
                    return Err(invalid("Choose distinct Part instances"));
                }
                for key in instances.iter() {
                    let source = parts
                        .instances
                        .get(key)
                        .ok_or_else(|| invalid("Instance does not exist"))?;
                    if source.grounded && !*copy {
                        return Err(invalid("Unground the instance before moving it"));
                    }
                }
                if matches!(transform, SpatialTransform::Mirror { .. }) && !*copy {
                    return Err(invalid("Mirror creates a linked instance"));
                }
                let first = &parts.instances[&instances[0]];
                let mut pivot = first.placement.map(|row| row[3]);
                let mut basis = IDENTITY;
                if space.is_some() || !context.is_empty() || pivot_reference.is_some() {
                    if !matches!(transform, SpatialTransform::Move { .. }) {
                        return Err(invalid("Coordinate options apply to Part moves only"));
                    }
                    if instances
                        .iter()
                        .any(|id| parts.instances[id].parent != first.parent)
                    {
                        return Err(invalid("Choose instances in the same parent"));
                    }
                    let into = inverse(parts.world(first.parent.as_ref(), Some(context))?);
                    basis = match space.unwrap_or(MoveSpace::Parent) {
                        MoveSpace::Local => first.placement,
                        MoveSpace::Parent => IDENTITY,
                        MoveSpace::World => into,
                    };
                    if let Some(r) = pivot_reference {
                        if matches!(transform, SpatialTransform::Move { pivot: Some(_), .. }) {
                            return Err(invalid("Select one pivot"));
                        }
                        pivot = r.placement_point(scene, &parts, into)?;
                    }
                }
                *resolved = Some(transform.resolve_in_basis(scene, pivot, basis)?);
            }
            PartAction::Rename { part, name } => {
                definition(part)?;
                if name.trim().is_empty() {
                    return Err(invalid("Enter a Part name"));
                }
            }
            PartAction::Ground { instance, .. } => {
                if !parts.instances.contains_key(instance) {
                    return Err(invalid("Part instance does not exist"));
                }
            }
            PartAction::MoveSketches {
                sketches,
                transform,
                copy: _,
                resolved,
            } => {
                if !matches!(transform, SpatialTransform::Move { .. })
                    || sketches.is_empty()
                    || sketches.iter().collect::<BTreeSet<_>>().len() != sketches.len()
                {
                    return Err(invalid("Select distinct sketches to move"));
                }
                for id in sketches {
                    if !scene.sketches.get(id).is_some_and(|s| s.data.completed) {
                        return Err(invalid("Select a finished sketch"));
                    }
                }
                *resolved = Some(transform.resolve(scene)?);
            }
            PartAction::Transfer {
                objects,
                destination,
                sources,
                destination_path,
                placements,
            } => {
                let into = inverse(parts.world(destination.as_ref(), destination_path.as_ref())?);
                let mut deltas = std::collections::BTreeMap::new();
                if let Some(id) = destination {
                    definition(id)?;
                }
                if objects.is_empty()
                    || objects.iter().collect::<BTreeSet<_>>().len() != objects.len()
                {
                    return Err(invalid("Choose distinct objects to transfer"));
                }
                for id in objects {
                    let from = parts.world(
                        parts.owners.get(id),
                        sources.as_ref().and_then(|paths| paths.get(id)),
                    )?;
                    let m = compose(into, from);
                    if m != IDENTITY {
                        deltas.insert(id.clone(), m);
                        scene.place_member_body(id, m, &mut updated)?;
                    }
                    if !scene.bodies.contains_key(id)
                        && !scene.sketches.contains_key(id)
                        && !scene.is_member_construction(id)
                    {
                        return Err(invalid("Choose a body, sketch or user construction object"));
                    }
                }
                *placements = Some(deltas);
            }
        }
        let assembly=if let PartAction::Place {instances,context,resolved:Some(matrix),copy:false,..}=&self.action {
            scene.solve_placement(instances,context,*matrix,None)?
        }else{None};
        Ok(ProposedChanges {
            intersection: None,
            operation: Operation::Part {inputs:self,assembly},
            created: vec![],
            updated,
            removed: vec![],
            pattern_tools: vec![],
        })
    }
}
