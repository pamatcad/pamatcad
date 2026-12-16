//! Desktop-only request/reply channel. Never wait for the user on the geometry worker.
use super::{dispatch, next_session, tool_result, Host, Lifecycle, Message, Tool};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::oneshot,
};

#[derive(Clone)]
pub struct Editor {
    emit: Arc<dyn Fn(Value) -> bool + Send + Sync>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
}

impl Editor {
    pub fn new(emit: impl Fn(Value) -> bool + Send + Sync + 'static) -> Self {
        Self {
            emit: Arc::new(emit),
            pending: Default::default(),
        }
    }

    pub fn reply(&self, token: u64, value: Value) {
        if let Some(tx) = self.pending.lock().unwrap().remove(&token) {
            let _ = tx.send(value);
        }
    }

    async fn exchange(&self, session: u64, mut event: Value) -> Result<Value, Value> {
        let token = next_session();
        event["session"] = json!(session);
        event["token"] = json!(token);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(token, tx);
        let mut pending = Pending {
            editor: self,
            session,
            token,
        };
        if !(self.emit)(event) {
            return Err(json!({"message":"Editor unavailable"}));
        }
        let reply = rx.await.map_err(|_| json!({"message":"Editor closed"}))?;
        pending.token = 0;
        if reply.get("message").is_some() {
            Err(reply)
        } else {
            Ok(reply)
        }
    }
}

// Dropping a cancelled call also removes its confirmation controls.
struct Pending<'a> {
    editor: &'a Editor,
    session: u64,
    token: u64,
}
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if self.token != 0 {
            self.editor.pending.lock().unwrap().remove(&self.token);
            (self.editor.emit)(json!({"kind":"cancel","session":self.session,"token":self.token}));
        }
    }
}

pub(super) fn tools() -> Vec<Tool> {
    let mut tools = super::tools();
    for (name, description) in [
        ("editor.get_selection", "Read the active scene and current user selection, including persistent face references. Check before acting on selected geometry."),
        ("editor.set_activity", "Describe the next logical feature before changing geometry. Include dimensions and intent for user review. Send empty text to clear."),
    ] {
        let input = if name == "editor.set_activity" {
            json!({"type":"object","properties":{"text":{"type":"string"}},"required":["text"],"additionalProperties":false})
        } else {
            json!({"type":"object","properties":{},"required":[],"additionalProperties":false})
        };
        tools.push(Tool { name, description: description.into(), method: "", input, read_only: Some(name == "editor.get_selection") });
    }
    tools
}

async fn call(
    editor: &Editor,
    host: &Host,
    session: u64,
    tool: &Tool,
    args: Value,
    executing: &AtomicBool,
) -> Result<Value, Value> {
    if tool.name.starts_with("editor.") {
        return editor
            .exchange(session, json!({"kind":tool.name,"text":args["text"]}))
            .await;
    }
    let request = match tool.name {
        "list_scenes" | "save_document" | "open_document" => None,
        _ => Some(
            super::parse_tool_request(tool, &args).map_err(|e| json!({"message":e.to_string()}))?,
        ),
    };
    let scene = request
        .as_ref()
        .and_then(|r| r.editor_change())
        .map(|(id, _)| id.to_owned());
    let operation = scene.is_some()
        || tool.name == "save_document"
        || matches!(
            tool.method,
            "scene.create"
                | "scene.open"
                | "scene.parts.activate"
                | "scene.cache.configure"
                | "materials.edit"
                | "sketch.gesture.begin"
        )
        || args["preview"] == true;
    if !operation {
        return super::call(host, session, tool, args, request, |_| {}).await;
    }
    let label = request.as_ref().and_then(|r| r.editor_label());
    let mut inputs = super::input(tool, &args);
    if let Some(object) = inputs.as_object_mut() {
        object.remove("base64");
    }
    let proposal = request
        .as_ref()
        .filter(|_| scene.is_some() && args["preview"] != true)
        .and_then(|r| r.editor_operation());
    let review = editor
        .exchange(
            session,
            json!({
                "operation":proposal,
                "kind":"before", "method":tool.method, "label":label,
                "sceneId":scene.as_deref().or_else(||args["sceneId"].as_str()), "inputs":inputs
            }),
        )
        .await?;
    // A review can replace modeling inputs, never the command, document or edit target.
    // These are already canonical inputs, including for aliases such as `extrude`.
    let mut change = None;
    let mut result = async {
        let request = if let Some(edited) = review.get("inputs") {
            if proposal.is_none()
                || edited["preview"] == true
                || edited["editFeature"] != inputs["editFeature"]
            {
                return Err(json!({"message":"Invalid review target"}));
            }
            let updated: super::Request =
                serde_json::from_value(json!({"method":tool.method,"params":edited}))
                    .map_err(|e| json!({"message":e.to_string()}))?;
            if updated.editor_change().map(|(id, _)| id) != scene.as_deref() {
                return Err(json!({"message":"Review must stay in the original document"}));
            }
            Some(updated)
        } else {
            request
        };
        // Once submitted, a native command runs to completion even if the client leaves.
        executing.store(true, Ordering::Relaxed);
        super::call(host, session, tool, args, request, |c| change = Some(c)).await
    }
    .await;
    if let Ok(Value::Object(fields)) = &mut result {
        if let Some(edited) = review.get("inputs") {
            fields.insert("reviewedInputs".into(), edited.clone());
        }
        if tool.method == "sketch.complete" {
            if let Some(state) = review.get("sketchState") {
                fields.insert("reviewedSketch".into(), state.clone());
            }
        }
    }
    // Once committed, always report the actual result even if the UI closes.
    let sketch = if matches!(tool.method, "sketch.create" | "sketch.edit") {
        result.as_ref().ok().and_then(|v| v["id"].as_str())
    } else {
        None
    };
    let _ = editor
        .exchange(
            session,
            json!({
                "kind":"after", "change":change, "sketchId":sketch, "success":result.is_ok()
            }),
        )
        .await;
    result
}

pub(super) async fn serve(
    reader: impl AsyncRead + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    host: &Host,
    editor: &Editor,
    tools: &[Tool],
) -> io::Result<()> {
    let session = next_session();
    let mut lines = BufReader::new(reader).lines();
    let mut state = Lifecycle::New;
    let mut queue = VecDeque::new();
    let result = async {
        loop {
            let line = match queue.pop_front() {
                Some(line) => line,
                None => match lines.next_line().await? { Some(line) => line, None => break },
            };
            let new = state == Lifecycle::New;
            let response = match dispatch(&line, tools, &mut state) {
                Message::Ignore => continue,
                Message::Reply(response) => {
                    if new && state == Lifecycle::Initialized {
                        let init: Value = serde_json::from_str(&line)?;
                        let info = &init["params"]["clientInfo"];
                        let name = info["title"].as_str().or_else(||info["name"].as_str()).unwrap_or("MCP client");
                        (editor.emit)(json!({"kind":"connect","session":session,"name":name}));
                    }
                    response
                }
                Message::Call{id,tool,arguments} => {
                    let executing = AtomicBool::new(false);
                    let task = call(editor,host,session,tool,arguments,&executing);
                    tokio::pin!(task);
                    // Keep servicing cancellation and EOF while the editor waits for approval.
                    loop {
                        tokio::select! {
                            result = &mut task => break tool_result(&id,result),
                            line = lines.next_line() => {
                                let Some(line) = line? else {
                                    if executing.load(Ordering::Relaxed) { let _ = task.await; }
                                    return Ok(());
                                };
                                let msg = serde_json::from_str::<Value>(&line).unwrap_or_default();
                                if msg["method"]=="notifications/cancelled" {
                                    let target = &msg["params"]["requestId"];
                                    if target == &id {
                                        if executing.load(Ordering::Relaxed) { break tool_result(&id, task.await); }
                                        break super::error(&id,-32800,"Cancelled");
                                    }
                                    queue.retain(|line: &String| serde_json::from_str::<Value>(line).map_or(true,|v| v["id"]!=*target));
                                } else if msg["method"]=="ping" && msg.get("id").is_some() {
                                    writer.write_all(format!("{}\n",super::reply(&msg["id"],json!({}))).as_bytes()).await?;
                                    writer.flush().await?;
                                } else if queue.len() < 128 { queue.push_back(line); }
                                else { return Err(io::Error::other("Too many pending calls")); }
                            }
                        }
                    }
                }
            };
            writer.write_all(format!("{response}\n").as_bytes()).await?;
            writer.flush().await?;
        }
        Ok(())
    }.await;
    (editor.emit)(json!({"kind":"disconnect","session":session}));
    host.disconnect(session).await;
    result
}

#[cfg(not(unix))]
pub async fn serve_editor_stdio(host: Host, editor: Editor) -> io::Result<()> {
    serve(
        tokio::io::stdin(),
        tokio::io::stdout(),
        &host,
        &editor,
        &tools(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::duplex,
        sync::mpsc,
        time::{timeout, Duration},
    };

    #[tokio::test]
    async fn review_cannot_redirect_a_command() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let editor = Editor::new(move |event| tx.send(event).is_ok());
        let host = Host::default();
        let tool = tools().into_iter().find(|t| t.name == "extrude").unwrap();
        let args = json!({"profile":{"sceneId":"original","sketchId":"sketch","id":"region"},"length":10});
        for key in ["sceneId", "editFeature", "preview"] {
            let executing = AtomicBool::new(false);
            let request = call(&editor, &host, 1, &tool, args.clone(), &executing);
            let review = async {
                let before = rx.recv().await.unwrap();
                assert_eq!(before["operation"]["type"], "extrude");
                let mut inputs = before["inputs"].clone();
                match key {
                    "sceneId" => inputs["profile"]["sceneId"] = json!("other"),
                    "editFeature" => inputs["editFeature"] = json!("other"),
                    _ => inputs["preview"] = json!(true),
                }
                editor.reply(before["token"].as_u64().unwrap(), json!({"inputs":inputs}));
                let after = rx.recv().await.unwrap();
                assert_eq!(after["success"], false);
                assert!(after["change"].is_null());
                editor.reply(after["token"].as_u64().unwrap(), json!({}));
            };
            timeout(Duration::from_secs(5), async {
                let (result, ()) = tokio::join!(request, review);
                assert!(result.is_err());
                assert!(!executing.load(Ordering::Relaxed));
            }).await.unwrap();
        }
    }

    #[tokio::test]
    async fn cancellation_and_disconnect_drop_unapproved_operations() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let editor = Editor::new(move |event| tx.send(event).is_ok());
        let host = Host::default();
        let (client, server) = duplex(8192);
        let (read, write) = tokio::io::split(server);
        let (input, mut output) = tokio::io::split(client);
        let mut lines = BufReader::new(input).lines();
        let task = tokio::spawn({
            let host = host.clone();
            let editor = editor.clone();
            async move { serve(read, write, &host, &editor, &tools()).await }
        });
        timeout(Duration::from_secs(5), async {
            output.write_all(br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_scene"}}
"#).await.unwrap();
            lines.next_line().await.unwrap().unwrap();
            assert_eq!(rx.recv().await.unwrap()["kind"], "connect");
            let before = rx.recv().await.unwrap();
            assert_eq!(before["kind"], "before");
            output.write_all(br#"{"jsonrpc":"2.0","id":3,"method":"ping"}
{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":2}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"create_scene"}}
"#).await.unwrap();
            assert!(lines.next_line().await.unwrap().unwrap().contains("\"id\":3"));
            assert!(lines.next_line().await.unwrap().unwrap().contains("Cancelled"));
            assert_eq!(rx.recv().await.unwrap()["kind"],"cancel");
            editor.reply(before["token"].as_u64().unwrap(),json!({}));
            assert_eq!(rx.recv().await.unwrap()["kind"],"before");
            output.shutdown().await.unwrap();
            task.await.unwrap().unwrap();
            assert_eq!(rx.recv().await.unwrap()["kind"],"cancel");
            assert_eq!(rx.recv().await.unwrap()["kind"],"disconnect");
            assert!(editor.pending.lock().unwrap().is_empty());
            assert!(host.list_scenes().await.unwrap().is_empty());
        }).await.unwrap();
    }
}
