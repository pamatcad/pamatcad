use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::{BTreeMap, BTreeSet};

fn invalid(message: &str) -> CoreError { CoreError::new(ErrorCode::InvalidParameter, message) }

impl ModelingCommand for Fillet {
    fn scene_id(&self) -> Result<&str> {
        self.edges.first().map(|e| e.edge.scene_id.as_str()).ok_or_else(|| invalid("Select at least one edge to fillet"))
    }
    fn operation(self) -> Operation {
        Operation::Fillet { inputs: FilletInputs { edges: self.edges }, parameters: self.parameters }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self = scene.bind_faces(self)?;
        let radius = self.parameters.radius.resolve_in_scene(scene, scene.data.units.length)?;
        if !radius.is_finite() || radius <= 0. { return Err(invalid("Fillet radius must be positive")); }
        if self.edges.is_empty() { return Err(invalid("Select at least one edge to fillet")); }
        let mut groups = BTreeMap::<String, BTreeSet<usize>>::new();
        for selected in &mut self.edges {
            if selected.edge.scene_id != scene.data.id { return Err(invalid("Fillet edges must belong to one scene")); }
            let mut body = scene.bodies.get(&selected.edge.body_id);
            let mut slots = vec![];
            for face in &selected.faces {
                let (owner, slot) = scene.resolve_face(face)?;
                if !slots.is_empty() && body.map(|b| &b.reference) != Some(&owner.reference) {
                    return Err(invalid("Fillet edge supports no longer belong to one body"));
                }
                body = Some(owner); slots.push(slot);
            }
            let body = body.ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Fillet body is missing"))?;
            if slots.is_empty() && selected.edge.revision != body.revision.to_string() {
                return Err(invalid("Fillet edge revision has changed; select the edge again"));
            }
            let (id, supports) = body.shape.fillet_edge(selected.edge.edge_id, &slots)?;
            selected.faces = supports.into_iter().map(|slot| scene.named_face(&body.reference.id, slot)).collect::<Result<_>>()?;
            selected.edge.body_id = body.reference.id.clone();
            selected.edge.edge_id = id;
            selected.edge.revision = body.revision.to_string();
            groups.entry(body.reference.id.clone()).or_default().insert(id);
        }
        let mut seen = BTreeSet::new();
        self.edges.retain(|e| seen.insert((e.edge.body_id.clone(), e.edge.edge_id)));
        let mut updated = vec![];
        for (id, edges) in groups {
            let body = &scene.bodies[&id];
            let keys = body.shape.face_ids(None)?.into_iter().map(|slot| {
                let FaceRef::Named { face_key, .. } = scene.named_face(&id, slot)? else { unreachable!() };
                Ok((slot, face_key))
            }).collect::<Result<BTreeMap<_, _>>>()?;
            let mut shape = body.shape.fillet(&edges.into_iter().collect::<Vec<_>>(), radius, &keys)?;
            for slot in 0..body.shape.slot_count() {
                shape.inherited_faces.push(((id.clone(), slot), shape.face_ids(Some(slot..slot + 1))?));
            }
            updated.push(BodyUpdate { body: Body { reference: body.reference.clone(), created_at: body.created_at, revision: 0, shape }, material_changed: true });
        }
        Ok(ProposedChanges { operation: self.operation(), created: vec![], updated, removed: vec![] })
    }
}
