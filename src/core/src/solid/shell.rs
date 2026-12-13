use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::BTreeSet;

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

impl ModelingCommand for Shell {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::Shell {
            inputs: Box::new(self),
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = self.bind_references(scene)?;
        let body = super::targets(scene, Some(std::slice::from_ref(&input.body)))?[0];
        if input.hollow && !input.faces.is_empty() {
            return Err(invalid("Hollow without openings cannot remove faces"));
        }
        if !input.hollow && input.faces.is_empty() {
            return Err(invalid(
                "Select faces to remove or enable Hollow without openings",
            ));
        }
        let mut seen = BTreeSet::new();
        let mut select = |face: &FaceRef| -> Result<usize> {
            let (owner, slot) = scene.resolve_face(face)?;
            if owner.reference != body.reference {
                return Err(invalid("Select faces on the Shell body"));
            }
            if !seen.insert(slot) {
                return Err(invalid(
                    "A face can only be removed or assigned a wall thickness once",
                ));
            }
            Ok(slot)
        };
        let openings = input
            .faces
            .iter()
            .map(&mut select)
            .collect::<Result<Vec<_>>>()?;
        let length = |formula: &mut Formula<LengthUnit>| -> Result<f64> {
            let value = formula.resolve_in_scene(scene, scene.data.units.length)?;
            if !value.is_finite() || value <= 1e-7 {
                return Err(invalid(
                    "Shell thickness must be positive and exceed modeling tolerance",
                ));
            }
            Ok(value)
        };
        let distances = |first: &mut Formula<LengthUnit>,
                         second: &mut Option<Formula<LengthUnit>>| {
            let value = length(first)?;
            match (input.direction, second) {
                (ShellDirection::Inside, None) => Ok([value, 0.]),
                (ShellDirection::Outside, None) => Ok([0., value]),
                (ShellDirection::Both, Some(outside)) => Ok([value, length(outside)?]),
                (ShellDirection::Both, None) => Err(invalid(
                    "Both sides requires an outside thickness for every wall",
                )),
                _ => Err(invalid(
                    "Outside thickness is only available with Both sides",
                )),
            }
        };
        let defaults = distances(&mut input.thickness, &mut input.outside_thickness)?;
        let mut walls = Vec::new();
        for wall in &mut input.walls {
            walls.push((
                select(&wall.face)?,
                distances(&mut wall.thickness, &mut wall.outside_thickness)?,
            ));
        }
        let mut radii = [0.; 2];
        for (index, formula) in [&mut input.internal_fillet, &mut input.external_fillet]
            .into_iter()
            .enumerate()
        {
            if let Some(formula) = formula {
                let radius = formula.resolve_in_scene(scene, scene.data.units.length)?;
                if !radius.is_finite() || radius <= 1e-7 {
                    return Err(invalid(
                        "Shell fillet radius must be positive and exceed modeling tolerance",
                    ));
                }
                radii[index] = radius;
            }
        }
        let mut shape = body.shape.shell(
            &openings,
            defaults,
            &walls,
            matches!(input.corners, ShellCorners::Rounded),
            radii,
        )?;
        let count = body.shape.slot_count();
        for slot in 0..count {
            let descendants = shape.face_ids(Some(slot..slot + 1))?;
            shape
                .inherited_faces
                .push(((body.reference.id.clone(), slot), descendants));
        }
        // The native builder appends generated walls in input face order.
        for (index, source) in body.shape.face_ids(None)?.into_iter().enumerate() {
            let slot = count + index;
            shape.profile_slots.push((source, slot..slot + 1));
        }
        Ok(ProposedChanges {
            intersection: None,
            operation: input.operation(),
            updated: vec![BodyUpdate {
                body: Body {
                    reference: body.reference.clone(),
                    created_at: body.created_at,
                    revision: 0,
                    shape,
                },
                material_changed: true,
            }],
            created: vec![],
            removed: vec![],
            pattern_tools: vec![],
        })
    }
}
