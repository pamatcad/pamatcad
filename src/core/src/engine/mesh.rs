use super::{
    modeling::{ModelingCommand, ProposedChanges},
    persistence::{hash, MAX_ARCHIVE},
    Engine,
};
use crate::{
    error::Result,
    model::{
        mesh::{regions::{fit_planes, RegionSettings}, invalid, MeshAsset, PlacedMesh},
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
    pub(super) fn tessellate(&self, scene: &Scene) -> Result<Arc<MeshAsset>> {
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
        let bodies = self
            .bodies
            .iter()
            .enumerate()
            .map(|(index, body)| {
                tessellate_body(
                    &scene.bodies[&body.id].shape,
                    format!("Mesh {}", index + 1),
                    self.mesh.as_ref(),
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
    ($($name:ident($input:ident) => ($action:expr, $settings:expr)),+ $(,)?) => {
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
                fn resolve_regions(&mut self, scene: &Scene) -> Result<()> {
                    let $input = self;
                    let action = $action;
                    let settings = RegionSettings { tolerance_mm: $input.tolerance_mm, ..$settings };
                    let mesh = scene.mesh_bodies().remove(&$input.body.id)
                        .filter(|_| $input.body.scene_id == scene.data.id)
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
    ($input:ident) => {
        RegionSettings {
            method: $input.method,
            recognition: $input.recognition,
            detect_curved_surfaces: $input.detect_curved_surfaces,
            smoothness_angle_degrees: $input.smoothness_angle_degrees,
            curvature_tolerance_percent: $input.curvature_tolerance_percent,
            merge_sensitivity: $input.merge_sensitivity,
            min_triangles: $input.min_triangles,
            angle_degrees: $input.angle_degrees,
            ..Default::default()
        }
    };
}

region_commands! {
    MeshGenerateRegions(i) => (RegionAction::Generate, generation_settings!(i)),
    MeshRegenerateRegions(i) => (RegionAction::Generate, {
        if i.regions.is_empty() {
            return Err(invalid("Select at least one region to regenerate"));
        }
        RegionSettings { regions: &i.regions, ..generation_settings!(i) }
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
        regions: &i.regions, triangles: &i.triangles, surface: i.surface, ..generation_settings!(i)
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
        let (output, diagnostics) = mesh.simplify(&self)?;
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
    fn mesh_outputs(
        &self,
        existing: &BTreeMap<String, PlacedMesh>,
        id: &str,
        revision: &str,
    ) -> Vec<(String, PlacedMesh)> {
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
        if matches!(self, Self::MeshMove { .. } | Self::MeshSimplify { .. }) || self.region_output().is_some() {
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
        if matches!(self, Self::MeshSimplify { .. }) || self.region_output().is_some()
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
            resolved.push(FittedPlane { key: group.key, frame, display });
        }
        changes(Operation::MeshParallelPlanes { inputs: self, resolved })
    }
}

fn fitted_plane(
    points: &[[f64; 3]],
    origin: [f64; 3],
    normal: [f64; 3],
) -> Result<(PlaneFrame, PlaneDisplay)> {
    use crate::model::construction::{dot, plane, sub};

    let frame = plane(origin, normal, None)?;
    let mut display = PlaneDisplay::default();
    for p in points {
        let d = sub(*p, origin);
        let u = 1.15 * dot(d, frame.u);
        let v = 1.15 * dot(d, frame.v);
        display.min_u = display.min_u.min(u);
        display.max_u = display.max_u.max(u);
        display.min_v = display.min_v.min(v);
        display.max_v = display.max_v.max(v);
    }
    Ok((frame, display))
}
