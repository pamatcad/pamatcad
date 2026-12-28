use super::{apply_boolean, targets};
use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape},
    model::Scene,
    protocol::*,
    sketch::{Boundary, Frame},
};
use std::collections::BTreeSet;
fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}
impl RevolveAxis {
    pub(crate) fn resolve(&mut self, scene: &Scene) -> Result<AxisGeometry> {
        match self {
            Self::Construction { axis } => Ok(scene.axis(axis)?.geometry.clone()),
            Self::Global { axis } => Ok(scene.axis(scene.global_axis(*axis))?.geometry.clone()),
            Self::SketchLine { line } => {
                if line.scene_id != scene.data.id {
                    return Err(invalid("Revolve axis belongs to another scene"));
                }
                let sketch = scene
                    .sketches
                    .get(&line.sketch_id)
                    .ok_or_else(|| invalid("Revolve axis sketch is missing"))?;
                if !sketch.data.completed {
                    return Err(invalid("Complete the axis sketch before revolving"));
                }
                let entity = sketch
                    .entities
                    .get(&line.id)
                    .ok_or_else(|| invalid("Revolve axis line is missing"))?;
                let SketchGeometry::Line { from, to } = &entity.geometry else {
                    return Err(invalid("Revolve axis must be a straight sketch line"));
                };
                let origin = sketch.frame.point(sketch.point_position(from)?);
                let end = sketch.frame.point(sketch.point_position(to)?);
                let delta = std::array::from_fn(|i| end[i] - origin[i]);
                let length = dot(delta, delta).sqrt();
                if length <= 1e-7 {
                    return Err(invalid("Revolve axis line has zero length"));
                }
                Ok(AxisGeometry {
                    origin,
                    direction: delta.map(|v| v / length),
                })
            }
            Self::Edge {
                edge,
                faces,
                direction,
            } => {
                if edge.scene_id != scene.data.id {
                    return Err(invalid("Revolve axis belongs to another scene"));
                }
                let mut slots = vec![];
                let mut body = scene.bodies.get(&edge.body_id);
                for face in faces.iter() {
                    let (owner, slot) = scene.resolve_face(face)?;
                    if !slots.is_empty() && body.map(|b| &b.reference) != Some(&owner.reference) {
                        return Err(invalid(
                            "Revolve axis supporting faces no longer belong to one body",
                        ));
                    }
                    body = Some(owner);
                    slots.push(slot);
                }
                let body = body.ok_or_else(|| invalid("Revolve axis body is missing"))?;
                if faces.is_empty() && body.revision.to_string() != edge.revision {
                    return Err(invalid(
                        "Revolve axis edge revision is unavailable; select the edge again",
                    ));
                }
                // One supporting face leaves several possible free edges. Use the same
                // persistent boundary address as a surface curve selection.
                let mut index = edge.edge_id;
                if let (Some(key), [slot]) = (&edge.boundary, slots.as_slice()) {
                    let mut code = key.parse().map_err(|_| invalid("Invalid axis boundary"))?;
                    body.shape.boundary(*slot, &mut index, &mut code)?;
                    slots.clear();
                }
                let (mut axis, supports) = body.shape.revolve_edge_axis(index, &slots)?;
                if faces.is_empty() && !body.shape.is_solid() && supports.len() == 1 {
                    let mut code = 0;
                    body.shape.boundary(supports[0], &mut index, &mut code)?;
                    edge.boundary = Some(code.to_string());
                }
                edge.edge_id = index;
                if let Some(previous) = direction {
                    if dot(*previous, axis.direction) < 0. {
                        axis.direction = axis.direction.map(|v| -v);
                    }
                }
                if faces.is_empty() {
                    *faces = supports
                        .into_iter()
                        .map(|face_id| scene.named_face(&body.reference.id,face_id))
                        .collect::<Result<_>>()?;
                }
                // Keep the definition's orientation hint stable when the edge moves.
                // The evaluated direction belongs to resolvedAxis.
                direction.get_or_insert(axis.direction);
                Ok(axis)
            }
        }
    }
}
impl RevolveParameters {
    pub(crate) fn resolve(
        &mut self,
        scene: &Scene,
        axis: &mut AxisGeometry,
        profiles: &[&Shape],
    ) -> Result<(f64, f64, bool)> {
        let (first, second, double) = match &mut self.extent {
            RevolveExtent::FullCircle => (360., 0., false),
            RevolveExtent::ToObject { object, direction } => {
                if *direction == Some(ExtrudeDirection::Negative) {
                    axis.direction = axis.direction.map(|v| -v);
                }
                let (body, slot) = match object {
                    RevolveLimit::Body(b) => {
                        if b.scene_id != scene.data.id {
                            return Err(invalid("Limiting body belongs to another scene"));
                        }
                        (
                            scene
                                .bodies
                                .get(&b.id)
                                .ok_or_else(|| invalid("Limiting body is missing"))?,
                            None,
                        )
                    }
                    RevolveLimit::Face(f) => {
                        if f.scene_id() != scene.data.id {
                            return Err(invalid("Limiting face belongs to another scene"));
                        }
                        let (b, s) = scene.resolve_face(f)?;
                        (b, Some(s))
                    }
                };
                let mut angle = f64::INFINITY;
                for profile in profiles {
                    angle = angle.min(profile.revolve_contact(axis, &body.shape, slot)?);
                }
                if !angle.is_finite() {
                    return Err(invalid(
                        "The selected object cannot be touched within one revolution",
                    ));
                }
                (angle, 0., false)
            }
            RevolveExtent::Partial {
                sides,
                angle1,
                angle2,
                symmetric_angle,
                direction,
            } => {
                if *sides != ExtrudeType::TwoSides && angle2.is_some() {
                    return Err(invalid("Angle 2 requires a two-sided revolution"));
                }
                if *sides != ExtrudeType::Symmetric && symmetric_angle.is_some() {
                    return Err(invalid("Total/half angle requires a symmetric revolution"));
                }
                if *sides == ExtrudeType::Symmetric && direction.is_some() {
                    return Err(invalid("Symmetric revolve does not use a direction"));
                }
                let a = angle1.resolve_in_scene(scene, scene.data.units.angle)?;
                let b = angle2
                    .as_mut()
                    .map(|a| a.resolve_in_scene(scene, scene.data.units.angle))
                    .transpose()?;
                if a == 0. {
                    return Err(invalid("Revolve angles must be nonzero"));
                }
                if (a < 0.) ^ (*direction == Some(ExtrudeDirection::Negative)) {
                    axis.direction = axis.direction.map(|v| -v);
                }
                match sides {
                    ExtrudeType::OneSide => (a.abs(), 0., false),
                    ExtrudeType::TwoSides => {
                        let b = b.ok_or_else(|| invalid("Enter an angle for side 2"))?;
                        if b == 0. {
                            return Err(invalid("Angle 2 must be nonzero"));
                        }
                        if a.is_sign_negative() != b.is_sign_negative() {
                            return Err(invalid("Two-sided revolve angles must have the same sign; opposite signs produce overlapping sweeps"));
                        }
                        (a.abs(), b.abs(), true)
                    }
                    ExtrudeType::Symmetric => {
                        let half = if *symmetric_angle == Some(SymmetricLength::Half) {
                            a.abs()
                        } else {
                            a.abs() / 2.
                        };
                        (half, half, true)
                    }
                }
            }
        };
        if first + second > 360. + 1e-10 || first + second <= 1e-9 {
            return Err(invalid(
                "Total revolve sweep must be greater than zero and at most 360 degrees",
            ));
        }
        Ok((first, second, double))
    }
}

impl RevolveProfiles {
    pub(crate) fn profiles(&self, scene: &Scene) -> Profiles {
        match self {
            Self::Face(f) => Profiles::Face(f.clone()),
            Self::Faces(fs) => Profiles::Faces(fs.clone()),
            Self::Region(r) => Profiles::Single(r.clone()),
            Self::Regions(rs) => Profiles::Multiple(rs.clone()),
            Self::Sketch(r) => Profiles::Multiple(scene.sketches.get(&r.id)
                .map(|s| s.regions.iter().map(|r| r.reference.clone()).collect()).unwrap_or_default()),
        }
    }
}

impl ModelingCommand for Revolve {
    fn scene_id(&self) -> Result<&str> {
        self.profile
            .scene_id()
            .ok_or_else(|| invalid("Select a revolve profile"))
    }
    fn operation(self) -> Operation {
        Operation::Revolve {
            inputs: RevolveInputs {
                profile: self.profile,
                axis: self.axis,
                targets: self.targets,
            },
            parameters: self.parameters,
            resolved_mode: None,
            resolved_angle: None,
            resolved_axis: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self = scene.bind_faces(self)?;
        if self.scene_id()? != scene.data.id {
            return Err(invalid("Revolve profile belongs to another scene"));
        }
        let input = self.profile.profiles(scene);
        let mut profiles = Vec::new();
        let mut faces = Vec::new();
        let frame = if self.profile.sketch_id().is_some() {
            let sketch = scene
                .sketches
                .get(
                    self.profile
                        .sketch_id()
                        .ok_or_else(|| invalid("Select a revolve profile"))?,
                )
                .ok_or_else(|| invalid("Revolve sketch is missing"))?;
            if !sketch.data.completed {
                return Err(invalid("Complete the sketch before revolving"));
            }
            let regions = input.regions();
            if regions.is_empty() {
                return Err(invalid("Select at least one closed revolve profile"));
            }
            let mut seen = BTreeSet::new();
            let mut sources = BTreeSet::new();
            for region in regions {
                if region.scene_id != scene.data.id
                    || region.sketch_id != sketch.data.id
                    || !seen.insert(&region.id)
                {
                    return Err(invalid("Select distinct revolve regions from one sketch"));
                }
                let Boundary::Profile(profile) = sketch.profile(region)?;
                sources.extend(profile.edges.iter().cloned());
                profiles.push(profile.shape.as_ref());
            }
            crate::kernel::sketch::validate_revolve_curves(
                sketch,
                &sources.into_iter().collect::<Vec<_>>(),
                &profiles,
            )?;
            sketch.frame
        } else {
            let selected = match &input {
                Profiles::Face(face) => std::slice::from_ref(face),
                Profiles::Faces(faces) => faces.as_slice(),
                _ => return Err(invalid("Select a revolve profile")),
            };
            let mut plane: Option<Frame> = None;
            let mut seen = BTreeSet::new();
            for face in selected {
                let (body, slot) = scene.resolve_face(face)?;
                let frame = body.shape.face_frame(slot)?;
                if !seen.insert((&body.reference.id, slot)) || !plane.get_or_insert(frame).coplanar_with(frame) {
                    return Err(invalid("Select distinct coplanar faces"));
                }
                faces.push(body.shape.planar_profile(slot)?);
            }
            profiles.extend(faces.iter());
            plane.ok_or_else(|| invalid("Select a revolve profile"))?
        };
        let mut axis = self.axis.resolve(scene)?;
        let offset = std::array::from_fn(|i| axis.origin[i] - frame.origin[i]);
        if dot(axis.direction, frame.normal).abs() > 1e-9
            || dot(offset, frame.normal).abs() > 1e-7
        {
            return Err(invalid(if faces.is_empty() { "Revolve axis must lie in the sketch plane" } else { "Revolve axis must lie in the profile plane" }));
        }
        let n = frame.normal;
        let d = axis.direction;
        let radial = [
            n[1] * d[2] - n[2] * d[1],
            n[2] * d[0] - n[0] * d[2],
            n[0] * d[1] - n[1] * d[0],
        ];
        let mut sides = [Vec::new(), Vec::new()];
        for (index, profile) in profiles.iter().enumerate() {
            let [lo, hi] = profile.axial_bounds(
                None,
                Frame {
                    origin: axis.origin,
                    normal: radial,
                    ..frame
                },
            )?;
            if lo < -1e-7 && hi > 1e-7 {
                return Err(invalid(
                    "Revolve profile crosses the axis; touching the axis is allowed",
                ));
            }
            // Regions on opposite sides can sweep into each other. Keep those
            // planar groups separate so the usual overlap check still applies.
            sides[usize::from(lo >= -1e-7)].push((index, *profile));
        }
        let (first, second, double) = self.parameters.resolve(scene, &mut axis, &profiles)?;
        let mut shapes = Vec::new();
        for side in sides.iter().filter(|side| !side.is_empty()) {
            let profiles: Vec<_> = side.iter().map(|(_, profile)| *profile).collect();
            for mut shape in Shape::revolve_profiles(&profiles, &axis, first, second, double)? {
                for (index, _) in &mut shape.profile_slots { *index = side[*index].0; }
                shapes.push(shape);
            }
        }
        shapes.sort_by_key(|shape| shape.profile_slots.iter().map(|(index, _)| *index).min());
        for i in 0..shapes.len() {
            for j in 0..i {
                shapes[i].reject_revolve_overlap(&shapes[j])?;
            }
        }
        let mode = self.parameters.mode.unwrap_or(ExtrudeMode::NewBody);
        if mode == ExtrudeMode::NewBody && self.targets.is_some() {
            return Err(invalid("New-body revolve does not accept targets"));
        }
        let bodies = if mode == ExtrudeMode::NewBody {
            vec![]
        } else {
            targets(scene, self.targets.as_deref())?
        };
        let body_shapes = bodies.iter().map(|b| &b.shape).collect::<Vec<_>>();
        let mut partition = if bodies.is_empty() {
            None
        } else {
            Some(CellPartition::new(&body_shapes, &shapes, mode)?)
        };
        let resolved = if mode == ExtrudeMode::Auto {
            partition.as_ref().map_or(ExtrudeMode::NewBody, |p| p.mode)
        } else {
            mode
        };
        let mut changes = ProposedChanges {
            intersection: None,
            pattern_tools: shapes.clone(),
            created: vec![],
            updated: vec![],
            removed: vec![],
            operation: Operation::Revolve {
                inputs: RevolveInputs {
                    profile: self.profile,
                    axis: self.axis,
                    targets: self.targets,
                },
                parameters: self.parameters,
                resolved_mode: (mode == ExtrudeMode::Auto).then_some(resolved),
                resolved_angle: Some(first + second),
                resolved_axis: Some(axis),
            },
        };
        if resolved == ExtrudeMode::NewBody {
            drop(partition);
            changes.created = shapes;
        } else {
            let partition = partition
                .as_mut()
                .ok_or_else(|| invalid("The operation needs a target body"))?;
            apply_boolean(&bodies, &shapes, &[], partition, &mut changes)?;
        }
        Ok(changes)
    }
}
