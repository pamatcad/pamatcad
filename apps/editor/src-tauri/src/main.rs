#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fonts;
mod documents;
mod thumbnails;
use documents::{choose_solid_import, document_choose_file, document_storage};
mod memory;
mod diagnostics;

use pamatcad_core::{
    batch::{Batch, Item},
    error::{CoreError, ErrorCode},
    protocol::{ExportScene, Request, Response, ShapeFormat, SheetExport},
};
use pamatcad_host::{mcp::Editor, Host};
use tauri::{
    menu::{MenuBuilder, SubmenuBuilder},
    webview::NewWindowResponse,
    Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

#[tauri::command]
async fn list_fonts(app: tauri::AppHandle) -> Result<Vec<fonts::FontInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<fonts::Fonts>().list())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_font(app: tauri::AppHandle, id: String) -> Result<fonts::FontData, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<fonts::Fonts>().load(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(feature = "editor-smoke")]
static CLOSE_TEST: std::sync::Mutex<(bool, Vec<String>, usize)> = std::sync::Mutex::new((false, Vec::new(), 0));

#[cfg(feature = "editor-smoke")]
#[tauri::command]
fn close_test_state(accept: Option<bool>) -> (Vec<String>, usize) {
    let mut state = CLOSE_TEST.lock().unwrap();
    if let Some(value) = accept { state.0 = value; }
    (state.1.clone(), state.2)
}

#[tauri::command]
async fn confirm_discard(window: tauri::WebviewWindow, message: String) -> Result<bool, String> {
    #[cfg(feature = "editor-smoke")]
    if matches!(std::env::var("PAMATCAD_EDITOR_TEST").as_deref(), Ok("persistence" | "documents")) {
        let mut state = CLOSE_TEST.lock().unwrap();
        state.1.push(message);
        return Ok(state.0);
    }
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        window.dialog().message(message).title("Unsaved changes")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Discard changes".into(), "Cancel".into()))
            .parent(&window).blocking_show()
    }).await.map_err(|error| error.to_string())
}

#[tauri::command]
fn exit_editor(app: tauri::AppHandle) {
    #[cfg(feature = "editor-smoke")]
    if std::env::var("PAMATCAD_EDITOR_TEST").as_deref() == Ok("persistence") {
        CLOSE_TEST.lock().unwrap().2 += 1;
        return;
    }
    app.exit(0);
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) -> tauri::Result<()> {
    if std::env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some() { return Ok(()); }
    if let Some(window) = app.get_webview_window("main") {
        window.show()?;
        #[cfg(feature = "editor-smoke")]
        window.set_focus()?;
    }
    Ok(())
}

#[tauri::command]
async fn notice_platform() -> Option<(&'static str, &'static str, Option<String>)> {
    if cfg!(any(debug_assertions, feature = "editor-smoke"))
        || std::env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some()
    {
        return None;
    }
    let package = if cfg!(target_os = "linux") {
        tauri::async_runtime::spawn_blocking(|| {
            let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
            let dir = exe.parent()?;
            let resources = if dir == std::path::Path::new("/usr/bin") {
                std::path::Path::new("/usr/lib/PamatCAD")
            } else {
                dir
            };
            let value = std::fs::read_to_string(resources.join("platform")).ok()?;
            let format = value.trim();
            matches!(format, "deb" | "rpm" | "tar").then(|| format.to_owned())
        }).await.ok().flatten()
    } else {
        None
    };
    Some((std::env::consts::OS, std::env::consts::ARCH, package))
}

#[tauri::command]
fn open_project(url: &str) -> Result<(), String> {
    if !matches!(url,
        "https://pamatcad.com/"
        | "https://github.com/pamatcad/pamatcad"
        | "https://github.com/pamatcad/pamatcad/releases"
        | "https://github.com/pamatcad/pamatcad/security/advisories"
        | "https://github.com/pamatcad/pamatcad/blob/main/LICENSE"
        | "https://github.com/pamatcad/pamatcad/blob/main/THIRD_PARTY_NOTICES.md"
    ) {
        return Err("Unknown project link".into());
    }
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(url).status();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = std::process::Command::new("xdg-open").arg(url).status();
    match status {
        Ok(status) if status.success() => Ok(()),
        Ok(_) => Err("Could not open the project website".into()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn close_output(app: tauri::AppHandle) -> tauri::Result<()> {
    if let Some(output) = app.get_webview_window("output") {
        output.close()?;
    }
    Ok(())
}

#[tauri::command]
async fn execute_batch(host: State<'_, Host>, batch: Batch) -> Result<Vec<Item>, CoreError> {
    host.execute_batch(0, batch).await
}

#[tauri::command]
async fn execute(
    host: State<'_, Host>, request: Request, legacy_materials: Option<String>,
    webview: tauri::Webview, on_progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Response, CoreError> {
    let progress = on_progress.map(|id| -> pamatcad_core::OpenProgress {
        let channel = id.channel_on(webview);
        Box::new(move |command, current, total| {
            let _ = channel.send((command.map(str::to_owned), current, total));
        })
    });
    host.dispatch(0, request, legacy_materials, progress)
        .await
        .map_err(|message| CoreError::new(ErrorCode::InvalidState, message))?
}

#[tauri::command]
async fn save_cam_file(window: tauri::WebviewWindow, filename: String, content: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    if filename.contains(['/', '\\', ':']) || filename.starts_with('.') {
        return Err("Invalid output name".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window.dialog().file().set_parent(&window)
            .set_file_name(filename).blocking_save_file() else { return Ok(false); };
        documents::atomic_write(&file.into_path().map_err(|e|e.to_string())?,content.as_bytes())?;
        Ok(true)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn export_web(window: tauri::WebviewWindow, stem: String, config: String, model: Option<String>, folder: bool, template: Option<String>, single_file: bool) -> Result<bool, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use pamatcad_host::web_export;
    use tauri_plugin_dialog::DialogExt;

    tauri::async_runtime::spawn_blocking(move || {
        let picker = window.dialog().file().set_parent(&window);
        #[cfg(bundled_viewer)]
        let runtime: Option<&[u8]> = Some(include_bytes!("../../../../build/viewer-runtime.zip"));
        #[cfg(not(bundled_viewer))]
        let runtime = None;
        if let Some(name) = template {
            let bytes = web_export::default_file(&name, runtime).map_err(|e| e.to_string())?;
            let Some(file) = picker.set_file_name(name).blocking_save_file() else { return Ok(false); };
            documents::atomic_write(&file.into_path().map_err(|e| e.to_string())?, &bytes)?;
            return Ok(true);
        }
        let stem = stem.replace(|c: char| c.is_control() || "<>:\"/\\|?*".contains(c), "_");
        let file = if model.is_none() {
            picker.set_file_name(format!("{stem}.web.json")).add_filter("Configuration", &["json"]).blocking_save_file()
        } else if single_file {
            picker.set_file_name(format!("{stem}.html")).add_filter("Standalone HTML", &["html"]).blocking_save_file()
        } else if folder {
            picker.set_title("Choose an empty website folder").blocking_pick_folder()
        } else {
            picker.set_file_name(format!("{stem}.zip")).add_filter("Website", &["zip"]).blocking_save_file()
        };
        let Some(file) = file else { return Ok(false); };
        let path = file.into_path().map_err(|e| e.to_string())?;
        if let Some(model) = model {
            let document = STANDARD.decode(model).map_err(|e| e.to_string())?;
            let bytes = web_export::package(&document, config.as_bytes(), runtime, single_file).map_err(|e| e.to_string())?;
            if folder && !single_file {
                web_export::extract(&bytes, &path).map_err(|e| e.to_string())?;
            } else {
                documents::atomic_write(&path, &bytes)?;
            }
        } else {
            documents::atomic_write(&path, config.as_bytes())?;
        }
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_geometry(window: tauri::WebviewWindow, host: State<'_, Host>, stem: String, request: ExportScene) -> Result<bool, String> {
    let (label, extension) = match request.format {
        ShapeFormat::Step => ("STEP", "step"),
        ShapeFormat::Brep => ("BREP", "brep"),
        ShapeFormat::Stl => ("STL", "stl"),
        ShapeFormat::Obj => ("OBJ", "obj"),
        ShapeFormat::ThreeMf => ("3MF", "3mf"),
    };
    save_exchange_file(window,host,stem,label,extension,Request::SceneExport(request)).await
}

#[tauri::command]
async fn export_sheet_dxf(window: tauri::WebviewWindow, host: State<'_, Host>, stem: String, request: SheetExport) -> Result<bool, String> {
    save_exchange_file(window,host,stem,"DXF","dxf",Request::SheetExportDxf(request)).await
}

async fn save_exchange_file(window: tauri::WebviewWindow, host: State<'_, Host>, stem: String, label:&'static str, extension:&'static str, request:Request) -> Result<bool, String> {
    let stem = stem.replace(|c: char| c.is_control() || "<>:\"/\\|?*".contains(c), "_");
    let path = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        window.dialog().file().set_parent(&window)
            .set_file_name(format!("{stem}.{extension}"))
            .add_filter(label, &[extension]).blocking_save_file()
    }).await.map_err(|error| error.to_string())?;
    let Some(path) = path else { return Ok(false); };
    let path = path.into_path().map_err(|error| error.to_string())?;
    let file=match host.execute(request).await?.map_err(|error| error.to_string())? {
        Response::SceneExport(file) | Response::SheetExportDxf(file) => file,
        _ => return Err("Unexpected export response".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let bytes = STANDARD.decode(file.base64).map_err(|error| error.to_string())?;
        documents::atomic_write(&path, &bytes)?;
        Ok(true)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn editor_mcp_reply(editor: State<'_, Editor>, token: u64, value: serde_json::Value) {
    editor.reply(token, value);
}

#[tauri::command]
fn start_editor_mcp(app: tauri::AppHandle, host: State<'_, Host>) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static STARTED: AtomicBool = AtomicBool::new(false);
    #[cfg(not(unix))]
    if std::env::var("PAMATCAD_MCP_STDIO").as_deref() != Ok("1") {
        return;
    }
    #[cfg(all(unix, feature = "editor-smoke"))]
    if std::env::var("PAMATCAD_EDITOR_TEST").as_deref() != Ok("mcp") {
        return;
    }
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let host = host.inner().clone();
    let events = app.clone();
    let editor = Editor::new(move |event| events.emit_to("main", "editor-mcp", event).is_ok());
    app.manage(editor.clone());
    #[cfg(unix)]
    tauri::async_runtime::spawn(async move {
        let ready_app = app.clone();
        let connected = move || {
            if std::env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some() {
                if let Some(window) = ready_app.get_webview_window("main") { let _ = window.show(); }
            }
        };
        if let Err(error) = pamatcad_host::mcp::desktop::serve_editor(host, editor, connected).await {
            eprintln!("Could not serve desktop MCP: {error}");
            if std::env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some() { app.exit(1); }
        } else if std::env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some() {
            // Another editor acquired the socket while this editor was starting.
            app.exit(0);
        }
    });
    #[cfg(not(unix))]
    tauri::async_runtime::spawn(async move {
        if let Err(error) = pamatcad_host::mcp::serve_editor_stdio(host, editor).await {
            eprintln!("PamatCAD MCP connection closed: {error}");
        }
        use std::io::Write;
        let mut stdout = std::io::stdout().lock();
        let _ = writeln!(stdout, "{}", pamatcad_host::mcp::EDITOR_STDIO_END)
            .and_then(|_| stdout.flush());
    });
}

#[tauri::command]
async fn memory_footprint() -> Option<memory::Footprint> {
    tauri::async_runtime::spawn_blocking(memory::footprint)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn save_screenshot(window: tauri::WebviewWindow, filename: String, bytes: Vec<u8>) -> Result<bool, String> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Screenshot is not a PNG image".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(feature = "editor-smoke"))]
        let path = {
            use tauri_plugin_dialog::DialogExt;
            let path = window.dialog().file()
                .set_parent(&window)
                .set_file_name(&filename)
                .add_filter("PNG image", &["png"])
                .blocking_save_file();
            let Some(path) = path else { return Ok(false); };
            path.into_path().map_err(|e| e.to_string())?
        };
        // The smoke build substitutes only the picker; PNG bytes still cross IPC and reach disk.
        #[cfg(feature = "editor-smoke")]
        let path = {
            let _ = window;
            std::env::temp_dir().join(filename)
        };
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
        #[cfg(feature = "editor-smoke")]
        {
            if std::fs::read(&path).map_err(|e| e.to_string())? != bytes {
                return Err("Saved screenshot bytes differ".into());
            }
            if std::env::var("PAMATCAD_MCP_STDIO").as_deref() == Ok("1") {
                eprintln!("Screenshot PNG saved: {}", path.display());
            } else {
                println!("Screenshot PNG saved: {}", path.display());
            }
        }
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(feature = "editor-smoke")]
#[tauri::command]
fn request_editor_close(window: tauri::WebviewWindow) -> tauri::Result<()> { window.close() }

#[cfg(feature = "editor-smoke")]
#[tauri::command]
fn click_pop_out(window: tauri::WebviewWindow) -> tauri::Result<()> {
    // WebKit requires user activation for window.open. Start this click in its own
    // evaluation, after the asynchronous modeling portion of the smoke test.
    window.eval("document.getElementById('dock-location').click()")
}

#[cfg(feature = "editor-smoke")]
#[tauri::command]
fn finish_smoke(app: tauri::AppHandle, success: bool, report: String) {
    if let Some(path) = std::env::var_os("PAMATCAD_EDITOR_TEST_REPORT") {
        if let Err(error) = std::fs::write(path, &report) {
            eprintln!("Could not write desktop smoke report: {error}");
        }
    }
    if std::env::var_os("PAMATCAD_MCP_STDIO").is_some() { eprintln!("{report}"); }
    else { println!("{report}"); }
    app.state::<std::sync::Arc<documents::Storage>>().cleanup();
    app.exit(if success { 0 } else { 1 });
}

#[tauri::command]
fn update_file_menu(app: tauri::AppHandle, busy: bool, has_document: bool, saved: bool, can_export: bool, can_export_solid: bool, can_import_mesh: bool, undo_enabled: bool, redo_enabled: bool) -> Result<(), String> {
    let menu = app.menu().ok_or("Application menu is unavailable")?;
    let edit = menu.get("edit").ok_or("Edit menu is unavailable")?;
    let edit = edit.as_submenu().ok_or("Edit menu is not a submenu")?;
    for (id, enabled) in [("undo", undo_enabled), ("redo", redo_enabled)] {
        let item = edit.get(id).ok_or("History action is unavailable")?;
        item.as_menuitem().ok_or("History action is not a menu item")?
            .set_enabled(enabled).map_err(|error| error.to_string())?;
    }
    for (group, actions) in [
        ("import", [("importSolid", !busy && has_document), ("importSurface", !busy && has_document), ("importMesh", can_import_mesh)].as_slice()),
        ("export", [("exportSolid", !busy && can_export_solid), ("exportMesh", !busy && can_export)].as_slice()),
    ] {
        let item = edit.get(group).ok_or("Edit submenu is unavailable")?;
        let submenu = item.as_submenu().ok_or("Expected an Edit submenu")?;
        for &(id, enabled) in actions {
            let action = submenu.get(id).ok_or("Geometry action is unavailable")?;
            action.as_menuitem().ok_or("Geometry action is not a menu item")?
                .set_enabled(enabled).map_err(|error| error.to_string())?;
        }
    }
    let tools = menu.get("tools").ok_or("Tools menu is unavailable")?;
    let tools = tools.as_submenu().ok_or("Tools menu is not a submenu")?;
    let export = tools.get("exportWeb").ok_or("Web export is unavailable")?;
    export.as_menuitem().ok_or("Web export is not a menu item")?
        .set_enabled(!busy && has_document && can_export).map_err(|error| error.to_string())?;
    let item = menu.get("file").ok_or("File menu is unavailable")?;
    let file = item.as_submenu().ok_or("File menu is not a submenu")?;
    let mut entries = vec![("new", "New"), ("open", "Open"),
        ("save", if saved { "Save" } else { "Save..." })];
    if saved { entries.extend([("saveAs", "Save as..."), ("rename", "Rename..."), ("delete", "Delete...")]); }
    else { entries.push(("close", "Close...")); }
    entries.push(("settings", "Settings"));
    let enabled = |id: &str| !busy && (has_document || matches!(id, "new" | "open" | "settings"));
    let current = file.items().map_err(|e|e.to_string())?;
    if current.len() == entries.len() && current.iter().zip(&entries).all(|(item, (id, _))| item.id().as_ref() == *id) {
        for (item, (id, _)) in current.iter().zip(entries) {
            let item = item.as_menuitem().ok_or("Expected a File menu item")?;
            if item.is_enabled().map_err(|e| e.to_string())? != enabled(id) {
                item.set_enabled(enabled(id)).map_err(|e| e.to_string())?;
            }
        }
        return Ok(());
    }
    for item in current { file.remove(&item).map_err(|e|e.to_string())?; }
    for (id, text) in entries {
        let enabled = enabled(id);
        let item = tauri::menu::MenuItem::with_id(&app, id, text, enabled, None::<&str>).map_err(|e|e.to_string())?;
        file.append(&item).map_err(|e|e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn cli_install(window: tauri::WebviewWindow, action: String) -> Result<Option<String>, String> {
    if window.label() != "main" { return Err("Only the main editor can install the CLI.".into()); }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return tauri::async_runtime::spawn_blocking(move || {
        use pamatcad_host::cli_install;
        match action.as_str() {
            "remind" if cfg!(feature = "editor-smoke") || !cli_install::should_remind() => Ok(None),
            "remind" | "check" => cli_install::installation_status(true)
                .map(|path| path.map(|source| cli_install::manual_install_command(&source))),
            "install" => cli_install::install_cli(true).map(Some),
            "never" => cli_install::disable_reminders().map(|_| None).map_err(|e| e.to_string()),
            _ => Err("Unknown CLI installation action.".into()),
        }
    }).await.map_err(|e| e.to_string())?;
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = action;
        Ok(None)
    }
}

fn main() {
    if thumbnails::run_worker() { return; }
    if let Some(path) = std::env::var_os("PAMATCAD_MCP_BOOTSTRAP_ACK") {
        if let Err(error) = std::fs::write(path, b"hidden") {
            eprintln!("Could not acknowledge MCP startup: {error}");
            return;
        }
    }
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(feature = "editor-smoke")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            diagnostics::benchmark_ping, diagnostics::benchmark_core,
            #[cfg(feature = "transport-probes")] diagnostics::benchmark_socket,
            #[cfg(all(feature = "transport-probes", windows))] diagnostics::benchmark_messages,
            notice_platform, cli_install, confirm_discard, exit_editor, list_fonts, load_font, execute, execute_batch, save_cam_file, export_geometry, export_sheet_dxf, export_web, start_editor_mcp, editor_mcp_reply, close_output, memory_footprint, show_main_window, open_project, save_screenshot, document_choose_file, choose_solid_import, document_storage, update_file_menu, close_test_state, request_editor_close, click_pop_out, finish_smoke])
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Finished {
                let fixture = include_str!("../../../../tests/editor/rectangle.js");
                let dock = include_str!("../../../../tests/editor/output.js");
                let documents = include_str!("../../../../tests/editor/documents.js");
                let screenshots = include_str!("../../../../tests/editor/screenshots.js");
                let (name, script, run) = match std::env::var("PAMATCAD_EDITOR_TEST").as_deref() {
                    Ok("diagnostics") => ("Diagnostics", include_str!("../../../../tests/performance/diagnostics.js"), "testDiagnostics()"),
                    Ok("revolve") => ("Revolve", include_str!("../../../../tests/editor/revolve.js"), "testRevolveNative()"),
                    Ok("surface") => ("Surface", include_str!("../../../../tests/editor/surface.js"), "testSurfaceNative()"),
                    Ok("fillet") => ("Fillet", include_str!("../../../../tests/editor/fillet.js"), "testFilletNative()"),
                    Ok("chamfer") => ("Chamfer", include_str!("../../../../tests/editor/chamfer.js"), "testChamferNative()"),
                    Ok("helical") => ("Helix, Coil and Thread", include_str!("../../../../tests/editor/helical.js"), "testHelicalNative()"),
                    Ok("sweep") => ("Sweep", include_str!("../../../../tests/editor/sweep.js"), "testSweepEditorControls()"),
                    Ok("construction") => ("Construction", include_str!("../../../../tests/editor/construction.js"), "testConstructionNative()"),
                    Ok("persistence") => ("Persistence", include_str!("../../../../tests/editor/persistence.js"), "testPersistenceEditor()"),
                    Ok("documents") => ("Documents", documents, "testDocumentEditor()"),
                    Ok("mcp") => ("MCP", include_str!("../../../../tests/editor/mcp.js"), "testMcpEditor()"),
                    _ => ("Rectangle, screenshots, output and fonts", "", "testDesktopBasics()"),
                };
                webview.eval(format!(r#"{fixture}
                    {dock}
                    {screenshots}
                    {script}
                    async function testDesktopBasics() {{
                      const result = await testRectangleEditor();
                      const screenshots = await testScreenshotEditor();
                      await testOutputDock();
                      const fonts = await window.__TAURI_INTERNALS__.invoke('list_fonts');
                      if (!fonts.length) throw new Error('No native fonts were listed');
                      const font = await window.__TAURI_INTERNALS__.invoke('load_font', {{id: fonts[0].id}});
                      if (!font.fontBase64 || !Number.isInteger(font.fontIndex)) throw new Error('Native font bytes/face index missing');
                      return {{...result, screenshots, installedFonts: fonts.length}};
                    }}
                    const watchdog = setTimeout(() => window.__TAURI_INTERNALS__.invoke('finish_smoke', {{success:false,
                      report:'{name} timed out: '+document.getElementById('status')?.textContent+'; '+document.getElementById('console-output')?.textContent}}), 120000);
                    Promise.resolve().then(() => {run}).then(
                      result => {{clearTimeout(watchdog); return window.__TAURI_INTERNALS__.invoke('finish_smoke', {{success:true, report:JSON.stringify(result)}});}},
                      error => {{clearTimeout(watchdog); return window.__TAURI_INTERNALS__.invoke('finish_smoke', {{success:false, report:'{name}: ' + error}});}}
                    );"#)).expect("Could not start editor smoke test");
            }
        });
    #[cfg(not(feature = "editor-smoke"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        diagnostics::benchmark_ping, diagnostics::benchmark_core,
        #[cfg(feature = "transport-probes")] diagnostics::benchmark_socket,
        #[cfg(all(feature = "transport-probes", windows))] diagnostics::benchmark_messages,
        cli_install,
        confirm_discard,
        exit_editor,
        list_fonts,
        load_font,
        execute,
        execute_batch,
        save_cam_file,
        export_geometry,
        export_sheet_dxf,
        export_web,
        start_editor_mcp,
        editor_mcp_reply,
        close_output,
        memory_footprint,
        show_main_window,
        notice_platform,
        open_project,
        save_screenshot,
        document_choose_file,
        choose_solid_import,
        document_storage,
        update_file_menu
    ]);
    builder
        .manage(fonts::Fonts::default())
        .setup(|app| {
            #[cfg(not(feature = "editor-smoke"))]
            let document_root = app.path().app_data_dir()?.join("documents");
            #[cfg(feature = "editor-smoke")]
            let document_root = std::env::temp_dir().join(format!("pamatcad-editor-smoke-{}", std::process::id()));
            #[cfg(not(feature = "editor-smoke"))]
            let materials = app.path().app_data_dir()?.join("materials.json");
            #[cfg(feature = "editor-smoke")]
            let materials = document_root.join("materials.json");
            app.manage(Host::with_material_file(Some(materials)));
            app.manage(std::sync::Arc::new(documents::Storage::new(document_root)));
            let handle = app.handle().clone();
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("Missing main editor window configuration")?;
            let main = WebviewWindowBuilder::from_config(app, config)?;
            #[cfg(feature = "editor-smoke")]
            let main = main
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
                .initialization_script(include_str!("../../../../tests/editor/desktop-frames.js"));
            main
                .visible(false)
                .on_new_window(move |url, features| {
                    if url.as_str() != "about:blank" {
                        return NewWindowResponse::Deny;
                    }
                    match WebviewWindowBuilder::new(&handle, "output", WebviewUrl::External(url))
                        .window_features(features)
                        .title("PamatCAD · Output")
                        .min_inner_size(360.0, 180.0)
                        .build()
                    {
                        Ok(window) => NewWindowResponse::Create { window },
                        Err(error) => {
                            eprintln!("Could not open the output window: {error}");
                            NewWindowResponse::Deny
                        }
                    }
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.emit("editor-close-requested", ());
                }
            }
            if let WindowEvent::Destroyed = event {
                match window.label() {
                    "output" => {
                        let _ = window.emit_to("main", "output-closed", ());
                    }
                    "main" => {
                        let _ = close_output(window.app_handle().clone());
                    }
                    _ => {}
                }
            }
        })
        .menu(|app| {
            let file = SubmenuBuilder::with_id(app, "file", "File")
                .text("new", "New")
                .text("open", "Open…")
                .text("save", "Save…")
                .text("settings", "Settings")
                .build()?;
            let help = SubmenuBuilder::new(app, "Help")
                .text("diagnostics", "Performance diagnostics")
                .text("reset-ui", "Reset UI")
                .text("about", "About")
                .build()?;
            let screenshots = SubmenuBuilder::new(app, "Capture screenshot")
                .text("screenshot-app", "Full app")
                .text("screenshot-viewport-ui", "Viewport with UI")
                .text("screenshot-viewport", "Viewport without UI")
                .build()?;
            let tools = SubmenuBuilder::with_id(app, "tools", "Tools")
                .text("exportWeb", "Export as webpage…")
                .text("dependency-graph", "View dependency graph")
                .text("cache-breakdown", "Cache breakdown")
                .item(&screenshots);
            #[cfg(target_os = "linux")]
            let tools = tools.separator().text("install-cli", "Install Command Line Tools…");
            let tools = tools.build()?;
            let menu = MenuBuilder::new(app);
            #[cfg(target_os = "macos")]
            let menu = {
                let application = SubmenuBuilder::new(app, "PamatCAD")
                    .text("app-about", "About PamatCAD")
                    .text("install-cli", "Install Command Line Tools…")
                    .separator()
                    .hide()
                    .quit()
                    .build()?;
                menu.item(&application)
            };
            let undo = tauri::menu::MenuItem::with_id(app, "undo", "Undo", false, None::<&str>)?;
            let redo = tauri::menu::MenuItem::with_id(app, "redo", "Redo", false, None::<&str>)?;
            let import = SubmenuBuilder::with_id(app, "import", "Import")
                .text("importSolid", "Solid…")
                .text("importSurface", "Surface…")
                .text("importMesh", "Mesh…")
                .build()?;
            let export = SubmenuBuilder::with_id(app, "export", "Export")
                .text("exportSolid", "Solid…")
                .text("exportMesh", "Mesh…")
                .build()?;
            let edit = SubmenuBuilder::with_id(app, "edit", "Edit")
                .items(&[&undo, &redo])
                .separator()
                .items(&[&import, &export])
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            menu.items(&[&file, &edit, &tools, &help]).build()
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "install-cli" {
                let _ = app.emit_to("main", "install-cli", ());
                return;
            }
            if matches!(id, "undo" | "redo" | "new" | "open" | "importSolid" | "importSurface" | "importMesh" | "exportSolid" | "exportMesh" | "exportWeb" | "save" | "saveAs" | "rename" | "delete" | "close" | "settings" | "diagnostics" | "reset-ui" | "about" | "app-about" |
                "screenshot-app" | "screenshot-viewport-ui" | "screenshot-viewport" | "dependency-graph" | "cache-breakdown") {
                let _ = app.emit("editor-menu", if id == "app-about" { "about" } else { id });
            }
        })
        .build(tauri::generate_context!())
        .expect("Could not launch PamatCAD")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
                let _ = app.emit_to("main", "editor-close-requested", ());
            }
        });
}
