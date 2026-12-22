//! Desktop implementation of the editor's DocumentStorage adapter.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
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
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    opened_at: u64,
    thumbnail: String,
    #[serde(default = "listed_by_default")]
    listed: bool,
}
fn listed_by_default() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    List,
    Browse {
        id: Option<String>,
        #[serde(default)]
        show_hidden: bool,
    },
    Status { id: String },
    Thumbnail { id: String },
    RenameFolder { id: String, name: String },
    CreateFolder {
        parent: String,
        name: String,
    },
    Destination {
        parent: String,
        name: String,
    },
    Rename {
        id: String,
        name: String,
    },
    Forget {
        id: String,
    },
    Delete {
        id: String,
        folder: bool,
        preserve: Option<String>,
    },
    Download {
        id: String,
        destination: String,
    },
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

    fn home(&self) -> Result<PathBuf, String> {
        #[cfg(feature = "editor-smoke")]
        {
            let path = self.root.join("manual");
            std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
            Ok(path)
        }
        #[cfg(not(feature = "editor-smoke"))]
        {
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(PathBuf::from)
                .ok_or_else(|| "Home directory is unavailable".into())
        }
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
            Request::Thumbnail { .. } | Request::Status { .. } => unreachable!("Independent reads bypass the document storage lock"),
            Request::Browse { id, show_hidden } => {
                let path = match id {
                    Some(id) => self.path(&id)?,
                    None => self.home()?,
                };
                let mut folders = Vec::new();
                let mut files = Vec::new();
                for item in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
                    let item = item.map_err(|e| e.to_string())?;
                    let child = item.path();
                    let Ok(metadata) = item.metadata() else {
                        continue;
                    };
                    if !show_hidden && hidden(&child, &metadata) { continue; }
                    if metadata.is_dir() {
                        folders.push(folder_info(&child));
                    } else if metadata.is_file() {
                        files.push(file_entry(&child, &metadata, &entries));
                    }
                }
                let mut result = folder_info(&path);
                result["folders"] = serde_json::json!(folders);
                result["files"] = serde_json::json!(files);
                Ok(result)
            }
            Request::CreateFolder { parent, name } => {
                valid_name(&name)?;
                std::fs::create_dir(self.path(&parent)?.join(name)).map_err(|e| e.to_string())?;
                Ok(serde_json::Value::Null)
            }
            Request::RenameFolder { id, name } => {
                valid_name(&name)?;
                let path = self.path(&id)?;
                if path.parent().is_none() || path == self.home()? { return Err("Cannot rename the storage root".into()); }
                if !path.is_dir() { return Err("The folder no longer exists".into()); }
                let destination = path.with_file_name(name);
                if path != destination && destination.exists() { return Err("A folder with that name already exists".into()); }
                std::fs::rename(&path, &destination).map_err(|e| e.to_string())?;
                let mut renamed = BTreeMap::new();
                for (id, mut entry) in entries {
                    if let Ok(source) = self.path(&id) {
                        if let Ok(relative) = source.strip_prefix(&path) {
                            entry.id = format!("file:{}", destination.join(relative).display());
                        }
                    }
                    renamed.insert(entry.id.clone(), entry);
                }
                if let Err(error) = self.index(&renamed) {
                    std::fs::rename(&destination, &path).map_err(|rollback| format!("{error}; could not restore the folder: {rollback}"))?;
                    return Err(error);
                }
                Ok(folder_info(&destination))
            }
            Request::Destination { parent, name } => {
                valid_name(&name)?;
                let directory = self.path(&parent)?;
                if !directory.is_dir() {
                    return Err("The folder no longer exists".into());
                }
                let path = directory.join(format!("{name}.pamatcad"));
                let exists = path.try_exists().map_err(|e| e.to_string())?;
                Ok(serde_json::json!({"id":format!("file:{}",path.display()),"exists":exists}))
            }
            Request::Forget { id } => {
                if let Some(entry) = entries.get_mut(&id) {
                    entry.listed = false;
                }
                self.index(&entries)?;
                Ok(serde_json::Value::Null)
            }
            Request::Delete {
                id,
                folder,
                preserve,
            } => {
                let path = self.path(&id)?;
                if let Some(destination) = preserve {
                    if let (Ok(source), Ok(target)) =
                        (path.canonicalize(), self.path(&destination)?.canonicalize())
                    {
                        if source == target {
                            return Ok(serde_json::Value::Null);
                        }
                    }
                }
                if folder {
                    if path.parent().is_none() || path == self.home()? {
                        return Err("Cannot delete the storage root".into());
                    }
                    std::fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
                } else {
                    match std::fs::remove_file(&path) {
                        Ok(()) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(e) => return Err(e.to_string()),
                    }
                }
                entries.retain(|key, _| {
                    self.path(key).map_or(true, |p| {
                        if folder {
                            !p.starts_with(&path)
                        } else {
                            p != path
                        }
                    })
                });
                self.index(&entries)?;
                Ok(serde_json::Value::Null)
            }
            Request::Rename { id, name } => {
                valid_name(&name)?;
                let path = self.path(&id)?;
                let destination = path.with_file_name(format!("{name}.pamatcad"));
                if path != destination && destination.exists() {
                    return Err("A file with that name already exists".into());
                }
                std::fs::rename(&path, &destination).map_err(|e| e.to_string())?;
                let metadata = std::fs::metadata(&destination).map_err(|e| e.to_string())?;
                let mut entry = file_entry(&destination, &metadata, &entries);
                if let Some(old) = entries.remove(&id) {
                    entry.thumbnail = old.thumbnail;
                    entry.opened_at = old.opened_at;
                }
                entries.insert(entry.id.clone(), entry.clone());
                self.index(&entries)?;
                serde_json::to_value(entry).map_err(|e| e.to_string())
            }
            Request::Download { id, destination } => {
                let bytes = std::fs::read(self.path(&id)?).map_err(|e| e.to_string())?;
                atomic_write(&PathBuf::from(destination), &bytes)?;
                Ok(serde_json::Value::Null)
            }
            Request::List => {
                let mut items: Vec<_> = entries
                    .into_values()
                    .filter(|entry| entry.listed || entry.kind == "autosave")
                    .collect();
                for entry in &mut items {
                    if let Ok(m) = std::fs::metadata(self.path(&entry.id)?) {
                        entry.modified_at = modified(&m);
                        entry.size = m.is_file().then(|| m.len());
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
                    size: None,
                    opened_at: now(),
                    thumbnail: String::new(),
                    listed: true,
                });
                entry.modified_at = modified(&m);
                entry.size = Some(m.len());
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
                    name: if id.starts_with("file:") {
                        path.file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into()
                    } else {
                        name
                    },
                    kind: if id.starts_with("recovery:") {
                        "autosave"
                    } else {
                        "manual"
                    }
                    .into(),
                    modified_at: modified(&std::fs::metadata(path).map_err(|e| e.to_string())?),
                    size: Some(bytes.len() as u64),
                    opened_at: now(),
                    thumbnail,
                    listed: true,
                };
                entries.insert(id, entry.clone());
                self.index(&entries)?;
                serde_json::to_value(entry).map_err(|e| e.to_string())
            }
            Request::Remember { mut entry } => {
                self.path(&entry.id)?;
                entry.opened_at = now();
                entry.listed = true;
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
fn valid_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "\\/<>:\"|?*".contains(c))
    {
        return Err("Enter a valid filename".into());
    }
    Ok(())
}
fn folder_info(path: &Path) -> serde_json::Value {
    serde_json::json!({"id":format!("file:{}",path.display()),"name":path.file_name().unwrap_or(path.as_os_str()).to_string_lossy(),"parent":path.parent().map(|p|format!("file:{}",p.display()))})
}
fn hidden(path: &Path, metadata: &std::fs::Metadata) -> bool {
    if path.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.')) { return true; }
    #[cfg(windows)]
    { use std::os::windows::fs::MetadataExt; if metadata.file_attributes() & 2 != 0 { return true; } }
    #[cfg(target_os = "macos")]
    { use std::os::macos::fs::MetadataExt; if metadata.st_flags() & 0x8000 != 0 { return true; } }
    let _ = metadata;
    false
}
fn file_entry(
    path: &Path,
    metadata: &std::fs::Metadata,
    entries: &BTreeMap<String, Entry>,
) -> Entry {
    let id = format!("file:{}", path.display());
    let mut entry = entries.get(&id).cloned().unwrap_or(Entry {
        id,
        name: String::new(),
        kind: "manual".into(),
        modified_at: 0,
        size: None,
        opened_at: 0,
        thumbnail: String::new(),
        listed: true,
    });
    entry.name = (if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pamatcad")) { path.file_stem() } else { path.file_name() })
        .unwrap_or_default()
        .to_string_lossy()
        .into();
    entry.modified_at = modified(metadata);
    entry.size = Some(metadata.len());
    entry
}
fn modified(m: &std::fs::Metadata) -> u64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}
pub(super) use pamatcad_host::atomic_write;
#[tauri::command]
pub async fn document_storage(
    storage: State<'_, std::sync::Arc<Storage>>,
    request: Request,
) -> Result<serde_json::Value, String> {
    let storage = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match request {
        Request::Status { id } => {
            let stats = fs4::statvfs(storage.path(&id)?).map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "total": stats.total_space(),
                "available": stats.available_space(),
            }))
        }
        Request::Thumbnail { id } => super::thumbnails::cached(&storage.root, &storage.path(&id)?).map(serde_json::Value::String),
        request => storage.execute(request),
    })
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn document_choose_file(
    window: tauri::WebviewWindow,
    save: bool,
    name: String,
    filename: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(feature = "editor-smoke"))]
        {
            use tauri_plugin_dialog::DialogExt;
            let generic = filename.is_some();
            let filename = filename.unwrap_or_else(|| format!("{}.pamatcad", name.trim_end_matches(".pamatcad")));
            let dialog = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_file_name(filename);
            let dialog = if generic { dialog } else { dialog.add_filter("PamatCAD document", &["pamatcad"]) };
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
                    .join(filename.unwrap_or_else(|| format!("{}.pamatcad", name.replace(['/', '\\'], "_"))))
                    .to_string_lossy()
                    .into(),
            ))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn choose_solid_import(window: tauri::WebviewWindow) -> Result<Option<serde_json::Value>, String> {
    use tauri_plugin_dialog::DialogExt;
    use std::io::Read;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window.dialog().file().set_parent(&window)
            .add_filter("Solid geometry", &["step", "stp", "brep", "brp"])
            .blocking_pick_file() else { return Ok(None); };
        let path = file.into_path().map_err(|error| error.to_string())?;
        let filename = path.file_name().ok_or("Import file has no filename")?.to_string_lossy();
        let limit = 512 * 1024 * 1024;
        let mut bytes = Vec::new();
        std::fs::File::open(&path).map_err(|error| error.to_string())?
            .take(limit + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
        if bytes.len() as u64 > limit { return Err("Import file is too large".into()); }
        Ok(Some(serde_json::json!({"filename": filename, "base64": STANDARD.encode(bytes)})))
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_save_rename_recents_and_delete() {
        let root = std::env::temp_dir().join(format!(
            "pamatcad-storage-test-{}-{}",
            std::process::id(),
            now()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let storage = Storage::new(root.join("index"));
        let parent = format!("file:{}", root.display());
        let result = (|| -> Result<(), String> {
            storage.execute(Request::CreateFolder {
                parent: parent.clone(),
                name: "Projects".into(),
            })?;
            let folder = format!("file:{}", root.join("Projects").display());
            let destination = storage.execute(Request::Destination {
                parent: folder.clone(),
                name: "Part".into(),
            })?["id"]
                .as_str()
                .unwrap()
                .to_string();
            let entry = storage.execute(Request::Write {
                base64: STANDARD.encode(b"PK\x03\x04test archive"),
                thumbnail: "preview".into(),
                name: "Old scene name".into(),
                recovery_id: None,
                destination: Some(destination.trim_start_matches("file:").into()),
            })?;
            assert_eq!(entry["name"], "Part");
            storage.execute(Request::Forget {
                id: destination.clone(),
            })?;
            assert!(storage
                .execute(Request::List)?
                .as_array()
                .unwrap()
                .is_empty());
            let browse = storage.execute(Request::Browse {
                id: Some(folder.clone()),
                show_hidden: false,
            })?;
            assert_eq!(browse["files"].as_array().unwrap().len(), 1);
            assert_eq!(browse["files"][0]["thumbnail"], "preview");
            let renamed = storage.execute(Request::Rename {
                id: destination.clone(),
                name: "Renamed".into(),
            })?;
            assert!(!root.join("Projects/Part.pamatcad").exists());
            assert_eq!(renamed["name"], "Renamed");
            let id = renamed["id"].as_str().unwrap().to_string();
            assert!(storage.execute(Request::Read { id: id.clone() }).is_ok());
            assert_eq!(
                storage.execute(Request::Destination {
                    parent: folder.clone(),
                    name: "Renamed".into()
                })?["exists"],
                true
            );
            storage.execute(Request::Delete {
                id: id.clone(),
                folder: false,
                preserve: Some(format!(
                    "file:{}",
                    root.join("Projects/../Projects/Renamed.pamatcad").display()
                )),
            })?;
            assert!(storage.execute(Request::Read { id: id.clone() }).is_ok());
            let download = root.join("downloaded.pamatcad");
            storage.execute(Request::Download {
                id: id.clone(),
                destination: download.to_string_lossy().into(),
            })?;
            assert_eq!(std::fs::read(&download).unwrap(), b"PK\x03\x04test archive");
            assert_eq!(storage.execute(Request::List)?.as_array().unwrap().len(), 1);
            let collision = root.join("Projects/Existing.pamatcad");
            std::fs::write(&collision, b"keep existing").unwrap();
            assert!(storage
                .execute(Request::Rename {
                    id: id.clone(),
                    name: "Existing".into()
                })
                .is_err());
            assert_eq!(std::fs::read(&collision).unwrap(), b"keep existing");
            assert!(storage
                .execute(Request::CreateFolder {
                    parent: folder.clone(),
                    name: "../outside".into()
                })
                .is_err());
            std::fs::write(root.join("Projects/notes.txt"), b"notes").unwrap();
            std::fs::write(root.join("Projects/.hidden.txt"), b"hidden").unwrap();
            std::fs::create_dir(root.join("Projects/.hidden-folder")).unwrap();
            let visible = storage.execute(Request::Browse { id: Some(folder.clone()), show_hidden: false })?;
            assert!(visible["files"].as_array().unwrap().iter().any(|f| f["name"] == "notes.txt"));
            assert_eq!(visible["folders"].as_array().unwrap().len(), 0);
            let all = storage.execute(Request::Browse { id: Some(folder.clone()), show_hidden: true })?;
            assert_eq!(all["files"].as_array().unwrap().len(), visible["files"].as_array().unwrap().len() + 1);
            assert_eq!(all["folders"].as_array().unwrap().len(), 1);
            std::fs::create_dir(root.join("Existing")).unwrap();
            assert!(storage.execute(Request::RenameFolder { id: folder.clone(), name: "Existing".into() }).is_err());
            let renamed = storage.execute(Request::RenameFolder { id: folder.clone(), name: "Models".into() })?;
            assert!(!root.join("Projects").exists());
            let moved_id = format!("file:{}", root.join("Models/Renamed.pamatcad").display());
            assert_eq!(storage.execute(Request::List)?[0]["id"], moved_id);
            assert!(storage.execute(Request::Read { id: moved_id.clone() }).is_ok());
            storage.execute(Request::Delete {
                id: renamed["id"].as_str().unwrap().into(),
                folder: true,
                preserve: None,
            })?;
            assert!(storage.execute(Request::Read { id }).is_err());
            assert!(storage
                .execute(Request::List)?
                .as_array()
                .unwrap()
                .is_empty());
            Ok(())
        })();
        let _ = std::fs::remove_dir_all(&root);
        result.unwrap();
    }
}
