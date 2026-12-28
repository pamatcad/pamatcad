use super::{
    modeling::{ModelingCommand, ProposedChanges},
    persistence::{hash, MAX_ARCHIVE},
    Engine,
};
use crate::{
    error::Result,
    model::{
        mesh::{regions::{fit_planes, sample_center, RegionSettings}, invalid, MeshAsset, PlacedMesh},
        output::tessellate_body,
        placement::{compose, vector, IDENTITY},
        Scene,
    },
    protocol::*,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

impl Engine {
    pub(super) fn import_mesh(
        &mut self,
        session: u64,
        mut request: ModelingRequest<MeshImport>,
    ) -> Result<FeatureResult> {
        let input = &mut request.command;
        self.scene(&input.scene_id)?;
        if input.filename.trim().is_empty() || input.filename.contains(['/', '\\', '\0']) {
            return Err(invalid("Choose a mesh file"));
        }
        if input.format == MeshFormat::ThreeMf && input.source_unit.is_some() {
            return Err(invalid("3MF uses its declared unit"));
        }
        if let Some(data) = input.base64.take() {
            if data.len() as u64 > MAX_ARCHIVE.div_ceil(3) * 4 {
                return Err(invalid("Mesh file too large"));
            }
            let bytes = STANDARD.decode(data).map_err(invalid)?;
            let mesh = Arc::new(MeshAsset::parse(&bytes, input.format, &input.filename)?);
            let canonical = mesh.encode();
            if canonical.len() as u64 > MAX_ARCHIVE {
                return Err(invalid("Expanded mesh too large"));
            }
            input.asset = Some(hash(&canonical));
            input.source = Some(mesh);
        } else {
            let key = input
                .asset
                .as_deref()
                .ok_or_else(|| invalid("Mesh import requires a file"))?;
            let cached = self
                .previews
                .get(&(session, input.scene_id.clone()))
                .and_then(|o| o.mesh_asset.as_ref())
                .filter(|(k, _)| k == key)
                .map(|p| p.1.clone());
            input.source = cached.or_else(|| {
                self.scenes[&input.scene_id]
                    .features
                    .values()
                    .find_map(|f| {
                        f.data
                            .operation
                            .mesh_asset()
                            .filter(|(k, _)| k == key)
                            .map(|p| p.1)
                    })
            });
            if input.source.is_none() {
                return Err(invalid(
                    "Embedded mesh is unavailable; choose the file again",
                ));
            }
        }
        self.execute_modeling(session, request)
    }
}
mod support;
mod cut_with_pins;

fn changes(operation: Operation) -> Result<ProposedChanges> {
    Ok(ProposedChanges {
        intersection: None,
        operation,
        created: vec![],
        updated: vec![],
        removed: vec![],
        pattern_tools: vec![],
    })
}
impl ModelingCommand for MeshImport {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn bind_references(self, _: &Scene) -> Result<Self> {
        Ok(self)
    }
    fn operation(self) -> Operation {
        Operation::MeshImport {
            inputs: self,
            resolved: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let asset = self
            .source
            .as_ref()
            .ok_or_else(|| invalid("Embedded mesh is missing or corrupt"))?;
        let scale = self
            .source_unit
            .map_or(1., |u| FormulaUnit::from(u).scale());
        let mut transform = SpatialTransform::Move {
            pivot: None,
            translation: self
                .translation
                .take()
                .unwrap_or_else(|| std::array::from_fn(|_| Formula::Number(0.))),
            rotation: self
                .rotation
                .take()
                .unwrap_or_else(|| std::array::from_fn(|_| Formula::Number(0.))),
        };
        let mut matrix = transform.resolve(scene)?;
        let SpatialTransform::Move {
            translation,
            rotation,
            ..
        } = transform
        else {
            unreachable!()
        };
        self.translation = Some(translation);
        self.rotation = Some(rotation);
        for row in &mut matrix {
            for v in &mut row[..3] {
                *v *= scale;
            }
        }
        if self.center {
            let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for p in asset.bodies.iter().flat_map(|b| &b.points) {
                let v = vector(matrix, *p, false);
                for i in 0..3 {
                    lo[i] = lo[i].min(v[i]);
                    hi[i] = hi[i].max(v[i]);
                }
            }
            for i in 0..3 {
                matrix[i][3] -= lo[i] * 0.5 + hi[i] * 0.5;
            }
        }
        changes(Operation::MeshImport {
            inputs: self,
            resolved: Some(matrix),
        })
    }
}
fn scale_about_center(
    mesh: &PlacedMesh,
    factors: [f64; 3],
    mesh_axes: bool,
) -> Result<(PlacementMatrix, MeshScaleGuide)> {
    use crate::model::construction::{dot, unit};
    if factors.iter().any(|k| !k.is_finite() || *k <= 0.) {
        return Err(invalid("Enter positive scale multipliers"));
    }

    // Only the rotation of the placed mesh defines its axes. Source units and
    // earlier proportional scales are already included in the world positions.
    let mut axes = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    if mesh_axes {
        for (i, axis) in axes.iter_mut().enumerate() {
            *axis = unit(std::array::from_fn(|j| mesh.matrix[j][i]))?;
        }
    }
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in &mesh.geometry().points {
        let p = vector(mesh.matrix, *point, true);
        for i in 0..3 {
            let at = dot(axes[i], p);
            low[i] = low[i].min(at);
            high[i] = high[i].max(at);
        }
    }
    let mid: [f64; 3] = std::array::from_fn(|i| (low[i] + high[i]) * 0.5);
    let half_size: [f64; 3] = std::array::from_fn(|i| (high[i] - low[i]) * 0.5);
    let center = std::array::from_fn(|i| (0..3).map(|j| mid[j] * axes[j][i]).sum::<f64>());

    // Rotate into the chosen frame, scale, then rotate back about the fixed center.
    let mut matrix = IDENTITY;
    for i in 0..3 {
        let extent: f64 = (0..3).map(|j| half_size[j] * factors[j] * axes[j][i].abs()).sum();
        if !(center[i].abs() + extent).is_finite() || center[i].abs() + extent > f32::MAX as f64 {
            return Err(invalid("The scaled mesh exceeds the coordinate range"));
        }
        if factors[0] == factors[1] && factors[0] == factors[2] {
            matrix[i][i] = factors[0];
            matrix[i][3] = center[i] * (1. - factors[0]);
        } else {
            for j in 0..3 {
                matrix[i][j] = (0..3).map(|k| axes[k][i] * factors[k] * axes[k][j]).sum();
            }
            matrix[i][3] = center[i] - (0..3).map(|j| matrix[i][j] * center[j]).sum::<f64>();
        }
    }
    Ok((matrix, MeshScaleGuide { center, axes, half_size }))
}

impl ModelingCommand for MeshOrient {
    fn scene_id(&self) -> Result<&str> { Ok(&self.body.scene_id) }

    fn operation(self) -> Operation {
        Operation::MeshOrient { inputs: self, resolved: None, planes: vec![] }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        use crate::model::{construction::{cross, dot, unit}, placement::placed_frame};
        if self.body.scene_id != scene.data.id || !scene.mesh_bodies().contains_key(&self.body.id) {
            return Err(invalid("Select one mesh body from this scene"));
        }
        let refs = [scene.plane(&self.xy)?, scene.plane(&self.xz)?, scene.plane(&self.yz)?];
        let [a, b, c] = refs.map(|p| p.frame.normal);
        if [dot(a,b), dot(b,c), dot(c,a)].iter().any(|d| d.abs() > 1e-8) {
            return Err(invalid("Select three mutually perpendicular planes"));
        }
        // Solve for the common point independently of normal signs and axis flips.
        let dual = [cross(b,c), cross(c,a), cross(a,b)];
        let determinant = dot(a, dual[0]);
        let offsets = refs.map(|p| dot(p.frame.normal, p.frame.origin));
        let pivot = std::array::from_fn(|i| {
            (0..3).map(|j| offsets[j] * dual[j][i]).sum::<f64>() / determinant
        });

        // Derive Y to ensure a proper rotation even for oppositely wound input planes.
        let x = if self.flip_x { c.map(|v| -v) } else { c };
        let z = if self.flip_z { a.map(|v| -v) } else { a };
        let y = unit(cross(z,x))?;
        let mut matrix = IDENTITY;
        for (i, axis) in [x, y, cross(x,y)].into_iter().enumerate() {
            matrix[i][..3].copy_from_slice(&axis);
            let destination = if self.move_to_origin { 0. } else { pivot[i] };
            matrix[i][3] = destination - dot(axis, pivot);
        }
        let mut planes = vec![];
        if self.copy_construction {
            for (i, plane) in refs.iter().enumerate() {
                planes.push(FittedPlane { contours: vec![],
                    key: i as u32 + 1,
                    frame: placed_frame(matrix, plane.frame),
                    display: plane.display,
                });
            }
        }
        changes(Operation::MeshOrient { inputs: self, resolved: Some(matrix), planes })
    }
}

impl ModelingCommand for MeshScale {
    fn scene_id(&self) -> Result<&str> { Ok(&self.body.scene_id) }

    fn operation(self) -> Operation {
        Operation::MeshScale { inputs: self, resolved: None, guide: None }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let factors = match &mut self.multiplier {
            MeshScaleMultiplier::Proportional(value) => {
                if self.coordinate_system.is_some() {
                    return Err(invalid("Choose a coordinate system only for independent scaling"));
                }
                [value.resolve_in_scene(scene, ScalarUnit::Scalar)?; 3]
            }
            MeshScaleMultiplier::Independent { x, y, z } => [
                x.resolve_in_scene(scene, ScalarUnit::Scalar)?,
                y.resolve_in_scene(scene, ScalarUnit::Scalar)?,
                z.resolve_in_scene(scene, ScalarUnit::Scalar)?,
            ],
        };
        let mesh = scene.mesh_bodies().remove(&self.body.id)
            .filter(|_| self.body.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select one mesh body from this scene"))?;
        let (matrix, guide) = scale_about_center(
            &mesh, factors, self.coordinate_system == Some(MeshScaleCoordinates::Mesh),
        )?;
        self.output = mesh.scaled_asset(matrix)?;
        changes(Operation::MeshScale { inputs: self, resolved: Some(matrix), guide: Some(guide) })
    }
}

impl ModelingCommand for MeshCalibrate {
    fn scene_id(&self) -> Result<&str> { Ok(&self.body.scene_id) }

    fn operation(self) -> Operation {
        Operation::MeshCalibrate { inputs: self, resolved: None }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        use crate::model::construction::{dot, sub};
        if self.distances.is_empty() {
            return Err(invalid("Pick at least one pair of mesh points"));
        }
        let mut mean = 0.;
        for (i, distance) in self.distances.iter_mut().enumerate() {
            let delta = sub(distance.end, distance.start);
            let original = dot(delta, delta).sqrt();
            if !original.is_finite() || original <= 1e-10 {
                return Err(invalid("Pick two distinct mesh points for each distance"));
            }
            let target = distance.length.resolve_in_scene(scene, scene.data.units.length)?;
            if !target.is_finite() || target <= 0. {
                return Err(invalid("Every reference length must be positive"));
            }
            mean += (target / original - mean) / (i + 1) as f64;
        }
        let mesh = scene.mesh_bodies().remove(&self.body.id)
            .filter(|_| self.body.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select one mesh body from this scene"))?;
        let (matrix, _) = scale_about_center(&mesh, [mean; 3], false)?;
        changes(Operation::MeshCalibrate { inputs: self, resolved: Some(matrix) })
    }
}

impl ModelingCommand for MeshMove {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::MeshMove {
            inputs: self,
            resolved: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let input = &mut self;
        let existing = scene.mesh_bodies();
        let mut seen = BTreeSet::new();
        if input.bodies.is_empty()
            || input.bodies.iter().any(|b| {
                b.scene_id != scene.data.id || !existing.contains_key(&b.id) || !seen.insert(&b.id)
            })
        {
            return Err(invalid("Select distinct mesh bodies from this scene"));
        }
        let mut pivot = input.pivot.clone();
        let mut origin = [0.; 3];
        if let Some(ConstructionPointInput::Vertex { vertex, .. }) = &pivot {
            if let Some(mesh) = existing.get(&vertex.body_id) {
                if vertex.scene_id != scene.data.id {
                    return Err(invalid("Mesh pivot belongs to another scene"));
                }
                let p = mesh
                    .geometry()
                    .points
                    .get(vertex.vertex_id)
                    .ok_or_else(|| invalid("Mesh pivot vertex no longer exists"))?;
                origin = vector(mesh.matrix, *p, true);
                pivot = None;
            }
        }
        let mut transform = SpatialTransform::Move {
            pivot,
            translation: input.translation.clone(),
            rotation: input.rotation.clone(),
        };
        let matrix = transform.resolve_with_origin(scene, origin)?;
        let SpatialTransform::Move {
            translation,
            rotation,
            ..
        } = transform
        else {
            unreachable!()
        };
        input.translation = translation;
        input.rotation = rotation;
        changes(Operation::MeshMove {
            inputs: self,
            resolved: Some(matrix),
        })
    }
}
impl MeshTessellate {
    pub(super) fn tessellate(&mut self, scene: &Scene) -> Result<Arc<MeshAsset>> {
        let mut seen = BTreeSet::new();
        if self.bodies.is_empty()
            || self.bodies.iter().any(|body| {
                body.scene_id != scene.data.id
                    || !scene.bodies.contains_key(&body.id)
                    || !seen.insert(&body.id)
            })
        {
            return Err(invalid("Select distinct solid bodies in the active scope"));
        }
        let quality = self.mesh.as_mut().map(|q| q.resolve(scene)).transpose()?;
        let bodies = self
            .bodies
            .iter()
            .enumerate()
            .map(|(index, body)| {
                tessellate_body(
                    &scene.bodies[&body.id].shape,
                    format!("Mesh {}", index + 1),
                    quality,
                    true,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Arc::new(MeshAsset { bodies }))
    }
}

impl ModelingCommand for MeshTessellate {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        self.bodies
            .first()
            .map(|b| b.scene_id.as_str())
            .ok_or_else(|| invalid("Select at least one solid body"))
    }

    fn operation(self) -> Operation {
        Operation::MeshTessellate { inputs: self }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        self.output = Some(self.tessellate(scene)?);
        let removed = if self.keep_original_body {
            vec![]
        } else {
            self.bodies.clone()
        };
        let mut result = changes(self.operation())?;
        result.removed = removed;
        Ok(result)
    }
}

// Each command owns its operation. Only fitting and checkpoint storage are shared.
macro_rules! region_commands {
    ($scene:ident; $($name:ident($input:ident) => ($action:expr, $settings:expr)),+ $(,)?) => {
        $(
            impl ModelingCommand for $name {
                const REUSE_PREVIEW: bool = true;

                fn scene_id(&self) -> Result<&str> {
                    Ok(&self.body.scene_id)
                }
                fn operation(self) -> Operation {
                    Operation::$name { inputs: self }
                }
                fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
                    self.resolve_regions(scene)?;
                    changes(self.operation())
                }
            }

            impl $name {
                fn resolve_regions(&mut self, $scene: &Scene) -> Result<()> {
                    let $input = self;
                    let action = $action;
                    let tolerance_mm = $input.tolerance_mm.as_mut()
                        .map(|f| f.resolve_in_scene($scene, $scene.data.units.length)).transpose()?;
                    let settings = RegionSettings { tolerance_mm, ..$settings };
                    let mesh = $scene.mesh_bodies().remove(&$input.body.id)
                        .filter(|_| $input.body.scene_id == $scene.data.id)
                        .ok_or_else(|| invalid("Select one mesh body from this scene"))?;
                    $input.output = Some(Arc::new(mesh.compute_regions(action, &settings, &mut $input.input_key)?));
                    Ok(())
                }
            }
        )+

        impl Operation {
            fn region_output(&self) -> Option<(&BodyRef, Option<&Arc<MeshRegionData>>)> {
                match self {
                    Self::MeshRemoveRegions { inputs } => Some((&inputs.body, None)),
                    $(Self::$name { inputs } => Some((&inputs.body, inputs.output.as_ref())),)+
                    _ => None,
                }
            }

            pub(super) fn restore_regions(&mut self, before: Option<&Scene>, id: &str) -> Result<()> {
                match self {
                    $(Self::$name { inputs } => {
                        let before = before.ok_or_else(|| invalid("Missing region input"))?;
                        match before.features.get(id).map(|feature| &feature.data.operation) {
                            Some(Self::$name { inputs: previous }) => inputs.output = previous.output.clone(),
                            _ => inputs.resolve_regions(before)?,
                        }
                    })+
                    _ => {}
                }
                Ok(())
            }
        }
    };
}

macro_rules! generation_settings {
    ($input:ident, $scene:ident) => {
        RegionSettings {
            method: $input.method,
            recognition: $input.recognition,
            detect_curved_surfaces: $input.detect_curved_surfaces,
            smoothness_angle_degrees: $input.smoothness_angle_degrees.as_mut()
                .map(|f| f.resolve_in_scene($scene, $scene.data.units.angle)).transpose()?,
            curvature_tolerance_percent: $input.curvature_tolerance_percent,
            merge_sensitivity: $input.merge_sensitivity,
            min_triangles: $input.min_triangles,
            angle_degrees: $input.angle_degrees.as_mut()
                .map(|f| f.resolve_in_scene($scene, $scene.data.units.angle)).transpose()?,
            ..Default::default()
        }
    };
}

region_commands! { scene;
    MeshGenerateRegions(i) => (RegionAction::Generate, generation_settings!(i, scene)),
    MeshRegenerateRegions(i) => (RegionAction::Generate, {
        if i.regions.is_empty() {
            return Err(invalid("Select at least one region to regenerate"));
        }
        RegionSettings { regions: &i.regions, ..generation_settings!(i, scene) }
    }),
    MeshCombineRegions(i) => (RegionAction::Combine, RegionSettings { regions: &i.regions, ..Default::default() }),
    MeshSplitRegion(i) => (RegionAction::Split, RegionSettings {
        regions: &i.regions, triangles: &i.triangles, ..Default::default()
    }),
    MeshCreateRegion(i) => (RegionAction::Create, RegionSettings { triangles: &i.triangles, ..Default::default() }),
    MeshReassignTriangles(i) => (RegionAction::Reassign, RegionSettings {
        regions: &i.regions, triangles: &i.triangles, ..Default::default()
    }),
    MeshAssignSurface(i) => (RegionAction::Assign, RegionSettings {
        regions: &i.regions, surface: Some(i.surface), ..Default::default()
    }),
    MeshRefitRegions(i) => (RegionAction::Refit, RegionSettings { regions: &i.regions, ..Default::default() }),
    MeshRegions(i) => (i.action, RegionSettings {
        regions: &i.regions, triangles: &i.triangles, surface: i.surface, ..generation_settings!(i, scene)
    }),
}

impl ModelingCommand for MeshRemoveRegions {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::MeshRemoveRegions { inputs: self }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let meshes = scene.mesh_bodies();
        let mesh = meshes.get(&self.body.id)
            .filter(|_| self.body.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select one mesh body from this scene"))?;
        if mesh.regions.is_none() {
            return Err(invalid("The selected mesh has no regions"));
        }
        changes(self.operation())
    }
}

impl ModelingCommand for MeshSimplify {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::MeshSimplify {
            inputs: self,
            diagnostics: None,
        }
    }

    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let meshes = scene.mesh_bodies();
        let mesh = meshes
            .get(&self.body.id)
            .filter(|_| self.body.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select one mesh body from this scene"))?;
        let (output, diagnostics) = mesh.simplify(&mut self, scene)?;
        self.output = Some(Arc::new(output));
        changes(Operation::MeshSimplify {
            inputs: self,
            diagnostics: Some(diagnostics),
        })
    }
}

impl Operation {
    pub(super) fn mesh_asset(&self) -> Option<(String, Arc<MeshAsset>)> {
        if let Self::MeshImport { inputs, .. } = self {
            Some((inputs.asset.clone()?, inputs.source.clone()?))
        } else {
            None
        }
    }
    fn single_mesh_transform(&self) -> Option<(&BodyRef, PlacementMatrix)> {
        match self {
            Self::MeshScale { inputs, resolved: Some(matrix), .. } => Some((&inputs.body, *matrix)),
            Self::MeshCalibrate { inputs, resolved: Some(matrix), .. } => Some((&inputs.body, *matrix)),
            Self::MeshOrient { inputs, resolved: Some(matrix), .. } => Some((&inputs.body, *matrix)),
            _ => None,
        }
    }
    fn mesh_outputs(
        &self,
        existing: &BTreeMap<String, PlacedMesh>,
        id: &str,
        revision: &str,
    ) -> Vec<(String, PlacedMesh)> {
        if let Some((body, matrix)) = self.single_mesh_transform() {
            let Some(mut mesh) = existing.get(&body.id).cloned() else { return vec![] };
            if let Self::MeshScale { inputs: MeshScale { output: Some(asset), .. }, .. } = self {
                mesh.source = asset.clone();
                mesh.index = 0;
                mesh.regions = mesh.geometry().inherited.clone();
            } else {
                mesh.matrix = compose(matrix, mesh.matrix);
            }
            mesh.revision = revision.into();
            return vec![(body.id.clone(), mesh)];
        }
        if let Some((body, output)) = self.region_output() {
            let Some(mut mesh) = existing.get(&body.id).cloned() else { return vec![] };
            mesh.regions = output.cloned();
            mesh.revision = revision.into();
            return vec![(body.id.clone(), mesh)];
        }
        match self {
            Self::MeshImport {
                inputs,
                resolved: Some(matrix),
            } => {
                let Some(source) = &inputs.source else {
                    return Default::default();
                };
                (0..source.bodies.len())
                    .map(|index| {
                        (
                            format!("mesh-{id}-{index}"),
                            PlacedMesh {
                                regions: source.bodies[index].inherited.clone(),
                                source: source.clone(),
                                index,
                                matrix: *matrix,
                                revision: revision.into(),
                            },
                        )
                    })
                    .collect()
            }
            Self::CutWithPins { inputs, .. } => {
                let Some(source) = &inputs.mesh_asset else { return vec![] };
                (0..source.bodies.len()).map(|index| {
                    let key = if index == 0 { inputs.body.id.clone() } else { format!("mesh-{id}-{index}") };
                    (key, PlacedMesh { regions: None, source: source.clone(), index, matrix: IDENTITY, revision: revision.into() })
                }).collect()
            }
            Self::MembraneSlot { inputs: MembraneSlot { mesh_asset: Some(source), .. }, .. }
            | Self::BranchedSlot { inputs: BranchedSlot { mesh_asset: Some(source), .. }, .. }
            | Self::MembraneBottom { inputs: MembraneBottom { mesh_asset: Some(source), .. }, .. }
            | Self::BranchedBottom { inputs: BranchedBottom { mesh_asset: Some(source), .. }, .. }
            | Self::MembraneSide { inputs: MembraneSide { mesh_asset: Some(source), .. }, .. }
            | Self::BranchedSide { inputs: BranchedSide { mesh_asset: Some(source), .. }, .. } => {
                (0..source.bodies.len()).map(|index| (format!("mesh-{id}-{index}"), PlacedMesh {
                    regions: None, source: source.clone(), index, matrix: IDENTITY, revision: revision.into(),
                })).collect()
            }
            Self::MeshTessellate { inputs } => {
                let Some(source) = &inputs.output else {
                    return vec![];
                };
                inputs
                    .bodies
                    .iter()
                    .enumerate()
                    .map(|(index, body)| {
                        (
                            format!("mesh-{id}-{}", body.id),
                            PlacedMesh {
                                regions: source.bodies[index].inherited.clone(),
                                source: source.clone(),
                                index,
                                matrix: IDENTITY,
                                revision: revision.into(),
                            },
                        )
                    })
                    .collect()
            }
            Self::MeshSimplify { inputs, .. } => {
                let Some(source) = &inputs.output else {
                    return vec![];
                };
                let Some(previous) = existing.get(&inputs.body.id) else {
                    return vec![];
                };
                vec![(
                    inputs.body.id.clone(),
                    PlacedMesh {
                        regions: None,
                        source: source.clone(),
                        index: 0,
                        matrix: previous.matrix,
                        revision: revision.into(),
                    },
                )]
            }
            Self::MeshMove {
                inputs: input,
                resolved: Some(matrix),
            } => input
                .bodies
                .iter()
                .filter_map(|b| {
                    let mut mesh = existing.get(&b.id)?.clone();
                    mesh.matrix = compose(*matrix, mesh.matrix);
                    mesh.revision = revision.into();
                    Some((
                        if input.copy {
                            format!("mesh-{id}-{}", b.id)
                        } else {
                            b.id.clone()
                        },
                        mesh,
                    ))
                })
                .collect(),
            _ => Default::default(),
        }
    }
    pub(super) fn placed_meshes(
        &self,
        scene: &Scene,
        id: &str,
        revision: &str,
    ) -> Vec<(String, PlacedMesh)> {
        if matches!(self, Self::MeshMove { .. } | Self::MeshSimplify { .. }) || self.region_output().is_some() || self.single_mesh_transform().is_some() {
            self.mesh_outputs(&scene.mesh_bodies(), id, revision)
        } else {
            self.mesh_outputs(&BTreeMap::new(), id, revision)
        }
    }
    pub(super) fn mesh_refs(
        &self,
        scene: &Scene,
        meshes: &[(String, PlacedMesh)],
    ) -> (Vec<BodyRef>, Vec<BodyRef>) {
        let refs = meshes
            .iter()
            .map(|(id, _)| BodyRef {
                scene_id: scene.data.id.clone(),
                id: id.clone(),
            })
            .collect();
        if let Self::CutWithPins { inputs, .. } = self {
            let refs: Vec<BodyRef> = refs;
            return refs.into_iter().partition(|r| r.id != inputs.body.id);
        }
        if matches!(self, Self::MeshSimplify { .. }) || self.region_output().is_some() || self.single_mesh_transform().is_some()
            || matches!(self,Self::MeshMove{inputs:input,..} if !input.copy)
        {
            (vec![], refs)
        } else {
            (refs, vec![])
        }
    }
}
impl Scene {
    pub(crate) fn mesh_bodies(&self) -> BTreeMap<String, PlacedMesh> {
        let mut meshes = BTreeMap::new();
        for entry in &self.timeline {
            if let TimelineEntry::Remove { id, .. } = entry {
                if let Some(feature) = self.features.get(id) {
                    if let Operation::Remove { objects, .. } = &feature.data.operation {
                        for object in objects {
                            meshes.remove(object);
                        }
                    }
                }
                continue;
            }
            if !matches!(
                entry,
                TimelineEntry::MeshImport { .. }
                    | TimelineEntry::MeshScale { .. }
                  | TimelineEntry::MeshCalibrate { .. }
                  | TimelineEntry::MeshOrient { .. }
                  | TimelineEntry::MeshMove { .. }
                    | TimelineEntry::MeshSimplify { .. }
                    | TimelineEntry::MeshRegions { .. }
                    | TimelineEntry::MeshGenerateRegions { .. }
                    | TimelineEntry::MeshRegenerateRegions { .. }
                    | TimelineEntry::MeshCombineRegions { .. }
                    | TimelineEntry::MeshSplitRegion { .. }
                    | TimelineEntry::MeshCreateRegion { .. }
                    | TimelineEntry::MeshReassignTriangles { .. }
                    | TimelineEntry::MeshAssignSurface { .. }
                    | TimelineEntry::MeshRefitRegions { .. }
                    | TimelineEntry::MeshRemoveRegions { .. }
                    | TimelineEntry::CutWithPins { .. } | TimelineEntry::MembraneSlot { .. }
                    | TimelineEntry::BranchedSlot { .. } | TimelineEntry::MembraneBottom { .. } | TimelineEntry::BranchedBottom { .. } | TimelineEntry::MembraneSide { .. } | TimelineEntry::BranchedSide { .. }
                    | TimelineEntry::MeshTessellate { .. }
            ) {
                continue;
            }
            if let Some(feature) = self.features.get(entry.id()) {
                let changed = feature.data.operation.mesh_outputs(
                    &meshes,
                    entry.id(),
                    &feature.tool_revision.to_string(),
                );
                meshes.extend(changed);
            }
        }
        meshes
    }
}

impl ModelingCommand for MeshPointsToPlane {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn bind_references(self, _: &Scene) -> Result<Self> {
        // Samples are snapshots in the destination frame, even when taken from multiple meshes.
        Ok(self)
    }

    fn operation(self) -> Operation {
        Operation::MeshPointsToPlane {
            inputs: self,
            resolved: None,
            display: None,
        }
    }

    fn evaluate(self, _: &Scene) -> Result<ProposedChanges> {
        let (origin, normal) = fit_planes(&[&self.points])?;
        let (frame, display) = fitted_plane(&self.points, origin[0], normal)?;
        changes(Operation::MeshPointsToPlane {
            inputs: self,
            resolved: Some(frame),
            display: Some(display),
        })
    }
}

impl ModelingCommand for MeshPointsToParallelPlane {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::MeshPointsToParallelPlane {
            inputs: self,
            resolved: None,
            display: None,
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let reference = scene.plane(&self.reference)?.frame;
        // The centroid's signed distance is the mean of all signed offsets.
        let origin = sample_center(&self.points)?;
        let frame = PlaneFrame { origin, ..reference };
        let display = sample_display(&self.points, frame);
        changes(Operation::MeshPointsToParallelPlane {
            inputs: self,
            resolved: Some(frame),
            display: Some(display),
        })
    }
}

impl ModelingCommand for MeshPointsToPerpendicularPlane {
    fn scene_id(&self) -> Result<&str> { Ok(&self.scene_id) }

    fn operation(self) -> Operation {
        Operation::MeshPointsToPerpendicularPlane { inputs: self, resolved: None, display: None }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        use crate::model::construction::{cross, dot, sub, unit};
        let origin = sample_center(&self.points)?;
        let normal = match self.references.as_slice() {
            [first, second] => {
                let a = scene.plane(first)?.frame.normal;
                let b = scene.plane(second)?.frame.normal;
                if dot(a, b).abs() > 1e-8 {
                    return Err(invalid("Select two mutually perpendicular reference planes"));
                }
                unit(cross(a, b))?
            }
            [reference] => {
                let frame = scene.plane(reference)?.frame;
                // Solve the 2D least-squares line fit in the reference plane.
                // Its normal is also the normal of the perpendicular plane.
                let (mut xx, mut xy, mut yy) = (0., 0., 0.);
                for p in &self.points {
                    let d = sub(*p, origin);
                    let (x, y) = (dot(d, frame.u), dot(d, frame.v));
                    xx += x*x;
                    yy += y*y;
                    xy += x*y;
                }
                let spread = xx + yy;
                if !spread.is_finite() || spread <= 1e-20 || (xx-yy).hypot(2.*xy) <= 1e-10 * spread {
                    return Err(invalid("Pick points that define a unique direction on the reference plane"));
                }
                let (s, c) = (0.5 * (2.*xy).atan2(xx-yy)).sin_cos();
                let mut n: [f64;3] = std::array::from_fn(|i| c*frame.v[i] - s*frame.u[i]);
                if n.iter().find(|x| x.abs() > 1e-10).is_some_and(|x| *x < 0.) {
                    n = n.map(|x| -x);
                }
                n
            }
            _ => return Err(invalid("Select one or two reference planes")),
        };
        let (frame, display) = fitted_plane(&self.points, origin, normal)?;
        changes(Operation::MeshPointsToPerpendicularPlane {
            inputs: self, resolved: Some(frame), display: Some(display),
        })
    }
}

impl ModelingCommand for MeshParallelPlanes {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn bind_references(self, _: &Scene) -> Result<Self> {
        Ok(self)
    }

    fn operation(self) -> Operation {
        Operation::MeshParallelPlanes { inputs: self, resolved: vec![] }
    }

    fn evaluate(self, _: &Scene) -> Result<ProposedChanges> {
        let mut keys = BTreeSet::new();
        if self.planes.iter().any(|p| p.key == 0 || !keys.insert(p.key)) {
            return Err(invalid("Each plane needs a distinct positive key"));
        }
        let groups: Vec<_> = self.planes.iter().map(|p| p.points.as_slice()).collect();
        let (origins, normal) = fit_planes(&groups)?;
        let mut resolved = Vec::with_capacity(groups.len());
        for (group, origin) in self.planes.iter().zip(origins) {
            let (frame, display) = fitted_plane(&group.points, origin, normal)?;
            resolved.push(FittedPlane { contours: vec![], key: group.key, frame, display });
        }
        changes(Operation::MeshParallelPlanes { inputs: self, resolved })
    }
}

fn fitted_plane(
    points: &[[f64; 3]],
    origin: [f64; 3],
    normal: [f64; 3],
) -> Result<(PlaneFrame, PlaneDisplay)> {
    let frame = crate::model::construction::plane(origin, normal, None)?;
    Ok((frame, sample_display(points, frame)))
}

fn sample_display(points: &[[f64; 3]], frame: PlaneFrame) -> PlaneDisplay {
    use crate::model::construction::{dot, sub};
    let mut display = PlaneDisplay::default();
    for p in points {
        let d = sub(*p, frame.origin);
        let u = 1.15 * dot(d, frame.u);
        let v = 1.15 * dot(d, frame.v);
        display.min_u = display.min_u.min(u);
        display.max_u = display.max_u.max(u);
        display.min_v = display.min_v.min(v);
        display.max_v = display.max_v.max(v);
    }
    display
}

impl ModelingCommand for MeshCrossSections {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::MeshCrossSections {
            inputs: self,
            resolved: vec![],
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.sections(scene, false)
    }

    fn evaluate_preview(self, scene: &Scene, _: &mut super::modeling::PreviewData) -> Result<ProposedChanges> {
        self.sections(scene, true)
    }
}

impl MeshCrossSections {
    fn sections(mut self, scene: &Scene, preview: bool) -> Result<ProposedChanges> {
        use crate::model::construction::{dot, rotate, sub};
        let mesh = scene
            .mesh_bodies()
            .remove(&self.body.id)
            .filter(|_| self.body.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select a mesh in this scene"))?;
        let base = scene.support_frame(&self.plane)?;
        let units = scene.data.units;
        let count = self.count.unwrap_or(1);
        let distance = self
            .offset
            .as_mut()
            .map(|v| v.resolve_in_scene(scene, units.length))
            .transpose()?
            .unwrap_or_default();
        let spacing = self
            .spacing
            .as_mut()
            .map(|v| v.resolve_in_scene(scene, units.length))
            .transpose()?;
        let angle = self
            .angle
            .as_mut()
            .map(|v| v.resolve_in_scene(scene, units.angle))
            .transpose()?;
        if !matches!(self.mode, SectionMode::Radial) && self.start_angle.is_some() {
            return Err(invalid("Start angle requires radial sections"));
        }
        if !matches!(self.mode, SectionMode::Parallel) && self.symmetric.is_some() {
            return Err(invalid("Symmetry requires parallel sections"));
        }
        let start = self.start_angle.as_mut()
            .map(|v| v.resolve_in_scene(scene, units.angle))
            .transpose()?.unwrap_or_default();
        let axis = match (&self.axis, self.axis_points) {
            (Some(reference), None) => Some(scene.axis(reference)?.geometry.clone()),
            (None, Some([a, b])) => {
                let mut origin = base.point(a);
                let direction = crate::model::construction::unit(sub(base.point(b), origin))
                    .map_err(|_| invalid("Pick two distinct points for the section axis"))?;
                for (coordinate, normal) in origin.iter_mut().zip(base.normal) {
                    *coordinate += distance * normal;
                }
                Some(AxisGeometry { origin, direction })
            }
            (Some(_), Some(_)) => return Err(invalid("Choose one radial axis source")),
            (None, None) => None,
        };
        match self.mode {
            SectionMode::Single
                if count != 1 || spacing.is_some() || angle.is_some() || axis.is_some() =>
            {
                return Err(invalid("Single section takes only an offset"))
            }
            SectionMode::Single => (),
            _ if !(2..=256).contains(&count) => return Err(invalid("Choose 2 to 256 sections")),
            SectionMode::Parallel
                if spacing.unwrap_or_default().abs() < 1e-7
                    || angle.is_some()
                    || axis.is_some() =>
            {
                return Err(invalid(
                    "Parallel sections require nonzero spacing and no axis or angle",
                ))
            }
            SectionMode::Parallel => (),
            SectionMode::Radial => {
                let axis = axis.as_ref().ok_or_else(|| invalid("Pick two points or select a construction axis"))?;
                let step = angle.unwrap_or_default().abs();
                if spacing.is_some() || step < 1e-8 || step * f64::from(count - 1) >= 180. {
                    return Err(invalid(
                        "Choose a nonzero angle with total span below 180 degrees",
                    ));
                }
                if dot(axis.direction, base.normal).abs() > 1e-10
                    || (dot(sub(axis.origin, base.origin), base.normal) - distance).abs() > 1e-7
                {
                    return Err(invalid("The axis must lie in the starting section plane"));
                }
            }
        }
        let mut resolved = Vec::new();
        for i in 0..count {
            let index = if self.symmetric.unwrap_or(false) {
                f64::from(i) - f64::from(count - 1) / 2.
            } else {
                f64::from(i)
            };
            let d = distance + index * spacing.unwrap_or_default();
            let mut frame = base;
            frame.origin = std::array::from_fn(|k| base.origin[k] + d * base.normal[k]);
            if let (Some(axis), Some(degrees)) = (&axis, angle) {
                let turn = |p| rotate(p, axis.direction, (start + degrees * f64::from(i)).to_radians());
                let relative = turn(sub(frame.origin, axis.origin));
                frame.origin = std::array::from_fn(|k| axis.origin[k] + relative[k]);
                frame.u = turn(base.u);
                frame.v = turn(base.v);
                frame.normal = turn(base.normal);
            }
            let contours = mesh.cross_section(frame);
            if !preview && contours.is_empty() {
                return Err(invalid(format!("Section {} misses the mesh", i + 1)));
            }
            let mut display = PlaneDisplay::default();
            for &[u, v] in contours.iter().flatten() {
                display.min_u = display.min_u.min(u * 1.1);
                display.max_u = display.max_u.max(u * 1.1);
                display.min_v = display.min_v.min(v * 1.1);
                display.max_v = display.max_v.max(v * 1.1);
            }
            resolved.push(FittedPlane {
                key: i + 1,
                frame,
                display,
                contours,
            });
        }
        changes(Operation::MeshCrossSections {
            inputs: self,
            resolved,
        })
    }
}
