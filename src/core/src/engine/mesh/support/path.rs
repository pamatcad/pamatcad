//! Open supports share contact selection and base orientation, never slot fitting.
use super::*;

macro_rules! path_command {
    ($name:ident, $extension:ident, |$input:ident| $branches:expr, $side:expr) => {
        impl ModelingCommand for $name {
            const REUSE_PREVIEW: bool = true;
            fn scene_id(&self) -> Result<&str> {
                Ok(&self.body.scene_id)
            }
            fn operation(self) -> Operation {
                Operation::$name { inputs: self, guide: None }
            }
            fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
                let $input = &mut self;
                let branches: Option<(&mut Length, u32, BranchDirection)> = $branches;
                let side: Option<(&mut Length, bool)> = $side;
                let (pitch, count, parallel) = match branches {
                    None => (None, 1, false),
                    Some((pitch, count @ 2..=32, direction)) =>
                        (Some(pitch), count, direction == BranchDirection::Parallel),
                    _ => return Err(invalid("Use between 2 and 32 branches")),
                };
                let dims = Dimensions::resolve(scene, &mut $input.thickness, &mut $input.separation, pitch)?;
                let length = |field: &mut Length, default| field.get_or_insert(Formula::Number(default))
                    .resolve_in_scene(scene, scene.data.units.length);
                let extension = length(&mut $input.$extension, if side.is_some() { 10. } else { 3. })?;
                if !(0.0..=1e8).contains(&extension) {
                    return Err(invalid("Enter a nonnegative foot extension"));
                }
                let (end, flip) = if let Some((width, flip)) = side {
                    let width = length(width, 5.)?;
                    if !(dims.height..=1e8).contains(&width) || extension <= dims.reach + EPS {
                        return Err(invalid("End width must cover the sheet and base extension must exceed connection width"));
                    }
                    (width, flip)
                } else {
                    (0., false)
                };
                let (tab, spacing) = dims.tabs.unwrap_or_default();
                let settings = [dims.height, dims.reach, dims.thin.unwrap_or(dims.height),
                    tab, spacing, extension, end, f64::from(flip), dims.pitch.unwrap_or_default(),
                    f64::from(count), f64::from(parallel)];
                let (pieces, guide) = build(scene, &self.body, &self.points, &self.surfaces, self.base_plane.as_ref(), settings)?;
                output(Operation::$name { inputs: self, guide: Some(guide) }, pieces, None)
            }
        }
    };
}

path_command!(MembraneBottom, bottom_extension, |input| None, None);
path_command!(
    BranchedBottom,
    bottom_extension,
    |input| Some((
        &mut input.branch_spacing,
        input.branch_count.unwrap_or(3),
        input.branch_direction.unwrap_or_default()
    )),
    None
);
path_command!(
    MembraneSide,
    base_extension,
    |input| None,
    Some((&mut input.end_width, input.flip.unwrap_or(false)))
);
path_command!(
    BranchedSide,
    base_extension,
    |input| Some((
        &mut input.branch_spacing,
        input.branch_count.unwrap_or(3),
        input.branch_direction.unwrap_or_default()
    )),
    Some((&mut input.end_width, input.flip.unwrap_or(false)))
);

fn build(
    scene: &Scene,
    body: &BodyRef,
    points: &[[f64; 3]],
    surfaces: &SupportSurfaces,
    base: Option<&SupportCutoffPlane>,
    settings: [f64; 11],
) -> Result<(Vec<Shape>, Vec<ConstructionGuide>)> {
    if body.scene_id != scene.data.id
        || points.len() < 2
        || points.iter().flatten().any(|v| !v.is_finite())
        || points.windows(2).any(|p| {
            let v = sub(p[0], p[1]);
            dot(v, v) < EPS * EPS
        })
    {
        return Err(invalid("Pick at least two distinct points on one body"));
    }
    let mut frame = match base {
        Some(reference) => support_plane(scene, reference)?,
        None => plane([0.; 3], [0., 0., 1.], None)?,
    };
    let height = |p| dot(sub(p, frame.origin), frame.normal);
    let above = points.iter().any(|&p| height(p) > EPS);
    let below = points.iter().any(|&p| height(p) < -EPS);
    if !above && !below {
        return Err(invalid("At least one contact must extend away from the base plane"));
    }
    if !above {
        frame = plane(frame.origin, frame.normal.map(|x| -x), Some(frame.u))?;
    }
    match surfaces {
        SupportSurfaces::Faces { faces } if !faces.is_empty() => {
            let solid = scene
                .bodies
                .get(&body.id)
                .ok_or_else(|| invalid("Select a solid"))?;
            let mut slots = Vec::new();
            for face in faces {
                let (owner, slot) = scene.resolve_face(face)?;
                if owner.reference.id != body.id {
                    return Err(invalid("Select contacts on the sampled body"));
                }
                slots.push(slot);
            }
            Shape::path_support(Some(&solid.shape), &slots, &[], frame, points, settings)
        }
        SupportSurfaces::Triangles { triangles } if !triangles.is_empty() => {
            let meshes = scene.mesh_bodies();
            let mesh = meshes
                .get(&body.id)
                .ok_or_else(|| invalid("Select a mesh"))?;
            let geometry = mesh.geometry();
            if triangles.iter().any(|&i| i >= geometry.triangles.len()) {
                return Err(invalid("Repaint the changed mesh"));
            }
            let world: Vec<_> = geometry
                .triangles
                .iter()
                .map(|tri| tri.map(|i| vector(mesh.matrix, geometry.points[i as usize], true)))
                .collect();
            Shape::path_support(None, triangles, &world, frame, points, settings)
        }
        _ => Err(invalid("Select contact faces or paint triangles")),
    }
}
