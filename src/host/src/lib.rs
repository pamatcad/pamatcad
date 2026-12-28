#[cfg(any(target_os = "linux", target_os = "macos"))]
pub mod cli_install;
pub mod web_export;
pub mod mcp;
mod rpc;
mod websocket;

use pamatcad_core::{
    batch::{Batch, Item},
    error::{CoreError, ErrorCode, Result},
    protocol::{Request, Response, SceneData},
    Engine, OpenProgress,
};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
use tokio::sync::{mpsc, oneshot};

fn next_session() -> u64 {
    static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);
    NEXT_SESSION.fetch_add(1, Ordering::Relaxed)
}

enum Job {
    Execute {
        session: u64,
        request: Request,
        legacy: Option<String>,
        progress: Option<OpenProgress>,
        reply: oneshot::Sender<Result<Response>>,
    },
    Batch {
        session: u64,
        batch: Batch,
        reply: oneshot::Sender<Result<Vec<Item>>>,
    },
    Disconnect(u64),
    ListScenes(oneshot::Sender<Vec<SceneData>>),
}

#[derive(Clone)]
pub struct Host {
    sender: mpsc::Sender<Job>,
}

impl Default for Host {
    fn default() -> Self {
        Self::with_material_file(std::env::var_os("PAMATCAD_MATERIALS_FILE").map(PathBuf::from))
    }
}

impl Host {
    pub fn with_material_file(path: Option<PathBuf>) -> Self {
        let (sender, mut receiver) = mpsc::channel::<Job>(32);
        std::thread::spawn(move || {
            // OCCT shapes never cross thread boundaries; requests are serialized here.
            let mut engine = Engine::default();
            while let Some(job) = receiver.blocking_recv() {
                match job {
                    Job::Execute {
                        session,
                        request,
                        legacy,
                        progress,
                        reply,
                    } => {
                        let result = match path.as_deref() {
                            Some(file)
                                if matches!(
                                    request,
                                    Request::MaterialsCollections(_) | Request::MaterialsEdit(_)
                                ) =>
                            {
                                stored_materials(&mut engine, file, request, legacy.as_deref())
                            }
                            _ => engine.execute_with_progress(session, request, progress),
                        };
                        let _ = reply.send(result);
                    }
                    Job::Batch { session, batch, reply } => {
                        let result = batch.run(&mut engine, |engine, request| match path.as_deref() {
                            Some(file) if matches!(request, Request::MaterialsCollections(_) | Request::MaterialsEdit(_)) =>
                                stored_materials(engine, file, request, None),
                            _ => engine.execute_for(session, request),
                        });
                        let _ = reply.send(result);
                    }
                    Job::Disconnect(id) => engine.end_session(id),
                    Job::ListScenes(reply) => {
                        let _ = reply.send(engine.scene_catalog().cloned().collect());
                    }
                }
            }
        });
        Self { sender }
    }
}

impl Host {
    pub async fn execute(
        &self,
        request: Request,
    ) -> std::result::Result<Result<Response>, &'static str> {
        self.execute_for(0, request).await
    }

    pub async fn execute_batch(&self, session: u64, batch: Batch) -> Result<Vec<Item>> {
        let (reply, receiver) = oneshot::channel();
        let stopped = || CoreError::new(ErrorCode::InvalidState, "Core worker stopped");
        self.sender.send(Job::Batch { session, batch, reply }).await.map_err(|_| stopped())?;
        receiver.await.map_err(|_| stopped())?
    }

    async fn list_scenes(&self) -> std::result::Result<Vec<SceneData>, &'static str> {
        let (reply, receiver) = oneshot::channel();
        self.sender
            .send(Job::ListScenes(reply))
            .await
            .map_err(|_| "Core worker stopped")?;
        receiver.await.map_err(|_| "Core worker stopped")
    }

    async fn disconnect(&self, session: u64) {
        let _ = self.sender.send(Job::Disconnect(session)).await;
    }

    async fn execute_for(
        &self,
        session: u64,
        request: Request,
    ) -> std::result::Result<Result<Response>, &'static str> {
        self.dispatch(session, request, None, None).await
    }

    pub async fn execute_with_legacy_materials(
        &self,
        request: Request,
        legacy: Option<String>,
    ) -> std::result::Result<Result<Response>, &'static str> {
        self.dispatch(0, request, legacy, None).await
    }

    pub async fn dispatch(
        &self,
        session: u64,
        request: Request,
        legacy: Option<String>,
        progress: Option<OpenProgress>,
    ) -> std::result::Result<Result<Response>, &'static str> {
        let (reply, receiver) = oneshot::channel();
        self.sender
            .send(Job::Execute {
                session,
                legacy,
                progress,
                request,
                reply,
            })
            .await
            .map_err(|_| "Core worker stopped")?;
        receiver.await.map_err(|_| "Core worker stopped")
    }
}

pub use websocket::serve;

fn stored_materials(
    engine: &mut Engine,
    path: &Path,
    request: Request,
    legacy: Option<&str>,
) -> Result<Response> {
    let failure = |e: std::io::Error| {
        CoreError::new(ErrorCode::InvalidState, format!("Material storage: {e}"))
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(failure)?;
    }
    // Serialize the read/check/write sequence across desktop and CLI processes.
    let lock = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_added_extension("lock"))
        .map_err(failure)?;
    lock.lock().map_err(failure)?;
    let bytes = match std::fs::read_to_string(path) {
        Ok(data) => Some(data),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(failure(e)),
    };
    let (response, write) =
        engine.execute_with_material_storage(request, bytes.as_deref().or(legacy))?;
    if let Some(data) = write {
        atomic_write(path, data.as_bytes())
            .map_err(|msg| CoreError::new(ErrorCode::InvalidState, msg))?;
    }
    Ok(response)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::result::Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let temporary = path.with_file_name(format!(
        ".pamatcad-{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&temporary, path)
    })()
    .map_err(|e: std::io::Error| e.to_string());
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

#[test]
fn material_file_migrates_once_and_survives_restarts() {
    use pamatcad_core::protocol::{MaterialChange, MaterialEdits, MaterialQuery, SolidMaterial};
    let root = std::env::temp_dir().join(format!("pamatcad-materials-test-{}", std::process::id()));
    let file = root.join("materials.json");
    let query = || Request::MaterialsCollections(MaterialQuery {});
    let material = SolidMaterial {
        id: "legacy-copy".into(),
        collection: "Shop".into(),
        ..Default::default()
    };
    let legacy = serde_json::json!([{"name":"Shop","items":[material]}]).to_string();
    let mut engine = Engine::default();
    let Response::MaterialsCollections(data) =
        stored_materials(&mut engine, &file, query(), Some(&legacy)).unwrap()
    else {
        panic!("Expected material collections")
    };
    let section = &data.user[0].sections[0];
    assert_eq!(section.name, "General");
    assert_eq!(section.materials[0].id, "legacy-copy");
    let migrated = std::fs::read(&file).unwrap();
    let rename = |preview| {
        Request::MaterialsEdit(MaterialEdits {
            changes: vec![MaterialChange::RenameCollection {
                collection: "Shop".into(),
                name: "Tools".into(),
            }],
            revision: Some(data.revision),
            preview,
        })
    };
    stored_materials(&mut engine, &file, rename(true), None).unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), migrated);
    stored_materials(&mut engine, &file, rename(false), None).unwrap();
    let Response::MaterialsCollections(reopened) =
        stored_materials(&mut Engine::default(), &file, query(), Some(&legacy)).unwrap()
    else {
        panic!("Expected material collections")
    };
    assert_eq!(reopened.user[0].name, "Tools");
    std::fs::write(&file, b"broken").unwrap();
    assert!(stored_materials(&mut engine, &file, rename(false), Some(&legacy)).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"broken");
    std::fs::remove_dir_all(root).unwrap();
}
