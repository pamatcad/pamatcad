use super::{apply_boolean, targets};
use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::{BTreeMap, BTreeSet};

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
const COPY_LIMIT: usize = 10_000;
enum CopyTransform {
    Pose([f64;10]),
    Matrix(PlacementMatrix),
}
impl CopyTransform {
    fn apply(&self, shape:&Shape)->Result<Shape> {
        match self {Self::Pose(pose)=>shape.pattern_copy(pose),Self::Matrix(matrix)=>shape.transformed(matrix)}
    }
}
type Placement = (String, CopyTransform);
type SourceBatch<'a> = (String, Vec<Shape>, ExtrudeMode, Option<&'a [BodyRef]>);
fn pose(origin: [f64; 3], axis: [f64; 3], angle: f64, shift: [f64; 3]) -> CopyTransform {
    CopyTransform::Pose([
        origin[0], origin[1], origin[2], axis[0], axis[1], axis[2], angle, shift[0], shift[1],
        shift[2],
    ])
}
fn count(value: f64) -> Result<usize> {
    if value.fract() != 0. || !(0.0..=COPY_LIMIT as f64).contains(&value) {
        return Err(invalid(
            "Pattern count must be an integer within the copy limit",
        ));
    }
    Ok(value as usize)
}
fn step(mode: PatternDistanceMode, distance: f64, count: usize) -> Result<f64> {
    if distance <= 1e-7 {
        return Err(invalid("Pattern distance must be positive"));
    }
    Ok(if mode == PatternDistanceMode::Total {
        distance / count.max(1) as f64
    } else {
        distance
    })
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn norm(a: [f64; 3]) -> f64 {
    a.iter().map(|x| x * x).sum::<f64>().sqrt()
}
impl SolidPatternLayout {
    fn placements(&mut self, scene: &Scene) -> Result<Vec<Placement>> {
        let units = scene.data.units;
        let z = [0., 0., 1.];
        match self {
            Self::Transform { transform,.. } => Ok(vec![("transform".into(),CopyTransform::Matrix(transform.resolve(scene)?))]),
            Self::Rectangular { directions, mode } => {
                if !(1..=2).contains(&directions.len()) {
                    return Err(invalid("Choose one or two directions"));
                }
                let mut axes = Vec::new();
                let mut offsets = vec![vec![(0, [0.; 3])]; 2];
                for (i, direction) in directions.iter_mut().enumerate() {
                    let axis = direction.axis.resolve(scene)?.direction;
                    if axes
                        .first()
                        .is_some_and(|first| norm(cross(*first, axis)) < 1e-10)
                    {
                        return Err(invalid("Pattern directions must be independent"));
                    }
                    axes.push(axis);

                    for (sign, side) in std::iter::once((1, &mut direction.positive))
                        .chain(direction.negative.as_mut().map(|s| (-1, s)))
                    {
                        let n = count(
                            side.count
                                .resolve_in_scene(scene, FormulaUnit::Scalar(ScalarUnit::Scalar))?,
                        )?;
                        if n == 0 {
                            continue;
                        }
                        let spacing =
                            step(*mode, side.length.resolve_in_scene(scene, units.length)?, n)?;
                        for j in 1..=n {
                            let index = sign * j as i32;
                            let distance = spacing
                                * f64::from(index)
                                * if direction.reverse { -1. } else { 1. };
                            offsets[i].push((index, axis.map(|x| x * distance)));
                        }
                    }
                }
                if offsets[0].len() * offsets[1].len() > COPY_LIMIT + 1 {
                    return Err(invalid("Too many pattern copies"));
                }
                let mut result = vec![];
                for (i, a) in &offsets[0] {
                    for (j, b) in &offsets[1] {
                        if *i != 0 || *j != 0 {
                            result.push((
                                format!("{i},{j}"),
                                pose([0.; 3], z, 0., std::array::from_fn(|k| a[k] + b[k])),
                            ));
                        }
                    }
                }
                Ok(result)
            }
            Self::Circular {
                axis,
                mode,
                count: number,
                start_angle,
                end_angle,
            } => {
                let frame = axis.resolve(scene)?;
                let n = count(number.resolve_in_scene(scene, ScalarUnit::Scalar)?)?;
                let (start, increment) = match mode {
                    PatternCircularMode::Full => {
                        if start_angle.is_some() || end_angle.is_some() {
                            return Err(invalid("Full circle does not take bounds"));
                        }
                        let inc = 360. / (n + 1) as f64;
                        (inc, inc)
                    }
                    PatternCircularMode::Partial => {
                        let a = start_angle
                            .as_mut()
                            .ok_or_else(|| invalid("Start angle required"))?
                            .resolve_in_scene(scene, units.angle)?;
                        let increment = if n <= 1 {
                            0.
                        } else {
                            let b = end_angle
                                .as_mut()
                                .ok_or_else(|| invalid("End angle required"))?
                                .resolve_in_scene(scene, units.angle)?;
                            if (b - a).abs() > 360. + 1e-9 {
                                return Err(invalid("Span exceeds a full turn"));
                            }
                            (b - a) / (n - 1) as f64
                        };
                        (a, increment)
                    }
                };
                let mut seen = BTreeSet::from([0i64]);
                let mut result = vec![];
                for i in 0..n {
                    let angle = start + increment * i as f64;
                    let key = ((angle.rem_euclid(360.) * 1e9).round() as i64) % 360_000_000_000;
                    if seen.insert(key) {
                        result.push((
                            i.to_string(),
                            pose(frame.origin, frame.direction, angle.to_radians(), [0.; 3]),
                        ));
                    }
                }
                Ok(result)
            }
            Self::Line {
                path,
                mode,
                count: number,
                distance,
                orientation,
            } => {
                let n = count(number.resolve_in_scene(scene, ScalarUnit::Scalar)?)?;
                let spacing = step(*mode, distance.resolve_in_scene(scene, units.length)?, n)?;
                let mut seen = BTreeSet::new();
                for curve in &path.curves {
                    let distinct = match curve {
                        ConstructionCurve::Helix { helix } => seen.insert(format!("helix/{}",helix.id)),
                        ConstructionCurve::Sketch { curve } => {
                            seen.insert(format!("sketch/{}/{}", curve.sketch_id, curve.id))
                        }
                        ConstructionCurve::Edge { edge, .. } => {
                            seen.insert(format!("edge/{}/{}", edge.body_id, edge.edge_id))
                        }
                    };
                    if !distinct {
                        return Err(invalid("Select distinct path curves"));
                    }
                }
                let curves = path
                    .curves
                    .iter_mut()
                    .map(|curve| scene.construction_curve(curve))
                    .collect::<Result<Vec<_>>>()?;
                let distances = (0..=n).map(|i| i as f64 * spacing).collect::<Vec<_>>();
                let tangent = *orientation == PatternOrientation::Tangent;
                let (poses, length, closed) =
                    Shape::pattern_path(&curves, path.reverse, tangent, &distances)?;
                let origin: [f64; 3] = poses[0][..3].try_into().unwrap();
                let first = poses[0][3..].try_into().unwrap();
                let mut result = vec![];
                for (i, p) in poses.iter().enumerate().skip(1) {
                    if closed && (distances[i] - length).abs() <= 1e-7 {
                        continue;
                    }
                    let next = p[3..].try_into().unwrap();
                    let normal = cross(first, next);
                    let sine = norm(normal);
                    let cosine = first.iter().zip(next).map(|(a, b)| a * b).sum();
                    let shift = std::array::from_fn(|k| p[k] - origin[k]);
                    let (axis, angle) = if !tangent {
                        (z, 0.)
                    } else if sine > 1e-12 {
                        (normal.map(|v| v / sine), sine.atan2(cosine))
                    } else if cosine < 0. {
                        let basis = if norm(cross(first, shift)) > 1e-10 {
                            shift
                        } else if first[2].abs() < 0.9 {
                            z
                        } else {
                            [1., 0., 0.]
                        };
                        (cross(first, basis), std::f64::consts::PI)
                    } else {
                        (z, 0.)
                    };
                    result.push((i.to_string(), pose(origin, axis, angle, shift)));
                }
                Ok(result)
            }
        }
    }
}

impl Operation {
    pub(crate) fn pattern_body_mode(&self) -> Option<(ExtrudeMode, Option<&[BodyRef]>)> {
        let (mode, targets) = match self {
            Self::Extrude {
                inputs,
                parameters,
                resolved_mode,
                ..
            } => (resolved_mode.or(parameters.mode), &inputs.targets),
            Self::Revolve {
                inputs,
                parameters,
                resolved_mode,
                ..
            } => (resolved_mode.or(parameters.mode), &inputs.targets),
            Self::Loft { inputs, resolved_mode, .. } => (resolved_mode.or(inputs.mode), &inputs.targets),
            Self::Sweep {
                inputs,
                parameters,
                resolved_mode,
                ..
            } => (resolved_mode.or(parameters.mode), &inputs.targets),
            _ => return None,
        };
        Some((mode.unwrap_or(ExtrudeMode::NewBody), targets.as_deref()))
    }
}

// Fuse connected Join features at their original placement, retaining each tool's
// face slots. Unproven or disconnected joins use the ordered evaluator below.
fn joined_pattern(
    scene: &Scene,
    pattern: &SolidPattern,
    batches: &[SourceBatch<'_>],
    placements: &[Placement],
) -> Result<Option<ProposedChanges>> {
    if placements.len() < 2
        || batches
            .iter()
            .any(|(_, shapes, mode, _)| *mode != ExtrudeMode::Join || shapes.is_empty())
    {
        return Ok(None);
    }
    let bodies = targets(scene, batches[0].3)?;
    let [target] = bodies.as_slice() else {
        return Ok(None);
    };
    for batch in &batches[1..] {
        let scope = targets(scene, batch.3)?;
        if scope.len() != 1 || scope[0].reference != target.reference {
            return Ok(None);
        }
    }

    let mut seed = batches[0].1[0].clone();
    let mut first = None;
    let mut source_slots = Vec::new();
    for (batch_index, (source, shapes, _, _)) in batches.iter().enumerate() {
        let mut offset = if batch_index == 0 {
            0
        } else {
            seed.slot_count()
        };
        for (index, shape) in shapes.iter().enumerate() {
            source_slots.push((source, index, offset, shape.face_ids(None)?));
            offset += shape.slot_count();
        }
        let additions = if batch_index == 0 {
            &shapes[1..]
        } else {
            shapes
        };
        if !additions.is_empty() {
            let mut partition = CellPartition::new(&[&seed], additions, ExtrudeMode::Join)?;
            if partition.group_count != 1 || partition.members(0).0 != [0] {
                return Ok(None);
            }
            let (mut joined, changed) = partition.result(0, 0)?;
            if !changed || joined.len() != 1 {
                return Ok(None);
            }
            drop(partition);
            seed = joined.pop().unwrap();
        }
        if batch_index == 0 {
            first = Some(seed.clone());
        }
    }

    let copies = placements
        .iter()
        .map(|(_, pose)| pose.apply(&seed))
        .collect::<Result<Vec<_>>>()?;
    let mut partition = CellPartition::pattern_join(&target.shape, &copies)?;
    if partition.group_count != 1
        || partition.members(0).0 != [0]
        || (batches.len() > 1 && !partition.pattern_join_order(first.as_ref().unwrap(), &seed))
    {
        return Ok(None);
    }
    let mut changes = ProposedChanges {
        intersection: None,
        operation: pattern.clone().operation(),
        pattern_tools: vec![],
        created: vec![],
        updated: vec![],
        removed: vec![],
    };
    apply_boolean(&bodies, &copies, &[], &mut partition, &mut changes)?;
    let result = &mut changes.updated[0].body.shape;
    let mut origins = BTreeMap::new();
    for (copy, range) in std::mem::take(&mut result.profile_slots) {
        let position = &placements[copy].0;
        for (source, index, offset, slots) in &source_slots {
            let key = format!("{source}/{index}/{position}");
            for &slot in slots {
                let result_slot = range.start + offset + slot;
                origins.insert(
                    (key.clone(), slot),
                    result.face_ids(Some(result_slot..result_slot + 1))?,
                );
            }
        }
    }
    let Operation::Pattern { face_origins, .. } = &mut changes.operation else {
        unreachable!()
    };
    for ((key, slot), descendants) in origins {
        let index = face_origins.len();
        face_origins.push(format!("{key}/{slot}"));
        result
            .profile_slots
            .extend(descendants.into_iter().map(|s| (index, s..s + 1)));
    }
    Ok(Some(changes))
}

impl ModelingCommand for SolidPattern {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::Pattern {
            parameters: Box::new(self),
            output_keys: vec![],
            face_origins: vec![],
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        if self.auto_join && (matches!(self.source, SolidPatternSources::Features { .. })
            || matches!(self.layout, SolidPatternLayout::Transform { .. }))
        {
            return Err(invalid("Auto-join results requires a body pattern"));
        }
        let placements = self.layout.placements(scene)?;
        if let SolidPatternLayout::Transform { copy, transform } = &self.layout {
            if matches!(transform, SpatialTransform::Move { .. }) &&
                matches!(self.source, SolidPatternSources::Features { .. }) {
                return Err(invalid("Select bodies to move"));
            }
            if !copy {
                if matches!(transform, SpatialTransform::Mirror { .. }) {
                    return Err(invalid("Mirror keeps its source"));
                }
                let SolidPatternSources::Bodies { bodies } = &self.source else {
                    return Err(invalid("Move requires bodies"));
                };
                return move_bodies(scene, bodies, &placements[0].1, self.clone().operation());
            }
        }
        let source = self.source.clone();
        let auto_join = self.auto_join;
        let mut changes = evaluate_copies(scene, &source, &placements, self.operation())?;
        if auto_join && !changes.created.is_empty() {
            let SolidPatternSources::Bodies { bodies } = &source else { unreachable!() };
            join_body_copies(&targets(scene, Some(bodies))?, &mut changes)?;
        }
        Ok(changes)
    }
}

// Partition all placements together so a chain of copies can bridge sources or
// form a separate solid. Keep the existing placement keys and named face slots.
fn join_body_copies(sources: &[&Body], changes: &mut ProposedChanges) -> Result<()> {
    let Operation::Pattern { output_keys, .. } = &mut changes.operation else { unreachable!() };
    let keys = std::mem::take(output_keys);
    let copies = std::mem::take(&mut changes.created);
    let targets = sources.iter().map(|body| &body.shape).collect::<Vec<_>>();
    let mut partition = CellPartition::new(&targets, &copies, ExtrudeMode::Join)?;
    for group in 0..partition.group_count {
        let (bodies, tools) = partition.members(group);
        if bodies.is_empty() && tools.len() == 1 {
            output_keys.push(keys[tools[0]].clone());
            changes.created.push(copies[tools[0]].clone());
            continue;
        }
        let survivor = bodies.iter().copied().min_by_key(|&i| sources[i].created_at);
        // The native builder ignores the survivor index for copy-only groups.
        let (mut solids, material_changed) = partition.result(group, survivor.unwrap_or(0))?;
        let Some(mut shape) = solids.pop() else {
            // Copies entirely inside a single source leave it unchanged.
            continue;
        };
        let (bodies, tools) = partition.members(group);
        let mut offset = 0;
        // The builder emits the surviving source first, then other sources, then tools.
        for i in survivor.into_iter().chain(bodies.iter().copied().filter(|&i| Some(i) != survivor)) {
            let body = sources[i];
            if Some(i) != survivor {
                changes.removed.push(body.reference.clone());
            }
            for slot in 0..body.shape.slot_count() {
                let descendants = shape.face_ids(Some(offset + slot..offset + slot + 1))?;
                shape.inherited_faces.push(((body.reference.id.clone(), slot), descendants));
            }
            offset += body.shape.slot_count();
        }
        for &i in tools {
            shape.profile_slots.extend(copies[i].profile_slots.iter().map(|(origin, slots)| {
                (*origin, offset + slots.start..offset + slots.end)
            }));
            offset += copies[i].slot_count();
        }
        if let Some(i) = survivor {
            changes.updated.push(BodyUpdate {
                body: Body { shape, reference: sources[i].reference.clone(), created_at: sources[i].created_at, revision: 0 },
                material_changed,
            });
        } else {
            output_keys.push(keys[tools[0]].clone());
            changes.created.push(shape);
        }
    }
    Ok(())
}

impl ModelingCommand for SolidMove {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::Move { inputs: self, resolved: None, output_keys: vec![], face_origins: vec![] }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let mut transform = SpatialTransform::Move {
            pivot: self.pivot, translation: self.translation, rotation: self.rotation,
        };
        let matrix = transform.resolve(scene)?;
        let SpatialTransform::Move { pivot, translation, rotation } = transform else { unreachable!() };
        self.pivot = pivot;
        self.translation = translation;
        self.rotation = rotation;
        let copy = self.copy;
        let bodies = self.bodies.clone();
        let mut operation = self.operation();
        if let Operation::Move { resolved, .. } = &mut operation {
            *resolved = Some(matrix);
        }
        place_bodies(scene, bodies, matrix, copy, operation)
    }
}

pub(super) fn place_bodies(scene: &Scene, bodies: Vec<BodyRef>, matrix: PlacementMatrix, copy: bool, operation: Operation) -> Result<ProposedChanges> {
    let placement = CopyTransform::Matrix(matrix);
    if copy {
        let source = SolidPatternSources::Bodies { bodies };
        evaluate_copies(scene, &source, &[("transform".into(), placement)], operation)
    } else {
        move_bodies(scene, &bodies, &placement, operation)
    }
}

impl ModelingCommand for SolidMirror {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::Mirror { inputs: self, output_keys: vec![], face_origins: vec![] }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let mut transform = SpatialTransform::Mirror { plane: self.plane };
        let matrix = transform.resolve(scene)?;
        let SpatialTransform::Mirror { plane } = transform else { unreachable!() };
        self.plane = plane;
        let source = self.source.clone();
        evaluate_copies(scene, &source, &[("transform".into(), CopyTransform::Matrix(matrix))], self.operation())
    }
}

fn move_bodies(scene: &Scene, bodies: &[BodyRef], placement: &CopyTransform, operation: Operation) -> Result<ProposedChanges> {
    if bodies.is_empty() {
        return Err(invalid("Select bodies to move"));
    }
    let mut updated = Vec::new();
    for source in targets(scene, Some(bodies))? {
        let mut body = source.clone();
        body.shape = placement.apply(&source.shape)?;
        for slot in 0..source.shape.slot_count() {
            body.shape.inherited_faces.push(((source.reference.id.clone(), slot), body.shape.face_ids(Some(slot..slot+1))?));
        }
        updated.push(BodyUpdate { body, material_changed: true });
    }
    Ok(ProposedChanges { intersection: None, operation, updated, created: vec![], removed: vec![], pattern_tools: vec![] })
}

fn evaluate_copies(scene: &Scene, source: &SolidPatternSources, placements: &[Placement], operation: Operation) -> Result<ProposedChanges> {
    let mut created = Vec::new();
    let mut touched = BTreeSet::new();
    let mut material_changed = BTreeSet::new();
    let mut ancestry = BTreeMap::<(String, usize), Vec<(String, usize)>>::new();
    let mut origins = BTreeMap::<(String, usize), String>::new();
    let mut batches = vec![];
    match source {
        SolidPatternSources::Bodies { bodies } => {
            for body in targets(scene, Some(bodies))? {
                batches.push((
                    body.reference.id.clone(),
                    vec![body.shape.clone()],
                    ExtrudeMode::NewBody,
                    None,
                ));
            }
        }
        SolidPatternSources::Features { features } => {
            let mut selected: BTreeSet<_> = features.iter().map(String::as_str).collect();
            if selected.len() != features.len() {
                return Err(invalid("Select distinct source features"));
            }
            for entry in &scene.timeline {
                if !selected.remove(entry.id()) {
                    continue;
                }
                let stored = scene
                    .features
                    .get(entry.id())
                    .filter(|f| f.data.operation.supports_patterns())
                    .ok_or_else(|| invalid("This command does not support patterns"))?;
                let (mode, scope) = stored
                    .data
                    .operation
                    .pattern_body_mode()
                    .ok_or_else(|| invalid("Missing feature pattern geometry"))?;
                batches.push((
                    entry.id().to_owned(),
                    stored.pattern_tools.clone(),
                    mode,
                    scope,
                ));
            }
            if !selected.is_empty() {
                return Err(invalid("Pattern source feature is unavailable"));
            }
        }
    }
    if batches.is_empty() {
        return Err(invalid("Select at least one source"));
    }
    if placements
        .len()
        .saturating_mul(batches.iter().map(|(_, shapes, _, _)| shapes.len()).sum())
        > 100_000
    {
        return Err(invalid("Too many generated solids"));
    }
    // A seed-only Boolean can fail even when each original operation succeeds
    // against the target. In that case the ordered path remains authoritative.
    if let Operation::Pattern { parameters, .. } = &operation {
        if let Ok(Some(changes)) = joined_pattern(scene, parameters, &batches, placements) {
            return Ok(changes);
        }
    }
    let mut working = scene.clone();
    let mut changes = ProposedChanges {
        intersection: None,
        operation,
        pattern_tools: vec![],
        created: vec![],
        updated: vec![],
        removed: vec![],
    };
    let body_sources = matches!(source, SolidPatternSources::Bodies { .. });
    for (source, shapes, mode, scope) in batches {
        let mut tools = vec![];
        let mut keys = vec![];
        for (index, shape) in shapes.iter().enumerate() {
            for (key, transform) in placements {
                let copy_key = format!("{source}/{index}/{key}");
                let mut copy = transform.apply(shape)?;
                for slot in copy.face_ids(None)? {
                    let label = if body_sources {
                        match scene.named_face(&source, slot)? {
                            FaceRef::Named { face_key, .. } => face_key,
                            _ => return Err(invalid("Missing source face identity")),
                        }
                    } else {
                        slot.to_string()
                    };
                    origins.insert((copy_key.clone(), slot), format!("{copy_key}/{label}"));
                    if mode == ExtrudeMode::NewBody {
                        ancestry
                            .insert((copy_key.clone(), slot), vec![(copy_key.clone(), slot)]);
                    }
                }
                copy.record_profile(tools.len());
                tools.push(copy);
                keys.push(copy_key);
            }
        }
        if tools.is_empty() {
            continue;
        }
        if mode != ExtrudeMode::NewBody {
            let bodies = targets(&working, scope)?;
            if bodies.is_empty() {
                return Err(invalid("Feature pattern requires a target body"));
            }
            let target_shapes = bodies.iter().map(|b| &b.shape).collect::<Vec<_>>();
            let mut partition = CellPartition::new(&target_shapes, &tools, mode)?;
            apply_boolean(&bodies, &tools, &[], &mut partition, &mut changes)?;
            drop(partition);
            let mut remap = BTreeMap::<(String, usize), Vec<(String, usize)>>::new();
            for b in &changes.removed {
                for slot in 0..working.bodies[&b.id].shape.slot_count() {
                    remap.insert((b.id.clone(), slot), vec![]);
                }
            }
            let split_keys: Vec<_> = (0..changes.created.len())
                .map(|i| format!("{source}/split/{i}"))
                .collect();
            for (id, shape) in changes
                .updated
                .iter()
                .map(|u| (&u.body.reference.id, &u.body.shape))
                .chain(split_keys.iter().zip(&changes.created))
            {
                for (tool, range) in &shape.profile_slots {
                    for (slot, result_slot) in range.clone().enumerate() {
                        if !origins.contains_key(&(keys[*tool].clone(), slot)) {
                            continue;
                        }

                        remap
                            .entry((keys[*tool].clone(), slot))
                            .or_default()
                            .extend(
                                shape
                                    .face_ids(Some(result_slot..result_slot + 1))?
                                    .into_iter()
                                    .map(|i| (id.clone(), i)),
                            );
                    }
                }
            }
            for body in changes.updated.iter_mut().map(|u| &mut u.body) {
                for (old, desc) in body.shape.inherited_faces.drain(..) {
                    remap
                        .entry(old)
                        .or_default()
                        .extend(desc.into_iter().map(|s| (body.reference.id.clone(), s)));
                }
                body.shape.profile_slots.clear();
            }
            tools = std::mem::take(&mut changes.created);
            keys = split_keys;
            for (shape, key) in tools.iter_mut().zip(&keys) {
                for (old, desc) in shape.inherited_faces.drain(..) {
                    remap
                        .entry(old)
                        .or_default()
                        .extend(desc.into_iter().map(|s| (key.clone(), s)));
                }
                shape.profile_slots.clear();
            }
            for descendants in ancestry.values_mut() {
                *descendants = descendants
                    .iter()
                    .flat_map(|d| remap.get(d).cloned().unwrap_or_else(|| vec![d.clone()]))
                    .collect();
            }
            for (old, desc) in remap {
                if scene.bodies.contains_key(&old.0) || origins.contains_key(&old) {
                    ancestry.entry(old).or_insert(desc);
                }
            }
            for b in changes.removed.drain(..) {
                working.bodies.remove(&b.id);
                touched.insert(b.id);
            }
            for u in changes.updated.drain(..) {
                if u.material_changed {
                    material_changed.insert(u.body.reference.id.clone());
                }
                touched.insert(u.body.reference.id.clone());
                working.bodies.insert(u.body.reference.id.clone(), u.body);
            }
        }
        for (shape, key) in tools.into_iter().zip(keys) {
            let reference = BodyRef {
                scene_id: scene.data.id.clone(),
                id: key.clone(),
            };
            working.bodies.insert(
                key.clone(),
                Body {
                    shape,
                    reference,
                    created_at: u64::MAX,
                    revision: 0,
                },
            );
            created.push(key);
        }
    }
    for id in &created {
        if let Some(b) = working.bodies.get_mut(id) {
            b.shape.profile_slots.clear();
        }
    }
    let mut face_origins = vec![];
    for (old, descendants) in ancestry {
        if let Some(origin) = origins.get(&old) {
            let index = face_origins.len();
            face_origins.push(origin.clone());
            for (id, slot) in descendants {
                if let Some(b) = working.bodies.get_mut(&id) {
                    b.shape.profile_slots.push((index, slot..slot + 1));
                }
            }
            continue;
        }
        // Keep an empty mapping when a surviving body loses an original face.
        // Removed bodies already get empty mappings during commit.
        let mut owners = BTreeMap::<String, Vec<usize>>::new();
        if working.bodies.contains_key(&old.0) {
            owners.entry(old.0.clone()).or_default();
        }
        for (id, slot) in descendants {
            owners.entry(id).or_default().push(slot);
        }
        for (id, slots) in owners {
            if let Some(body) = working.bodies.get_mut(&id) {
                body.shape.inherited_faces.push((old.clone(), slots));
            }
        }
    }
    let mut output_keys = vec![];
    for id in created {
        if let Some(b) = working.bodies.remove(&id) {
            output_keys.push(id);
            changes.created.push(b.shape);
        }
    }
    for id in touched {
        if let Some(original) = scene.bodies.get(&id) {
            if let Some(body) = working.bodies.remove(&id) {
                changes.updated.push(BodyUpdate {
                    body,
                    material_changed: material_changed.contains(&id),
                });
            } else {
                changes.removed.push(original.reference.clone());
            }
        }
    }
    let (keys, origins) = match &mut changes.operation {
        Operation::Pattern { output_keys, face_origins, .. }
        | Operation::Align { output_keys, face_origins, .. }
        | Operation::Move { output_keys, face_origins, .. }
        | Operation::Mirror { output_keys, face_origins, .. } => (output_keys, face_origins),
        _ => unreachable!(),
    };
    *keys = output_keys;
    *origins = face_origins;
    Ok(changes)
}
