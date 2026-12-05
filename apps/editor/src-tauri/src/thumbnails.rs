//! Thumbnail readers run in a separate process, never in the UI or storage lock.
use std::{hash::{Hash, Hasher}, io::{Read, Write}, path::Path};

const MAX_THUMBNAIL: u64 = 8 * 1024 * 1024;

pub fn run_worker() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--document-thumbnail")) { return false; }
    if let Some(path) = args.next() {
        if let Ok(bytes) = extract(Path::new(&path)) { let _ = std::io::stdout().write_all(&bytes); }
    }
    true
}

fn extract(path: &Path) -> Result<Vec<u8>, String> {
    // Future format readers dispatch here; the browsing UI need not change.
    match path.extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("pamatcad") => {
            let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
            let mut entry = archive.by_name("thumbnail.png").map_err(|e| e.to_string())?;
            if entry.size() > MAX_THUMBNAIL { return Err("Thumbnail is too large".into()); }
            let mut bytes = Vec::new();
            (&mut entry).take(MAX_THUMBNAIL + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            if bytes.len() as u64 > MAX_THUMBNAIL || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") { return Err("Invalid PNG thumbnail".into()); }
            Ok(bytes)
        }
        _ => Ok(Vec::new()),
    }
}

pub fn cached(root: &Path, path: &Path) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let metadata = path.metadata().map_err(|e| e.to_string())?;
    let mut key = std::collections::hash_map::DefaultHasher::new();
    ("thumbnail-v1", &path, metadata.len(), metadata.modified().map_err(|e| e.to_string())?).hash(&mut key);
    let directory = root.join("thumbnails");
    let cache = directory.join(format!("{:016x}.png", key.finish()));
    let bytes = match std::fs::read(&cache) {
        Ok(bytes) => bytes,
        Err(_) => {
            let output = std::process::Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
                .arg("--document-thumbnail").arg(&path).output().map_err(|e| e.to_string())?;
            let bytes = if output.status.success() && output.stdout.len() as u64 <= MAX_THUMBNAIL { output.stdout } else { Vec::new() };
            // A changed file is retried using its new key, including failed/missing previews.
            if path.metadata().ok().is_some_and(|m| m.len() == metadata.len() && m.modified().ok() == metadata.modified().ok()) {
                std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
                super::documents::atomic_write(&cache, &bytes)?;
            }
            bytes
        }
    };
    Ok(if bytes.is_empty() { String::new() } else { format!("data:image/png;base64,{}", STANDARD.encode(bytes)) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_reader_extracts_only_bounded_png_previews() {
        let path = std::env::temp_dir().join(format!("pamatcad-thumbnail-{}.pamatcad", std::process::id()));
        let write = |bytes: &[u8]| {
            let mut archive = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
            archive.start_file("thumbnail.png", zip::write::SimpleFileOptions::default()).unwrap();
            archive.write_all(bytes).unwrap(); archive.finish().unwrap();
        };
        let png = b"\x89PNG\r\n\x1a\npreview";
        write(png); assert_eq!(extract(&path).unwrap(), png);
        write(b"invalid"); assert!(extract(&path).is_err());
        write(&vec![0; MAX_THUMBNAIL as usize + 1]); assert!(extract(&path).is_err());
        std::fs::remove_file(path).unwrap();
    }
}
