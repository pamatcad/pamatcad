use super::Scene;
use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{self, Shape},
    protocol::*,
};

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
pub(crate) fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}
pub(crate) fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| a[i] - b[i])
}
pub(crate) fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub(crate) fn unit(v: [f64; 3]) -> Result<[f64; 3]> {
    let n = dot(v, v).sqrt();
    if !n.is_finite() || n < 1e-10 {
        return Err(invalid(
            "Construction geometry is degenerate; select distinct points or a nonzero direction",
        ));
    }
    Ok(v.map(|x| x / n))
}
pub(crate) fn plane(origin: [f64; 3], normal: [f64; 3], preferred: Option<[f64; 3]>) -> Result<PlaneFrame> {
    let normal = unit(normal)?;
    let reference = preferred.unwrap_or(if normal[0].abs() < 0.8 {
        [1., 0., 0.]
    } else {
        [0., 1., 0.]
    });
    let u = unit(std::array::from_fn(|i| {
        reference[i] - normal[i] * dot(reference, normal)
    }))?;
    Ok(PlaneFrame {
        origin,
        u,
        v: cross(normal, u),
        normal,
    })
}
pub(crate) fn rotate(v: [f64; 3], axis: [f64; 3], angle: f64) -> [f64; 3] {
    let (s, c) = angle.sin_cos();
    let w = cross(axis, v);
    let d = dot(axis, v);
    std::array::from_fn(|i| v[i] * c + w[i] * s + axis[i] * d * (1. - c))
}

impl Scene {
    pub(crate) fn projection_geometry(&self, source: &ProjectionSource, faces: &mut Vec<FaceRef>, frame: PlaneFrame) -> Result<Vec<(i32, Vec<f64>)>> {
        match source {
            ProjectionSource::Axis(reference) => {
                let axis = &self.axis(reference)?.geometry;
                let offset = sub(axis.origin, frame.origin);
                let (u, v) = (dot(offset, frame.u), dot(offset, frame.v));
                let (du, dv) = (dot(axis.direction, frame.u), dot(axis.direction, frame.v));
                if du.hypot(dv) <= 1e-10 {
                    Ok(vec![(0, vec![u, v])])
                } else {
                    Ok(vec![(1, vec![u - 50. * du, v - 50. * dv, u + 50. * du, v + 50. * dv])])
                }
            }
            ProjectionSource::SketchCurve(curve) => {
                let shape = self.construction_curve(&mut ConstructionCurve::Sketch { curve: curve.clone() })?;
                kernel::sketch::project(&shape, 1, 0, frame)
            }
            ProjectionSource::Face(face) => {
                let (body, slot) = self.resolve_face(face)?;
                kernel::sketch::project(&body.shape, 0, slot, frame)
            }
            ProjectionSource::Edge(edge) => {
                let mut input = ConstructionCurve::Edge { edge: edge.clone(), faces: faces.clone() };
                let shape = self.construction_curve(&mut input)?;
                let ConstructionCurve::Edge { faces: bound, .. } = input else { unreachable!() };
                *faces = bound;
                kernel::sketch::project(&shape, 1, 0, frame)
            }
            ProjectionSource::Vertex(vertex) => {
                let mut input = ConstructionPointInput::Vertex { vertex: vertex.clone(), faces: faces.clone() };
                let point = self.construction_point(&mut input)?;
                let ConstructionPointInput::Vertex { faces: bound, .. } = input else { unreachable!() };
                *faces = bound;
                let delta = sub(point, frame.origin);
                Ok(vec![(0, vec![dot(delta, frame.u), dot(delta, frame.v)])])
            }
        }
    }
    fn construction_body<'a>(
        &'a self,
        scene: &str,
        id: &str,
        revision: &str,
        faces: &[FaceRef],
    ) -> Result<(&'a super::Body, Vec<usize>)> {
        if scene != self.data.id {
            return Err(invalid("Construction input belongs to another scene"));
        }
        let mut body = self.bodies.get(id);
        let mut slots = vec![];
        for face in faces {
            let (owner, slot) = self.resolve_face(face)?;
            if !slots.is_empty() && body.map(|b| &b.reference) != Some(&owner.reference) {
                return Err(invalid("Supporting faces no longer belong to one body"));
            }
            body = Some(owner);
            slots.push(slot);
        }
        let body = body.ok_or_else(|| invalid("Construction input body is missing"))?;
        if faces.is_empty() && body.revision.to_string() != revision {
            return Err(invalid(
                "Construction input revision is unavailable; select it again",
            ));
        }
        Ok((body, slots))
    }
    pub(crate) fn construction_point(&self, input: &mut ConstructionPointInput) -> Result<[f64; 3]> {
        match input {
            ConstructionPointInput::Construction { point } => self
                .data
                .construction
                .points
                .iter()
                .find(|p| p.reference == *point)
                .map(|p| p.position)
                .ok_or_else(|| invalid("Construction point is missing")),
            ConstructionPointInput::Sketch { point } => {
                let sketch = self
                    .sketches
                    .get(&point.sketch_id)
                    .filter(|s| s.data.scene_id == point.scene_id && s.data.completed)
                    .ok_or_else(|| invalid("Select a point in a completed sketch"))?;
                Ok(sketch.frame.point(sketch.point_position(&point.id)?))
            }
            ConstructionPointInput::Vertex { vertex, faces } => {
                let (body, slots) = self.construction_body(
                    &vertex.scene_id,
                    &vertex.body_id,
                    &vertex.revision,
                    faces,
                )?;
                let (_, point, supports) =
                    body.shape
                        .construction_subshape(true, vertex.vertex_id, &slots)?;
                if faces.is_empty() {
                    *faces = supports
                        .into_iter()
                        .map(|slot| self.named_face(&body.reference.id, slot))
                        .collect::<Result<_>>()?;
                }
                Ok(point)
            }
        }
    }
    pub(crate) fn construction_curve(&self, input: &mut ConstructionCurve) -> Result<Shape> {
        match input {
            ConstructionCurve::Helix {helix} => self.helix_curve(helix).map(|p|p.0),
            ConstructionCurve::Sketch { curve } => {
                if curve.scene_id == self.data.id {
                    if let Some(geometry) = self.intersection(&curve.sketch_id) {
                        return geometry.edge(&curve.id);
                    }
                }
                let sketch = self
                    .sketches
                    .get(&curve.sketch_id)
                    .filter(|s| s.data.scene_id == curve.scene_id && s.data.completed)
                    .ok_or_else(|| invalid("Select a curve in a completed sketch"))?;
                kernel::sketch::construction_curve(sketch, &curve.id)
            }
            ConstructionCurve::Edge { edge, faces } => {
                let (body, slots) =
                    self.construction_body(&edge.scene_id, &edge.body_id, &edge.revision, faces)?;
                let mut index=edge.edge_id;
                let bound=if let (Some(key),[slot])=(&edge.boundary,slots.as_slice()) {
                    let mut code=key.parse().map_err(|_|invalid("Invalid boundary reference"))?;
                    body.shape.boundary(*slot,&mut index,&mut code)?;
                    true
                } else {false};
                let (curve, _, supports) = body.shape.construction_subshape(false,index,if bound {&[]}else{&slots})?;
                if !body.shape.is_solid() && faces.is_empty() && supports.len()==1 {
                    let mut code=0;
                    body.shape.boundary(supports[0],&mut index,&mut code)?;
                    edge.boundary=Some(code.to_string());
                }
                if faces.is_empty() {
                    *faces = supports
                        .into_iter()
                        .map(|slot| self.named_face(&body.reference.id, slot))
                        .collect::<Result<_>>()?;
                }
                curve.ok_or_else(|| invalid("Selected edge is unavailable"))
            }
        }
    }
    fn construction_path(
        &self,
        path: &mut ConstructionPath,
        percentage: f64,
        tangent: bool,
        line: bool,
    ) -> Result<([f64; 3], [f64; 3], [f64; 3])> {
        if !percentage.is_finite() || !(0. ..=100.).contains(&percentage) {
            return Err(invalid("Path percentage must be between 0 and 100"));
        }
        let curves = path
            .curves
            .iter_mut()
            .map(|c| self.construction_curve(c))
            .collect::<Result<Vec<_>>>()?;
        let (pose, start, _) =
            Shape::construction_path(&curves, path.reverse, percentage, tangent, line)?;
        Ok((
            pose[..3].try_into().unwrap(),
            pose[3..].try_into().unwrap(),
            start,
        ))
    }
}

impl ModelingCommand for CreateConstruction {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::Construction {
            definition: Box::new(self.definition),
            resolved: None,
            guide: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        if self.scene_id != scene.data.id {
            return Err(invalid("Construction belongs to another scene"));
        }
        self = scene.bind_faces(self)?;
        use ConstructionDefinition::*;
        use ConstructionGeometry as G;
        let is_plane = matches!(self.definition, Midplane { .. } | PathPlane { .. });
        let mut guide = None;
        let resolved = match &mut self.definition {
            OffsetPlane { support, offset } => {
                let mut frame = scene.support_frame(support)?;
                guide = Some(ConstructionGuide {
                    origin: frame.origin,
                    direction: frame.normal,
                    radial: frame.u,
                });
                let value = scene.evaluate_formula(offset, scene.data.units.length, None)?;
                let distance =
                    value.computed.value * FormulaUnit::from(value.computed.unit).scale();
                *offset = Formula::Evaluated(value);
                frame.origin =
                    std::array::from_fn(|i| frame.origin[i] + distance * frame.normal[i]);
                G::Plane { frame }
            }
            AnglePlane {
                line,
                reference_plane,
                angle,
            } => {
                let axis = line.resolve(scene)?;
                let reference = if let Some(support) = reference_plane {
                    scene.support_frame(support)?
                } else if let RevolveAxis::SketchLine { line } = line {
                    scene
                        .sketches
                        .get(&line.sketch_id)
                        .ok_or_else(|| invalid("Reference sketch is missing"))?
                        .frame
                } else {
                    // Project world Z perpendicular to the line: the plane
                    // containing it closest to XY. A vertical line uses XZ.
                    let mut normal = sub([0., 0., 1.], axis.direction.map(|d| d * axis.direction[2]));
                    if dot(normal, normal) < 1e-14 {
                        normal = sub([0., 1., 0.], axis.direction.map(|d| d * axis.direction[1]));
                    }
                    plane(axis.origin, normal, Some(axis.direction))?
                };
                guide = Some(ConstructionGuide {
                    origin: axis.origin,
                    direction: axis.direction,
                    radial: reference.normal,
                });
                if dot(axis.direction, reference.normal).abs() > 1e-7
                    || dot(sub(axis.origin, reference.origin), reference.normal).abs() > 1e-7
                {
                    return Err(invalid(
                        "The reference plane must contain the selected line",
                    ));
                }
                let value = scene.evaluate_formula(angle, scene.data.units.angle, None)?;
                let radians = (value.computed.value
                    * FormulaUnit::from(value.computed.unit).scale())
                .to_radians();
                *angle = Formula::Evaluated(value);
                G::Plane {
                    frame: PlaneFrame {
                        origin: axis.origin,
                        u: rotate(reference.u, axis.direction, radians),
                        v: rotate(reference.v, axis.direction, radians),
                        normal: rotate(reference.normal, axis.direction, radians),
                    },
                }
            }
            TangentPlane { face, angle } => {
                let (body, slot) = scene.resolve_face(face)?;
                let (frame, radius) = body.shape.construction_circle(Some(slot), false)?;
                guide = Some(ConstructionGuide {
                    origin: frame.origin,
                    direction: frame.normal,
                    radial: frame.u,
                });
                let value = scene.evaluate_formula(angle, scene.data.units.angle, None)?;
                let radians = (value.computed.value
                    * FormulaUnit::from(value.computed.unit).scale())
                .to_radians();
                *angle = Formula::Evaluated(value);
                let normal = rotate(frame.u, frame.normal, radians);
                G::Plane {
                    frame: plane(
                        std::array::from_fn(|i| frame.origin[i] + radius * normal[i]),
                        normal,
                        Some(frame.normal),
                    )?,
                }
            }
            Midplane { line } | Midpoint { line } => {
                let mut path = ConstructionPath {
                    curves: vec![line.clone()],
                    reverse: false,
                };
                let (position, tangent, _) = scene.construction_path(&mut path, 50., true, true)?;
                *line = path.curves.remove(0);
                if is_plane {
                    G::Plane {
                        frame: plane(position, tangent, None)?,
                    }
                } else {
                    G::Point { position }
                }
            }
            ThreePointPlane { points } => {
                let a = scene.construction_point(&mut points[0])?;
                let b = scene.construction_point(&mut points[1])?;
                let c = scene.construction_point(&mut points[2])?;
                let u = unit(sub(b, a))?;
                G::Plane {
                    frame: plane(a, cross(u, sub(c, a)), Some(u))?,
                }
            }
            PathPlane { path, percentage } | PathPoint { path, percentage } => {
                let value = scene.evaluate_formula(percentage, ScalarUnit::Scalar, None)?;
                let percent = value.computed.value;
                *percentage = Formula::Evaluated(value);
                let (position, tangent, start) =
                    scene.construction_path(path, percent, is_plane, false)?;
                guide = Some(ConstructionGuide {
                    origin: start,
                    direction: tangent,
                    radial: [0.; 3],
                });
                if is_plane {
                    G::Plane {
                        frame: plane(position, tangent, None)?,
                    }
                } else {
                    G::Point { position }
                }
            }
            CircleAxis { source } => {
                let (frame, _) = match source {
                    ConstructionCircle::Cylinder { face } => {
                        let (body, slot) = scene.resolve_face(face)?;
                        body.shape.construction_circle(Some(slot), false)?
                    }
                    ConstructionCircle::Face { face } => {
                        let (body, slot) = scene.resolve_face(face)?;
                        body.shape.construction_circle(Some(slot), true)?
                    }
                    ConstructionCircle::Curve { curve } => {
                        scene.construction_curve(curve)?.construction_circle(None, false)?
                    }
                };
                G::Axis {
                    geometry: AxisGeometry {
                        origin: frame.origin,
                        direction: frame.normal,
                    },
                }
            }
            TwoPointAxis { points } => {
                let origin = scene.construction_point(&mut points[0])?;
                let other = scene.construction_point(&mut points[1])?;
                G::Axis {
                    geometry: AxisGeometry {
                        origin,
                        direction: unit(sub(other, origin))?,
                    },
                }
            }
            NormalAxis { point, support } => G::Axis {
                geometry: AxisGeometry {
                    origin: scene.construction_point(point)?,
                    direction: scene.support_frame(support)?.normal,
                },
            },
        };
        Ok(ProposedChanges {
            intersection: None,
            pattern_tools: vec![],
            operation: Operation::Construction {
                definition: Box::new(self.definition),
                resolved: Some(resolved),
                guide,
            },
            created: vec![],
            updated: vec![],
            removed: vec![],
        })
    }
}
