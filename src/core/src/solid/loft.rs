use super::{apply_boolean, sweep::resolve_profile, targets};
use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape},
    model::Scene,
    protocol::*,
};

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

pub(crate) fn resolve_strength(scene: &Scene, value: &mut Formula<ScalarUnit>, smooth: bool) -> Result<f64> {
    if !smooth {
        return Err(invalid("Influence requires G1 or G2 continuity"));
    }
    let factor = value.resolve_in_scene(scene, ScalarUnit::Scalar)? / 100.;
    if !factor.is_finite() || factor <= 0. {
        return Err(invalid("Loft influence must be positive"));
    }
    Ok(factor)
}

pub(crate) fn resolve_tip(scene: &Scene, point: &mut ConstructionPointInput, anchor: &mut Option<[f64; 3]>,
    i: usize, count: usize, tips: &mut [[f64; 3]; 2]) -> Result<()> {
    if i != 0 && i + 1 != count {
        return Err(invalid("A point can only start or end a Loft"));
    }
    let position = match scene.construction_point(point) {
        Ok(position) => position,
        Err(error) => {
            // Face ancestry usually identifies a vertex. On an open sheet
            // use the saved location only if the same supports still match.
            let (ConstructionPointInput::Vertex { vertex, faces }, Some(at)) = (&*point, *anchor) else {
                return Err(error);
            };
            let Some(first) = faces.first() else { return Err(error) };
            let (body, _) = scene.resolve_face(first)?;
            if vertex.scene_id != scene.data.id || vertex.body_id != body.reference.id {
                return Err(error);
            }
            let mut found = None;
            for candidate in body.shape.vertices(&body.reference, &body.revision.to_string())? {
                if (0..3).any(|k| (candidate.position[k] - at[k]).abs() > 1e-6) { continue; }
                let (_, _, supports) = body.shape.construction_subshape(true, candidate.vertex.vertex_id, &[])?;
                if supports.len() == faces.len() && faces.iter().all(|face| {
                    scene.resolve_face(face).is_ok_and(|(owner, slot)| {
                        owner.reference == body.reference && supports.contains(&slot)
                    })
                }) {
                    if found.is_some() { return Err(error); }
                    found = Some(candidate.position);
                }
            }
            found.ok_or(error)?
        }
    };
    *anchor = matches!(point, ConstructionPointInput::Vertex { .. }).then_some(position);
    tips[usize::from(i != 0)] = position;
    Ok(())
}

pub(crate) fn resolve_rails(scene: &Scene, paths: &mut [ConstructionPath]) -> Result<Vec<Vec<Shape>>> {
    paths
        .iter_mut()
        .map(|path| {
            if path.curves.is_empty() {
                return Err(invalid("Select connected curves for each Loft rail"));
            }
            path.curves
                .iter_mut()
                .map(|c| scene.construction_curve(c))
                .collect::<Result<Vec<_>>>()
        })
        .collect::<Result<Vec<_>>>()
}

impl ModelingCommand for Loft {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        self.sections
            .iter()
            .find_map(|section| match section {
                LoftSection::Profile { profile, .. } => Some(profile.scene_id()),
                LoftSection::Point { .. } => None,
            })
            .ok_or_else(|| invalid("Solid Loft needs at least one closed profile"))
    }

    fn operation(self) -> Operation {
        Operation::Loft {
            inputs: Box::new(self),
            connections: vec![],
            resolved_mode: None,
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = scene.bind_faces(self)?;
        if input.sections.len() < 2 {
            return Err(invalid("Select at least two Loft sections"));
        }
        let count = input.sections.len();
        let mut profiles = Vec::new();
        let mut paths = vec![0; count];
        let mut tips = [[0.; 3]; 2];
        let mut strengths = vec![1.; count];
        let mut sections = Vec::with_capacity(count);
        for (i, section) in input.sections.iter_mut().enumerate() {
            let end = if i == 0 { input.start.as_ref() } else if i + 1 == count { input.end.as_ref() } else { None };
            match section {
                LoftSection::Point { point, anchor } => {
                    if end.is_some() {
                        return Err(invalid("A sharp Loft tip cannot have an end condition"));
                    }
                    resolve_tip(scene, point, anchor, i, count, &mut tips)?;
                    paths[i] = i32::MIN;
                    sections.push((None, Some(LoftContinuity::G0), &[][..]));
                }
                LoftSection::Profile { profile, offset, continuity, points, strength } => {
                    let (shape, slot, _) = resolve_profile(scene, profile)?;
                    profiles.push((shape, slot));
                    if let Some(value) = strength {
                        let smooth = matches!(continuity, Some(LoftContinuity::G1 | LoftContinuity::G2))
                            || matches!(end, Some(LoftEnd::Normal | LoftEnd::Tangent { .. } | LoftEnd::Curvature { .. }))
                            || (continuity.is_none() && i > 0 && i + 1 < count && input.smooth == Some(true));
                        strengths[i] = resolve_strength(scene, value, smooth)?;
                    }
                    sections.push((*offset, *continuity, points.as_slice()));
                }
            }
        }
        let rails = resolve_rails(scene, &mut input.rails)?;
        let mut modes = [0; 2];
        let mut supports = [vec![], vec![]];
        for (i, end) in [&input.start, &input.end].into_iter().enumerate() {
            if let Some(continuity) = sections[if i == 0 { 0 } else { count - 1 }].1 {
                if end.is_some() {
                    return Err(invalid("Specify only one continuity condition for each Loft end"));
                }
                modes[i] = match continuity {
                    LoftContinuity::G0 => 0,
                    LoftContinuity::G1 => 1,
                    LoftContinuity::G2 => 4,
                };
                continue;
            }
            modes[i] = match end {
                None | Some(LoftEnd::Free) => 0,
                Some(LoftEnd::Normal) => 1,
                Some(LoftEnd::Tangent { faces } | LoftEnd::Curvature { faces }) => {
                    if faces.is_empty() {
                        return Err(invalid("Select the adjacent support faces for this Loft end"));
                    }
                    for face in faces {
                        let (body, slot) = scene.resolve_face(face)?;
                        supports[i].push(Some((&body.shape, slot)));
                    }
                    if matches!(end, Some(LoftEnd::Curvature { .. })) { 3 } else { 2 }
                }
            };
        }
        let (mut shape, connections) = Shape::loft(&profiles, &sections, true, &paths, &strengths, &tips, &rails,
            input.smooth.unwrap_or(false), modes, supports)?;
        let mode = input.mode.unwrap_or(ExtrudeMode::NewBody);
        if mode == ExtrudeMode::NewBody && input.targets.is_some() {
            return Err(invalid("New-body Loft does not accept targets"));
        }
        let bodies = if mode == ExtrudeMode::NewBody {
            vec![]
        } else {
            targets(scene, input.targets.as_deref())?
        };
        let source = input.sections.iter().find_map(|s| match s {
            LoftSection::Profile { profile: ProfileRef::Face(f), .. } => scene
                .resolve_face(f)
                .ok()
                .and_then(|(body, _)| bodies.iter().position(|t| t.reference == body.reference)),
            _ => None,
        });
        let body_shapes = bodies.iter().map(|b| &b.shape).collect::<Vec<_>>();
        let tools = [shape.clone()];
        let mut partition = if bodies.is_empty() {
            None
        } else {
            Some(CellPartition::new(&body_shapes, &tools, mode)?)
        };
        let resolved = if mode == ExtrudeMode::Auto {
            partition.as_ref().map_or(ExtrudeMode::NewBody, |p| p.mode)
        } else {
            mode
        };
        let mut changes = ProposedChanges {
            intersection: None,
            pattern_tools: tools.to_vec(),
            created: vec![],
            updated: vec![],
            removed: vec![],
            operation: Operation::Loft {
                inputs: Box::new(input),
                connections,
                resolved_mode: (mode == ExtrudeMode::Auto).then_some(resolved),
            },
        };
        if resolved == ExtrudeMode::NewBody {
            shape.record_profile(0);
            changes.created.push(shape);
        } else {
            apply_boolean(
                &bodies,
                &tools,
                &[source],
                partition
                    .as_mut()
                    .ok_or_else(|| invalid("Loft requires a target body"))?,
                &mut changes,
            )?;
        }
        Ok(changes)
    }
}
