//! Package a prebuilt static viewer. Geometry stays in the normal scene API.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use pamatcad_core::{protocol::*, Engine};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::{Cursor, Read, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// Optional fields may be absent. Reject explicit nulls just like the browser validator.
fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    version: u32,
    title: String,
    #[serde(rename = "description")]
    _description: String,
    parameters: Vec<Input>,
    #[serde(default, deserialize_with = "present")]
    branches: Option<Branches>,
    #[serde(rename = "downloads")]
    _downloads: Downloads,
    #[serde(default, deserialize_with = "present")]
    html: Option<String>,
    #[serde(default, deserialize_with = "present")]
    css: Option<String>,
    #[serde(rename = "cssMode", default, deserialize_with = "present")]
    css_mode: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    id: String,
    #[serde(default, deserialize_with = "present")]
    label: Option<String>,
    default: f64,
    #[serde(default, deserialize_with = "present")]
    min: Option<f64>,
    #[serde(default, deserialize_with = "present")]
    max: Option<f64>,
    #[serde(default, deserialize_with = "present")]
    values: Option<Vec<f64>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Branches {
    allowed: Vec<String>,
    default: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Downloads {
    #[serde(rename = "document")]
    _document: bool,
}

fn preview(document: &[u8], config: &Config) -> Result<Vec<u8>> {
    if config.version != 1 || config.title.trim().is_empty() {
        return Err("Expected version 1 and a nonempty title".into());
    }
    let mut engine = Engine::default();
    let Response::SceneOpen(opened) = engine.execute(Request::SceneOpen(OpenScene {
        base64: STANDARD.encode(document),
    }))?
    else {
        unreachable!()
    };
    let id = opened.scene.id;
    let query = || SceneQuery {
        scene_id: id.clone(),
    };
    let Response::TimelineStatus(status) = engine.execute(Request::TimelineStatus(query()))? else {
        unreachable!()
    };
    let mut branch = status.branch;
    if let Some(b) = &config.branches {
        let mut seen = HashSet::new();
        if !b.allowed.contains(&b.default)
            || !b
                .allowed
                .iter()
                .all(|key| seen.insert(key) && status.branches.iter().any(|item| &item.id == key))
        {
            return Err("Invalid branch selection".into());
        }
        if branch != b.default {
            branch = b.default.clone();
            engine.execute(Request::BranchActivate(BranchQuery {
                scene_id: id.clone(),
                branch: branch.clone(),
            }))?;
        }
    }
    let Response::ParametersList(table) = engine.execute(Request::ParametersList(query()))? else {
        unreachable!()
    };
    let mut parameters = Vec::new();
    let mut seen = HashSet::new();
    for input in &config.parameters {
        let p = table
            .parameters
            .iter()
            .find(|p| p.id == input.id)
            .ok_or_else(|| format!("Unknown parameter {}", input.id))?;
        let valid = match (input.min, input.max, &input.values) {
            (Some(min), Some(max), None) => {
                min < max && min <= input.default && input.default <= max
            }
            (None, None, Some(values)) => {
                let mut unique = HashSet::new();
                values.contains(&input.default)
                    && values
                        .iter()
                        .all(|v| unique.insert(if *v == 0.0 { 0 } else { v.to_bits() }))
            }
            _ => false,
        };
        if !valid
            || !seen.insert(&p.id)
            || input.label.as_ref().is_some_and(|s| s.trim().is_empty())
            || matches!(&p.formula, Formula::Evaluated(f) if !f.references.is_empty())
        {
            return Err(format!("Invalid or calculated parameter {}", p.name).into());
        }
        if p.computed.value != input.default {
            parameters.push(ParameterDraft {
                id: Some(p.id.clone()),
                name: p.name.clone(),
                unit: p.unit,
                formula: Formula::Number(input.default),
            });
        }
    }
    if !parameters.is_empty() {
        engine.execute(Request::ParametersChange(ParameterChanges {
            scene_id: id.clone(),
            expected_revision: table.revision,
            parameters,
            remove: vec![],
            replace_used: false,
            preview: false,
        }))?;
    }
    let Response::TimelineStatus(status) = engine.execute(Request::TimelineStatus(query()))? else {
        unreachable!()
    };
    if !status
        .branches
        .iter()
        .any(|b| b.id == branch && b.state == BranchState::UpToDate)
    {
        return Err("Default branch did not regenerate successfully".into());
    }

    // Same layout as web-preview.ts. Only rendering data goes into the preview.
    let Response::PartsList(parts) = engine.execute(Request::PartsList(query()))? else {
        unreachable!()
    };
    let Response::BodyRevisions(revisions) = engine.execute(Request::BodyRevisions(query()))?
    else {
        unreachable!()
    };
    let mut bytes = Vec::new();
    let mut bodies = Vec::new();
    for body in revisions {
        let Response::SceneGetProxyFor(proxy) =
            engine.execute(Request::SceneGetProxyFor(ProxyQuery {
                body: body.body,
                revision: Some(body.revision),
                preview: None,
            }))?
        else {
            unreachable!()
        };
        bytes.extend(proxy.positions.iter().flat_map(|v| v.to_le_bytes()));
        bytes.extend(proxy.normals.iter().flat_map(|v| v.to_le_bytes()));
        bytes.extend(proxy.triangles.iter().flat_map(|v| v.to_le_bytes()));
        bytes.extend(proxy.edge_points.iter().flat_map(|v| v.to_le_bytes()));
        let edges: Vec<_> = proxy
            .edges
            .iter()
            .map(|e| (e.first_point, e.point_count, e.closed))
            .collect();
        bodies.push(serde_json::json!({
            "id":proxy.body.id, "kind":proxy.kind, "bodyNumber":proxy.body_number, "meshName":proxy.mesh_name, "material":body.material,
            "name":status.metadata.get(&proxy.body.id).and_then(|m| m.name.as_ref()),
            "lengths":[proxy.positions.len(),proxy.normals.len(),proxy.triangles.len(),proxy.edge_points.len()],
            "edges":edges
        }));
    }
    let parameters: Vec<_> = table
        .parameters
        .iter()
        .map(|p| {
            serde_json::json!({
                "id":p.id, "name":p.name, "unit":p.unit
            })
        })
        .collect();
    let branches: Vec<_> = status
        .branches
        .iter()
        .map(|b| {
            serde_json::json!({
                "id":b.id, "name":b.name
            })
        })
        .collect();
    let metadata = serde_json::to_vec(&serde_json::json!({
        "version":1, "bodies":bodies, "parts":parts, "branch":status.branch, "branches":branches,
        "parameters":parameters, "presentation":opened.presentation, "tessellated":status.tessellated_sources
    }))?;
    bytes.extend_from_slice(&metadata);
    bytes.extend_from_slice(&u32::try_from(metadata.len())?.to_le_bytes());
    Ok(bytes)
}

#[derive(Deserialize, serde::Serialize)]
struct Runtime {
    version: String,
    sha256: BTreeMap<String, String>,
}

fn runtime(embedded: Option<&[u8]>) -> Result<(ZipArchive<Cursor<Vec<u8>>>, Runtime)> {
    const FILE: &str = "viewer-runtime.zip";
    let runtime = if let Some(path) = env::var_os("PAMATCAD_VIEWER_RUNTIME") {
        fs::read(path)?
    } else if let Some(bytes) = embedded {
        bytes.to_vec()
    } else {
        // Resolve the CLI symlink installed from the macOS app before locating Resources.
        let exe = env::current_exe()?.canonicalize()?;
        let dir = exe.parent().ok_or("Missing executable directory")?;
        let installed = if cfg!(target_os = "macos") && dir.ends_with("Contents/MacOS") {
            dir.join("../Resources").join(FILE)
        } else if cfg!(target_os = "linux") && dir == Path::new("/usr/bin") {
            Path::new("/usr/lib/PamatCAD").join(FILE)
        } else {
            dir.join(FILE)
        };
        let checkout = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../build")
            .join(FILE);
        let path = if installed.is_file() || !checkout.is_file() {
            installed
        } else {
            checkout
        };
        fs::read(&path).map_err(|e| {
            format!(
                "Cannot read {}: {e}. Run npm run build:viewer or set PAMATCAD_VIEWER_RUNTIME",
                path.display()
            )
        })?
    };
    let mut archive = ZipArchive::new(Cursor::new(runtime))?;
    let manifest: Runtime = serde_json::from_reader(archive.by_name("runtime.json")?)?;
    if manifest.version != env!("CARGO_PKG_VERSION")
        || archive.len() != manifest.sha256.len() + 1
        || [
            "index.html",
            "viewer.js",
            "viewer.css",
            "wasm/pamatcad.mjs",
            "wasm/pamatcad.wasm",
        ]
        .iter()
        .any(|key| !manifest.sha256.contains_key(*key))
    {
        return Err("Incomplete or incompatible viewer runtime".into());
    }
    for (name, hash) in &manifest.sha256 {
        let mut entry = archive.by_name(name)?;
        if entry.enclosed_name().is_none()
            || entry.is_symlink()
            || !matches!(
                name.as_str(),
                "index.html"
                    | "viewer.js"
                    | "viewer.css"
                    | "wasm/pamatcad.mjs"
                    | "wasm/pamatcad.wasm"
            ) && !name.starts_with("assets/")
                && !name.starts_with("licenses/")
        {
            return Err("Unexpected viewer runtime entry".into());
        }
        let mut digest = Sha256::new();
        std::io::copy(&mut entry, &mut digest)?;
        if format!("{:x}", digest.finalize()) != *hash {
            return Err(format!("Viewer checksum mismatch for {name}").into());
        }
    }
    Ok((archive, manifest))
}

pub fn default_file(name: &str, embedded: Option<&[u8]>) -> Result<Vec<u8>> {
    if !matches!(name, "index.html" | "viewer.css") {
        return Err("Unknown viewer template".into());
    }
    let (mut archive, _) = runtime(embedded)?;
    let mut bytes = Vec::new();
    archive.by_name(name)?.read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub fn package(
    document: &[u8],
    config: &[u8],
    embedded: Option<&[u8]>,
    single_file: bool,
) -> Result<Vec<u8>> {
    let settings: Config = serde_json::from_slice(config)?;
    if let Some(mode) = settings.css_mode.as_deref() {
        if !matches!(mode, "append" | "replace") || settings.css.is_none() {
            return Err("cssMode requires CSS and must be append or replace".into());
        }
    }
    let preview = preview(document, &settings)?;
    let revision = format!("{:x}", Sha256::digest(document));
    let (mut archive, mut manifest) = runtime(embedded)?;
    // The verified loader belongs to the exporter, not the site inside the ZIP.
    const LOADER: &str = "assets/standalone.html";
    manifest.sha256.remove(LOADER);
    let mut html = Vec::new();
    if single_file {
        archive
            .by_name(LOADER)
            .map_err(|_| "Standalone HTML requires an updated viewer runtime")?
            .read_to_end(&mut html)?;
    }
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    // Copy compressed runtime assets directly, writing each customized entry only once.
    for (name, hash) in &mut manifest.sha256 {
        let mut entry = archive.by_name(name)?;
        let contents = match name.as_str() {
            "index.html" => settings.html.as_deref(),
            "viewer.css" => settings.css.as_deref(),
            _ => None,
        };
        let Some(contents) = contents else {
            writer.raw_copy_file(entry)?;
            continue;
        };
        let mut bytes = Vec::new();
        if name == "viewer.css" && settings.css_mode.as_deref() != Some("replace") {
            entry.read_to_end(&mut bytes)?;
            bytes.push(b'\n');
        }
        bytes.extend_from_slice(contents.as_bytes());
        *hash = format!("{:x}", Sha256::digest(&bytes));
        writer.start_file(name, SimpleFileOptions::default())?;
        writer.write_all(&bytes)?;
    }
    writer.start_file("runtime.json", SimpleFileOptions::default())?;
    serde_json::to_writer(&mut writer, &manifest)?;
    for (name, data) in [
        ("model.pamatcad", document),
        ("config.json", config),
        ("revision.txt", revision.as_bytes()),
        ("preview.bin", preview.as_slice()),
    ] {
        let method = if single_file && name != "model.pamatcad" {
            zip::CompressionMethod::Deflated
        } else {
            zip::CompressionMethod::Stored
        };
        writer.start_file(
            name,
            SimpleFileOptions::default().compression_method(method),
        )?;
        writer.write_all(data)?;
    }
    let bytes = writer.finish()?.into_inner();
    if !single_file {
        return Ok(bytes);
    }
    let mut encoder = base64::write::EncoderWriter::new(html, &STANDARD);
    encoder.write_all(&bytes)?;
    let mut html = encoder.finish()?;
    html.extend_from_slice(b"</script></body></html>");
    Ok(html)
}

pub fn publish(
    document: &Path,
    config: &Path,
    output: &Path,
    html: Option<&Path>,
    css: Option<&Path>,
    css_mode: Option<&str>,
    single_file: bool,
) -> Result<()> {
    let mut json = fs::read(config)?;
    if html.is_some() || css.is_some() || css_mode.is_some() {
        let mut fields: serde_json::Map<String, serde_json::Value> = serde_json::from_slice(&json)?;
        for (key, path) in [("html", html), ("css", css)] {
            if let Some(path) = path {
                let text =
                    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
                fields.insert(key.into(), text.into());
            }
        }
        if let Some(mode) = css_mode {
            fields.insert("cssMode".into(), mode.into());
        }
        json = serde_json::to_vec_pretty(&fields)?;
    }
    let bytes = package(&fs::read(document)?, &json, None, single_file)?;
    if single_file
        || output
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        fs::File::create_new(output)?.write_all(&bytes)?;
    } else {
        extract(&bytes, output)?;
    }
    Ok(())
}

pub fn extract(bytes: &[u8], output: &Path) -> Result<()> {
    fs::create_dir_all(output)?;
    if fs::read_dir(output)?.next().is_some() {
        return Err("Output directory must be empty".into());
    }
    ZipArchive::new(Cursor::new(bytes))?.extract(output)?;
    Ok(())
}
