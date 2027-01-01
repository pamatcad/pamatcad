use super::pattern::place_bodies;
use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    model::{
        construction::{cross, dot, plane, rotate, sub, unit},
        placement::{compose, inverse, vector, IDENTITY},
        Scene,
    },
    protocol::*,
};
use std::collections::BTreeSet;

type V = [f64; 3];

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

fn add(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] + b[i])
}

fn along(v: V, axis: V) -> V {
    let d = dot(v, axis);
    axis.map(|n| n * d)
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    Point,
    Center,
    Axis,
    Plane,
    Frame,
}

pub(crate) struct Anchor {
    pub(crate) point: V,
    pub(crate) axis: Option<V>,
    pub(crate) radial: Option<V>,
    pub(crate) kind: Kind,
    body: Option<String>,
}

impl Anchor {
    fn direction(&self) -> Result<V> {
        self.axis.ok_or_else(|| {
            invalid("Pick a line, curve tangent, circle axis or plane normal for orientation")
        })
    }

    fn secondary(&self, origin: V) -> Result<V> {
        match self.kind {
            Kind::Axis | Kind::Plane => self.direction(),
            _ => unit(sub(self.point, origin))
                .map_err(|_| invalid("A reference direction needs a distinct second point")),
        }
    }
}

fn parent<'a>(parts: &'a Parts, path: &[String]) -> Option<&'a String> {
    path.last()
        .and_then(|id| parts.instances.get(id))
        .map(|item| &item.part)
}

impl AlignReference {
    pub(crate) fn placement_point(
        &mut self,
        scene: &Scene,
        parts: &Parts,
        into: PlacementMatrix,
    ) -> Result<V> {
        let anchor = self.resolve(scene, parts, into)?;
        if matches!(anchor.kind, Kind::Plane | Kind::Axis) {
            return Err(invalid(
                "Choose an origin point, vertex, curve point or center",
            ));
        }
        Ok(anchor.point)
    }

    pub(crate) fn resolve(&mut self, scene: &Scene, parts: &Parts, into: PlacementMatrix) -> Result<Anchor> {
        use AlignGeometry::*;
        let mut radial = None;
        let mut object = None;
        let mut body = None;
        let (p, axis, kind) = match &mut self.geometry {
            Point { point } => {
                let p = scene.construction_point(point)?;
                match point {
                    ConstructionPointInput::Vertex { vertex, faces } => {
                        body = Some(match faces.first() {
                            Some(face) => scene.resolve_face(face)?.0.reference.id.clone(),
                            None => vertex.body_id.clone(),
                        });
                    }
                    ConstructionPointInput::Sketch { point } => {
                        object = Some(point.sketch_id.clone())
                    }
                    ConstructionPointInput::Construction { point } => {
                        object = Some(point.id.clone())
                    }
                }
                (p, None, Kind::Point)
            }
            Curve { curve, at } => {
                let shape = scene.construction_curve(curve)?;
                match curve {
                    ConstructionCurve::Edge { edge, faces } => {
                        body = Some(match faces.first() {
                            Some(face) => scene.resolve_face(face)?.0.reference.id.clone(),
                            None => edge.body_id.clone(),
                        });
                    }
                    ConstructionCurve::Sketch { curve } => object = Some(curve.sketch_id.clone()),
                    ConstructionCurve::Helix { helix } => object = Some(helix.id.clone()),
                }
                if *at == AlignSnap::Center {
                    let (frame, _) = shape.construction_circle(None, false)?;
                    radial = Some(frame.u);
                    (frame.origin, Some(frame.normal), Kind::Center)
                } else {
                    let percent = match at {
                        AlignSnap::Start => 0.,
                        AlignSnap::End => 100.,
                        AlignSnap::Percentage(v) if (0.0..=100.0).contains(v) => *v,
                        AlignSnap::Percentage(_) => {
                            return Err(invalid("Curve percentage must be between 0 and 100"))
                        }
                        _ => 50.,
                    };
                    let line = *at == AlignSnap::Line;
                    let (pose, _, _) =
                        Shape::sample_path(&[shape], false, percent, true, line, true)?;
                    (
                        [pose[0], pose[1], pose[2]],
                        Some([pose[3], pose[4], pose[5]]),
                        if line { Kind::Axis } else { Kind::Point },
                    )
                }
            }
            FaceCenter { face } => {
                let (solid, slot) = scene.resolve_face(face)?;
                let properties = solid.shape.face_properties(slot)?;
                let frame = properties.frame.ok_or_else(|| invalid("Pick a planar face for a face center"))?;
                body = Some(solid.reference.id.clone());
                radial = Some(frame.u);
                (properties.centroid, Some(frame.normal), Kind::Center)
            }
            Plane { plane } => {
                let mut frame = scene.support_frame(plane)?;
                match plane {
                    SketchSupport::Plane(p) => object = Some(p.id.clone()),
                    SketchSupport::Face(face) => {
                        let (solid, slot) = scene.resolve_face(face)?;
                        body = Some(solid.reference.id.clone());
                        // A stable in-plane pivot, independent of the clicked location.
                        for normal in [frame.u, frame.v] {
                            let [lo, hi] = solid.shape.axial_bounds(
                                Some(slot),
                                crate::model::construction::plane(frame.origin, normal, None)?,
                            )?;
                            frame.origin = add(frame.origin, normal.map(|v| v * (lo + hi) * 0.5));
                        }
                    }
                }
                radial = Some(frame.u);
                (frame.origin, Some(frame.normal), Kind::Plane)
            }
            Cylinder { face } => {
                let (solid, slot) = scene.resolve_face(face)?;
                body = Some(solid.reference.id.clone());
                let (frame, _) = solid.shape.construction_circle(Some(slot), false)?;
                let [lo, hi] = solid.shape.axial_bounds(Some(slot), frame)?;
                radial = Some(frame.u);
                (
                    add(frame.origin, frame.normal.map(|n| n * (lo + hi) * 0.5)),
                    Some(frame.normal),
                    Kind::Axis,
                )
            }
            Axis { axis } => {
                let a = &scene.axis(axis)?.geometry;
                object = Some(axis.id.clone());
                (a.origin, Some(a.direction), Kind::Axis)
            }
            Datum {
                datum: PartDatum::Point,
            } => ([0.; 3], None, Kind::Point),
            Datum {
                datum: d @ (PartDatum::X | PartDatum::Y | PartDatum::Z),
            } => {
                let i = match d {
                    PartDatum::X => 0,
                    PartDatum::Y => 1,
                    _ => 2,
                };
                (
                    [0.; 3],
                    Some(std::array::from_fn(|j| if i == j { 1. } else { 0. })),
                    Kind::Axis,
                )
            }
            Datum {
                datum: d @ (PartDatum::Xy | PartDatum::Xz | PartDatum::Yz),
            } => {
                let p = match d {
                    PartDatum::Xy => crate::protocol::Plane::Xy,
                    PartDatum::Xz => crate::protocol::Plane::Xz,
                    _ => crate::protocol::Plane::Yz,
                };
                let frame = PlaneFrame::builtin(p);
                radial = Some(frame.u);
                (frame.origin, Some(frame.normal), Kind::Plane)
            }
            Origin
            | Datum {
                datum: PartDatum::Frame,
            } => {
                radial = Some([1., 0., 0.]);
                ([0.; 3], Some([0., 0., 1.]), Kind::Frame)
            }
        };
        let owner = if matches!(self.geometry, Origin | Datum { .. }) {
            parent(parts, &self.path)
        } else {
            body.as_ref()
                .or(object.as_ref())
                .and_then(|id| parts.owners.get(id))
        };
        let transform = compose(into, parts.world(owner, Some(&self.path))?);
        Ok(Anchor {
            point: vector(transform, p, true),
            axis: axis
                .map(|v| unit(vector(transform, v, false)))
                .transpose()?,
            radial: radial.map(|v| vector(transform, v, false)),
            kind,
            body,
        })
    }
}

impl PartOrigin {
    pub(crate) fn placement(
        &mut self,
        scene: &Scene,
        parts: &Parts,
        owner: Option<&String>,
    ) -> Result<PlacementMatrix> {
        let Self::Custom {
            context,
            point,
            z,
            x,
        } = self
        else {
            return Ok(IDENTITY);
        };
        let into = inverse(parts.world(owner, Some(context))?);
        let origin = point.placement_point(scene, parts, into)?;
        let direction = |r: &mut AlignReference| -> Result<V> {
            let a = r.resolve(scene, parts, into)?;
            if a.axis.is_some() {
                a.direction()
            } else {
                a.secondary(origin)
            }
        };
        let frame = plane(origin, direction(z)?, Some(direction(x)?))
            .map_err(|_| invalid("The custom X reference must not be parallel to Z"))?;
        Ok(std::array::from_fn(|i| {
            [frame.u[i], frame.v[i], frame.normal[i], origin[i]]
        }))
    }
}

impl SolidAlign {
    pub(crate) fn instance_references(&self) -> impl Iterator<Item = &String> {
        let moving = match &self.objects {
            AlignObjects::Instances { instances } => instances.as_slice(),
            _ => &[],
        };
        moving.iter().chain(&self.context).chain(
            [
                Some(&self.from),
                Some(&self.to),
                self.source_direction.as_ref(),
                self.target_direction.as_ref(),
                self.rotation_axis.as_ref(),
            ]
            .into_iter()
            .flatten()
            .flat_map(|r| &r.path),
        )
    }

    fn placement(&mut self, scene: &Scene) -> Result<(PlacementMatrix, AlignGuide)> {
        use AlignMode::*;
        let parts = scene.parts();
        let owner = parent(&parts, &self.context);
        let into = inverse(parts.world(owner, Some(&self.context))?);
        let a = self.from.resolve(scene, &parts, into)?;
        let b = self.to.resolve(scene, &parts, into)?;
        match &self.objects {
            AlignObjects::Bodies { bodies } => {
                if bodies.is_empty() || bodies.iter().any(|id| parts.owners.get(&id.id) != owner) {
                    return Err(invalid("Select bodies from the active Part"));
                }
                super::targets(scene, Some(bodies))?;
                let contains = |key: &String| bodies.iter().any(|v| v.id == *key);
                if a.body
                    .as_ref()
                    .is_some_and(|id| !contains(id) || self.from.path != self.context)
                {
                    return Err(invalid("From must belong to a moving body"));
                }
                if b.body.as_ref().is_some_and(contains) && !self.copy {
                    return Err(invalid("The destination body would also move"));
                }
            }
            AlignObjects::Instances { instances } => {
                if instances.is_empty()
                    || instances.iter().collect::<BTreeSet<_>>().len() != instances.len()
                {
                    return Err(invalid("Select distinct Part instances"));
                }
                for id in instances {
                    let item = parts
                        .instances
                        .get(id)
                        .filter(|i| i.parent.as_ref() == owner)
                        .ok_or_else(|| invalid("Choose direct children of the active Part"))?;
                    if item.grounded && !self.copy {
                        return Err(invalid("Unground the instance before moving it"));
                    }
                    let mut path = self.context.clone();
                    path.push(id.clone());
                    parts.world(Some(&item.part), Some(&path))?;
                }
                if !self
                    .from
                    .path
                    .strip_prefix(self.context.as_slice())
                    .and_then(|p| p.first())
                    .is_some_and(|id| instances.contains(id))
                {
                    return Err(invalid("Pick From on a moving component"));
                }
                if !self.copy && self.to.path.iter().any(|id| instances.contains(id)) {
                    return Err(invalid("The destination component would also move"));
                }
            }
        }
        let mode = if self.mode == Auto {
            match (a.kind, b.kind) {
                (Kind::Plane, Kind::Plane) => PlaneToPlane,
                (Kind::Axis, Kind::Axis) => AxisToAxis,
                (Kind::Frame, Kind::Frame)
                    if matches!(self.from.geometry, AlignGeometry::Datum { .. })
                        && matches!(self.to.geometry, AlignGeometry::Datum { .. }) =>
                {
                    FrameToFrame
                }
                (Kind::Center | Kind::Frame, Kind::Center | Kind::Frame) => PointAndDirection,
                _ => PointToPoint,
            }
        } else {
            self.mode
        };
        let both = |f: fn(Kind) -> bool| f(a.kind) && f(b.kind);
        let angle = self
            .rotation
            .as_mut()
            .map(|f| f.resolve_in_scene(scene, scene.data.units.angle))
            .transpose()?
            .unwrap_or(0.)
            .to_radians();
        let offset = self
            .offset
            .as_mut()
            .map(|f| f.resolve_in_scene(scene, scene.data.units.length))
            .transpose()?
            .unwrap_or(0.);
        if mode == FrameToFrame {
            if !both(|k| k == Kind::Frame)
                || self.source_direction.is_some()
                || self.target_direction.is_some()
            {
                return Err(invalid(
                    "Select two complete coordinate systems without secondary directions",
                ));
            }
            let frame = |r: &AlignReference| -> Result<_> {
                Ok(compose(
                    into,
                    parts.world(parent(&parts, &r.path), Some(&r.path))?,
                ))
            };
            let from = frame(&self.from)?;
            let to = frame(&self.to)?;
            // A rigid motion cannot map a right-handed frame onto a mirrored frame.
            let handedness = |m| {
                let axis = |v| vector(m, v, false);
                dot(
                    cross(axis([1., 0., 0.]), axis([0., 1., 0.])),
                    axis([0., 0., 1.]),
                )
                .signum()
            };
            if handedness(from) != handedness(to) {
                return Err(invalid(
                    "These frames have opposite handedness. Select an axis or point instead",
                ));
            }
            let (s, c) = (angle * handedness(to)).sin_cos();
            let f = if self.flip { -1. } else { 1. };
            let adjustment = [[c, -s * f, 0., 0.], [s, c * f, 0., 0.], [0., 0., f, offset]];
            let placed = compose(to, adjustment);
            return Ok((
                compose(placed, inverse(from)),
                AlignGuide {
                    from: a.point,
                    to: b.point,
                    pivot: vector(placed, [0.; 3], true),
                    axis: b.axis,
                    radial: b.radial,
                    mode,
                },
            ));
        }
        let (source, target) = match mode {
            PointToPoint => {
                if !both(|k| !matches!(k, Kind::Plane | Kind::Axis))
                    || self.flip
                    || offset != 0.
                    || self.source_direction.is_some()
                    || self.target_direction.is_some()
                {
                    return Err(invalid(
                        "Point to point requires two points and no direction match or offset",
                    ));
                }
                let Some(axis) = &mut self.rotation_axis else {
                    if angle != 0. {
                        return Err(invalid("Select a rotation axis for point to point"));
                    }
                    let mut matrix = IDENTITY;
                    for (row, d) in matrix.iter_mut().zip(sub(b.point, a.point)) {
                        row[3] = d;
                    }
                    return Ok((
                        matrix,
                        AlignGuide {
                            from: a.point,
                            to: b.point,
                            pivot: b.point,
                            axis: None,
                            radial: None,
                            mode,
                        },
                    ));
                };
                let n = axis.resolve(scene, &parts, into)?.direction()?;
                (n, n)
            }
            _ => {
                if self.rotation_axis.is_some() {
                    return Err(invalid(
                        "A separate rotation axis is only available for point to point",
                    ));
                }
                match mode {
                    PlaneToPlane if !both(|k| k == Kind::Plane) => {
                        return Err(invalid("Select two planes or planar faces"))
                    }
                    AxisToAxis
                        if !both(|k| matches!(k, Kind::Axis | Kind::Center | Kind::Frame)) =>
                    {
                        return Err(invalid("Select two lines, axes or circular references"))
                    }
                    PointAndDirection if !both(|k| !matches!(k, Kind::Plane | Kind::Axis)) => {
                        return Err(invalid(
                            "Pick two points with directions, such as midpoints or centers",
                        ))
                    }
                    _ => {}
                }
                (a.direction()?, b.direction()?)
            }
        };
        let oppose = mode == PlaneToPlane || mode != PointToPoint && dot(source, target) < 0.;
        let matched = if oppose ^ self.flip {
            target.map(|x| -x)
        } else {
            target
        };
        let normal = cross(source, matched);
        let sine = dot(normal, normal).sqrt();
        let cosine = dot(source, matched);
        let (axis, turn) = if sine < 1e-10 {
            (
                plane(a.point, source, a.radial)?.u,
                if cosine < 0. {
                    std::f64::consts::PI
                } else {
                    0.
                },
            )
        } else {
            (unit(normal)?, sine.atan2(cosine))
        };
        let primary = |v| rotate(v, axis, turn);
        let project = |v| {
            unit(sub(v, along(v, target)))
                .map_err(|_| invalid("Reference direction is parallel to the alignment axis"))
        };
        let (radial, twist) = match (&mut self.source_direction, &mut self.target_direction) {
            (Some(s), Some(t)) => {
                let x = project(primary(s.resolve(scene, &parts, into)?.secondary(a.point)?))?;
                let y = project(t.resolve(scene, &parts, into)?.secondary(b.point)?)?;
                (y, dot(target, cross(x, y)).atan2(dot(x, y)))
            }
            (None, None) => (plane(b.point, target, b.radial)?.u, 0.),
            _ => return Err(invalid("Select both reference directions")),
        };
        // Match around the source anchor, preserving unconstrained translation.
        let delta = sub(b.point, a.point);
        let parallel = along(delta, target);
        let travel = match mode {
            PlaneToPlane => parallel,
            AxisToAxis => sub(delta, parallel),
            _ => delta,
        };
        let pivot = add(add(a.point, travel), target.map(|v| v * offset));
        let orient = |v| rotate(primary(v), target, twist + angle);
        let t = sub(pivot, orient(a.point));
        let mut matrix = IDENTITY;
        for j in 0..3 {
            let column = orient(std::array::from_fn(|i| if i == j { 1. } else { 0. }));
            for i in 0..3 {
                matrix[i][j] = column[i];
            }
            matrix[j][3] = t[j];
        }
        Ok((
            matrix,
            AlignGuide {
                from: a.point,
                to: b.point,
                pivot,
                axis: Some(target),
                radial: Some(radial),
                mode,
            },
        ))
    }
}

impl ModelingCommand for SolidAlign {
    const PART_SCOPED: bool = false;
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn check_owner(&self, scene: &Scene, owner: Option<&str>) -> Result<()> {
        if parent(&scene.parts(), &self.context).map(String::as_str) != owner {
            return Err(invalid("Alignment context must match the active Part"));
        }
        Ok(())
    }
    fn operation(self) -> Operation {
        Operation::Align {
            assembly:None,
            inputs: Box::new(self),
            resolved: None,
            guide: None,
            output_keys: vec![],
            face_origins: vec![],
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let (matrix, guide) = self.placement(scene)?;
        let objects = self.objects.clone();
        let copy = self.copy;
        let assembly=if let AlignObjects::Instances {instances}=&objects {
            if copy {None}else{scene.solve_placement(instances,&self.context,matrix,Some(&self.to.path))?}
        }else{None};
        let mut operation = self.operation();
        if let Operation::Align {
            resolved,
            guide: out,
            assembly: placements,
            ..
        } = &mut operation
        {
            *resolved = Some(matrix);
            *out = Some(guide);
            *placements=assembly;
        }
        match objects {
            AlignObjects::Bodies { bodies } => place_bodies(scene, bodies, matrix, copy, operation),
            AlignObjects::Instances { .. } => Ok(ProposedChanges {
                operation,
                intersection: None,
                created: vec![],
                updated: vec![],
                removed: vec![],
                pattern_tools: vec![],
            }),
        }
    }
}
