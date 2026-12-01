//! Desktop implementation of the editor's DocumentStorage adapter.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
#[cfg(feature = "editor-smoke")]
use tauri::Manager;
use tauri::State;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    name: String,
    kind: String,
    modified_at: u64,
    opened_at: u64,
    thumbnail: String,
}
#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    List,
    Read {
        id: String,
    },
    Remove {
        id: String,
    },
    Remember {
        entry: Entry,
    },
    Write {
        base64: String,
        thumbnail: String,
        name: String,
        recovery_id: Option<String>,
        destination: Option<String>,
    },
}
pub struct Storage {
    root: PathBuf,
    lock: Mutex<()>,
}
impl Storage {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            lock: Mutex::new(()),
        }
    }
    #[cfg(feature = "editor-smoke")]
    pub fn cleanup(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }

    fn path(&self, id: &str) -> Result<PathBuf, String> {
        if let Some(path) = id.strip_prefix("file:") {
            let path = PathBuf::from(path);
            if path.is_absolute() {
                return Ok(path);
            }
        }
        if let Some(key) = id.strip_prefix("recovery:") {
            if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Ok(self.root.join("recovery").join(format!("{key}.pamatcad")));
            }
        }
        Err("Invalid document location".into())
    }
    fn entries(&self) -> Result<BTreeMap<String, Entry>, String> {
        match std::fs::read(self.root.join("recents.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.to_string()),
        }
    }
    fn index(&self, entries: &BTreeMap<String, Entry>) -> Result<(), String> {
        std::fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        atomic_write(
            &self.root.join("recents.json"),
            &serde_json::to_vec_pretty(entries).map_err(|e| e.to_string())?,
        )
    }
    fn execute(&self, request: Request) -> Result<serde_json::Value, String> {
        let _guard = self.lock.lock().map_err(|_| "Document storage stopped")?;
        let mut entries = self.entries()?;
        match request {
            Request::List => {
                let mut items: Vec<_> = entries.into_values().collect();
                for entry in &mut items {
                    if let Ok(m) = std::fs::metadata(self.path(&entry.id)?) {
                        entry.modified_at = modified(&m);
                    }
                }
                items.sort_by_key(|e| std::cmp::Reverse(e.opened_at));
                serde_json::to_value(items).map_err(|e| e.to_string())
            }
            Request::Read { id } => {
                let path = self.path(&id)?;
                let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
                let m = std::fs::metadata(&path).map_err(|e| e.to_string())?;
                let mut entry = entries.remove(&id).unwrap_or(Entry {
                    id: id.clone(),
                    name: path
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into(),
                    kind: if id.starts_with("recovery:") {
                        "autosave"
                    } else {
                        "manual"
                    }
                    .into(),
                    modified_at: modified(&m),
                    opened_at: now(),
                    thumbnail: String::new(),
                });
                entry.modified_at = modified(&m);
                Ok(serde_json::json!({"entry":entry,"base64":STANDARD.encode(bytes)}))
            }
            Request::Write {
                base64,
                thumbnail,
                name,
                recovery_id,
                destination,
            } => {
                static NEXT: AtomicU64 = AtomicU64::new(0);
                let id = if let Some(path) = destination {
                    format!("file:{path}")
                } else {
                    match recovery_id {
                        Some(id) if id.starts_with("recovery:") => id,
                        Some(_) => return Err("Recovery save requires a recovery location".into()),
                        None => format!(
                            "recovery:{}-{}-{}",
                            now(),
                            std::process::id(),
                            NEXT.fetch_add(1, Ordering::Relaxed)
                        ),
                    }
                };
                let path = self.path(&id)?;
                let bytes = STANDARD.decode(base64).map_err(|e| e.to_string())?;
                if !bytes.starts_with(b"PK\x03\x04") {
                    return Err("Not a PamatCAD ZIP archive".into());
                }
                if id.starts_with("recovery:") {
                    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
                }
                atomic_write(&path, &bytes)?;
                let entry = Entry {
                    id: id.clone(),
                    name,
                    kind: if id.starts_with("recovery:") {
                        "autosave"
                    } else {
                        "manual"
                    }
                    .into(),
                    modified_at: modified(&std::fs::metadata(path).map_err(|e| e.to_string())?),
                    opened_at: now(),
                    thumbnail,
                };
                entries.insert(id, entry.clone());
                self.index(&entries)?;
                serde_json::to_value(entry).map_err(|e| e.to_string())
            }
            Request::Remember { mut entry } => {
                self.path(&entry.id)?;
                entry.opened_at = now();
                entries.insert(entry.id.clone(), entry);
                self.index(&entries)?;
                Ok(serde_json::Value::Null)
            }
            Request::Remove { id } => {
                // Classification comes from the stored record, never from a UI-supplied kind.
                if let Some(entry) = entries.get(&id) {
                    if entry.kind == "autosave" && id.starts_with("recovery:") {
                        match std::fs::remove_file(self.path(&id)?) {
                            Ok(()) => {}
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                            Err(e) => return Err(e.to_string()),
                        }
                    }
                }
                entries.remove(&id);
                self.index(&entries)?;
                Ok(serde_json::Value::Null)
            }
        }
    }
}
fn modified(m: &std::fs::Metadata) -> u64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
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
#[tauri::command]
pub async fn document_storage(
    storage: State<'_, std::sync::Arc<Storage>>,
    request: Request,
) -> Result<serde_json::Value, String> {
    let storage = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || storage.execute(request))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn document_choose_file(
    window: tauri::WebviewWindow,
    save: bool,
    name: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(feature = "editor-smoke"))]
        {
            use tauri_plugin_dialog::DialogExt;
            let filename = format!("{}.pamatcad", name.trim_end_matches(".pamatcad"));
            let dialog = window
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("PamatCAD document", &["pamatcad"])
                .set_file_name(filename);
            let path = if save {
                dialog.blocking_save_file()
            } else {
                dialog.blocking_pick_file()
            };
            path.map(|p| {
                p.into_path()
                    .map(|p| p.to_string_lossy().into_owned())
                    .map_err(|e| e.to_string())
            })
            .transpose()
        }
        #[cfg(feature = "editor-smoke")]
        {
            if !save {
                return Ok(None);
            }
            let storage = window.state::<std::sync::Arc<Storage>>();
            let directory = storage.root.join("manual");
            std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
            Ok(Some(
                directory
                    .join(format!("{}.pamatcad", name.replace(['/', '\\'], "_")))
                    .to_string_lossy()
                    .into(),
            ))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
