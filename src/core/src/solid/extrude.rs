use super::{targets, apply_boolean};
use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, PrismOptions, Shape},
    model::Scene,
    protocol::*,
    sketch::{Boundary, Frame, Sketch},
};

impl ModelingCommand for Extrude {
    fn scene_id(&self) -> Result<&str> {
        match &self.profile {
            Profiles::Face(face) => Some(face.scene_id()),
            Profiles::Faces(faces) => faces.first().map(FaceRef::scene_id),
            regions => regions.regions().first().map(|r| r.scene_id.as_str()),
        }
        .ok_or_else(|| {
            CoreError::new(
                ErrorCode::InvalidParameter,
                "Select at least one extrusion profile",
            )
        })
    }

    fn operation(self) -> Operation {
        Operation::Extrude { inputs: ExtrudeInputs {profile: self.profile, targets: self.targets}, parameters: self.parameters, resolved_mode: None }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self = scene.bind_faces(self)?;
        let mode = self.parameters.mode.unwrap_or(ExtrudeMode::NewBody);
        if mode == ExtrudeMode::NewBody && self.targets.is_some() {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "New-body extrusion does not accept targets",
            ));
        }
        let needs_bounds = matches!(self.parameters.extent1, Some(ExtrudeExtent::ThroughAll))
            || matches!(self.parameters.extent2, Some(ExtrudeExtent::ThroughAll));
        let bodies = if mode != ExtrudeMode::NewBody || needs_bounds {
            targets(scene, self.targets.as_deref())?
        } else {
            Vec::new()
        };
        let resolve = |frame| self.parameters.resolve(scene, frame, &bodies);
        let mut shapes = match &self.profile {
            Profiles::Face(face) => extrude_faces(scene, std::slice::from_ref(face), resolve)?,
            Profiles::Faces(faces) => extrude_faces(scene, faces, resolve)?,
            regions => extrude_regions(scene, regions.regions(), resolve)?,
        };
        let target_shapes: Vec<_> = bodies.iter().map(|body| &body.shape).collect();
        let mut partition = if mode != ExtrudeMode::NewBody && !bodies.is_empty() {
            Some(CellPartition::new(&target_shapes, &shapes, mode)?)
        } else {
            None
        };
        let resolved_mode = if mode == ExtrudeMode::Auto {
            partition.as_ref().map_or(ExtrudeMode::NewBody, |p| p.mode)
        } else {
            mode
        };
        let mut changes = ProposedChanges {
            created: vec![],
            updated: vec![],
            removed: vec![],
            operation: Operation::Extrude {
                inputs: ExtrudeInputs {
                    profile: self.profile,
                    targets: self.targets,
                },
                parameters: self.parameters,
                resolved_mode: (mode == ExtrudeMode::Auto).then_some(resolved_mode),
            },
        };
        let Operation::Extrude { inputs, .. } = &changes.operation else { unreachable!() };
        if resolved_mode == ExtrudeMode::NewBody {
            drop(partition);
            for (index, shape) in shapes.iter_mut().enumerate() {
                shape.record_profile(index);
            }
            changes.created = shapes;
        } else {
            let source_faces = match &inputs.profile {
                Profiles::Face(face) => std::slice::from_ref(face),
                Profiles::Faces(faces) => faces.as_slice(),
                _ => &[],
            };
            let sources = source_faces
                .iter()
                .map(|f| {
                    let (body, _) = scene.resolve_face(f)?;
                    Ok(bodies
                        .iter()
                        .position(|target| target.reference == body.reference))
                })
                .collect::<Result<Vec<_>>>()?;
            let partition = partition.as_mut().ok_or_else(|| {
                CoreError::new(
                    ErrorCode::InvalidParameter,
                    "The operation needs a target body",
                )
            })?;
            apply_boolean(&bodies, &shapes, &sources, partition, &mut changes)?;
        }
        Ok(changes)
    }
}


fn extrude_faces<'a>(
    scene: &Scene,
    faces: &[FaceRef],
    resolve: impl FnOnce(Frame) -> Result<PrismOptions<'a>>,
) -> Result<Vec<Shape>> {
    let first = faces.first().ok_or_else(|| {
        CoreError::new(
            ErrorCode::InvalidParameter,
            "Select at least one extrusion face",
        )
    })?;
    let (first_body, first_slot) = scene.resolve_face(first)?;
    let plane = first_body.shape.face_frame(first_slot)?;
    let options = resolve(plane)?;
    let mut selected = std::collections::BTreeSet::new();
    let mut shapes = Vec::with_capacity(faces.len());
    for face in faces {
        let (body, slot) = scene.resolve_face(face)?;
        let frame = body.shape.face_frame(slot)?;
        if !selected.insert((&body.reference.id, slot)) || !plane.coplanar_with(frame) {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Select distinct coplanar faces",
            ));
        }
        shapes.push(body.shape.extrude_face(slot, &options)?);
    }
    Ok(shapes)
}

fn extrude_regions<'a>(
    scene: &Scene,
    regions: &[RegionRef],
    resolve: impl FnOnce(Frame) -> Result<PrismOptions<'a>>,
) -> Result<Vec<Shape>> {
    let first = regions
        .first()
        .ok_or_else(|| CoreError::new(ErrorCode::InvalidParameter, "Select at least one region"))?;
    let sketch = scene.sketches.get(&first.sketch_id).ok_or_else(|| {
        CoreError::new(ErrorCode::NotFound, "Sketch does not exist in this scene")
    })?;
    let options = resolve(sketch.frame)?;
    let mut selected = std::collections::BTreeSet::new();
    regions
        .iter()
        .map(|region| {
            if region.scene_id != scene.data.id
                || region.sketch_id != sketch.data.id
                || !selected.insert(&region.id)
            {
                return Err(CoreError::new(
                    ErrorCode::InvalidParameter,
                    "Select distinct regions from one sketch",
                ));
            }
            evaluate_profile(sketch, region, &options)
        })
        .collect()
}

fn evaluate_profile(sketch: &Sketch, profile: &RegionRef, options: &PrismOptions) -> Result<Shape> {
    match sketch.profile(profile)? {
        Boundary::Profile(profile) => profile.shape.extrude_face(0, options),
    }
}
