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
            .first()
            .map(|s| s.profile.scene_id())
            .ok_or_else(|| invalid("Select at least two Loft profiles"))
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
            return Err(invalid("Select at least two Loft profiles"));
        }
        let profiles = input
            .sections
            .iter()
            .map(|s| resolve_profile(scene, &s.profile).map(|(shape, slot, _)| (shape, slot)))
            .collect::<Result<Vec<_>>>()?;
        let rails = resolve_rails(scene, &mut input.rails)?;
        let mut modes = [0; 2];
        let mut supports = [vec![], vec![]];
        for (i, end) in [&input.start, &input.end].into_iter().enumerate() {
            let section = if i == 0 { &input.sections[0] } else { input.sections.last().unwrap() };
            if let Some(continuity) = section.continuity {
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
        let sections = input.sections.iter().map(|s| (s.offset, s.continuity, s.points.as_slice())).collect::<Vec<_>>();
        let (mut shape, connections) = Shape::loft(&profiles, &sections, None, &rails,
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
        let source = input.sections.iter().find_map(|s| match &s.profile {
            ProfileRef::Face(f) => scene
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
