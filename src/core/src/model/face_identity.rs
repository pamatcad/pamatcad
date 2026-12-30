//! Semantic names are independent of body ownership and kernel enumeration.
use super::{Body, Scene};
use crate::{
    error::{CoreError, ErrorCode, Result},
    protocol::*,
    sketch::Boundary,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) const NAMING_VERSION: u32 = 1;
pub(crate) type Location = (String, usize);
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum FaceProfile {
    Tip { end: bool },
    Region { sketch: String, region: String },
    Face { key: String },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum GeneratedFaceRole {
    StartCap,
    EndCap1,
    EndCap2,
    SharedStart,
    Side1 { boundary: String },
    Side2 { boundary: String },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum FaceDefinition {
    Helical { feature: String, surface: String },
    Support {
        feature: String, slot: usize, count: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        piece: Option<String>,
    },
    Imported { feature: String, body: String, slot: usize },
    Loft { feature: String, first: FaceProfile, last: FaceProfile, panel: Option<usize>, panels: usize },
    Pattern { feature: String, origin: String },
    Fillet { feature: String, corner: bool, supports: Vec<String> },
    Chamfer { feature: String, corner: bool, supports: Vec<String> },
    Shell { feature: String, transition: bool, supports: Vec<String> },
    Boolean { feature: String, source: String },
    SplitBody { feature: String, piece: String, cutter: usize },
    Generated {
        feature: String,
        profile: FaceProfile,
        role: GeneratedFaceRole,
    },
    GeneratedPart {
        feature: String,
        parent: String,
        partition: String,
    },
    Derived {
        feature: String,
        parents: Vec<String>,
        boundary: Vec<Vec<Vec<String>>>,
    },
}
impl FaceDefinition {
    pub(crate) fn feature(&self) -> &str {
        match self {
            Self::Helical { feature, .. } | Self::Imported { feature, .. } | Self::Support { feature, .. } | Self::Loft { feature, .. } | Self::Pattern { feature, .. } | Self::Fillet { feature, .. } | Self::Chamfer { feature, .. }
            | Self::Shell { feature, .. } | Self::SplitBody { feature, .. } | Self::Boolean { feature, .. } | Self::Generated { feature, .. }
            | Self::GeneratedPart { feature, .. }
            | Self::Derived { feature, .. } => feature,
        }
    }
    pub(crate) fn key(&self) -> String {
        format!(
            "face-v{NAMING_VERSION}-{:x}",
            Sha256::digest(serde_json::to_vec(self).expect("face definition"))
        )
    }
}
#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct FaceTopology {
    pub definitions: BTreeMap<String, FaceDefinition>,
    pub bindings: BTreeMap<String, Vec<Location>>,
}
fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::InvalidState, message)
}
fn normalize<T: Ord>(items: &mut Vec<T>) {
    items.sort();
    items.dedup();
}
// Cyclic boundary order is preserved, but neither an arbitrary first edge nor
// OCCT's wire traversal direction is an identity. Holes are unordered.
fn canonical_loop(edges: Vec<Vec<String>>) -> Vec<Vec<String>> {
    if edges.is_empty() {
        return edges;
    }
    let mut candidates = Vec::new();
    for order in [edges.clone(), edges.into_iter().rev().collect()] {
        for start in 0..order.len() {
            candidates.push(
                order[start..]
                    .iter()
                    .chain(&order[..start])
                    .cloned()
                    .collect::<Vec<_>>(),
            );
        }
    }
    candidates.into_iter().min().unwrap()
}
impl FaceTopology {
    fn insert(&mut self, definition: FaceDefinition, locations: Vec<Location>) -> Result<String> {
        let key = definition.key();
        if self.definitions.get(&key).is_some_and(|d| d != &definition) {
            return Err(invalid("Face identity collision"));
        }
        self.definitions.insert(key.clone(), definition);
        let bindings = self.bindings.entry(key.clone()).or_default();
        bindings.extend(locations);
        normalize(bindings);
        Ok(key)
    }
    pub(crate) fn aliases(&self, location: &Location) -> Vec<String> {
        self.bindings
            .iter()
            .filter(|(_, v)| v.contains(location))
            .map(|(k, _)| k.clone())
            .collect()
    }
    fn origins(&self, location: &Location) -> Vec<String> {
        self.aliases(location)
            .into_iter()
            .filter(|k| {
                matches!(
                    self.definitions.get(k),
                    Some(FaceDefinition::Helical { .. } | FaceDefinition::Imported { .. } | FaceDefinition::Support { .. } | FaceDefinition::Loft { .. } | FaceDefinition::Pattern { .. } | FaceDefinition::Generated { .. } | FaceDefinition::GeneratedPart { .. } | FaceDefinition::Fillet { .. } | FaceDefinition::Chamfer { .. } | FaceDefinition::Shell { .. } | FaceDefinition::SplitBody { .. } | FaceDefinition::Boolean { .. })
                )
            })
            .collect()
    }
    pub(crate) fn resolve<'a>(
        &self,
        scene: &'a Scene,
        key: &str,
    ) -> Result<Vec<(&'a Body, usize)>> {
        let Some(locations) = self.bindings.get(key) else {
            return Err(CoreError::new(
                ErrorCode::NotFound,
                "No matching face: the referenced face is unavailable at this timeline position",
            ));
        };
        locations
            .iter()
            .map(|(owner, slot)| {
                let body = scene
                    .bodies
                    .get(owner)
                    .ok_or_else(|| invalid("Face binding has a missing body"))?;
                if body.shape.face_ids(Some(*slot..slot + 1))? != vec![*slot] {
                    return Err(invalid("Face binding is not a current selectable face"));
                }
                Ok((body, *slot))
            })
            .collect()
    }
    pub(crate) fn validate_bindings(&self, scene: &Scene) -> Result<()> {
        // The archive loader verifies the shared definitions and ancestry once.
        // Each checkpoint still has to resolve its bindings on its own bodies.
        let mut slots = BTreeMap::<&str, BTreeSet<usize>>::new();
        for (key, locations) in &self.bindings {
            let definition = self
                .definitions
                .get(key)
                .ok_or_else(|| invalid("Missing face definition"))?;
            if !scene.features.contains_key(definition.feature()) {
                return Err(invalid("Face binding precedes its producer"));
            }
            for (owner, slot) in locations {
                let selectable = match slots.entry(owner) {
                    std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                    std::collections::btree_map::Entry::Vacant(entry) => {
                        let body = scene.bodies.get(owner)
                            .ok_or_else(|| invalid("Face binding has a missing body"))?;
                        entry.insert(body.shape.face_ids(None)?.into_iter().collect())
                    }
                };
                if !selectable.contains(slot) {
                    return Err(invalid("Face binding is not a current selectable face"));
                }
            }
        }
        Ok(())
    }
    pub(crate) fn apply_delta(&mut self, before: &Self, after: &Self) {
        for (key, value) in &after.definitions {
            self.definitions.insert(key.clone(), value.clone());
        }
        for (key, value) in &after.bindings {
            if before.bindings.get(key) != Some(value) {
                self.bindings.insert(key.clone(), value.clone());
            }
        }
        for key in before.bindings.keys() {
            if !after.bindings.contains_key(key) {
                self.bindings.remove(key);
            }
        }
    }
    pub(crate) fn updated(
        &self,
        scene: &Scene,
        feature: &Feature,
        bodies: &[Body],
        remapped: &BTreeMap<Location, Vec<Location>>,
    ) -> Result<Self> {
        let mut next = self.clone();
        for locations in next.bindings.values_mut() {
            *locations = locations
                .iter()
                .flat_map(|location| {
                    remapped
                        .get(location)
                        .cloned()
                        .unwrap_or_else(|| vec![location.clone()])
                })
                .collect();
            normalize(locations);
        }
        let (profiles, double) = scene.face_profiles(&feature.operation)?;
        for body in bodies {
            if matches!(feature.operation, Operation::MeshFitFlatSurface {..} | Operation::MeshFitCurvedSurface {..} | Operation::BaseFlange {..} | Operation::EdgeFlange {..} | Operation::Bend {..} | Operation::Cutout {..} | Operation::SheetHole {..} | Operation::SheetSlot {..} | Operation::Punch {..} | Operation::SheetRectangularPattern {..} | Operation::SheetCircularPattern {..} | Operation::SheetMirror {..} | Operation::Unfold {..} | Operation::Refold {..} | Operation::ConvertToSolid {..} | Operation::SurfacePatch {..} | Operation::SurfaceExtrude {..} | Operation::SurfaceSweep {..} | Operation::SurfaceRevolve {..} | Operation::SurfaceLoft {..} | Operation::SurfaceTrim {..} | Operation::SurfaceStitch {..} | Operation::SurfaceUnstitch {..} | Operation::SurfaceMoveFaces {..} | Operation::SurfaceDeleteFaces {..} | Operation::SurfaceReverseNormals {..} | Operation::SurfaceExtend {..} | Operation::SurfaceCutByPlane {..} | Operation::SurfaceEditControlPoints {..} | Operation::SurfaceImport {..} | Operation::MembraneSlot { .. } | Operation::BranchedSlot { .. } | Operation::MembraneBottom { .. } | Operation::BranchedBottom { .. } | Operation::MembraneSide { .. } | Operation::BranchedSide { .. }) {
                // Preserve existing single-body keys. Distinguish equal face
                // slots on pieces separated by a base-plane cut.
                let slots = body.shape.face_ids(None)?;
                let count = slots.len();
                for slot in slots {
                    next.insert(FaceDefinition::Support {
                        feature: feature.id.clone(), slot, count,
                        piece: (bodies.len() > 1).then(|| body.reference.id.clone()),
                    }, vec![(body.reference.id.clone(), slot)])?;
                }
                continue;
            }
            if matches!(feature.operation, Operation::ImportSolid { .. }) {
                for slot in body.shape.face_ids(None)? {
                    let body = body.reference.id.clone();
                    next.insert(FaceDefinition::Imported {
                        feature: feature.id.clone(), body: body.clone(), slot,
                    }, vec![(body, slot)])?;
                }
                continue;
            }
            if matches!(feature.operation, Operation::Shell { .. }) {
                let owner = &body.reference.id;
                for (source, slots) in &body.shape.profile_slots {
                    let locations: Vec<_> = body.shape.face_ids(Some(slots.clone()))?.into_iter()
                        .map(|slot| (owner.clone(), slot)).collect();
                    if locations.is_empty() { continue; }
                    let supports = self.aliases(&(owner.clone(), *source));
                    if supports.is_empty() { return Err(invalid("Shell wall has no source face")); }
                    next.insert(FaceDefinition::Shell {
                        feature: feature.id.clone(), transition: false, supports,
                    }, locations)?;
                }
                // Rounded joins have no source face. Name strips from their
                // adjacent walls, then name corner patches from those strips.
                let mut missing = body.shape.face_ids(None)?.into_iter()
                    .filter(|slot| next.aliases(&(owner.clone(), *slot)).is_empty()).collect::<Vec<_>>();
                while !missing.is_empty() {
                    let mut joins = Vec::new();
                    for &slot in &missing {
                        let mut supports = body.shape.face_boundary(slot, false)?.into_iter()
                            .flatten().flatten().flat_map(|neighbor| next.origins(&(owner.clone(), neighbor)))
                            .collect::<Vec<_>>();
                        normalize(&mut supports);
                        if !supports.is_empty() { joins.push((slot, supports)); }
                    }
                    if joins.is_empty() { return Err(invalid("Shell lost wall references")); }
                    for (slot, supports) in joins {
                        next.insert(FaceDefinition::Shell {
                            feature: feature.id.clone(), transition: true, supports,
                        }, vec![(owner.clone(), slot)])?;
                    }
                    missing.retain(|slot| next.aliases(&(owner.clone(), *slot)).is_empty());
                }
                continue;
            }
            let parts = body.shape.face_parts();
            if matches!(feature.operation, Operation::Coil{..}|Operation::Thread{..}) {
                let owner=&body.reference.id;
                for (slot,_,key) in &parts {
                    let locations=body.shape.face_ids(Some(*slot..slot+1))?.into_iter().map(|i|(owner.clone(),i)).collect::<Vec<_>>();
                    if !locations.is_empty(){next.insert(FaceDefinition::Helical{feature:feature.id.clone(),surface:key.clone()},locations)?;}
                }
                for (_,slots) in &body.shape.profile_slots {
                    for (i,slot) in slots.clone().enumerate(){
                        let locations=body.shape.face_ids(Some(slot..slot+1))?.into_iter().map(|i|(owner.clone(),i)).collect::<Vec<_>>();
                        if !locations.is_empty(){next.insert(FaceDefinition::Helical{feature:feature.id.clone(),surface:format!("section/{i}")},locations)?;}
                    }
                }
                let missing=body.shape.face_ids(None)?.into_iter().filter(|i|next.aliases(&(owner.clone(),*i)).is_empty()).map(|i|(owner.clone(),i)).collect::<Vec<_>>();
                if !missing.is_empty(){next.insert(FaceDefinition::Helical{feature:feature.id.clone(),surface:"termination".into()},missing)?;}
                continue;
            }
            for (index, slots) in &body.shape.profile_slots {
                if let Operation::Boolean { inputs } = &feature.operation {
                    // A kept tool and its imprint on the result must be separately selectable.
                    let tool = inputs.tools.get(*index).ok_or_else(|| invalid("Missing Boolean tool"))?;
                    for (source, bindings) in &self.bindings {
                        let mut locations = Vec::new();
                        for (owner, source_slot) in bindings {
                            if owner != &tool.id || *source_slot >= slots.len() { continue; }
                            let slot = slots.start + source_slot;
                            locations.extend(body.shape.face_ids(Some(slot..slot+1))?.into_iter()
                                .map(|face| (body.reference.id.clone(), face)));
                        }
                        if !locations.is_empty() {
                            next.insert(FaceDefinition::Boolean { feature: feature.id.clone(), source: source.clone() }, locations)?;
                        }
                    }
                    continue;
                }
                if matches!(feature.operation, Operation::SplitBody { .. } | Operation::CutWithPins { .. }) {
                    let piece = body.reference.id.clone();
                    let locations = body.shape.face_ids(Some(slots.clone()))?.into_iter()
                        .map(|slot| (piece.clone(), slot)).collect();
                    next.insert(FaceDefinition::SplitBody { feature: feature.id.clone(), piece, cutter: *index }, locations)?;
                    continue;
                }
                if let Operation::Loft { inputs, connections, .. } = &feature.operation {
                    let panels = inputs.sections.iter().zip(connections)
                        .find_map(|(row, points)| matches!(row, LoftSection::Profile { .. }).then_some(points.len()))
                        .unwrap_or(0);
                    // The native builder emits the last cap first, skipping singular ends.
                    let last = inputs.sections.len().saturating_sub(1);
                    let caps: Vec<_> = [last, 0].into_iter()
                        .filter(|&i| matches!(inputs.sections.get(i), Some(LoftSection::Profile { .. }))).collect();
                    if inputs.sections.len() < 2 || panels == 0 || connections.len() != inputs.sections.len()
                        || slots.len() != caps.len() + panels * last {
                        return Err(invalid("Loft face origins do not match its sections"));
                    }
                    let profiles = inputs.sections.iter().enumerate().map(|(i, section)| match section {
                        LoftSection::Profile { profile, .. } => scene.face_profile(profile),
                        LoftSection::Point { .. } => Ok(FaceProfile::Tip { end: i == last }),
                    }).collect::<Result<Vec<_>>>()?;
                    for (offset, slot) in slots.clone().enumerate() {
                        let (a, b, panel) = if let Some(&cap) = caps.get(offset) {
                            (cap, cap, None)
                        } else {
                            let side = offset - caps.len();
                            let band = side / panels;
                            (band, band+1, Some(side % panels))
                        };
                        let definition = FaceDefinition::Loft {
                            feature: feature.id.clone(), first: profiles[a].clone(), last: profiles[b].clone(),
                            panel, panels: if panel.is_some() { panels } else { 0 },
                        };
                        let locations = body.shape.face_ids(Some(slot..slot+1))?.into_iter()
                            .map(|s| (body.reference.id.clone(), s)).collect();
                        next.insert(definition, locations)?;
                    }
                    continue;
                }
                if let Operation::Pattern { face_origins, .. } | Operation::Align { face_origins, .. } | Operation::Move { face_origins, .. } | Operation::Mirror { face_origins, .. } = &feature.operation {
                    let origin=face_origins.get(*index).ok_or_else(||invalid("Missing pattern face origin"))?;
                    let locations=body.shape.face_ids(Some(slots.clone()))?.into_iter().map(|s|(body.reference.id.clone(),s)).collect();
                    next.insert(FaceDefinition::Pattern { feature: feature.id.clone(), origin: origin.clone() },locations)?;
                    continue;
                }
                let profile = profiles
                    .get(*index)
                    .ok_or_else(|| invalid("Missing face profile"))?;
                let identity = scene.face_profile(profile)?;
                let sources = scene.face_boundary_sources(profile)?;
                let expected = 2 + sources.len() * if double { 2 } else { 1 };
                if slots.len() < expected {
                    return Err(invalid(
                        "Generated face origins do not match profile boundaries",
                    ));
                }
                let count = expected
                    + usize::from(
                        double
                            && slots.len() > expected
                            && matches!(feature.operation, Operation::Extrude { .. }),
                    );
                for offset in 0..count {
                    let role = match offset {
                        n if n == expected => GeneratedFaceRole::SharedStart,
                        0 => GeneratedFaceRole::EndCap1,
                        1 if double => GeneratedFaceRole::EndCap2,
                        1 => GeneratedFaceRole::StartCap,
                        n if n - 2 < sources.len() => GeneratedFaceRole::Side1 {
                            boundary: sources[n - 2].clone(),
                        },
                        n => GeneratedFaceRole::Side2 {
                            boundary: sources[n - 2 - sources.len()].clone(),
                        },
                    };
                    let locations = body
                        .shape
                        .face_ids(Some(slots.start + offset..slots.start + offset + 1))?
                        .into_iter()
                        .map(|slot| (body.reference.id.clone(), slot))
                        .collect();
                    let parent = next.insert(
                        FaceDefinition::Generated {
                            feature: feature.id.clone(),
                            profile: identity.clone(),
                            role,
                        },
                        locations,
                    )?;
                    for (slot, source, partition) in &parts {
                        if *source != slots.start + offset {
                            continue;
                        }
                        let locations = body.shape.face_ids(Some(*slot..slot + 1))?
                            .into_iter()
                            .map(|slot| (body.reference.id.clone(), slot))
                            .collect();
                        next.insert(
                            FaceDefinition::GeneratedPart {
                                feature: feature.id.clone(),
                                parent: parent.clone(),
                                partition: partition.clone(),
                            },
                            locations,
                        )?;
                    }
                }
            }
        }
        for body in bodies {
            let mut origins = BTreeMap::<(bool, Vec<String>), Vec<Location>>::new();
            for (slot, corner, supports) in &body.shape.fillet_faces {
                origins.entry((*corner, supports.clone())).or_default().push((body.reference.id.clone(), *slot));
            }
            for ((corner, supports), locations) in origins {
                next.insert(FaceDefinition::Fillet { feature: feature.id.clone(), corner, supports }, locations)?;
            }
            let mut origins = BTreeMap::<(bool, Vec<String>), Vec<Location>>::new();
            for (slot, corner, supports) in &body.shape.chamfer_faces {
                origins.entry((*corner, supports.clone())).or_default().push((body.reference.id.clone(), *slot));
            }
            for ((corner, supports), locations) in origins {
                next.insert(FaceDefinition::Chamfer { feature: feature.id.clone(), corner, supports }, locations)?;
            }
        }
        // Every genuinely split output needs its own recipe. Boundary labels use
        // generated origins, never recursively chosen neighboring fragment names.
        let mut derived = vec![];
        for body in bodies {
            for slot in body.shape.face_ids(None)? {
                let location = (body.reference.id.clone(), slot);
                let parents = next.aliases(&location);
                if parents.is_empty() {
                    return Err(invalid("Modeling lost face provenance"));
                }
                if parents.iter().any(|key| next.bindings[key].len() == 1) {
                    continue;
                }
                let mut loops = body
                    .shape
                    .face_boundary(slot, false)?
                    .into_iter()
                    .map(|wire| {
                        canonical_loop(
                            wire.into_iter()
                                .map(|neighbors| {
                                    let mut labels = neighbors
                                        .into_iter()
                                        .flat_map(|n| next.origins(&(body.reference.id.clone(), n)))
                                        .collect();
                                    normalize(&mut labels);
                                    labels
                                })
                                .collect(),
                        )
                    })
                    .collect::<Vec<_>>();
                if loops.len() > 1 {
                    loops[1..].sort();
                }
                derived.push((
                    FaceDefinition::Derived {
                        feature: feature.id.clone(),
                        parents,
                        boundary: loops,
                    },
                    vec![location],
                ));
            }
        }
        for (definition, locations) in derived {
            next.insert(definition, locations)?;
        }
        Ok(next)
    }
}
impl Scene {
    pub(crate) fn generated_feature_faces(&self, feature: &str) -> Result<Vec<FaceRef>> {
        if !self.timeline.iter().any(|entry| entry.id() == feature) {
            return Err(CoreError::new(ErrorCode::NotFound, "Feature is unavailable at this timeline position"));
        }
        let topology = &self.face_topology;
        let locations: BTreeSet<_> = topology.definitions.iter()
            .filter(|(_, definition)| definition.feature() == feature && !matches!(definition, FaceDefinition::Derived { .. }))
            .filter_map(|(key, _)| topology.bindings.get(key))
            .flatten()
            .collect();
        Ok(locations.into_iter().map(|(body, slot)| {
            self.named_face(body, *slot).unwrap_or_else(|_| FaceRef::Selected {
                scene_id: self.data.id.clone(),
                body_id: body.clone(),
                face_id: *slot,
            })
        }).collect())
    }

    pub(crate) fn named_face(&self, body: &str, slot: usize) -> Result<FaceRef> {
        let location = (body.to_owned(), slot);
        let mut keys = self
            .face_topology
            .aliases(&location)
            .into_iter()
            .filter(|k| self.face_topology.bindings[k].len() == 1)
            .collect::<Vec<_>>();
        keys.sort_by_key(|k| {
            let definition = &self.face_topology.definitions[k];
            (
                self.timeline
                    .iter()
                    .position(|e| e.id() == definition.feature())
                    .unwrap_or(usize::MAX),
                k.clone(),
            )
        });
        let key = keys.first().ok_or_else(|| {
            CoreError::new(
                ErrorCode::AmbiguousFace,
                "This face has indistinguishable topology; no persistent selection is available",
            )
        })?;
        Ok(FaceRef::Named {
            scene_id: self.data.id.clone(),
            body_id: body.to_owned(),
            face_key: key.clone(),
        })
    }
    pub(crate) fn persist_face(&self, face: &FaceRef) -> Result<FaceRef> {
        let (body, slot) = self.resolve_face(face)?;
        if let FaceRef::Named {
            scene_id, face_key, ..
        } = face
        {
            return Ok(FaceRef::Named {
                scene_id: scene_id.clone(),
                body_id: body.reference.id.clone(),
                face_key: face_key.clone(),
            });
        }
        self.named_face(&body.reference.id, slot)
    }
    // One visitor for protocol commands and saved definitions. FaceRef is
    // untagged; require its full, exclusive field set before interpreting it.
    pub(crate) fn bind_faces<T: Serialize + serde::de::DeserializeOwned>(
        &self,
        input: T,
    ) -> Result<T> {
        let mut value = serde_json::to_value(input).map_err(|e| invalid(e.to_string()))?;
        self.bind_face_values(&mut value)?;
        serde_json::from_value(value).map_err(|e| invalid(e.to_string()))
    }
    pub(crate) fn bind_face_values(&self, value: &mut serde_json::Value) -> Result<()> {
        match value {
            serde_json::Value::Object(map) => {
                if map.contains_key("sceneId")
                    && map.contains_key("bodyId")
                    && (map.contains_key("faceId")
                        || map.contains_key("faceKey")
                        || map.contains_key("origin"))
                {
                    if let Ok(face) = serde_json::from_value::<FaceRef>(value.clone()) {
                        *value = serde_json::to_value(self.persist_face(&face)?)
                            .map_err(|e| invalid(e.to_string()))?;
                        return Ok(());
                    }
                }
                for v in value.as_object_mut().unwrap().values_mut() {
                    self.bind_face_values(v)?;
                }
            }
            serde_json::Value::Array(items) => {
                for v in items {
                    self.bind_face_values(v)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    pub(crate) fn face_profiles(&self, operation: &Operation) -> Result<(Vec<ProfileRef>, bool)> {
        Ok(match operation {
            Operation::Helix{..} | Operation::Coil{..} | Operation::Thread{..} | Operation::Remove {..} | Operation::MeshImport {..} | Operation::MeshMove {..} | Operation::MeshPointsToPlane {..} | Operation::MeshPointsToPerpendicularPlane {..} | Operation::MeshPointsToParallelPlane {..} | Operation::MeshCrossSections {..} | Operation::MeshParallelPlanes {..} | Operation::MeshRegions {..}
                | Operation::MeshGenerateRegions {..}
                | Operation::MeshRegenerateRegions {..}
                | Operation::MeshCombineRegions {..}
                | Operation::MeshSplitRegion {..}
                | Operation::MeshCreateRegion {..}
                | Operation::MeshReassignTriangles {..}
                | Operation::MeshAssignSurface {..}
                | Operation::MeshRefitRegions {..}
                | Operation::MeshRemoveRegions {..} | Operation::MeshScale {..} | Operation::MeshCalibrate {..} | Operation::MeshOrient {..} | Operation::MeshSimplify {..} | Operation::CutWithPins {..} | Operation::MembraneSlot {..} | Operation::BranchedSlot {..} | Operation::MembraneBottom {..} | Operation::BranchedBottom {..} | Operation::MembraneSide {..} | Operation::BranchedSide {..} | Operation::MeshTessellate {..} | Operation::AssemblyConnector {..} | Operation::AssemblyJoint {..} | Operation::AssemblyConstraint {..} | Operation::AssemblyRigidGroup {..} | Operation::AssemblyMotionLink {..} | Operation::AssemblyGuidedChain {..} | Operation::AssemblyFlexibility {..} | Operation::AssemblyPosition {..} | Operation::AssemblyMove {..} | Operation::AssemblyDrive {..} | Operation::Part {..} | Operation::ImportSolid {..} | Operation::Loft {..} | Operation::Pattern {..} | Operation::Align {..} | Operation::Move {..} | Operation::Mirror {..} | Operation::Construction {..} | Operation::Fillet {..} | Operation::Shell {..} | Operation::OffsetFace {..} | Operation::Chamfer {..} | Operation::MeshFitFlatSurface {..} | Operation::MeshFitCurvedSurface {..} | Operation::BaseFlange {..} | Operation::EdgeFlange {..} | Operation::Bend {..} | Operation::Cutout {..} | Operation::SheetHole {..} | Operation::SheetSlot {..} | Operation::Punch {..} | Operation::SheetRectangularPattern {..} | Operation::SheetCircularPattern {..} | Operation::SheetMirror {..} | Operation::Unfold {..} | Operation::Refold {..} | Operation::ConvertToSolid {..} | Operation::SurfacePatch {..} | Operation::SurfaceExtrude {..} | Operation::SurfaceSweep {..} | Operation::SurfaceRevolve {..} | Operation::SurfaceLoft {..} | Operation::SurfaceTrim {..} | Operation::SurfaceStitch {..} | Operation::SurfaceUnstitch {..} | Operation::SurfaceMoveFaces {..} | Operation::SurfaceDeleteFaces {..} | Operation::SurfaceReverseNormals {..} | Operation::SurfaceExtend {..} | Operation::SurfaceCutByPlane {..} | Operation::SurfaceEditControlPoints {..} | Operation::SurfaceImport {..} | Operation::SplitBody {..} | Operation::Boolean {..} | Operation::IntersectSketch {..} => (vec![], false),
            Operation::Sweep { inputs, .. } => (match &inputs.profile {
                Profiles::Face(f) => vec![ProfileRef::Face(f.clone())], Profiles::Faces(fs) => fs.iter().cloned().map(ProfileRef::Face).collect(),
                p => p.regions().iter().cloned().map(ProfileRef::Region).collect(),
            }, false),
            Operation::Extrude {
                inputs, parameters, ..
            } => (
                match &inputs.profile {
                    Profiles::Face(f) => vec![ProfileRef::Face(f.clone())],
                    Profiles::Faces(fs) => fs.iter().cloned().map(ProfileRef::Face).collect(),
                    other => other
                        .regions()
                        .iter()
                        .cloned()
                        .map(ProfileRef::Region)
                        .collect(),
                },
                parameters.extrusion_type() != ExtrudeType::OneSide,
            ),
            Operation::Revolve {
                inputs, parameters, ..
            } => (
                match &inputs.profile {
                    RevolveProfiles::Face(f) => vec![ProfileRef::Face(f.clone())],
                    RevolveProfiles::Faces(fs) => fs.iter().cloned().map(ProfileRef::Face).collect(),
                    RevolveProfiles::Region(r) => vec![ProfileRef::Region(r.clone())],
                    RevolveProfiles::Regions(rs) => {
                        rs.iter().cloned().map(ProfileRef::Region).collect()
                    }
                    RevolveProfiles::Sketch(s) => self
                        .sketches
                        .get(&s.id)
                        .ok_or_else(|| invalid("Missing profile sketch"))?
                        .regions
                        .iter()
                        .map(|r| ProfileRef::Region(r.reference.clone()))
                        .collect(),
                },
                matches!(
                    parameters.extent,
                    RevolveExtent::Partial {
                        sides: ExtrudeType::TwoSides | ExtrudeType::Symmetric,
                        ..
                    }
                ),
            ),
        })
    }
    pub(crate) fn face_profile(&self, profile: &ProfileRef) -> Result<FaceProfile> {
        Ok(match profile {
            ProfileRef::Region(r) => FaceProfile::Region {
                sketch: r.sketch_id.clone(),
                region: r.id.clone(),
            },
            ProfileRef::Face(FaceRef::Named {
                scene_id, face_key, ..
            }) => {
                if scene_id != &self.data.id {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Face belongs to another scene",
                    ));
                }
                FaceProfile::Face {
                    key: face_key.clone(),
                }
            }
            ProfileRef::Face(f) => {
                let FaceRef::Named { face_key, .. } = self.persist_face(f)? else {
                    unreachable!()
                };
                FaceProfile::Face { key: face_key }
            }
        })
    }
    fn face_boundary_sources(&self, profile: &ProfileRef) -> Result<Vec<String>> {
        match profile {
            ProfileRef::Region(r) => {
                let Boundary::Profile(p) = self
                    .sketches
                    .get(&r.sketch_id)
                    .ok_or_else(|| invalid("Missing profile sketch"))?
                    .profile(r)?;
                Ok(p.boundary_sources
                    .iter()
                    .map(|id| serde_json::to_string(&(&r.sketch_id, id)).unwrap())
                    .collect())
            }
            ProfileRef::Face(f) => {
                let (body, slot) = self.resolve_face(f)?;
                Ok(body
                    .shape
                    .face_boundary(slot, true)?
                    .into_iter()
                    .flatten()
                    .map(|neighbors| {
                        let mut keys = neighbors
                            .into_iter()
                            .flat_map(|n| {
                                self.face_topology.origins(&(body.reference.id.clone(), n))
                            })
                            .collect::<Vec<_>>();
                        normalize(&mut keys);
                        serde_json::to_string(&keys).unwrap()
                    })
                    .collect())
            }
        }
    }
}
