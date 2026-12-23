use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::BTreeMap;

fn invalid(message: &str) -> CoreError { CoreError::new(ErrorCode::InvalidParameter, message) }

impl ModelingCommand for Chamfer {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        self.edges.first().map(|selected| selected.edge.scene_id.as_str())
            .ok_or_else(|| invalid("Select at least one edge to chamfer"))
    }

    fn bind_references(mut self, scene: &Scene) -> Result<Self> {
        self.scene_id()?;
        let asymmetric = matches!(*self.parameters, ChamferParameters::TwoDistances { .. }
            | ChamferParameters::DistanceAngle { .. } | ChamferParameters::ThroatWithPenetration { .. });
        for selected in &mut self.edges {
            super::fillet::bind_sharp_edge(&mut selected.edge, &mut selected.faces, scene, "Chamfer")?;
            if !asymmetric {
                selected.reference_face = None;
                continue;
            }
            let Some(reference) = selected.reference_face.as_ref() else {
                selected.reference_face = selected.faces.iter().filter_map(|face| match face {
                    FaceRef::Named { face_key, .. } => Some((face_key, face)),
                    _ => None,
                }).min_by(|(left, _), (right, _)| left.cmp(right)).map(|(_, face)| face.clone());
                if selected.reference_face.is_none() {
                    return Err(invalid("Chamfer edge has no named adjacent face"));
                }
                continue;
            };
            let (body, slot) = scene.resolve_face(reference)?;
            let side = scene.named_face(&body.reference.id, slot)?;
            if body.reference.id != selected.edge.body_id || !selected.faces.contains(&side) {
                return Err(invalid("Chamfer reference face must be adjacent to the selected edge"));
            }
            selected.reference_face = Some(side);
        }
        Ok(self)
    }

    fn operation(self) -> Operation {
        Operation::Chamfer { inputs: ChamferInputs { edges: self.edges, edge_scope: self.edge_scope }, parameters: self.parameters }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self = self.bind_references(scene)?;
        let length = |formula: &mut Formula<LengthUnit>| -> Result<f64> {
            let value = formula.resolve_in_scene(scene, scene.data.units.length)?;
            if !value.is_finite() || value <= 0. { return Err(invalid("Chamfer dimensions must be positive")); }
            Ok(value)
        };
        let (mode, first, second) = match self.parameters.as_mut() {
            ChamferParameters::EqualDistance { distance } => (0, length(distance)?, 0.),
            ChamferParameters::TwoDistances { distance1, distance2 } => (1, length(distance1)?, length(distance2)?),
            ChamferParameters::DistanceAngle { distance, angle } => {
                let degrees = angle.resolve_in_scene(scene, scene.data.units.angle)?;
                if !(degrees > 0. && degrees < 180.) { return Err(invalid("Chamfer angle must be between 0 and 180 degrees")); }
                (2, length(distance)?, degrees.to_radians())
            }
            ChamferParameters::ConstantThroat { throat } => (3, length(throat)?, 0.),
            ChamferParameters::ThroatWithPenetration { offset, throat } => {
                let (offset, throat) = (length(offset)?, length(throat)?);
                if throat <= offset { return Err(invalid("Chamfer throat must exceed the penetration offset")); }
                (4, offset, throat)
            }
        };
        let mut groups = BTreeMap::<String, BTreeMap<usize, usize>>::new();
        let mut unique = vec![];
        for selected in self.edges {
            let side = selected.reference_face.as_ref().map(|face| scene.resolve_face(face).map(|(_, slot)| slot))
                .transpose()?.unwrap_or(usize::MAX);
            let edges = groups.entry(selected.edge.body_id.clone()).or_default();
            if let Some(previous) = edges.insert(selected.edge.edge_id, side) {
                if previous != side { return Err(invalid("The same edge has conflicting chamfer reference faces")); }
            } else {
                unique.push(selected);
            }
        }
        self.edges = unique;
        let mut updated = vec![];
        for (id, edges) in groups {
            let body = &scene.bodies[&id];
            if !body.shape.is_solid() { return Err(CoreError::new(ErrorCode::InvalidParameter, "Select a solid body")); }
            let keys = body.shape.face_ids(None)?.into_iter().map(|slot| {
                let FaceRef::Named { face_key, .. } = scene.named_face(&id, slot)? else { unreachable!() };
                Ok((slot, face_key))
            }).collect::<Result<BTreeMap<_, _>>>()?;
            let (ids, sides): (Vec<_>, Vec<_>) = edges.into_iter().unzip();
            let selected_only = matches!(self.edge_scope, Some(ChamferEdgeScope::SelectedEdges));
            let mut shape = body.shape.chamfer(&ids, &sides, mode, first, second, selected_only, &keys)?;
            for slot in 0..body.shape.slot_count() {
                shape.inherited_faces.push(((id.clone(), slot), shape.face_ids(Some(slot..slot + 1))?));
            }
            updated.push(BodyUpdate { body: Body {
                reference: body.reference.clone(), created_at: body.created_at, revision: 0, shape,
            }, material_changed: true });
        }
        Ok(ProposedChanges { intersection: None, operation: self.operation(), created: vec![], updated, removed: vec![], pattern_tools: vec![] })
    }
}
