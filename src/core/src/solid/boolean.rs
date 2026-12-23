use super::*;
use crate::engine::modeling::ModelingCommand;
use std::collections::BTreeSet;

impl ModelingCommand for SolidBoolean {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.main.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::Boolean {
            inputs: Box::new(self),
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let invalid = |message: &str| CoreError::new(ErrorCode::InvalidParameter, message);
        if self.tools.is_empty() {
            return Err(invalid("Select at least one tool body"));
        }
        let mut seen = BTreeSet::new();
        let mut solid = |reference: &BodyRef| {
            if reference.scene_id != scene.data.id || !seen.insert(reference.id.clone()) {
                return Err(invalid(
                    "Choose distinct solid bodies from the same document",
                ));
            }
            scene.bodies.get(&reference.id).filter(|b| b.shape.is_solid()).ok_or_else(|| {
                CoreError::new(
                    ErrorCode::NotFound,
                    "Boolean requires existing solid bodies",
                )
            })
        };
        let main = solid(&self.main)?;
        let tools = self
            .tools
            .iter()
            .map(|r| Ok(solid(r)?.shape.clone()))
            .collect::<Result<Vec<_>>>()?;
        let mode = match self.mode {
            BooleanMode::Join => ExtrudeMode::Join,
            BooleanMode::Cut => ExtrudeMode::Cut,
            BooleanMode::Intersect => ExtrudeMode::Intersect,
        };
        let mut partition = CellPartition::new(&[&main.shape], &tools, mode)?;
        if partition.group_count == 0 {
            return Err(invalid("The tools do not overlap the main body"));
        }
        if partition.group_count != 1 || partition.members(0).0.is_empty() {
            return Err(invalid("Every joined tool must connect to the main body"));
        }
        let removed = if self.keep_tools {
            vec![]
        } else {
            partition
                .members(0)
                .1
                .iter()
                .map(|&i| self.tools[i].clone())
                .collect()
        };
        let mut changes = ProposedChanges {
            intersection: None,
            operation: self.operation(),
            created: vec![],
            updated: vec![],
            removed: vec![],
            pattern_tools: vec![],
        };
        apply_boolean(&[main], &tools, &[], &mut partition, &mut changes)?;
        if changes.updated.is_empty() {
            return Err(invalid("Cut would remove the entire main body"));
        }
        // Only consumed tools transfer their existing face references to the result.
        for shape in changes
            .created
            .iter_mut()
            .chain(changes.updated.iter_mut().map(|u| &mut u.body.shape))
        {
            for ((_, slots), tool) in shape.profile_slots.iter().zip(&removed) {
                for (source, slot) in slots.clone().enumerate() {
                    let faces = shape.face_ids(Some(slot..slot + 1))?;
                    shape
                        .inherited_faces
                        .push(((tool.id.clone(), source), faces));
                }
            }
        }
        changes.removed = removed;
        Ok(changes)
    }
}
