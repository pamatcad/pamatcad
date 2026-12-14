//! Send only to the loaded thread explicitly linked by the editor user.
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::Duration,
};
use tungstenite::{client, Message};

fn deliver(
    thread: &str,
    text: &str,
    mut rpc: impl FnMut(&str, Value) -> Result<Value, String>,
) -> Result<(), String> {
    rpc(
        "initialize",
        json!({"clientInfo":{"name":"pamatcad","title":"PamatCAD","version":env!("CARGO_PKG_VERSION")}}),
    )?;
    rpc("initialized", json!({}))?;
    let read = rpc("thread/read", json!({"threadId":thread}))?;
    let input = json!([{"type":"text","text":text,"text_elements":[]}]);
    match read["thread"]["status"]["type"].as_str() {
        Some("idle") => {
            rpc("turn/start", json!({"threadId":thread,"input":input}))?;
        }
        Some("active") => {
            let turns = rpc(
                "thread/turns/list",
                json!({"threadId":thread,"limit":1,"sortDirection":"desc"}),
            )?;
            let turn = &turns["data"][0];
            if turn["status"] != "inProgress" || !turn["id"].is_string() {
                return Err("Codex turn changed. Try again.".into());
            }
            rpc(
                "turn/steer",
                json!({"threadId":thread,"expectedTurnId":turn["id"],"input":input}),
            )?;
        }
        _ => return Err("Open the linked thread in the connected Codex app server.".into()),
    }
    Ok(())
}

fn send(stream: impl Read + Write, thread: &str, text: &str) -> Result<(), String> {
    let (mut socket, _) = client("ws://localhost/", stream).map_err(|e| e.to_string())?;
    let mut id = 0;
    deliver(thread, text, |method, params| {
        id += 1;
        let mut request = json!({"method":method,"params":params});
        if method != "initialized" {
            request["id"] = json!(id);
        }
        socket
            .send(Message::text(request.to_string()))
            .map_err(|e| e.to_string())?;
        if method == "initialized" {
            return Ok(Value::Null);
        }
        loop {
            let frame = socket
                .read()
                .map_err(|e| format!("Check Codex before resending. {e}"))?;
            let Message::Text(data) = frame else {
                continue;
            };
            let msg: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
            if msg["id"] != id || msg.get("method").is_some() {
                continue;
            }
            if let Some(result) = msg.get("result") {
                return Ok(result.clone());
            }
            return Err(msg["error"]["message"]
                .as_str()
                .unwrap_or("Codex rejected the request")
                .to_owned());
        }
    })
}

#[tauri::command]
pub async fn send_codex_message(thread: String, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let timeout = Duration::from_secs(8);
        let unavailable = |e| format!("Cannot connect to the local Codex app server. {e}");
        if let Ok(port) = std::env::var("PAMATCAD_CODEX_PORT") {
            let port = port.parse::<u16>().map_err(|e| e.to_string())?;
            let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            let stream = TcpStream::connect_timeout(&addr, timeout).map_err(unavailable)?;
            stream
                .set_read_timeout(Some(timeout))
                .map_err(unavailable)?;
            stream
                .set_write_timeout(Some(timeout))
                .map_err(unavailable)?;
            return send(stream, &thread, &text);
        }
        #[cfg(unix)]
        {
            use std::{env::var_os, os::unix::net::UnixStream, path::PathBuf};
            let path = var_os("PAMATCAD_CODEX_SOCKET")
                .map(PathBuf::from)
                .or_else(|| {
                    var_os("CODEX_HOME")
                        .map(PathBuf::from)
                        .or_else(|| var_os("HOME").map(|h| PathBuf::from(h).join(".codex")))
                        .map(|home| home.join("app-server-control/app-server-control.sock"))
                })
                .ok_or("Set PAMATCAD_CODEX_SOCKET")?;
            let stream = UnixStream::connect(path).map_err(unavailable)?;
            stream
                .set_read_timeout(Some(timeout))
                .map_err(unavailable)?;
            stream
                .set_write_timeout(Some(timeout))
                .map_err(unavailable)?;
            send(stream, &thread, &text)
        }
        #[cfg(not(unix))]
        Err("Set PAMATCAD_CODEX_PORT to the loopback Codex app server port.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_send_to_linked_loaded_thread() {
        for (state, expected) in [
            ("active", "turn/steer"),
            ("idle", "turn/start"),
            ("notLoaded", ""),
        ] {
            let mut sent = false;
            let result = deliver("linked", "add holes", |method, params| match method {
                "initialize" | "initialized" => Ok(Value::Null),
                "thread/read" => Ok(json!({"thread":{"status":{"type":state}}})),
                "thread/turns/list" => Ok(json!({"data":[{"status":"inProgress","id":"running"}]})),
                _ => {
                    assert_eq!(method, expected);
                    assert_eq!(params["threadId"], "linked");
                    assert_eq!(params["input"][0]["text"], "add holes");
                    if state == "active" {
                        assert_eq!(params["expectedTurnId"], "running");
                    }
                    sent = true;
                    Ok(json!({}))
                }
            });
            assert_eq!(sent, !expected.is_empty());
            assert_eq!(result.is_ok(), sent);
        }
    }
}
