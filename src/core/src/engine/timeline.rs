use super::*;
use crate::kernel::Shape;
use std::{collections::BTreeSet, rc::Rc};

#[derive(Clone)]
struct BodyVersion {
    reference: BodyRef,
    created_at: u64,
    revision: u64,
}
impl BodyVersion {
    fn key(&self) -> String {
        format!(
            "{}:{}:{}",
            self.reference.scene_id, self.reference.id, self.revision
        )
    }
}
#[derive(Clone)]
struct Snapshot {
    construction: Construction,
    sketches: BTreeMap<String, Rc<Sketch>>,
    bodies: Vec<BodyVersion>,
    features: BTreeMap<String, Rc<crate::model::StoredFeature>>,
    lineage: BTreeMap<(String, usize), Vec<(String, usize)>>,
    face_topology: crate::model::FaceTopology,
    timeline: Vec<TimelineEntry>,
}
#[derive(Clone, Default)]
pub(super) struct TimelineHistory {
    states: Vec<Rc<Snapshot>>,
    // A retained result can follow a rebuilt prefix. Keep its original input
    // so the difference between checkpoints describes only this feature.
    keys: BTreeMap<String, (super::dependencies::EvaluationKey, Rc<Snapshot>)>,
    valid_through: usize,
    pub(super) revision: u64,
}

#[derive(Clone)]
pub(super) struct SketchEdit {
    pub(super) sketch: String,
    pub(super) previous_view: Option<Scene>,
}

struct CachedShape {
    shape: Option<Shape>,
    // Backing is exact bytes, while resident accounting uses this serialized size
    // as a stable proxy. It is deliberately not described as native heap usage.
    backing: Backing,
    bytes: usize,
    checksum: u64,
    used: u64,
    proxy: std::cell::RefCell<Option<BodyProxy>>,
}
enum Backing {
    Memory(Vec<u8>),
    #[cfg(not(target_os = "emscripten"))]
    File(std::path::PathBuf),
}
impl Backing {
    fn read(&self) -> Result<Vec<u8>> {
        match self {
            Self::Memory(bytes) => Ok(bytes.clone()),
            #[cfg(not(target_os = "emscripten"))]
            Self::File(path) => std::fs::read(path).map_err(|e| {
                CoreError::new(
                    ErrorCode::InvalidState,
                    format!("Shape cache unavailable: {e}"),
                )
            }),
        }
    }
    #[cfg(not(target_os = "emscripten"))]
    fn spill(&mut self) -> Result<()> {
        use std::{
            io::Write,
            sync::atomic::{AtomicU64, Ordering},
        };
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let Self::Memory(bytes) = self else {
            return Ok(());
        };
        loop {
            let path = std::env::temp_dir().join(format!(
                "pamatcad-cache-{}-{}.brep",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match options.open(&path) {
                Ok(mut file) => {
                    if let Err(e) = file.write_all(bytes) {
                        let _ = std::fs::remove_file(&path);
                        return Err(CoreError::new(
                            ErrorCode::InvalidState,
                            format!("Cannot write shape cache: {e}"),
                        ));
                    }
                    *self = Self::File(path);
                    return Ok(());
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => {
                    return Err(CoreError::new(
                        ErrorCode::InvalidState,
                        format!("Cannot create shape cache: {e}"),
                    ))
                }
            }
        }
    }
}
impl Drop for Backing {
    fn drop(&mut self) {
        #[cfg(not(target_os = "emscripten"))]
        if let Self::File(path) = self {
            let _ = std::fs::remove_file(path);
        }
    }
}
pub(super) struct ArtifactCache {
    display_mesh: std::cell::RefCell<crate::kernel::DisplayMeshCache>,
    entries: BTreeMap<String, CachedShape>,
    budget: usize,
    pub(super) document_mib: u32,
    clock: u64,
    hits: u64,
    restores: u64,
    evictions: u64,
    warning: Option<String>,
}
impl CachedShape {
    fn restore(&self) -> Result<Shape> {
        let bytes = self.backing.read()?;
        if bytes.len() != self.bytes || checksum(&bytes) != self.checksum {
            return Err(CoreError::new(ErrorCode::InvalidState, "Shape cache integrity check failed"));
        }
        Shape::from_cache(&bytes)
    }
    fn proxy_bytes(&self) -> usize {
        self.proxy.borrow().as_ref().map_or(0, |p| {
            (p.positions.capacity()
                + p.normals.capacity()
                + p.triangles.capacity()
                + p.edge_points.capacity())
                * 4
                + p.faces.capacity() * std::mem::size_of::<ProxyFace>()
                + p.edges.capacity() * std::mem::size_of::<ProxyEdge>()
                + p.vertices.capacity() * std::mem::size_of::<BodyVertex>()
        })
    }
    fn resident_bytes(&self) -> usize {
        if self.shape.is_some() {
            self.bytes + self.proxy_bytes()
        } else {
            0
        }
    }
}
impl Default for ArtifactCache {
    fn default() -> Self {
        Self {
            display_mesh: Default::default(),
            entries: BTreeMap::new(),
            budget: 64 * 1024 * 1024,
            document_mib: 50,
            clock: 0,
            hits: 0,
            restores: 0,
            evictions: 0,
            warning: None,
        }
    }
}
fn checksum(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ *b as u64).wrapping_mul(0x100000001b3)
    })
}
impl ArtifactCache {
    fn insert(&mut self, key: String, shape: &Shape) -> Result<()> {
        if self.entries.contains_key(&key) {
            return Ok(());
        }
        let bytes = shape.cache_bytes()?;
        self.clock += 1;
        self.entries.insert(
            key,
            CachedShape {
                shape: Some(shape.clone()),
                bytes: bytes.len(),
                checksum: checksum(&bytes),
                backing: Backing::Memory(bytes),
                used: self.clock,
                proxy: Default::default(),
            },
        );
        Ok(())
    }
    pub(super) fn proxy(&self, body: &Body, query: BodyRef, revision: String) -> Result<BodyProxy> {
        let key = format!("{}:{}:{}", query.scene_id, query.id, body.revision);
        let Some(entry) = self.entries.get(&key) else {
            return self.display_proxy(&body.shape, query, revision, None);
        };
        if let Some(proxy) = entry.proxy.borrow().as_ref() {
            return Ok(proxy.clone());
        }
        let proxy = self.display_proxy(&body.shape, query, revision, None)?;
        *entry.proxy.borrow_mut() = Some(proxy.clone());
        Ok(proxy)
    }
    pub(super) fn display_proxy(&self, shape: &Shape, query: BodyRef, revision: String,
        coil: Option<(&mut i32, usize)>) -> Result<BodyProxy> {
        let reversed = shape.reversed_from.and_then(|source| {
            let key = format!("{}:{}:{}", query.scene_id, query.id, source);
            self.entries.get(&key)?.proxy.borrow().clone()
        });
        if let Some(mut proxy) = reversed {
            // Reversed() preserves traversal order. Use the result's selectable
            // slots, since face history can give the same faces different IDs.
            let slots = shape.face_ids(None)?;
            if slots.len() == proxy.faces.len() {
                for (face, slot) in proxy.faces.iter_mut().zip(slots) {
                    if let FaceRef::Selected { face_id, .. } = &mut face.face {
                        *face_id = slot;
                    }
                }
                for triangle in proxy.triangles.chunks_exact_mut(3) {
                    triangle.swap(1, 2);
                }
                for normal in &mut proxy.normals { *normal = -*normal; }
                for edge in &mut proxy.edges { edge.edge.revision.clone_from(&revision); }
                for vertex in &mut proxy.vertices { vertex.vertex.revision.clone_from(&revision); }
                proxy.revision = revision;
                return Ok(proxy);
            }
        }
        shape.proxy(query, revision, &mut self.display_mesh.borrow_mut(), self.budget / 4, coil)
    }

    pub(super) fn clear_display_mesh(&mut self) {
        *self.display_mesh.get_mut() = Default::default();
    }

    fn get(&mut self, key: &str) -> Result<Shape> {
        let e = self.entries.get_mut(key).ok_or_else(|| {
            CoreError::new(ErrorCode::InvalidState, "Checkpoint shape is unavailable")
        })?;
        self.clock += 1;
        e.used = self.clock;
        if let Some(shape) = &e.shape {
            self.hits += 1;
            return Ok(shape.clone());
        }
        let shape = e.restore()?;
        e.shape = Some(shape.clone());
        self.restores += 1;
        Ok(shape)
    }
    pub(super) fn document_budget(&self) -> usize {
        self.document_mib as usize * 1024 * 1024
    }

    fn evict(&mut self, pins: &BTreeSet<String>) {
        let mut bytes: usize = self.entries.values().map(CachedShape::resident_bytes).sum();
        let mesh_bytes = self.display_mesh.get_mut().bytes();
        let limit = self.document_budget();
        if mesh_bytes > limit || bytes.saturating_add(mesh_bytes) > self.budget {
            self.clear_display_mesh();
        }
        let mut candidates: Vec<_> = self
            .entries
            .iter()
            .filter(|(k, e)| e.shape.is_some() && !pins.contains(*k))
            .map(|(k, e)| (e.used, k.clone()))
            .collect();
        candidates.sort();
        // BodyVersion keys start with the engine-generated scene ID. Trim each
        // document first so a large one does not displace unrelated entries.
        let mut totals = BTreeMap::new();
        for (_, key) in &candidates {
            let owner = key.split(':').next().unwrap();
            *totals.entry(owner).or_insert(0usize) += self.entries[key].resident_bytes();
        }
        for per_document in [true, false] {
            for (_, key) in &candidates {
                if !per_document && bytes <= self.budget {
                    break;
                }
                let total = totals.get_mut(key.split(':').next().unwrap()).unwrap();
                if per_document && *total <= limit {
                    continue;
                }
                let e = self.entries.get_mut(key).unwrap();
                if e.shape.is_none() {
                    continue;
                }
                #[cfg(not(target_os = "emscripten"))]
                if let Err(error) = e.backing.spill() {
                    self.warning = Some(error.message);
                    continue;
                }
                let size = e.resident_bytes();
                bytes -= size;
                *total -= size;
                e.shape = None;
                *e.proxy.borrow_mut() = None;
                self.evictions += 1;
            }
        }
    }
}

impl Engine {
    pub(super) fn can_create(&self, id: &str) -> bool {
        let Some(doc) = self.timelines.get(id) else { return false };
        let cursor = self.evaluation_cursor(id, &doc.active);
        !self.sketch_edits.contains_key(id)
            && cursor <= self.histories.get(id).map_or(0, TimelineHistory::through)
    }

    pub(super) fn require_creation(&self, id: &str) -> Result<()> {
        self.scene(id)?;
        if !self.can_create(id) {
            return Err(CoreError::new(ErrorCode::InvalidState, "Finish the active sketch or repair the current timeline state before adding geometry"));
        }
        Ok(())
    }

    // Stage against the displayed prefix. No definitions, branch paths or
    // committed geometry change until publish_insertion has validated the result.
    pub(super) fn insertion_stage(&self, id: &str) -> Result<Engine> {
        let scene = self.scene(id)?.clone();
        let cursor = scene.timeline.len();
        let mut staged = Engine { next_id: self.next_id, next_revision: self.next_revision,
            glyph_cache: self.glyph_cache.clone(), ..Engine::default() };
        staged.scenes.insert(id.into(), scene);
        staged.histories.insert(id.into(), self.histories.get(id).cloned().unwrap_or_default().prefix(cursor));
        Ok(staged)
    }

    pub(super) fn publish_insertion(&mut self, id: &str, mut staged: Engine) -> Result<()> {
        let evaluated = &staged.scenes[id];
        let cursor = self.scene(id)?.timeline.len();
        let inserted = &evaluated.timeline[cursor..];
        let doc = &self.timelines[id];
        let active = doc.active.clone();
        let mut owner = active.clone();
        while let Some(parent) = &doc.branches[&owner].info.parent {
            let marker = doc.branches[&owner].info.entries.iter().position(|e| e.id() == owner).unwrap();
            if cursor > marker { break; }
            owner = parent.clone();
        }
        let mut affected = BTreeSet::from([owner]);
        loop {
            let previous = affected.len();
            for (key, branch) in &doc.branches {
                if branch.info.parent.as_ref().is_some_and(|parent| affected.contains(parent))
                    && branch.info.entries.iter().position(|e| e.id() == key).is_some_and(|marker| cursor <= marker) {
                    affected.insert(key.clone());
                }
            }
            if affected.len() == previous { break; }
        }
        let mut prepared = BTreeMap::new();
        for key in &affected {
            let mut definitions = self.branch_definitions(id, key)?;
            if !definitions.timeline.iter().take(cursor).map(TimelineEntry::id)
                .eq(evaluated.timeline.iter().take(cursor).map(TimelineEntry::id)) {
                return Err(CoreError::new(ErrorCode::InvalidState, "Insertion would change an inconsistent shared branch prefix"));
            }
            definitions.timeline.splice(cursor..cursor, inserted.iter().cloned());
            for entry in inserted {
                if let Some(sketch) = evaluated.sketches.get(entry.id()) { definitions.sketches.insert(entry.id().into(), sketch.clone()); }
                if let Some(feature) = evaluated.features.get(entry.id()) { definitions.features.insert(entry.id().into(), feature.clone()); }
            }
            let graph = Self::graph_for_scene(&definitions, Some(&doc.branches[key].history));
            for dependency in &graph.edges {
                let owner = |id: &str| graph.nodes.iter().find(|n| n.id == id).and_then(|n| n.feature.as_deref());
                let Some(target) = owner(&dependency.target) else { continue };
                if let Some(offset) = inserted.iter().position(|entry| entry.id() == target) {
                    if let Some(source) = owner(&dependency.source).filter(|source| *source != target) {
                        if definitions.timeline.iter().position(|e| e.id() == source).is_some_and(|i| i >= cursor + offset) {
                            return Err(CoreError::new(ErrorCode::InvalidState, format!("{target} needs {source} before it ({})", dependency.input_path)));
                        }
                    }
                }
            }
            prepared.insert(key.clone(), definitions);
        }
        let doc = self.timelines.get_mut(id).unwrap();
        for entry in inserted {
            if let Some(sketch) = evaluated.sketches.get(entry.id()) { doc.sketches.insert(entry.id().into(), sketch.clone()); }
            if let Some(feature) = evaluated.features.get(entry.id()) { doc.operations.insert(entry.id().into(), feature.data.operation.clone()); }
        }
        for (key, definitions) in &prepared {
            let branch = doc.branches.get_mut(key).unwrap();
            branch.scene = definitions.clone();
            branch.info.entries = definitions.timeline.clone();
            if branch.info.parent.is_some() {
                let marker = definitions.timeline.iter().position(|e| e.id() == key).unwrap();
                branch.info.fork = marker.checked_sub(1).map(|i| definitions.timeline[i].id().to_owned());
            }
            branch.history = branch.history.clone().prefix(cursor);
            if branch.cursor >= cursor { branch.cursor += inserted.len(); }
            branch.info.state = BranchState::Stale;
            branch.info.changed.extend(inserted.iter().map(|entry| entry.id().to_owned()));
            branch.info.diagnostics.retain(|d|
                definitions.timeline.iter().position(|e| e.id() == d.feature).is_some_and(|i| i < cursor)
            );
        }
        let diagnostics = doc.branches[&active].info.diagnostics.clone();
        let report = RecomputeReport { branch: active.clone(), success: true, evaluated: inserted.iter().map(|entry| entry.id().to_owned()).collect(), reused: vec![], diagnostics };
        self.publish_branch_result(id, &active, &prepared[&active], &mut staged, &report);
        Ok(())
    }

    pub(super) fn require_head(&self, id: &str) -> Result<()> {
        if self.timelines.get(id).is_some_and(|doc| doc.branches[&doc.active].info.state != BranchState::UpToDate) {
            return Err(CoreError::new(ErrorCode::InvalidState, "Recalculate or repair this branch before adding geometry"));
        }
        if self.timeline_views.contains_key(id) {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Return to the timeline end before changing geometry",
            ));
        }
        Ok(())
    }
    pub(super) fn checkpoint(&mut self, id: &str) -> Result<()> {
        let scene = self.scenes.get(id).unwrap();
        let history = self.histories.entry(id.to_owned()).or_default();
        if history.states.is_empty() {
            history.states.push(Rc::new(Snapshot {
                construction: Scene::new(id.into(), scene.data.name.clone(), scene.data.units).data.construction,
                sketches: BTreeMap::new(),
                bodies: vec![],
                features: BTreeMap::new(),
                lineage: BTreeMap::new(),
                face_topology: Default::default(),
                timeline: vec![],
            }));
        }
        let previous = history.states.last().unwrap();
        if let Some(entry) = scene.timeline.last() {
            if matches!(entry, TimelineEntry::Branch { .. }) || scene.sketches.contains_key(entry.id()) || scene.features.contains_key(entry.id()) {
                let graph = Self::graph_for_scene(scene, Some(history));
                let bodies = previous.bodies.iter().map(|b| (b.reference.id.clone(), b.revision)).collect();
                let key = super::dependencies::evaluation_key(scene, entry, &graph, &bodies, &previous.features, &previous.sketches, &previous.face_topology, &previous.construction);
                history.keys.insert(entry.id().to_owned(), (key, Rc::clone(previous)));
            } else {
                history.keys.remove(entry.id());
            }
        }
        let mut sketches = BTreeMap::new();
        for (id,current) in &scene.sketches {
            if current.data.completed || current.saved.is_some() {
                let sketch = current.saved.as_deref().unwrap_or(current);
                let shared = previous.sketches.get(id).filter(|old| {
                    old.revision == sketch.revision && old.data.name == sketch.data.name
                });
                sketches.insert(
                    id.clone(),
                    shared.cloned().unwrap_or_else(|| Rc::new(sketch.clone())),
                );
            }
        }
        let mut bodies = vec![];
        for body in scene.bodies.values() {
            let version = BodyVersion {
                reference: body.reference.clone(),
                created_at: body.created_at,
                revision: body.revision,
            };
            self.artifacts.insert(version.key(), &body.shape)?;
            bodies.push(version);
        }
        let state = Snapshot {
            construction: scene.data.construction.clone(),
            sketches,
            bodies,
            features: scene.features.clone(),
            lineage: scene.face_successors.clone(),
            face_topology: scene.face_topology.clone(),
            timeline: scene.timeline.clone(),
        };
        // A boundary is published only once, after its feature is complete.
        history.states.truncate(scene.timeline.len());
        history.states.push(Rc::new(state));
        history.valid_through = scene.timeline.len();
        history.revision += 1;
        self.sync_active_branch(id);
        self.trim_cache();
        Ok(())
    }
    pub(super) fn timeline_status(&self, id: &str) -> Result<TimelineStatus> {
        let scene = self
            .scenes
            .get(id)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Scene does not exist"))?;
        let view = self.scene(id)?;
        let removed_objects: Vec<_> = view.removed_objects().cloned().collect();
        let mut oriented_sources = std::collections::BTreeSet::new();
        let mut tessellated_sources = std::collections::BTreeSet::new();
        for feature in view.features.values() {
            if let Operation::MeshOrient { inputs, planes, .. } = &feature.data.operation {
                for (plane, source) in planes.iter().zip([&inputs.xy, &inputs.xz, &inputs.yz]) {
                    if !removed_objects.contains(&parallel_plane_id(&feature.data.id, plane.key)) {
                        oriented_sources.insert(source.id.clone());
                    }
                }
            }
            if let Operation::MeshTessellate { inputs } = &feature.data.operation {
                if inputs.keep_original_body {
                    for (body, mesh) in inputs.bodies.iter().zip(&feature.data.new_meshes) {
                        if view.bodies.contains_key(&body.id) && !removed_objects.contains(&mesh.id) {
                            tessellated_sources.insert(body.id.clone());
                        }
                    }
                }
            }
        }
        Ok(TimelineStatus {
            oriented_sources: oriented_sources.into_iter().collect(),
            tessellated_sources: tessellated_sources.into_iter().collect(),
            removed_objects,
            can_create: self.can_create(id),
            head: scene.timeline.len(),
            cursor: self
                .timeline_views
                .get(id)
                .map_or(scene.timeline.len(), |s| s.timeline.len()),
            revision: self.timelines.get(id).map_or(0, |d| d.revision).to_string(),
            branch: self.timelines.get(id).map_or_else(|| "main".into(), |d| d.active.clone()),
            branches: self.timelines.get(id).map_or_else(Vec::new, |d| d.branches.values().map(|b| b.info.clone()).collect()),
            pattern_kinds: self.timelines.get(id).into_iter().flat_map(|d| &d.operations).filter_map(|(id, operation)| {
                if let Operation::Part { inputs, .. }=operation {
                    let kind=match &inputs.action {
                        PartAction::Place {transform:SpatialTransform::Mirror {..},..}=>"mirror",
                        PartAction::MoveSketches {..}|PartAction::Place {..}=>"move",
                        PartAction::Ground {..}=>"ground",
                        PartAction::Instance {..}=>"instance",
                        PartAction::Create {..}=>"create",
                        PartAction::Rename {..}=>"edit",
                        PartAction::Transfer {..}=>"transfer",
                    };
                    return Some((id.clone(),kind.into()));
                }
                let Operation::Pattern { parameters, .. } = operation else { return None };
                let kind = match &parameters.layout {
                    SolidPatternLayout::Transform {transform:SpatialTransform::Move {..},..} => "move",
                    SolidPatternLayout::Transform {transform:SpatialTransform::Mirror {..},..} => "mirror",
                    SolidPatternLayout::Rectangular { .. } => "rectangular",
                    SolidPatternLayout::Circular { .. } => "circular",
                    SolidPatternLayout::Line { .. } => "line",
                };
                Some((id.clone(), kind.to_owned()))
            }).collect(),
            metadata: self.timelines.get(id).map_or_else(BTreeMap::new, |d| d.metadata.clone()),
        })
    }
    pub(super) fn seek_timeline(&mut self, input: TimelineSeek) -> Result<TimelineStatus> {
        let scene = self
            .scenes
            .get(&input.scene_id)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Scene does not exist"))?;
        if input.after > scene.timeline.len() {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Timeline boundary is out of range",
            ));
        }
        if self.sketch_edits.contains_key(&input.scene_id)
            || scene.sketches.values().any(|s| !s.data.completed)
            || self.previews.keys().any(|(_, s)| s == &input.scene_id)
            || self
                .sketch_previews
                .keys()
                .any(|(_, s)| s == &input.scene_id)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Finish or cancel the active edit or preview before navigating the timeline",
            ));
        }
        let head = scene.timeline.len();
        let through = self.histories.get(&input.scene_id).map_or(0, |h| h.through());
        if input.after > through {
            let branch = self.timelines[&input.scene_id].active.clone();
            self.recompute_branch(&input.scene_id, &branch, None, input.after, false, &[])?;
            return self.timeline_status(&input.scene_id);
        }
        let view = self.checkpoint_scene(&input.scene_id, input.after)?;
        let removed: BTreeSet<_> = view.removed_objects().collect();
        let has_failed_entries = view.timeline.iter().any(|entry| match entry {
            TimelineEntry::Branch { .. } => false,
            TimelineEntry::Sketch { id } => !view.sketches.contains_key(id) && !removed.contains(id),
            _ => !view.features.contains_key(entry.id()),
        });
        if input.after == head && !has_failed_entries {
            self.scenes.insert(input.scene_id.clone(), view);
            self.timeline_views.remove(&input.scene_id);
        } else {
            self.timeline_views.insert(input.scene_id.clone(), view);
        }
        self.sync_active_branch(&input.scene_id);
        self.trim_cache();
        self.timeline_status(&input.scene_id)
    }
    // Restore an input state without publishing a cursor change (also used by feature edits).
    pub(super) fn checkpoint_scene(&mut self, id: &str, after: usize) -> Result<Scene> {
        self.branch_checkpoint(id, None, after)
    }

    pub(super) fn branch_checkpoint(&mut self, id: &str, branch: Option<&str>, after: usize) -> Result<Scene> {
        let history = match branch {
            Some(key) => Some(&self.timelines[id].branches[key].history),
            None => self.histories.get(id),
        };
        if after == 0 && history.is_none_or(|h| h.states.is_empty()) {
            let scene = self.scene(id)?;
            let mut view = Scene::new(id.into(), scene.data.name.clone(), scene.data.units);
            view.parameters = scene.parameters.clone();
            view.apply_plane_displays(&scene.data.construction.plane_displays);
            return Ok(view);
        }
        let snapshot = history
            .and_then(|h| h.states.get(after))
            .ok_or_else(|| CoreError::new(ErrorCode::InvalidState, "Checkpoint is unavailable"))?;
        let mut view = Scene::new(
            self.scenes[id].data.id.clone(),
            self.scenes[id].data.name.clone(),
            self.scenes[id].data.units,
        );
        view.parameters = self.scenes[id].parameters.clone();
        // Build the whole view before replacing the current cursor. Restore failure is atomic.
        for b in &snapshot.bodies {
            let shape = self.artifacts.get(&b.key())?;
            view.bodies.insert(
                b.reference.id.clone(),
                Body {
                    reference: b.reference.clone(),
                    shape,
                    revision: b.revision,
                    created_at: b.created_at,
                },
            );
        }
        view.sketches = snapshot
            .sketches
            .iter()
            .map(|(k, s)| (k.clone(), (**s).clone()))
            .collect();
        view.features = snapshot.features.clone();
        view.face_successors = snapshot.lineage.clone();
        view.face_topology = snapshot.face_topology.clone();
        view.timeline = snapshot.timeline.clone();
        view.data.construction = snapshot.construction.clone();
        view.apply_plane_displays(&self.scenes[id].data.construction.plane_displays);
        Ok(view)
    }
    fn cache_pins(&self) -> BTreeSet<String> {
        self.scenes
            .values()
            .chain(self.timeline_views.values())
            .chain(self.timelines.values().flat_map(|d| d.branches.values().map(|b| &b.scene)))
            .chain(self.sketch_edits.values().filter_map(|edit| edit.previous_view.as_ref()))
            .flat_map(|scene| scene.bodies.values())
            .map(|b| {
                BodyVersion {
                    reference: b.reference.clone(),
                    created_at: b.created_at,
                    revision: b.revision,
                }
                .key()
            })
            .collect()
    }
    fn model_histories(&self) -> impl Iterator<Item = &TimelineHistory> {
        self.histories.values()
            .chain(self.timelines.values().flat_map(|d| d.branches.values().map(|b| &b.history)))
    }

    fn artifact_keys<'a>(histories: impl Iterator<Item = &'a TimelineHistory>) -> BTreeSet<String> {
        let mut visited = BTreeSet::new();
        histories.flat_map(|history| &history.states)
            .filter(|state| visited.insert(Rc::as_ptr(state)))
            .flat_map(|state| &state.bodies)
            .map(BodyVersion::key)
            .collect()
    }

    pub(super) fn trim_cache(&mut self) {
        let live = Self::artifact_keys(self.model_histories()
            .chain(self.action_versions().flat_map(|version| version.histories())));
        self.artifacts.entries.retain(|key, _| live.contains(key));
        self.artifacts.evict(&self.cache_pins());
    }
    pub(super) fn cache_breakdown(&self, id: &str) -> Result<CacheBreakdown> {
        self.scene(id)?;
        let pins = self.cache_pins();
        let c = &self.artifacts;
        let resident: Vec<_> = c
            .entries
            .iter()
            .filter(|(_, e)| e.shape.is_some())
            .collect();
        let pinned: Vec<_> = resident.iter().filter(|(k, _)| pins.contains(*k)).collect();
        let body_bytes: usize = resident.iter().map(|(_, e)| e.resident_bytes()).sum();
        let display_mesh_bytes = c.display_mesh.borrow().bytes();
        let resident_bytes = body_bytes + display_mesh_bytes;
        let pinned_bytes = pinned.iter().map(|(_, e)| e.resident_bytes()).sum();
        let memory: Vec<_> = c
            .entries
            .values()
            .filter(|e| matches!(e.backing, Backing::Memory(_)))
            .collect();
        let disk_bytes = c.entries.values().map(|e| e.bytes).sum::<usize>()
            - memory.iter().map(|e| e.bytes).sum::<usize>();
        let checkpoints = self.timelines.values().flat_map(|d| d.branches.values()).map(|b| b.history.states.len()).sum();
        let (glyphs, glyph_bytes) = self.glyph_cache.borrow().stats();
        let model_keys = Self::artifact_keys(self.model_histories());
        let stored_shapes = c.entries.keys().filter(|key| model_keys.contains(*key)).count();
        let retained_for_actions = c.entries.len() - stored_shapes;
        let mut notes = vec!["Engine-wide totals across open scenes. Shape resident bytes use serialized BRep size, not OCCT heap usage.".to_owned(), "Branch heads, displayed shapes, and pending-edit return states are pinned and may exceed the configured budget. Kernel working memory, renderer/GPU buffers and sketch internal caches are not included in the byte totals.".to_owned()];
        notes.push(format!("Unpinned shapes and proxies are limited to {} MiB per document before applying the shared budget.", c.document_mib));
        if retained_for_actions > 0 {
            notes.push(format!("Undo/Redo retains {retained_for_actions} additional shapes. Byte totals include their backing and resident data."));
        }
        if let Some(w) = &c.warning {
            notes.push(w.clone());
        }
        Ok(CacheBreakdown {
            scope: "engine".to_owned(),
            budget_bytes: c.budget,
            resident_bytes,
            pinned_bytes,
            evictable_bytes: resident_bytes - pinned_bytes,
            resident_shapes: resident.len(),
            pinned_shapes: pinned.len(),
            stored_shapes,
            checkpoints,
            hits: c.hits,
            restores: c.restores,
            evictions: c.evictions,
            modeling_evaluations: self.modeling_evaluations,
            categories: vec![
                CacheCategory {
                    name: "Resident BRep and display proxies".into(),
                    entries: resident.len(),
                    bytes: Some(body_bytes),
                    accounting: "BRep serialized-size estimate plus proxy buffer allocation".into(),
                },
                CacheCategory {
                    name: "Reusable face meshes".into(),
                    entries: usize::from(display_mesh_bytes != 0),
                    bytes: Some(display_mesh_bytes),
                    accounting: "Estimated storage for the latest display mesh and exact face keys".into(),
                },
                CacheCategory {
                    name: "Serialized backing in memory".into(),
                    entries: memory.len(),
                    bytes: Some(memory.iter().map(|e| e.bytes).sum()),
                    accounting: "Exact payload bytes; WASM backing remains in memory".into(),
                },
                CacheCategory {
                    name: "Serialized backing on disk".into(),
                    entries: c.entries.len() - memory.len(),
                    bytes: Some(disk_bytes),
                    accounting: "Exact session-local file payload bytes".into(),
                },
                CacheCategory {
                    name: "Timeline checkpoints".into(),
                    entries: checkpoints,
                    bytes: None,
                    accounting: "Shared sketches and reference maps; not byte-accounted".into(),
                },
                CacheCategory {
                    name: "Glyph outlines".into(),
                    entries: glyphs,
                    bytes: Some(glyph_bytes),
                    accounting: "Existing cache allocation estimate".into(),
                },
                CacheCategory {
                    name: "Active previews".into(),
                    entries: self.previews.len() + self.sketch_previews.len(),
                    bytes: None,
                    accounting: "Transient geometry; not byte-accounted".into(),
                },
            ],
            notes,
        })
    }
    pub(super) fn configure_cache(&mut self, input: CacheConfigure) -> Result<CacheBreakdown> {
        self.scene(&input.scene_id)?;
        self.artifacts.budget = input.budget_bytes;
        self.artifacts.clear_display_mesh();
        self.trim_cache();
        self.cache_breakdown(&input.scene_id)
    }
    pub(super) fn adopt_artifacts(&mut self, rebuilt: &mut Engine) {
        let mut entries: Vec<_> = std::mem::take(&mut rebuilt.artifacts.entries)
            .into_iter()
            .collect();
        entries.sort_by_key(|(_, e)| e.used);
        for (key, mut entry) in entries {
            self.artifacts.clock += 1;
            entry.used = self.artifacts.clock;
            self.artifacts.entries.entry(key).or_insert(entry);
        }
        self.modeling_evaluations += rebuilt.modeling_evaluations;
        self.trim_cache();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn command(engine: &mut Engine, method: &str, params: Value) -> Value {
        serde_json::to_value(
            engine
                .execute(serde_json::from_value(json!({"method":method,"params":params})).unwrap())
                .unwrap(),
        )
        .unwrap()["value"]
            .clone()
    }
    fn fixture() -> (Engine, String) {
        let mut engine = Engine::default();
        let scene = command(&mut engine, "scene.create", json!({"name":"cache restore"}));
        let id = scene["id"].as_str().unwrap().to_owned();
        let sketch = command(
            &mut engine,
            "sketch.create",
            json!({"plane":scene["construction"]["builtin"]["planes"]["xy"]}),
        );
        let reference = json!({"sceneId":id,"id":sketch["id"]});
        command(
            &mut engine,
            "sketch.primitives.add",
            json!({"sketch":reference,"primitive":{"type":"rectangle","parameters":{"from":[0,0],"to":[10,10]}}}),
        );
        command(&mut engine, "sketch.complete", json!({"sketch":reference}));
        let profile = command(
            &mut engine,
            "sketch.regions.only",
            json!({"sketch":reference}),
        );
        for parameters in [json!({"length1":10}), json!({"length1":2,"mode":"cut"})] {
            command(
                &mut engine,
                "solid.extrude",
                json!({"profile":profile,"parameters":parameters}),
            );
        }
        engine
            .configure_cache(CacheConfigure {
                scene_id: id.clone(),
                budget_bytes: 0,
            })
            .unwrap();
        (engine, id)
    }
    #[test]
    fn per_document_lru_keeps_older_shapes_from_other_documents() {
        let (engine, id) = fixture();
        let body = engine.scenes[&id].bodies.values().next().unwrap();
        let mut cache = ArtifactCache { document_mib: 1, ..Default::default() };
        // Each proxy fits in one document alone. Two cannot coexist there.
        for key in ["scene-2:b:1", "scene-1:b:1", "scene-1:b:2"] {
            cache.insert(key.to_owned(), &body.shape).unwrap();
            let mut proxy = cache.display_proxy(&body.shape, body.reference.clone(), "1".into(), None).unwrap();
            proxy.positions.reserve_exact(150_000);
            *cache.entries[key].proxy.borrow_mut() = Some(proxy);
        }
        cache.get("scene-1:b:1").unwrap();
        cache.evict(&BTreeSet::new());
        assert_eq!(cache.evictions, 1);
        assert!(cache.entries["scene-2:b:1"].shape.is_some());
        assert!(cache.entries["scene-1:b:1"].shape.is_some());
        assert!(cache.entries["scene-1:b:2"].shape.is_none());
        assert!(cache.entries["scene-1:b:2"].proxy.borrow().is_none());
    }
    #[test]
    fn corrupt_backing_does_not_publish_a_partial_cursor() {
        let (mut engine, id) = fixture();
        let key = engine.histories[&id].states[2].bodies[0].key();
        let entry = engine.artifacts.entries.get_mut(&key).unwrap();
        entry.backing = Backing::Memory(b"broken cache".to_vec());
        let before = engine.timeline_status(&id).unwrap().cursor;
        assert!(engine
            .seek_timeline(TimelineSeek {
                scene_id: id.clone(),
                after: 2
            })
            .unwrap_err()
            .message
            .contains("integrity"));
        assert_eq!(engine.timeline_status(&id).unwrap().cursor, before);
        assert!(Shape::from_cache(b"PAMAT-SHAPE-999\n").is_err());
    }
    #[test]
    #[cfg(not(target_os = "emscripten"))]
    fn missing_backing_preserves_cursor_and_closing_releases_files() {
        let (mut engine, id) = fixture();
        let key = engine.histories[&id].states[2].bodies[0].key();
        let path = match &engine.artifacts.entries[&key].backing {
            Backing::File(path) => path.clone(),
            _ => panic!("Expected disk eviction"),
        };
        std::fs::remove_file(&path).unwrap();
        assert!(engine
            .seek_timeline(TimelineSeek {
                scene_id: id.clone(),
                after: 2
            })
            .is_err());
        assert_eq!(engine.timeline_status(&id).unwrap().cursor, 3);
        // A separate file is actually released by normal scene closure.
        let (mut other, id) = fixture();
        let files: Vec<_> = other
            .artifacts
            .entries
            .values()
            .filter_map(|e| match &e.backing {
                Backing::File(path) => Some(path.clone()),
                _ => None,
            })
            .collect();
        assert!(!files.is_empty());
        command(&mut other, "scene.close", json!({"sceneId":id}));
        assert!(files.iter().all(|p| !p.exists()));
    }
}

impl Engine {
    pub(super) fn evaluation_status(&self, scene: &str, entry: &TimelineEntry, graph: &DependencyGraph, definitions: &Scene, current: &Scene) -> (bool,String) {
        // The last occurrence and its owned objects depend on the complete evaluated prefix.
        if matches!(entry, TimelineEntry::Remove { .. }) { return (false, "resolve current removal targets".into()); }
        let Some((previous, _)) = self.histories.get(scene).and_then(|history| history.keys.get(entry.id())) else { return (false,"no retained result".into()); };
        let bodies = current.bodies.iter().map(|(id,b)| (id.clone(),b.revision)).collect();
        let sketches = current.timeline.iter().filter_map(|entry| match entry {
            TimelineEntry::Sketch {id} => current.sketches.get(id).map(|sketch| (id.clone(), Rc::new(sketch.clone()))), _ => None,
        }).collect();
        let next = super::dependencies::evaluation_key(definitions, entry, graph, &bodies, &current.features, &sketches, &current.face_topology, &current.data.construction);
        if previous == &next { return (true,"inputs unchanged".into()); }
        let mut reasons = vec![];
        if previous.definition != next.definition { reasons.push("definition changed".to_owned()); }
        let keys: BTreeSet<_> = previous.inputs.keys().chain(next.inputs.keys()).collect();
        reasons.extend(keys.into_iter().filter(|key| previous.inputs.get(*key) != next.inputs.get(*key)).map(|key| format!("changed {key}")));
        (false,reasons.join("; "))
    }
    // Apply only this feature's retained effects. Restoring a whole old snapshot here
    // would erase changes made by an independent feature earlier in the new path.
    pub(super) fn reuse_evaluation(&mut self, scene: &str, entry: &TimelineEntry, rebuilt: &mut Engine) -> Result<()> {
        let history = &self.histories[scene];
        let index = history.states.iter().position(|s| s.timeline.last().is_some_and(|e| e.id() == entry.id()))
            .ok_or_else(|| CoreError::new(ErrorCode::InvalidState, "Retained evaluation is unavailable"))?;
        let (_, before) = &history.keys[entry.id()];
        let after = &history.states[index];
        let target = rebuilt.scenes.get_mut(scene).unwrap();
        for body in &before.bodies {
            if !after.bodies.iter().any(|b| b.reference.id == body.reference.id) { target.bodies.remove(&body.reference.id); }
        }
        for body in &after.bodies {
            if before.bodies.iter().any(|b| b.key() == body.key()) { continue; }
            target.bodies.insert(body.reference.id.clone(), Body {
                reference: body.reference.clone(), shape: self.artifacts.get(&body.key())?, revision: body.revision, created_at: body.created_at,
            });
        }
        target.face_topology.apply_delta(&before.face_topology, &after.face_topology);
        for (key, value) in &after.lineage {
            if before.lineage.get(key) != Some(value) { target.face_successors.insert(key.clone(), value.clone()); }
        }
        for key in before.lineage.keys() { if !after.lineage.contains_key(key) { target.face_successors.remove(key); } }
        match entry {
            TimelineEntry::Sketch {id} => { target.sketches.insert(id.clone(), (*after.sketches[id]).clone()); },
            TimelineEntry::Extrude {id} | TimelineEntry::Revolve {id} | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet {id} | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
                | TimelineEntry::MeshGenerateRegions {id}
                | TimelineEntry::MeshRegenerateRegions {id}
                | TimelineEntry::MeshCombineRegions {id}
                | TimelineEntry::MeshSplitRegion {id}
                | TimelineEntry::MeshCreateRegion {id}
                | TimelineEntry::MeshReassignTriangles {id}
                | TimelineEntry::MeshAssignSurface {id}
                | TimelineEntry::MeshRefitRegions {id}
                | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id,..} => { target.install_part_geometry(&after.features[id].data)?; target.install_construction(&after.features[id].data); target.features.insert(id.clone(), after.features[id].clone()); },
            TimelineEntry::Branch {..} => {},
        }
        target.timeline.push(entry.clone());
        Ok(())
    }
}

impl TimelineHistory {
    pub(super) fn through(&self) -> usize {
        self.valid_through
    }

    pub(super) fn invalidate_after(&mut self, after: usize) {
        // Keep per-feature results for dependency-checked reuse; only their
        // availability as complete current scene checkpoints is invalidated.
        self.valid_through = self.valid_through.min(after);
    }

    pub(super) fn retain_suffix(&mut self, previous: &Self, definitions: &Scene, unchanged: bool) {
        let through = self.through();
        if previous.states.last().is_none_or(|s| !s.timeline.iter().map(|e| e.id()).eq(definitions.timeline.iter().map(|e| e.id()))) { return; }
        if self.states.is_empty() {
            self.states.extend(previous.states.iter().take(1).cloned());
        }
        self.states.extend(previous.states.iter().skip(through + 1).cloned());
        for entry in definitions.timeline.iter().skip(through) {
            if let Some(key) = previous.keys.get(entry.id()) {
                self.keys.insert(entry.id().into(), key.clone());
            }
        }
        if unchanged { self.valid_through = through.max(previous.valid_through); }
    }

    pub(super) fn input_faces(&self, feature: &str) -> Option<&crate::model::FaceTopology> {
        let index = self.states.iter().position(|state| state.timeline.last().is_some_and(|entry| entry.id() == feature))?;
        index.checked_sub(1).map(|before| &self.states[before].face_topology)
    }

    pub(super) fn archived_scenes<'a>(&'a self, source: &'a Scene, artifacts: &'a ArtifactCache)
        -> impl ExactSizeIterator<Item = Result<Scene>> + 'a
    {
        self.states.iter().take(self.valid_through + 1).map(move |snapshot| {
            let mut scene = Scene::new(source.data.id.clone(), source.data.name.clone(), source.data.units);
            scene.data = source.data.clone();
            scene.data.construction = snapshot.construction.clone();
            scene.parameters = source.parameters.clone();
            scene.timeline = snapshot.timeline.clone();
            scene.sketches = snapshot.sketches.iter().map(|(id, s)| (id.clone(), (**s).clone())).collect();
            scene.features = snapshot.features.clone();
            scene.apply_plane_displays(&source.data.construction.plane_displays);
            scene.face_successors = snapshot.lineage.clone();
            scene.face_topology = snapshot.face_topology.clone();
            for body in &snapshot.bodies {
                // Saving cold history must not repopulate the LRU or change its order.
                let entry = artifacts.entries.get(&body.key()).ok_or_else(||
                    CoreError::new(ErrorCode::InvalidState, "Checkpoint shape is unavailable"))?;
                scene.bodies.insert(body.reference.id.clone(), Body {
                    reference: body.reference.clone(), created_at: body.created_at,
                    revision: body.revision, shape: match &entry.shape {
                        Some(shape) => shape.clone(),
                        None => entry.restore()?,
                    },
                });
            }
            Ok(scene)
        })
    }

    pub(super) fn sketch_revision(&self, id: &str) -> Option<u64> {
        self.states.last()?.sketches.get(id).map(|s| s.revision)
    }
    pub(super) fn prefix(mut self, after: usize) -> Self {
        self.states.truncate(after + 1);
        self.valid_through = self.valid_through.min(after);
        let ids: BTreeSet<_> = self.states.last().into_iter().flat_map(|s| &s.timeline).map(|e| e.id().to_owned()).collect();
        self.keys.retain(|id, _| ids.contains(id));
        self
    }
}

impl TimelineHistory {
    pub(super) fn rekey(&mut self, definitions: &Scene) {
        let graph = Engine::graph_for_scene(definitions, Some(self));
        for index in 1..self.states.len().min(self.valid_through + 1) {
            let before = &self.states[index - 1];
            if let Some(entry) = self.states[index].timeline.last().filter(|entry| self.keys.contains_key(entry.id())) {
                let bodies = before.bodies.iter().map(|b| (b.reference.id.clone(),b.revision)).collect();
                let key = super::dependencies::evaluation_key(definitions, entry, &graph, &bodies, &before.features, &before.sketches, &before.face_topology, &before.construction);
                self.keys.insert(entry.id().into(), (key, Rc::clone(before)));
            }
        }
    }
}
