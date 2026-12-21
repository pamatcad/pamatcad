//! Fixed workloads only. No user documents or editor sessions are used here.
use pamatcad_core::{
    protocol::{CreateScene, Request, Response, SceneQuery},
    Engine,
};
use std::time::Instant;

#[tauri::command]
pub async fn benchmark_ping() -> u32 {
    1
}

#[derive(serde::Serialize)]
pub struct CoreReport {
    pub samples: Vec<f64>,
    pub webview: String,
    pub platform: &'static str,
    pub probes: bool,
}

#[tauri::command]
pub async fn benchmark_core() -> Result<CoreReport, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut engine = Engine::default();
        let Response::SceneCreate(scene) = engine
            .execute(Request::SceneCreate(CreateScene {
                name: None,
                units: None,
                default_material: None,
            }))
            .map_err(|e| e.to_string())?
        else {
            return Err("Unexpected scene response".to_owned());
        };
        let mut samples = Vec::with_capacity(100);
        for i in 0..105 {
            let query = Request::ParametersList(SceneQuery {
                scene_id: scene.id.clone(),
            });
            let start = Instant::now();
            let response = engine.execute(query).map_err(|e| e.to_string())?;
            let elapsed = start.elapsed().as_secs_f64() * 1000.;
            if i >= 5 {
                samples.push(elapsed);
            }
            drop(response);
        }
        Ok(CoreReport {
            samples,
            platform: std::env::consts::OS,
            webview: tauri::webview_version().unwrap_or_default(),
            probes: cfg!(feature = "transport-probes"),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// One connection to an ephemeral loopback port. Never route probes to the CAD API.
#[cfg(feature = "transport-probes")]
#[tauri::command]
pub async fn benchmark_socket() -> Result<u16, String> {
    use futures_util::{SinkExt, StreamExt};
    use tokio::{
        net::TcpListener,
        time::{timeout, Duration},
    };
    use tokio_tungstenite::{
        accept_async_with_config,
        tungstenite::{protocol::WebSocketConfig, Message},
    };

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    tauri::async_runtime::spawn(async move {
        let _ = timeout(Duration::from_secs(10), async move {
            let (stream, _) = listener.accept().await.ok()?;
            drop(listener);
            stream.set_nodelay(true).ok()?;
            let config = WebSocketConfig::default()
                .max_message_size(Some(16))
                .max_frame_size(Some(16));
            let mut socket = accept_async_with_config(stream, Some(config)).await.ok()?;
            for _ in 0..105 {
                let Ok(Message::Text(data)) = socket.next().await? else {
                    break;
                };
                if data != "ping" {
                    break;
                }
                socket.send(Message::Text("pong".into())).await.ok()?;
            }
            socket.close(None).await.ok()
        })
        .await;
    });
    Ok(port)
}

#[cfg(all(feature = "transport-probes", windows))]
#[tauri::command]
pub async fn benchmark_messages(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows_core::{w, PWSTR};

    if window.label() != "main" {
        return Err("Main window required".to_owned());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.with_webview(move |webview| {
        // Keep the registration token on the WebView2 UI thread. Never accept a
        // removal token from JS, which could unregister other app handlers.
        thread_local! { static TOKEN: std::cell::Cell<Option<i64>> = const { std::cell::Cell::new(None) }; }
        let result = TOKEN.with(|slot| -> windows_core::Result<()> {
            // SAFETY: with_webview and the callback run on the owning STA.
            unsafe {
                let view = webview.controller().CoreWebView2()?;
                if let Some(token) = slot.take() { view.remove_WebMessageReceived(token)?; }
                if enabled {
                    let mut token = 0;
                    view.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |view, args| {
                        if let (Some(view), Some(args)) = (view, args) {
                            let mut json = PWSTR::null();
                            args.WebMessageAsJson(&mut json)?;
                            if take_pwstr(json) == r#"{"pamatcadProbe":1}"# {
                                view.PostWebMessageAsString(w!("pamatcad-pong"))?;
                            }
                        }
                        Ok(())
                    })), &mut token)?;
                    slot.set(Some(token));
                }
            }
            Ok(())
        });
        let _ = tx.send(result.map_err(|e| e.to_string()));
    }).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}
