use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::{BTreeMap, BTreeSet};

impl ModelingCommand for OffsetFace {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        self.faces.first().map(FaceRef::scene_id).ok_or_else(||
            CoreError::new(ErrorCode::InvalidParameter, "Select at least one face to offset"))
    }

    fn operation(self) -> Operation { Operation::OffsetFace { inputs: Box::new(self) } }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = scene.bind_faces(self)?;
        input.scene_id()?;
        let distance = input.distance.resolve_in_scene(scene, scene.data.units.length)?;
        if !distance.is_finite() || distance.abs() <= 1e-7 {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "Offset distance must exceed modeling tolerance in magnitude"));
        }
        let mut groups = BTreeMap::<String, BTreeSet<usize>>::new();
        let mut faces = Vec::new();
        for face in input.faces {
            let (body, slot) = scene.resolve_face(&face)?;
            if groups.entry(body.reference.id.clone()).or_default().insert(slot) { faces.push(face); }
        }
        input.faces = faces;
        let mut updated = Vec::new();
        for (id, slots) in groups {
            let body = &scene.bodies[&id];
            if !body.shape.is_solid() { return Err(CoreError::new(ErrorCode::InvalidParameter, "Select a solid body")); }
            let mut shape = body.shape.offset_face(&slots.into_iter().collect::<Vec<_>>(), distance)?;
            for slot in 0..body.shape.slot_count() {
                shape.inherited_faces.push(((id.clone(), slot), shape.face_ids(Some(slot..slot+1))?));
            }
            updated.push(BodyUpdate { body: Body {
                reference: body.reference.clone(), created_at: body.created_at, revision: 0, shape,
            }, material_changed: true });
        }
        Ok(ProposedChanges { intersection: None, operation: input.operation(), updated, created: vec![], removed: vec![], pattern_tools: vec![] })
    }
}
