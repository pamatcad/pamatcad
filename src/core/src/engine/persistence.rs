//! Portable document archives. Storage and dialogs belong to the runtime adapter.
use super::*;
use crate::model::mesh::MeshAsset;
use std::sync::Arc;
use crate::{model::{StoredFeature, face_identity::{FaceDefinition, FaceTopology, NAMING_VERSION}}, sketch::SavedSketch};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize, ser::SerializeSeq};
use std::cell::{Cell, RefCell};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::{Cursor, Read, Write},
    ops::Range,
    rc::Rc,
};

const FORMAT_VERSION: u32 = 1;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const FINGERPRINT: &str = env!("PAMATCAD_ENGINE_FINGERPRINT");
pub(super) const MAX_ARCHIVE: u64 = 512 * 1024 * 1024;
fn invalid(message: impl ToString) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message.to_string())
}
pub(super) fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn json<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    serde_json::to_vec_pretty(value).map_err(invalid)
}
fn parse<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(invalid)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    #[serde(default)]
    cam: CamState,
    format: String,
    format_version: u32,
    face_naming_version: u32,
    face_definitions: BTreeMap<String, FaceDefinition>,
    editor_version: String,
    engine_fingerprint: String,
    scene: SceneData,
    next_id: u64,
    next_revision: u64,
    parameters: BTreeMap<String, DocumentParameter>,
    features: BTreeMap<String, Feature>,
    branches: BTreeMap<String, BranchInfo>,
    #[serde(default = "materials::original_304")]
    default_material: SolidMaterial,
    #[serde(default)]
    materials: BTreeMap<String, SolidMaterial>,
    metadata: BTreeMap<String, FeatureMetadata>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    body_numbers: BTreeMap<String, usize>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    surface_numbers: BTreeMap<String, usize>,
    active_branch: String,
    cursors: BTreeMap<String, usize>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedBody {
    reference: BodyRef,
    created_at: u64,
    revision: u64,
    geometry: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedFeature {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tessellation: Option<String>,
    #[serde(default)]
    tool_revision: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pattern_tools: Vec<String>,
    data: Feature,
    faces_by_body: BTreeMap<String, Vec<(usize, Range<usize>)>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    fillet_faces: BTreeMap<String, Vec<(usize, bool, Vec<String>)>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    chamfer_faces: BTreeMap<String, Vec<(usize, bool, Vec<String>)>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedScene {
    construction: Construction,
    parameters: BTreeMap<String, DocumentParameter>,
    sketches: BTreeMap<String, SavedSketch>,
    bodies: Vec<SavedBody>,
    features: BTreeMap<String, SavedFeature>,
    timeline: Vec<TimelineEntry>,
    lineage: Vec<((String, usize), Vec<(String, usize)>)>,
    named_faces: BTreeMap<String, Vec<(String, usize)>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Evaluation<T = Vec<SavedScene>> {
    source_hash: String,
    presentation: Option<String>,
    branches: BTreeMap<String, T>,
}
// Serialize one checkpoint at a time. Stop serializing as soon as the
// uncompressed scene, references and unique geometry no longer fit.
struct CacheWriter<'a> {
    bytes: Vec<u8>,
    geometry_bytes: &'a Cell<usize>,
    limit: usize,
}
impl Write for CacheWriter<'_> {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if self.bytes.len().saturating_add(data.len()).saturating_add(self.geometry_bytes.get()) > self.limit {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

struct SavedHistory<'a> {
    branch: &'a branches::Branch,
    artifacts: &'a timeline::ArtifactCache,
    geometry: &'a RefCell<Geometry>,
    geometry_bytes: &'a Cell<usize>,
}
impl Serialize for SavedHistory<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::Error;
        let source = &self.branch.scene;
        let states = self.branch.history.archived_scenes(source, self.artifacts);
        let mut seq = serializer.serialize_seq(Some(states.len().max(1)))?;
        let mut geometry = self.geometry.borrow_mut();
        if states.len() == 0 {
            let mut empty = Scene::new(source.data.id.clone(), source.data.name.clone(), source.data.units);
            empty.parameters = source.parameters.clone();
            let saved = SavedScene::capture(&empty, &mut geometry).map_err(|e| S::Error::custom(e.message))?;
            seq.serialize_element(&saved)?;
        }
        for state in states {
            let saved = state.and_then(|s| SavedScene::capture(&s, &mut geometry))
                .map_err(|e| S::Error::custom(e.message))?;
            self.geometry_bytes.set(geometry.file_bytes);
            seq.serialize_element(&saved)?;
        }
        seq.end()
    }
}

fn cache_member(path: &str) -> bool {
    matches!(path, "scene.json" | "references.json") || path.starts_with("brep/") || path.starts_with("meshes/")
}

// The existing OCCT codec has a small face-slot header followed by a standard BREP.
// Keep the header in references.json so brep/ members remain ordinary OCCT files.
#[derive(Default)]
struct Geometry {
    file_bytes: usize,
    files: BTreeMap<String, Vec<u8>>,
    mesh_files: BTreeMap<(String, u64), String>,
    references: BTreeMap<String, String>,
    tool_files: BTreeMap<(String,u64),Vec<String>>,
    versions: BTreeMap<(String, u64), String>,
}
impl Geometry {
    fn insert(&mut self, body: &Body) -> Result<String> {
        let key = (body.reference.id.clone(), body.revision);
        if let Some(path) = self.versions.get(&key) {
            return Ok(path.clone());
        }
        let path = self.insert_shape(&body.shape)?;
        self.versions.insert(key, path.clone());
        Ok(path)
    }
    fn feature_tools(&mut self, f: &StoredFeature) -> Result<Vec<String>> {
        if f.pattern_tools.is_empty(){return Ok(vec![]);}
        let key=(f.data.id.clone(), f.tool_revision);
        if let Some(paths)=self.tool_files.get(&key){return Ok(paths.clone());}
        let paths=f.pattern_tools.iter().map(|s| self.insert_shape(s)).collect::<Result<Vec<_>>>()?;
        self.tool_files.insert(key,paths.clone());
        Ok(paths)
    }
    fn insert_shape(&mut self, shape: &crate::kernel::Shape) -> Result<String> {
        let bytes = shape.cache_bytes()?;
        let text = std::str::from_utf8(&bytes).map_err(invalid)?;
        let count: usize = text
            .lines()
            .nth(1)
            .and_then(|line| line.split_whitespace().next())
            .ok_or_else(|| invalid("Missing shape header"))?
            .parse()
            .map_err(invalid)?;
        let offset = text
            .split_inclusive('\n')
            .take(count + 2)
            .map(str::len)
            .sum::<usize>();
        let path = format!("brep/{}.brep", hash(&bytes));
        self.references.insert(path.clone(), text[..offset].into());
        self.files.entry(path.clone()).or_insert_with(|| {
            self.file_bytes = self.file_bytes.saturating_add(bytes.len() - offset);
            bytes[offset..].to_vec()
        });
        Ok(path)
    }
}
impl SavedScene {
    fn capture(scene: &Scene, geometry: &mut Geometry) -> Result<Self> {
        Ok(Self {
            construction: scene.data.construction.clone(),
            parameters: scene.parameters.clone(),
            sketches: scene
                .sketches
                .iter()
                .filter(|(_, sketch)| sketch.data.completed || sketch.saved.is_some())
                .map(|(id, s)| (id.clone(), s.saved_definition()))
                .collect(),
            bodies: scene
                .bodies
                .values()
                .map(|b| {
                    Ok(SavedBody {
                        reference: b.reference.clone(),
                        created_at: b.created_at,
                        revision: b.revision,
                        geometry: geometry.insert(b)?,
                    })
                })
                .collect::<Result<_>>()?,
            features: scene
                .features
                .iter()
                .map(|(id, f)| {
                    // Preserve exact mesh indices across checkpoints and reopen.
                    let tessellation = if let Operation::MeshTessellate { inputs: MeshTessellate { output, .. } }
                        | Operation::MeshSimplify { inputs: MeshSimplify { output, .. }, .. }
                        | Operation::CutWithPins { inputs: CutWithPins { mesh_asset: output @ Some(_), .. }, .. }
                        | Operation::MembraneSlot { inputs: MembraneSlot { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. }
                        | Operation::BranchedSlot { inputs: BranchedSlot { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. }
                        | Operation::MembraneBottom { inputs: MembraneBottom { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. }
                        | Operation::BranchedBottom { inputs: BranchedBottom { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. }
                        | Operation::MembraneSide { inputs: MembraneSide { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. }
                        | Operation::BranchedSide { inputs: BranchedSide { output: SupportOutput::Mesh, mesh_asset: output, .. }, .. } = &f.data.operation {
                        let asset = output.as_ref().ok_or_else(|| invalid("Missing tessellation"))?;
                        let path = geometry.mesh_files.entry((id.clone(), f.tool_revision)).or_insert_with(|| {
                            let bytes = asset.encode();
                            let path = format!("meshes/{}.mesh", hash(&bytes));
                            geometry.files.entry(path.clone()).or_insert_with(|| {
                                geometry.file_bytes = geometry.file_bytes.saturating_add(bytes.len());
                                bytes
                            });
                            path
                        });
                        Some(path.clone())
                    } else { None };
                    Ok((
                        id.clone(),
                        SavedFeature {
                            tessellation,
                            tool_revision: f.tool_revision,
                            pattern_tools: geometry.feature_tools(f)?,
                            data: f.data.clone(),
                            faces_by_body: f.faces_by_body.clone(),
                            fillet_faces: f.fillet_faces.clone(),
                            chamfer_faces: f.chamfer_faces.clone(),
                        },
                    ))
                })
                .collect::<Result<_>>()?,
            timeline: scene.timeline.clone(),
            named_faces: scene.face_topology.bindings.clone(),
            lineage: scene
                .face_successors
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
        })
    }
    fn restore(
        self,
        data: &SceneData,
        engine: &Engine,
        files: &BTreeMap<String, Vec<u8>>,
        references: &BTreeMap<String, String>,
        definitions: &BTreeMap<String, FaceDefinition>,
        shapes: &mut BTreeMap<String, crate::kernel::Shape>,
        meshes: &mut BTreeMap<String, Arc<MeshAsset>>,
        sketches: &mut BTreeMap<String, (Vec<u8>, Sketch)>,
    ) -> Result<Scene> {
        let mut scene = Scene::new(data.id.clone(), data.name.clone(), data.units);
        scene.data = data.clone();
        scene.data.construction = self.construction;
        scene.parameters = self.parameters;
        scene.sketches = self
            .sketches
            .into_iter()
            .map(|(id, saved)| {
                let key = serde_json::to_vec(&saved).map_err(invalid)?;
                if let Some((previous, sketch)) = sketches.get(&id) {
                    if *previous == key {
                        return Ok((id, sketch.clone()));
                    }
                }
                let sketch = saved.restore(engine.glyph_cache.clone(), true)?;
                sketches.insert(id.clone(), (key, sketch.clone()));
                Ok((id, sketch))
            })
            .collect::<Result<_>>()?;
        scene.timeline = self.timeline;
        let mut load_shape = |path: &str| -> Result<crate::kernel::Shape> {
            if let Some(shape) = shapes.get(path) {
                Ok(shape.clone())
            } else {
                let mut bytes = references
                    .get(path)
                    .ok_or_else(|| invalid("Missing saved face slots"))?
                    .as_bytes()
                    .to_vec();
                bytes.extend(
                    files
                        .get(path)
                        .ok_or_else(|| invalid("Missing saved BREP"))?,
                );
                if path != format!("brep/{}.brep", hash(&bytes)) {
                    return Err(invalid("Saved geometry checksum differs"));
                }
                let shape = crate::kernel::Shape::from_cache(&bytes)?;
                shapes.insert(path.to_owned(), shape.clone());
                Ok(shape)
            }
        };
        scene.features = self
            .features
            .into_iter()
            .map(|(id, mut f)| {
                let cached = match &mut f.data.operation {
                    Operation::MeshTessellate { inputs } => Some((&mut inputs.output, inputs.bodies.len())),
                    Operation::MeshSimplify { inputs, .. } => Some((&mut inputs.output, 1)),
                    Operation::CutWithPins { inputs, .. } if !f.data.affected_meshes.is_empty() => Some((&mut inputs.mesh_asset, 1 + f.data.new_meshes.len())),
                    Operation::MembraneSlot { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, 1)),
                    Operation::BranchedSlot { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, 1)),
                    Operation::MembraneBottom { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, f.data.new_meshes.len())),
                    Operation::BranchedBottom { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, f.data.new_meshes.len())),
                    Operation::MembraneSide { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, f.data.new_meshes.len())),
                    Operation::BranchedSide { inputs, .. } if inputs.output == SupportOutput::Mesh => Some((&mut inputs.mesh_asset, f.data.new_meshes.len())),
                    _ => None,
                };
                if let Some((output, count)) = cached {
                    let path = f.tessellation.ok_or_else(|| invalid("Missing tessellation cache"))?;
                    if !meshes.contains_key(&path) {
                        let bytes = files.get(&path).ok_or_else(|| invalid("Missing tessellation cache"))?;
                        if path != format!("meshes/{}.mesh", hash(bytes)) {
                            return Err(invalid("Invalid tessellation cache"));
                        }
                        meshes.insert(path.clone(), Arc::new(MeshAsset::decode(bytes)?));
                    }
                    let asset = &meshes[&path];
                    if asset.bodies.len() != count {
                        return Err(invalid("Incomplete tessellation cache"));
                    }
                    *output = Some(asset.clone());
                }
                Ok((
                    id,
                    Rc::new(StoredFeature {
                        intersection: None,
                        tool_revision: f.tool_revision,
                        pattern_tools: f.pattern_tools.iter().map(|path| load_shape(path)).collect::<Result<_>>()?,
                        data: f.data,
                        faces_by_body: f.faces_by_body,
                        fillet_faces: f.fillet_faces,
                        chamfer_faces: f.chamfer_faces,
                    }),
                ))
            })
            .collect::<Result<_>>()?;
        scene.apply_plane_displays(&data.construction.plane_displays);
        scene.face_successors = self.lineage.into_iter().collect();
        scene.face_topology = FaceTopology {definitions: definitions.clone(), bindings: self.named_faces};
        for body in self.bodies {
            let shape = load_shape(&body.geometry)?;
            if body.reference.scene_id != data.id {
                return Err(invalid("Saved body belongs to another scene"));
            }
            scene.bodies.insert(
                body.reference.id.clone(),
                Body {
                    reference: body.reference,
                    shape,
                    created_at: body.created_at,
                    revision: body.revision,
                },
            );
        }
        if scene.features.values().any(|f| f.data.operation.supports_patterns() && f.pattern_tools.is_empty()) {
            return Err(invalid("Rebuild feature pattern geometry from operations"));
        }
        validate_scene(&scene)?;
        scene.face_topology.validate_bindings(&scene)?;
        Ok(scene)
    }
}
fn validate_scene(scene: &Scene) -> Result<()> {
    let mut seen = BTreeSet::new();
    for entry in &scene.timeline {
        if !seen.insert(entry.id()) {
            return Err(invalid("Duplicate timeline entry"));
        }
        match entry {
            TimelineEntry::Sketch { id } => {
                let Some(s) = scene.sketches.get(id) else { continue };
                if s.data.id != *id || s.data.scene_id != scene.data.id || !s.data.completed {
                    return Err(invalid("Invalid committed sketch identity"));
                }
            }
            TimelineEntry::Extrude { id } | TimelineEntry::Revolve { id } | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet { id } | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
                | TimelineEntry::MeshGenerateRegions {id}
                | TimelineEntry::MeshRegenerateRegions {id}
                | TimelineEntry::MeshCombineRegions {id}
                | TimelineEntry::MeshSplitRegion {id}
                | TimelineEntry::MeshCreateRegion {id}
                | TimelineEntry::MeshReassignTriangles {id}
                | TimelineEntry::MeshAssignSurface {id}
                | TimelineEntry::MeshRefitRegions {id}
                | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id, .. } => {
                let Some(f) = scene.features.get(id) else { continue };
                if f.data.id != *id || serde_json::to_value(entry).map_err(invalid)? != serde_json::to_value(f.data.timeline_entry()).map_err(invalid)? {
                    return Err(invalid("Invalid feature identity"));
                }
            }
            TimelineEntry::Branch { .. } => {}
        }
    }
    Ok(())
}
fn remap(value: &mut serde_json::Value, old: &str, new: &str) {
    match value {
        serde_json::Value::Object(map) => {
            // Migrate saved operations and timeline entries only. Live requests use the new names.
            if map.get("type").and_then(|v| v.as_str()) == Some("meshFitCurvedSurface2") {
                map.insert("type".into(), "meshFitCurvedSurface".into());
            }
            let region_type = match map.get("type").and_then(|v| v.as_str()) {
                Some("meshFaceGroups") => Some("meshRegions"),
                Some("meshGenerateFaceGroups") => Some("meshGenerateRegions"),
                Some("meshRegenerateFaceGroups") => Some("meshRegenerateRegions"),
                Some("meshCombineFaceGroups") => Some("meshCombineRegions"),
                Some("meshSplitFaceGroup") => Some("meshSplitRegion"),
                Some("meshCreateFaceGroup") => Some("meshCreateRegion"),
                Some("meshRefitFaceGroups") => Some("meshRefitRegions"),
                Some("meshRemoveFaceGroups") => Some("meshRemoveRegions"),
                Some("meshAssignSurface") => Some("meshAssignSurface"),
                Some("meshReassignTriangles") => Some("meshReassignTriangles"),
                _ => None,
            };
            if let Some(kind) = region_type {
                map.insert("type".into(), kind.into());
                if let Some(inputs) = map.get_mut("inputs").and_then(|v| v.as_object_mut()) {
                    if let Some(ids) = inputs.remove("groups") {
                        inputs.entry("regions").or_insert(ids);
                    }
                }
            }
            let entries = std::mem::take(map);
            for (mut key, mut value) in entries {
                if matches!(key.as_str(), "sceneId" | "scene_id") && value.as_str() == Some(old) {
                    value = serde_json::Value::String(new.into());
                } else {
                    remap(&mut value, old, new);
                }
                if key.starts_with(&format!("{old}:origin:")) {
                    key = format!("{new}{}", &key[old.len()..]);
                }
                map.insert(key, value);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                remap(item, old, new);
            }
        }
        serde_json::Value::String(s) if s.starts_with(&format!("{old}:origin:")) => {
            *s = format!("{new}{}", &s[old.len()..]);
        }
        _ => {}
    }
}
fn remapped<T: serde::de::DeserializeOwned>(bytes: &[u8], old: &str, new: &str) -> Result<T> {
    let mut value: serde_json::Value = parse(bytes)?;
    remap(&mut value, old, new);
    serde_json::from_value(value).map_err(invalid)
}
impl Engine {
    fn archive_thumbnail(&self, id: &str, presentation: Option<&str>) -> Result<Vec<u8>> {
        let scene = self.scene(id)?;
        let materials = self.material_map(scene);
        let default = &self.timelines[id].default_material;
        let status = self.timeline_status(id)?;
        crate::capture::thumbnail(
            scene,
            presentation,
            status.tessellated_sources.into_iter().chain(status.oriented_sources),
            |body| self.artifacts.proxy(body, body.reference.clone(), body.revision.to_string()),
            |id| &materials.get(id).copied().unwrap_or(default).appearance,
        )
    }

    fn archive_cache_budget(&self) -> usize {
        let budget = self.artifacts.document_budget();
        // WASM also needs space for the document, parser and staged engine.
        if cfg!(target_os = "emscripten") { budget.min(64 * 1024 * 1024) } else { budget }
    }

    fn archive_cache(&self, doc: &branches::DocumentTimeline, source_hash: String,
        presentation: Option<String>, limit: usize) -> Result<BTreeMap<String, Vec<u8>>>
    {
        let geometry = RefCell::new(Geometry::default());
        let geometry_bytes = Cell::new(0);
        let mut evaluation = Evaluation {
            source_hash, presentation,
            branches: doc.branches.iter().map(|(key, branch)| (key.clone(), SavedHistory {
                branch, artifacts: &self.artifacts, geometry: &geometry, geometry_bytes: &geometry_bytes,
            })).collect(),
        };
        let mut writer = CacheWriter { bytes: Vec::new(), geometry_bytes: &geometry_bytes, limit };
        let encoded = serde_json::to_writer_pretty(&mut writer, &evaluation).and_then(|_| {
            let scene = std::mem::take(&mut writer.bytes);
            writer.limit -= scene.len();
            serde_json::to_writer_pretty(&mut writer, &geometry.borrow().references)?;
            Ok(scene)
        });
        match encoded {
            Ok(scene) => {
                let mut files = geometry.take().files;
                files.insert("scene.json".into(), scene);
                files.insert("references.json".into(), writer.bytes);
                Ok(files)
            }
            Err(error) if error.io_error_kind() == Some(std::io::ErrorKind::WriteZero) => {
                // Incomplete histories cannot be restored. Keep presentation
                // with the source and let the normal replay path rebuild it.
                evaluation.branches.clear();
                Ok(BTreeMap::from([("scene.json".into(), json(&evaluation)?)]))
            }
            Err(error) => Err(invalid(error)),
        }
    }

    pub(super) fn save_archive(&mut self, input: SaveScene) -> Result<SavedArchive> {
        self.trim_cache();
        let result = self.write_archive(input);
        self.trim_cache();
        result
    }

    fn write_archive(&mut self, input: SaveScene) -> Result<SavedArchive> {
        self.scene(&input.scene_id)?;
        let doc = self.timelines[&input.scene_id].clone();
        let scene = &doc.branches[&doc.active].scene;
        let mut cursors: BTreeMap<_, _> = doc
            .branches
            .iter()
            .map(|(id, b)| (id.clone(), b.cursor))
            .collect();
        let cursor = if let Some(edit) = self.sketch_edits.get(&input.scene_id) {
            edit.previous_view
                .as_ref()
                .map_or(scene.timeline.len(), |s| s.timeline.len())
        } else {
            self.timeline_views
                .get(&input.scene_id)
                .map_or(scene.timeline.len(), |s| s.timeline.len())
        };
        cursors.insert(doc.active.clone(), cursor);
        let mut features: BTreeMap<_, _> = doc
            .branches
            .values()
            .flat_map(|b| {
                b.scene
                    .features
                    .iter()
                    .map(|(id, f)| (id.clone(), f.data.clone()))
            })
            .collect();
        for (id, operation) in &doc.operations {
            if let Some(f) = features.get_mut(id) {
                f.operation = operation.clone();
            }
        }
        let live_imports: BTreeSet<_> = doc.branches.values().flat_map(|branch|
            branch.info.entries.iter().filter_map(|entry| match entry {
                TimelineEntry::MeshImport{id} | TimelineEntry::ImportSolid {id} => Some(id.as_str()), _ => None,
            })).collect();
        features.retain(|id, feature| !matches!(feature.operation, Operation::MeshImport{..} | Operation::ImportSolid {..})
            || live_imports.contains(id.as_str()));
        let document = Document {
            cam: (*doc.cam).clone(),
            format: "pamatcad".into(),
            format_version: FORMAT_VERSION,
            face_naming_version: NAMING_VERSION,
            face_definitions: doc.branches.values().flat_map(|b| b.scene.face_topology.definitions.clone()).collect(),
            editor_version: VERSION.into(),
            engine_fingerprint: FINGERPRINT.into(),
            scene: scene.data.clone(),
            next_id: self.next_id,
            next_revision: self.next_revision,
            parameters: doc.parameters.clone(),
            features,
            branches: doc
                .branches
                .iter()
                .map(|(id, b)| (id.clone(), b.info.clone()))
                .collect(),
            default_material: doc.default_material.clone(),
            materials: doc.materials.clone(),
            metadata: doc.metadata.clone(),
            body_numbers: doc.body_numbers.clone(),
            surface_numbers: doc.surface_numbers.clone(),
            active_branch: doc.active.clone(),
            cursors,
        };
        let source = json(&document)?;
        let sketches = json(
            &doc.sketches
                .iter()
                .map(|(id, s)| (id.clone(), s.saved_definition()))
                .collect::<BTreeMap<_, _>>(),
        )?;
        let source_hash = hash(&[source.as_slice(), sketches.as_slice()].concat());
        let thumbnail = self.archive_thumbnail(&input.scene_id, input.presentation.as_deref())?;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        let members = BTreeMap::from([
            ("document.json".into(), source),
            ("sketches.json".into(), sketches),
            ("thumbnail.png".into(), thumbnail.clone()),
        ]);
        let total_size = Cell::new(0u64);
        let mut write_member = |path, bytes: &[u8]| -> Result<()> {
            total_size.set(total_size.get().checked_add(bytes.len() as u64)
                .filter(|total| *total <= MAX_ARCHIVE)
                .ok_or_else(|| invalid("Document archive is too large"))?);
            zip.start_file(path, options).map_err(invalid)?;
            zip.write_all(bytes).map_err(invalid)?;
            Ok(())
        };
        for (path, bytes) in members {
            write_member(path, &bytes)?;
        }
        let mut written_imports = BTreeSet::new();
        for feature in document.features.values() {
            if let Some((hash,asset))=feature.operation.mesh_asset(){
                let path=format!("imports/{hash}.mesh");
                if written_imports.insert(path.clone()){write_member(path,&asset.encode())?;}
                continue;
            }
            let Operation::ImportSolid {inputs} = &feature.operation else { continue };
            let Some(bytes) = &inputs.source else { continue };
            let path = inputs.archive_path();
            if written_imports.insert(path.clone()) {
                write_member(path, bytes)?;
            }
        }
        let remaining = (MAX_ARCHIVE - total_size.get()) as usize;
        let cache = self.archive_cache(&doc, source_hash, input.presentation, self.archive_cache_budget().min(remaining))?;
        for (path, bytes) in cache {
            write_member(path, &bytes)?;
        }
        let bytes = zip.finish().map_err(invalid)?.into_inner();
        Ok(SavedArchive {
            file: EncodedFile {
                media_type: "application/vnd.pamatcad+zip".into(),
                base64: STANDARD.encode(bytes),
            },
            thumbnail: EncodedFile {
                media_type: "image/png".into(),
                base64: STANDARD.encode(thumbnail),
            },
            name: scene.data.name.clone(),
        })
    }
    pub(super) fn open_archive(&mut self, input: OpenScene, progress: Option<super::OpenProgress>) -> Result<OpenedArchive> {
        if input.base64.len() as u64 > MAX_ARCHIVE * 4 / 3 + 8 {
            return Err(invalid("Document archive is too large"));
        }
        let bytes = STANDARD.decode(input.base64).map_err(invalid)?;
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(invalid)?;
        if zip.len() > 100_000 {
            return Err(invalid("Too many archive entries"));
        }
        // Inspect ZIP metadata before inflating any optional data. Keep
        // validation of all names and declared sizes even for skipped members.
        let mut names = BTreeSet::new();
        let mut total = 0u64;
        let mut cache_size = 0u64;
        for i in 0..zip.len() {
            let member = zip.by_index(i).map_err(invalid)?;
            if member.is_dir() {
                continue;
            }
            let path = member.name().to_owned();
            total = total
                .checked_add(member.size())
                .ok_or_else(|| invalid("Archive size overflow"))?;
            if total > MAX_ARCHIVE
                || path.starts_with('/')
                || path.split('/').any(|p| p == "..")
                || !names.insert(path.clone())
            {
                return Err(invalid("Invalid archive members"));
            }
            if cache_member(&path) {
                cache_size += member.size();
            }
        }
        let skip_cache = cache_size > self.archive_cache_budget() as u64;
        let mut files = BTreeMap::new();
        let mut saved_view = None;
        for i in 0..zip.len() {
            let mut member = zip.by_index(i).map_err(invalid)?;
            if member.is_dir() { continue; }
            let path = member.name().to_owned();
            if skip_cache && cache_member(&path) {
                if path == "scene.json" {
                    // Older files embed the view in the cache. Stream past
                    // unknown fields without allocating a checkpoint tree.
                    #[derive(Deserialize)]
                    struct View { presentation: Option<String> }
                    let limit = member.size();
                    let reader = std::io::BufReader::new(member.take(limit));
                    saved_view = serde_json::from_reader::<_, View>(reader).ok().and_then(|v| v.presentation);
                }
                continue;
            }
            let mut data = Vec::new();
            let declared = member.size();
            member
                .by_ref()
                .take(declared + 1)
                .read_to_end(&mut data)
                .map_err(invalid)?;
            if data.len() as u64 != member.size() {
                return Err(invalid("Truncated archive member"));
            }
            files.insert(path, data);
        }
        let source = files
            .get("document.json")
            .ok_or_else(|| invalid("Missing document.json"))?;
        let sketches = files
            .get("sketches.json")
            .ok_or_else(|| invalid("Missing sketches.json"))?;
        // Remap the archive before typed decoding so older operation names stay out of the API.
        let mut raw: serde_json::Value = parse(source)?;
        let old = raw["scene"]["id"].as_str().ok_or_else(|| invalid("Missing scene ID"))?.to_owned();
        let next_id = raw["nextId"].as_u64().ok_or_else(|| invalid("Missing next ID"))?;
        let mut staged = Engine {
            next_id: self.next_id.max(next_id),
            glyph_cache: self.glyph_cache.clone(),
            ..Engine::default()
        };
        let id = staged.id("scene");
        remap(&mut raw, &old, &id);
        let mut document: Document = serde_json::from_value(raw).map_err(invalid)?;
        if document.format != "pamatcad" || document.format_version != FORMAT_VERSION {
            return Err(invalid("Unsupported PamatCAD file schema"));
        }
        if !files
            .get("thumbnail.png")
            .is_some_and(|b| b.starts_with(b"\x89PNG\r\n\x1a\n"))
        {
            return Err(invalid("Missing PNG thumbnail"));
        }
        if document.face_naming_version != NAMING_VERSION {
            return Err(invalid("Unsupported face naming version"));
        }
        let current = document.editor_version == VERSION && document.engine_fingerprint == FINGERPRINT;
        staged.next_revision = self.next_revision.max(document.next_revision);
        document.scene.id = id.clone();
        let mut import_sources = BTreeMap::<String, Option<std::sync::Arc<[u8]>>>::new();
        let mut imports_valid = true;
        let mut mesh_sources=BTreeMap::new();
        for feature in document.features.values_mut() {
            if let Operation::MeshImport{inputs,..}=&mut feature.operation{
                if let Some(key)=&inputs.asset{
                    inputs.source=mesh_sources.entry(key.clone()).or_insert_with(||files.get(&format!("imports/{key}.mesh")).filter(|b|hash(b)==*key)
                        .and_then(|b|crate::model::mesh::MeshAsset::decode(b).ok()).map(std::sync::Arc::new)).clone();
                }
                imports_valid &= inputs.source.is_some();
                continue;
            }
            let Operation::ImportSolid {inputs} = &mut feature.operation else { continue };
            if inputs.asset.len() == 64 && inputs.asset.bytes().all(|byte|
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            {
                let path = inputs.archive_path();
                inputs.source = import_sources.entry(path.clone()).or_insert_with(|| {
                    files.get(&path).filter(|bytes| !bytes.is_empty() && hash(bytes) == inputs.asset)
                        .map(|bytes| std::sync::Arc::from(bytes.as_slice()))
                }).clone();
            }
            imports_valid &= inputs.source.is_some();
        }
        let saved_sketches: BTreeMap<String, SavedSketch> = remapped(sketches, &old, &id)?;
        validate_definitions(&document.face_definitions)?;
        let definitions: BTreeMap<String, Sketch> = saved_sketches
            .into_iter()
            .map(|(key, s)| Ok((key, s.restore(staged.glyph_cache.clone(), false)?)))
            .collect::<Result<_>>()?;
        if !document.branches.contains_key(&document.active_branch) {
            return Err(invalid("Missing active branch"));
        }
        let mut base = Scene::new(
            id.clone(),
            document.scene.name.clone(),
            document.scene.units,
        );
        base.data = document.scene.clone();
        staged.scenes.insert(id.clone(), base.clone());
        let mut timeline = branches::DocumentTimeline::new(base.clone());
        timeline.active = document.active_branch.clone();
        timeline.parameters = document.parameters.clone();
        timeline.sketches = definitions;
        timeline.operations = document
            .features
            .iter()
            .map(|(key, f)| (key.clone(), f.operation.clone()))
            .collect();
        document.default_material.validate()?;
        for material in document.materials.values() { material.validate()?; }
        timeline.default_material = document.default_material;
        timeline.materials = document.materials;
        timeline.metadata = document.metadata;
        for (kind, numbers) in [("body", &document.body_numbers), ("surface", &document.surface_numbers)] {
            let unique: BTreeSet<_> = numbers.values().copied().collect();
            if !unique.into_iter().eq(1..=numbers.len()) {
                return Err(invalid(format!("Invalid {kind} numbers")));
            }
        }
        timeline.body_numbers = document.body_numbers;
        timeline.surface_numbers = document.surface_numbers;
        timeline.number_outputs(document.features.values());
        timeline.cam = std::rc::Rc::new(document.cam);
        timeline.branches.clear();
        for (key, info) in &document.branches {
            if info.id != *key
                || info
                    .parent
                    .as_ref()
                    .is_some_and(|parent| !document.branches.contains_key(parent))
            {
                return Err(invalid("Invalid branch identity"));
            }
            let mut scene = base.clone();
            scene.parameters = document.parameters.clone();
            scene.timeline = info.entries.clone();
            for entry in &scene.timeline {
                match entry {
                    TimelineEntry::Sketch { id } => {
                        if let Some(sketch) = timeline.sketches.get(id) {
                            scene.sketches.insert(id.clone(), sketch.clone());
                        }
                    }
                    TimelineEntry::Extrude { id } | TimelineEntry::Revolve { id } | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet { id } | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
                        | TimelineEntry::MeshGenerateRegions {id}
                        | TimelineEntry::MeshRegenerateRegions {id}
                        | TimelineEntry::MeshCombineRegions {id}
                        | TimelineEntry::MeshSplitRegion {id}
                        | TimelineEntry::MeshCreateRegion {id}
                        | TimelineEntry::MeshReassignTriangles {id}
                        | TimelineEntry::MeshAssignSurface {id}
                        | TimelineEntry::MeshRefitRegions {id}
                        | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id, .. } => {
                        if let Some(feature) = document.features.get(id) {
                            scene.features.insert(id.clone(), Rc::new(StoredFeature {
                                intersection: None,
                                tool_revision: 0,
                                pattern_tools: vec![],
                                data: feature.clone(),
                                faces_by_body: BTreeMap::new(),
                                fillet_faces: BTreeMap::new(),
                                chamfer_faces: BTreeMap::new(),
                            }));
                        }
                    }
                    TimelineEntry::Branch { id } => {
                        if !document.branches.contains_key(id) {
                            return Err(invalid("Missing branch entry"));
                        }
                    }
                }
            }
            validate_scene(&scene)?;
            let cursor = *document.cursors.get(key).unwrap_or(&scene.timeline.len());
            if cursor > scene.timeline.len() {
                return Err(invalid("Invalid saved timeline cursor"));
            }
            timeline.branches.insert(
                key.clone(),
                branches::Branch {
                    info: info.clone(),
                    scene,
                    history: Default::default(),
                    cursor,
                },
            );
        }
        staged.timelines.insert(id.clone(), timeline);
        let expected = hash(&[source.as_slice(), sketches.as_slice()].concat());
        let evaluation = files
            .get("scene.json")
            .and_then(|b| remapped::<Evaluation>(b, &old, &id).ok());
        let presentation = evaluation
            .as_ref()
            .and_then(|e| e.presentation.as_ref())
            .or(saved_view.as_ref())
            .and_then(|text| {
                let mut value: serde_json::Value = serde_json::from_str(text).ok()?;
                remap(&mut value, &old, &id);
                serde_json::to_string(&value).ok()
            });
        let archive_profile = std::env::var_os("PAMATCAD_ARCHIVE_PROFILE")
            .map(|_| std::time::Instant::now());
        let mut restored = false;
        let needs_fillet_references = staged.timelines[&id].operations.values().any(|operation|
            matches!(operation, Operation::Fillet { inputs, .. } if inputs.edges.iter().any(|e| e.faces.is_empty())));
        let needs_projection_references = staged.timelines[&id].sketches.values().any(|sketch|
            sketch.projections.values().any(|p| p.faces.is_empty() && matches!(p.source, ProjectionSource::Edge(_) | ProjectionSource::Vertex(_))));
        if imports_valid && (current || needs_fillet_references || needs_projection_references)
            && evaluation
                .as_ref()
                .is_some_and(|e| e.source_hash == expected)
        {
            let refs: Result<BTreeMap<String, String>> = files
                .get("references.json")
                .ok_or_else(|| invalid("Missing references.json"))
                .and_then(|b| parse(b));
            if let (Some(evaluation), Ok(references)) = (evaluation, refs) {
                // Decode everything before replacing any branch or checkpoint.
                // A rolled-back branch can have valid results beyond its display cursor.
                let total = evaluation.branches.values().map(|states| states.len().saturating_sub(1)).sum();
                let mut shapes = BTreeMap::new();
                let mut meshes = BTreeMap::new();
                // Saved checkpoints repeat unchanged sketch definitions. Reuse an
                // evaluation only when the entire remapped definition matches.
                let mut sketches = BTreeMap::new();
                let mut step = 0;
                let decoded: Result<BTreeMap<String, Vec<Scene>>> = evaluation
                    .branches
                    .into_iter()
                    .map(|(key, states)| {
                        let branch = staged.timelines[&id].branches.get(&key)
                            .ok_or_else(|| invalid("Unexpected evaluated branch"))?;
                        let limit = branch.info.entries.len().min(states.len().saturating_sub(1)).max(branch.cursor);
                        let mut scenes: Vec<Scene> = Vec::new();
                        for saved in states.into_iter().take(limit + 1) {
                            // Each branch starts with an empty checkpoint.
                            if !scenes.is_empty() {
                                step += 1;
                                if let Some(report) = &progress {
                                    report(None, step, total);
                                }
                            }
                            let restored = saved.restore(&document.scene, &staged, &files, &references,
                                &document.face_definitions, &mut shapes, &mut meshes, &mut sketches).and_then(|mut scene| {
                                for (feature_id, feature) in &mut scene.features {
                                    if let Operation::IntersectSketch { inputs } = &feature.data.operation {
                                        let before = scenes.last().ok_or_else(|| invalid("Missing intersection inputs"))?;
                                        let geometry = match before.features.get(feature_id) {
                                            Some(previous) => previous.intersection.clone(),
                                            None => Some(crate::sketch::intersect::IntersectionGeometry::build(inputs, before)?),
                                        };
                                        Rc::make_mut(feature).intersection = geometry;
                                    }
                                    Rc::make_mut(feature).data.operation.restore_regions(scenes.last(), feature_id)?;
                                    if let Operation::MeshScale { inputs, resolved: Some(matrix), .. } = &mut Rc::make_mut(feature).data.operation {
                                        if matches!(inputs.multiplier, MeshScaleMultiplier::Independent { .. }) {
                                            let before = scenes.last().ok_or_else(|| invalid("Missing scale input"))?;
                                            inputs.output = match before.features.get(feature_id).map(|f| &f.data.operation) {
                                                Some(Operation::MeshScale { inputs, .. }) => inputs.output.clone(),
                                                _ => before.mesh_bodies().remove(&inputs.body.id)
                                                    .ok_or_else(|| invalid("Missing scale input"))?.scaled_asset(*matrix)?,
                                            };
                                        }
                                    }
                                    if let Operation::MeshImport{inputs,..}=&mut Rc::make_mut(feature).data.operation {
                                        inputs.source=inputs.asset.as_ref().and_then(|key|mesh_sources.get(key)).cloned().flatten();
                                    }
                                }
                                let index = scenes.len();
                                if scene.timeline.len() != index || scene.timeline.iter().zip(&branch.info.entries).any(|(a,b)| a.id() != b.id()) {
                                    return Err(invalid("Incomplete saved checkpoints"));
                                }
                                if let Some(entry) = scene.timeline.last() {
                                    let has_output = match entry {
                                        TimelineEntry::Branch { .. } => true,
                                        TimelineEntry::Sketch { id } => scene.sketches.contains_key(id),
                                        _ => scene.features.contains_key(entry.id()),
                                    };
                                    if !has_output && !branch.info.diagnostics.iter().any(|d|
                                        d.feature == entry.id() && matches!(d.kind.as_str(), "failed" | "blocked")
                                    ) {
                                        return Err(invalid("Missing evaluated output without a feature diagnostic"));
                                    }
                                }
                                if let Some(before) = scenes.last() {
                                    if named_boundary(before, &scene)?.bindings != scene.face_topology.bindings {
                                        return Err(invalid("Saved face naming does not match the evaluated topology"));
                                    }
                                }
                                Ok(scene)
                            });
                            match restored {
                                Ok(scene) => scenes.push(scene),
                                // Recover references only from the verified prefix. A later
                                // incompatible checkpoint must not invalidate earlier evidence.
                                Err(_) if needs_projection_references && !scenes.is_empty() => break,
                                Err(error) => return Err(error),
                            }
                        }
                        if scenes.is_empty() || (scenes.len() != limit + 1
                            && !needs_projection_references && branch.info.state != BranchState::Stale)
                        {
                            return Err(invalid("Incomplete saved checkpoints"));
                        }
                        Ok((key, scenes))
                    })
                    .collect();
                if archive_profile.is_some() {
                    if let Err(error) = &decoded {
                        eprintln!("PAMATCAD_ARCHIVE_PROFILE cache rejected: {}", error.message);
                    }
                }
                if let Ok(decoded) = decoded {
                    // Early fillet edits persisted numbered picks but kept their
                    // input geometry in the evaluated checkpoints. Bind those
                    // picks against the exact saved revision, never a new BREP's
                    // numbering. Geometry and face history above are validated
                    // even when an engine change requires rebuilding the model.
                    if needs_fillet_references {
                        for (feature, operation) in &mut staged.timelines.get_mut(&id).unwrap().operations {
                            let Operation::Fillet { inputs, .. } = operation else { continue };
                            for selected in inputs.edges.iter_mut().filter(|e| e.faces.is_empty()) {
                                let mut recovered: Option<Vec<FaceRef>> = None;
                                for states in decoded.values() {
                                    for pair in states.windows(2).filter(|pair| pair[1].timeline.last().is_some_and(|e| e.id() == feature)) {
                                        let mut candidate = selected.clone();
                                        if candidate.bind(&pair[0]).is_err() { continue; }
                                        if recovered.as_ref().is_some_and(|faces| faces.len() != candidate.faces.len() || faces.iter().any(|face| !candidate.faces.contains(face))) {
                                            return Err(invalid("Saved fillet edge references conflict between branches"));
                                        }
                                        recovered = Some(candidate.faces);
                                    }
                                }
                                if let Some(faces) = recovered { selected.faces = faces; }
                            }
                        }
                    }
                    if needs_projection_references {
                        for (sketch_id, sketch) in &mut staged.timelines.get_mut(&id).unwrap().sketches {
                            for projection in sketch.projections.values_mut().filter(|p| p.faces.is_empty() && matches!(p.source, ProjectionSource::Edge(_) | ProjectionSource::Vertex(_))) {
                                let mut recovered: Option<Vec<FaceRef>> = None;
                                for states in decoded.values() {
                                    for pair in states.windows(2).filter(|pair| pair[1].timeline.last().is_some_and(|e| e.id() == sketch_id)) {
                                        let mut faces = vec![];
                                        if pair[0].projection_geometry(&projection.source, &mut faces, sketch.frame).is_err() { continue; }
                                        if recovered.as_ref().is_some_and(|old| old.len() != faces.len() || old.iter().any(|face| !faces.contains(face))) {
                                            return Err(invalid("Saved projection references conflict between branches"));
                                        }
                                        recovered = Some(faces);
                                    }
                                }
                                if let Some(faces) = recovered { projection.faces = faces; }
                            }
                        }
                    }
                    if current && !needs_fillet_references && !needs_projection_references && decoded.len() == document.branches.len() {
                        let original = staged.timelines[&id].clone();
                        let mut histories = BTreeMap::new();
                        for (key, scenes) in decoded {
                            staged.histories.remove(&id);
                            staged.timelines.get_mut(&id).unwrap().active = key.clone();
                            // A failed first feature has only the empty checkpoint.
                            staged.scenes.insert(id.clone(), scenes[0].clone());
                            for scene in scenes.into_iter().skip(1) {
                                staged.scenes.insert(id.clone(), scene);
                                staged.checkpoint(&id)?;
                            }
                            if original.branches[&key].info.entries.is_empty() {
                                staged
                                    .scenes
                                    .insert(id.clone(), original.branches[&key].scene.clone());
                            }
                            histories.insert(
                                key,
                                (
                                    staged.scenes[&id].clone(),
                                    staged.histories.remove(&id).unwrap_or_default(),
                                ),
                            );
                        }
                        staged.timelines.insert(id.clone(), original);
                        for (key, (scene, history)) in histories {
                            let b = staged
                                .timelines
                                .get_mut(&id)
                                .unwrap()
                                .branches
                                .get_mut(&key)
                                .unwrap();
                            let mut full = b.scene.clone();
                            for object in scene.removed_objects() { full.sketches.remove(object); }
                            full.data.construction = scene.data.construction;
                            full.bodies = scene.bodies;
                            full.features.extend(scene.features);
                            full.sketches.extend(scene.sketches);
                            full.face_successors = scene.face_successors;
                            full.face_topology = scene.face_topology;
                            b.scene = full;
                            if history.through() < b.info.entries.len() && b.info.state != BranchState::Failed {
                                b.info.state = BranchState::Stale;
                            }
                            b.history = history;
                        }
                        restored = true;
                    }
                }
            }
        }
        if !restored {
            staged.histories.clear();
            let total = staged.timelines[&id].branches.values().map(|branch| branch.cursor).sum();
            super::parameters::evaluate_parameters(
                &id,
                &mut staged.timelines.get_mut(&id).unwrap().parameters,
            )?;
            let mut step = 0;
            let mut replay_step = |entry: &TimelineEntry| {
                step += 1;
                if let Some(report) = &progress {
                    // Use the protocol's type tag, including its multiword command names.
                    let value = serde_json::to_value(entry).unwrap_or_default();
                    report(Some(value["type"].as_str().unwrap_or("")), step, total);
                }
            };
            for key in document.branches.keys() {
                let definitions = staged.branch_definitions(&id, key)?;
                let cursor = staged.timelines[&id].branches[key].cursor;
                let (mut rebuilt, mut report) = staged.evaluate_timeline_with_progress(
                    &id, key, &definitions, cursor, Some(0), None, &[], &mut replay_step,
                )?;
                // Preserve known diagnostics beyond a deliberately saved historical cursor.
                report.diagnostics.extend(document.branches[key].diagnostics.iter().filter(|d|
                    definitions.timeline.iter().position(|e| e.id() == d.feature).is_some_and(|i| i >= cursor)
                ).cloned());
                staged.publish_branch_result(&id, key, &definitions, &mut rebuilt, &report);
            }
        }
        if let Some(started) = archive_profile {
            eprintln!("PAMATCAD_ARCHIVE_PROFILE {} {:.3}", if restored { "cached" } else { "rebuilt" },
                started.elapsed().as_secs_f64() * 1000.0);
        }
        let active = document.active_branch;
        staged.timelines.get_mut(&id).unwrap().active = active.clone();
        let branch = staged.timelines[&id].branches[&active].clone();
        staged.scenes.insert(id.clone(), branch.scene.clone());
        staged.histories.insert(id.clone(), branch.history);
        let cursor = staged.timelines[&id].branches[&active].cursor;
        staged.timeline_views.remove(&id);
        if cursor < branch.scene.timeline.len() || branch.info.diagnostics.iter().any(|d| matches!(d.kind.as_str(), "failed" | "blocked")) {
            let view = staged.checkpoint_scene(&id, cursor)?;
            staged.timeline_views.insert(id.clone(), view);
        }
        // Earlier previews were RGB PNGs with a baked-in background. Refresh
        // Home from the restored scene without rewriting the source archive.
        // Preview failures must never prevent an otherwise valid open.
        let embedded = &files["thumbnail.png"];
        let refreshed = if embedded.get(25) == Some(&2) { // IHDR color type: truecolor
            staged.archive_thumbnail(&id, presentation.as_deref()).ok()
        } else {
            None
        };
        self.next_id = staged.next_id;
        self.next_revision = staged.next_revision;
        self.scenes.extend(std::mem::take(&mut staged.scenes));
        self.timelines.extend(std::mem::take(&mut staged.timelines));
        self.histories.extend(std::mem::take(&mut staged.histories));
        self.timeline_views
            .extend(std::mem::take(&mut staged.timeline_views));
        self.adopt_artifacts(&mut staged);
        Ok(OpenedArchive {
            scene: document.scene,
            presentation,
            rebuilt: !restored,
            thumbnail: EncodedFile {
                media_type: "image/png".into(),
                base64: STANDARD.encode(refreshed.as_ref().unwrap_or(embedded)),
            },
        })
    }
}

fn validate_definitions(definitions: &BTreeMap<String, FaceDefinition>) -> Result<()> {
    let mut pending = BTreeMap::new();
    for (key, definition) in definitions {
        if *key != definition.key() { return Err(invalid("Invalid face definition checksum")); }
        let dependencies: BTreeSet<String> = match definition {
            FaceDefinition::Loft { first, last, .. } => [first,last].into_iter().filter_map(|profile| match profile {
                crate::model::face_identity::FaceProfile::Face { key } => Some(key.clone()),
                _ => None,
            }).collect(),
            FaceDefinition::Generated {profile: crate::model::face_identity::FaceProfile::Face{key},..} => BTreeSet::from([key.clone()]),
            FaceDefinition::Shell {supports,..} | FaceDefinition::Fillet {supports,..} | FaceDefinition::Chamfer {supports,..} => supports.iter().cloned().collect(),
            FaceDefinition::Boolean {source,..} => BTreeSet::from([source.clone()]),
            FaceDefinition::GeneratedPart {parent,..} => BTreeSet::from([parent.clone()]),
            FaceDefinition::Derived {parents,boundary,..} => parents.iter().chain(boundary.iter().flatten().flatten()).cloned().collect(),
            _ => BTreeSet::new(),
        };
        if dependencies.iter().any(|d| !definitions.contains_key(d)) { return Err(invalid("Missing face ancestry definition")); }
        pending.insert(key.clone(), dependencies);
    }
    while !pending.is_empty() {
        let ready: BTreeSet<_> = pending.iter().filter(|(_,deps)| deps.is_empty()).map(|(key,_)| key.clone()).collect();
        if ready.is_empty() { return Err(invalid("Cyclic face ancestry")); }
        pending.retain(|key,deps| { deps.retain(|d| !ready.contains(d)); !ready.contains(key) });
    }
    Ok(())
}

// Reconstruct names from validated saved BREP/history without recomputing shapes.
// This also verifies fast-load bindings against their actual generating slots.
fn named_boundary(before: &Scene, after: &Scene) -> Result<FaceTopology> {
    let Some(TimelineEntry::Extrude{id} | TimelineEntry::Revolve{id} | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet{id} | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
        | TimelineEntry::MeshGenerateRegions {id}
        | TimelineEntry::MeshRegenerateRegions {id}
        | TimelineEntry::MeshCombineRegions {id}
        | TimelineEntry::MeshSplitRegion {id}
        | TimelineEntry::MeshCreateRegion {id}
        | TimelineEntry::MeshReassignTriangles {id}
        | TimelineEntry::MeshAssignSurface {id}
        | TimelineEntry::MeshRefitRegions {id}
        | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id}) = after.timeline.last() else {
        return Ok(before.face_topology.clone());
    };
    let Some(stored) = after.features.get(id) else { return Ok(before.face_topology.clone()) };
    let mut feature = stored.data.clone();
    feature.operation = before.bind_faces(feature.operation)?;
    let bodies = stored.faces_by_body.iter().map(|(id,groups)| {
        let mut body = after.bodies.get(id).ok_or_else(||invalid("Missing saved feature output"))?.clone();
        body.shape.profile_slots = groups.clone();
        body.shape.fillet_faces = stored.fillet_faces.get(id).cloned().unwrap_or_default();
        body.shape.chamfer_faces = stored.chamfer_faces.get(id).cloned().unwrap_or_default();
        Ok(body)
    }).collect::<Result<Vec<_>>>()?;
    let mut remapped = BTreeMap::new();
    for body in before.bodies.values() {
        for slot in 0..body.shape.slot_count() {
            let faces = after.face_descendants(&body.reference.id,slot..slot+1)?.into_iter().map(|(b,s)|(b.reference.id.clone(),s)).collect();
            remapped.insert((body.reference.id.clone(),slot),faces);
        }
    }
    before.face_topology.updated(before,&feature,&bodies,&remapped)
}
