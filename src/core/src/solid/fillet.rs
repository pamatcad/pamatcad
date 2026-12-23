use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    model::{Body, Scene},
    protocol::*,
};
use std::collections::{BTreeMap, BTreeSet};

fn invalid(message: &str) -> CoreError { CoreError::new(ErrorCode::InvalidParameter, message) }

impl FilletEdge {
    pub(crate) fn bind(&mut self, scene: &Scene) -> Result<()> {
        bind_sharp_edge(&mut self.edge, &mut self.faces, scene, "Fillet")
    }
}

pub(super) fn bind_sharp_edge(edge: &mut EdgeRef, faces: &mut Vec<FaceRef>, scene: &Scene, operation: &str) -> Result<()> {
    if edge.scene_id != scene.data.id { return Err(invalid(&format!("{operation} edges must belong to one scene"))); }
    let mut body = scene.bodies.get(&edge.body_id);
    let mut slots = vec![];
    let current_pick = body.is_some_and(|body| edge.revision == body.revision.to_string());
    // Two faces can share multiple sharp edges. A current pick already identifies one.
    if !current_pick {
        for face in faces.iter() {
            let (owner, slot) = scene.resolve_face(face)?;
            if !slots.is_empty() && body.map(|b| &b.reference) != Some(&owner.reference) {
                return Err(invalid(&format!("{operation} edge supports no longer belong to one body")));
            }
            body = Some(owner);
            slots.push(slot);
        }
    }
    let body = body.filter(|b| b.shape.is_solid()).ok_or_else(|| CoreError::new(ErrorCode::NotFound, format!("{operation} body is missing")))?;
    if slots.is_empty() && !current_pick {
        return Err(invalid(&format!("{operation} edge revision has changed; select the edge again")));
    }
    let (id, supports) = body.shape.fillet_edge(edge.edge_id, &slots)?;
    *faces = supports.into_iter().map(|slot| scene.named_face(&body.reference.id, slot)).collect::<Result<_>>()?;
    edge.body_id = body.reference.id.clone();
    edge.edge_id = id;
    edge.revision = body.revision.to_string();

    Ok(())
}

impl ModelingCommand for Fillet {
    const REUSE_PREVIEW: bool = true;

    fn bind_references(mut self, scene: &Scene) -> Result<Self> {
        for edge in &mut self.edges { edge.bind(scene)?; }
        Ok(self)
    }
    fn scene_id(&self) -> Result<&str> {
        self.edges.first().map(|e| e.edge.scene_id.as_str()).ok_or_else(|| invalid("Select at least one edge to fillet"))
    }
    fn operation(self) -> Operation {
        Operation::Fillet { inputs: FilletInputs { edges: self.edges, chains: vec![] }, parameters: self.parameters }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self = self.bind_references(scene)?;
        if self.edges.is_empty() { return Err(invalid("Select at least one edge to fillet")); }
        let p = &mut self.parameters;
        let resolve = |formula: &mut Formula<LengthUnit>| -> Result<f64> {
            let value = formula.resolve_in_scene(scene, scene.data.units.length)?;
            if !value.is_finite() || value <= 0. { return Err(invalid("Fillet radii and transition sizes must be positive")); }
            Ok(value)
        };
        let mut points = vec![];
        let radii = match p.radius_type {
            FilletRadiusType::Constant => vec![resolve(&mut p.radius)?; self.edges.len()],
            FilletRadiusType::PerEdge => {
                if p.edge_radii.len() != self.edges.len() { return Err(invalid("Enter one radius for each selected edge")); }
                p.edge_radii.iter_mut().map(&resolve).collect::<Result<Vec<_>>>()?
            },
            FilletRadiusType::StartEnd => {
                let first = resolve(&mut p.radius)?;
                let last = resolve(p.end_radius.as_mut().ok_or_else(|| invalid("Enter the end radius"))?)?;
                points = vec![0., first, 1., last];
                vec![first; self.edges.len()]
            },
            FilletRadiusType::Variable => {
                if !p.smoothing.is_finite() || !(0. ..=1.).contains(&p.smoothing) { return Err(invalid("Smoothing must be between 0 and 1")); }
                if p.control_points.len() < 2 || p.control_points.first().unwrap().position != 0. || p.control_points.last().unwrap().position != 1. {
                    return Err(invalid("Variable radius needs endpoints at 0% and 100%"));
                }
                let mut previous = -1.;
                for point in &mut p.control_points {
                    if !point.position.is_finite() || !(0. ..=1.).contains(&point.position) || point.position <= previous {
                        return Err(invalid("Control-point positions must increase strictly from 0% to 100%"));
                    }
                    points.extend([point.position, resolve(&mut point.radius)?]); previous = point.position;
                }
                vec![points[1]; self.edges.len()]
            },
        };
        let transition = match (&p.radius_type, &mut p.connection) {
            (FilletRadiusType::PerEdge, FilletConnection::Smooth { transition_size }) => resolve(transition_size)?,
            _ => 0.,
        };
        let mut groups = BTreeMap::<String, BTreeMap<usize, f64>>::new();
        for (index, selected) in self.edges.iter_mut().enumerate() {
            if let Some(previous) = groups.entry(selected.edge.body_id.clone()).or_default().insert(selected.edge.edge_id, radii[index]) {
                if previous != radii[index] { return Err(invalid("The same edge has conflicting radii")); }
            }
        }
        let mut seen = BTreeSet::new();
        let mut retained_radii = vec![];
        let mut index = 0;
        self.edges.retain(|e| {
            let keep = seen.insert((e.edge.body_id.clone(), e.edge.edge_id));
            if keep && self.parameters.radius_type == FilletRadiusType::PerEdge { retained_radii.push(self.parameters.edge_radii[index].clone()); }
            index += 1; keep
        });
        if self.parameters.radius_type == FilletRadiusType::PerEdge { self.parameters.edge_radii = retained_radii; }
        let mut updated = vec![];
        let mut chains = vec![];
        for (id, edges) in groups {
            let body = &scene.bodies[&id];
            let keys = body.shape.face_ids(None)?.into_iter().map(|slot| {
                let FaceRef::Named { face_key, .. } = scene.named_face(&id, slot)? else { unreachable!() };
                Ok((slot, face_key))
            }).collect::<Result<BTreeMap<_, _>>>()?;
            let (ids, radii): (Vec<_>, Vec<_>) = edges.into_iter().unzip();
            let (mut shape, body_chains) = body.shape.fillet(&ids, &radii, &points, transition, &self.parameters, &keys)?;
            for mut chain in body_chains {
                for edge in &mut chain.edges {
                    edge.edge = self.edges.iter().position(|e| e.edge.body_id == id && e.edge.edge_id == edge.edge)
                        .ok_or_else(|| invalid("Fillet chain lost its selected edge"))?;
                }
                chains.push(chain);
            }
            for slot in 0..body.shape.slot_count() {
                shape.inherited_faces.push(((id.clone(), slot), shape.face_ids(Some(slot..slot + 1))?));
            }
            updated.push(BodyUpdate { body: Body { reference: body.reference.clone(), created_at: body.created_at, revision: 0, shape }, material_changed: true });
        }
        Ok(ProposedChanges {
            intersection: None,
            pattern_tools: vec![], operation: Operation::Fillet { inputs: FilletInputs { edges: self.edges, chains }, parameters: self.parameters }, created: vec![], updated, removed: vec![] })
    }
}
