use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::SplitTool,
    model::{Body, Scene},
    protocol::{Operation, SplitBody, SplitBodyTool},
};
use std::collections::BTreeSet;

impl ModelingCommand for SplitBody {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.target.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::SplitBody { inputs: Box::new(self) }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        if self.tools.is_empty() {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "Select at least one cutting tool"));
        }
        let input = self.bind_references(scene)?;
        let target = scene.bodies.get(&input.target.id).filter(|b| b.shape.is_solid()).ok_or_else(||
            CoreError::new(ErrorCode::NotFound, "Split target does not exist"))?;
        let mut planes = BTreeSet::new();
        let mut faces = BTreeSet::new();
        let mut tools = Vec::with_capacity(input.tools.len());
        for selected in &input.tools {
            let (tool, distinct) = match selected {
                SplitBodyTool::Plane { plane } =>
                    (SplitTool::Plane(scene.plane(plane)?.frame), planes.insert(&plane.id)),
                SplitBodyTool::Face { face } => {
                    let (owner, slot) = scene.resolve_face(face)?;
                    (SplitTool::Face(&owner.shape, slot), faces.insert((&owner.reference.id, slot)))
                }
            };
            if !distinct {
                return Err(CoreError::new(ErrorCode::InvalidParameter, "Select distinct cutting tools"));
            }
            tools.push(tool);
        }

        let old_count = target.shape.slot_count();
        let mut pieces = target.shape.split_body(&tools)?;
        for shape in &mut pieces {
            for slot in 0..old_count {
                let descendants = shape.face_ids(Some(slot..slot + 1))?;
                shape.inherited_faces.push(((target.reference.id.clone(), slot), descendants));
            }
            for cutter in 0..tools.len() {
                let slot = old_count + cutter;
                let faces = shape.face_ids(Some(slot..slot + 1))?;
                if !faces.is_empty() { shape.profile_slots.push((cutter, slot..slot + 1)); }
            }
        }
        let mut pieces = pieces.into_iter();
        let survivor = pieces.next().ok_or_else(||
            CoreError::new(ErrorCode::KernelFailure, "Split Body returned no solid"))?;
        Ok(ProposedChanges {
            intersection: None,
            operation: input.operation(),
            created: pieces.collect(),
            updated: vec![BodyUpdate {
                body: Body {
                    reference: target.reference.clone(), created_at: target.created_at,
                    revision: 0, shape: survivor,
                },
                material_changed: true,
            }],
            removed: vec![],
            pattern_tools: vec![],
        })
    }
}
