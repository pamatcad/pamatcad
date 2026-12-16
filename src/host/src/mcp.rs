//! MCP stdio adapter for the native modeling host.
use crate::{next_session, Host};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use pamatcad_core::protocol::{method_schemas, OpenScene, Request, Response, SaveScene, SceneData};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

const PROTOCOL_VERSION: &str = "2025-11-25";
#[cfg(unix)]
pub mod desktop;
mod interactive;
pub use interactive::Editor;
#[cfg(not(unix))]
pub use interactive::serve_editor_stdio;

/// Private editor-to-launcher signal after the MCP input pipe reaches EOF.
#[cfg(not(unix))]
pub const EDITOR_STDIO_END: &str = "pamatcad-editor-mcp-disconnected";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub scene_id: String,
    pub scene: Option<SceneData>,
    pub document_changed: bool,
    pub closed: bool,
}

struct Tool {
    name: &'static str,
    description: String,
    method: &'static str,
    input: Value,
    read_only: Option<bool>,
}

impl Tool {
    fn declaration(&self) -> Value {
        let mut declaration = json!({
            "name": self.name, "description": self.description, "inputSchema": self.input
        });
        if let Some(read_only) = self.read_only {
            declaration["annotations"] = json!({"readOnlyHint":read_only, "openWorldHint":false});
        }
        declaration
    }

    fn validate(&self, arguments: &Value) -> Result<(), String> {
        let properties = self.input["properties"].as_object().unwrap();
        let arguments = arguments
            .as_object()
            .ok_or("Tool arguments must be an object")?;
        for key in self.input["required"].as_array().unwrap() {
            let key = key.as_str().unwrap();
            if !arguments.contains_key(key) {
                return Err(format!("Missing argument {key}"));
            }
        }
        for (key, value) in arguments {
            let schema = properties
                .get(key)
                .ok_or_else(|| format!("Unknown argument {key}"))?;
            let valid = match schema["type"].as_str() {
                Some("string") => value.is_string(),
                Some("object") => value.is_object(),
                Some("number") => value.is_number(),
                Some("array") => value
                    .as_array()
                    .is_some_and(|values| values.len() == 2 && values.iter().all(Value::is_number)),
                _ => false,
            };
            if !valid {
                return Err(format!("Invalid argument {key}"));
            }
        }
        Ok(())
    }
}

fn aliases() -> Vec<Tool> {
    let text = json!({"type":"string"});
    let number = json!({"type":"number"});
    let point = json!({"type":"array","items":{"type":"number"},"minItems":2,"maxItems":2});
    let reference = |description| json!({"type":"object","description":description});
    let scene = || json!({"sceneId":text});
    let sketch =
        || json!({"sketch":reference("Sketch reference with sceneId and id from create_sketch.")});
    let body = || json!({"body":reference("Body reference from list_bodies or extrude.")});
    let tool = |name,
                description: &str,
                method,
                properties: Value,
                required: &[&str],
                read_only| Tool {
        name,
        description: description.into(),
        method,
        read_only: Some(read_only),
        input: json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
    };
    vec![
        tool(
            "list_scenes",
            "List open PamatCAD scenes and their IDs.",
            "",
            json!({}),
            &[],
            true,
        ),
        tool(
            "create_scene",
            "Create a PamatCAD scene and return its origin planes.",
            "scene.create",
            json!({"name":text}),
            &[],
            false,
        ),
        tool(
            "open_document",
            "Open a local .pamatcad document as a new scene.",
            "scene.open",
            json!({"path":text}),
            &["path"],
            false,
        ),
        tool(
            "save_document",
            "Save the committed scene to a new local .pamatcad file.",
            "scene.save",
            json!({"sceneId":text,"path":text}),
            &["sceneId", "path"],
            false,
        ),
        tool(
            "list_timeline",
            "List committed timeline entries in a scene.",
            "scene.timeline.list",
            scene(),
            &["sceneId"],
            true,
        ),
        tool(
            "list_bodies",
            "List body references in a scene.",
            "scene.bodies.all",
            scene(),
            &["sceneId"],
            true,
        ),
        tool(
            "get_body_properties",
            "Read the body's volume and other properties.",
            "body.properties",
            body(),
            &["body"],
            true,
        ),
        tool(
            "list_faces",
            "List face references on a body.",
            "body.faces.all",
            body(),
            &["body"],
            true,
        ),
        tool(
            "create_sketch",
            "Start a sketch on a construction plane or a face.",
            "sketch.create",
            json!({"plane":reference("Plane from scene.construction.builtin.planes or face from list_faces."),"name":text}),
            &["plane"],
            false,
        ),
        tool(
            "add_rectangle",
            "Draw a rectangle between opposite sketch points.",
            "sketch.primitives.add",
            json!({"sketch":sketch()["sketch"],"from":point,"to":point}),
            &["sketch", "from", "to"],
            false,
        ),
        tool(
            "add_circle",
            "Draw a circle by center and diameter.",
            "sketch.primitives.add",
            json!({"sketch":sketch()["sketch"],"center":point,"diameter":number}),
            &["sketch", "center", "diameter"],
            false,
        ),
        tool(
            "finish_sketch",
            "Complete the sketch and publish its regions.",
            "sketch.complete",
            sketch(),
            &["sketch"],
            false,
        ),
        tool(
            "list_regions",
            "List profile region references in a completed sketch.",
            "sketch.regions.all",
            sketch(),
            &["sketch"],
            true,
        ),
        tool(
            "extrude",
            "Extrude a sketch region into a new body.",
            "solid.extrude",
            json!({"profile":reference("Region reference from list_regions."),"length":number}),
            &["profile", "length"],
            false,
        ),
        tool(
            "undo",
            "Undo the latest action in the scene.",
            "scene.history.undo",
            scene(),
            &["sceneId"],
            false,
        ),
        tool(
            "redo",
            "Redo the next action in the scene.",
            "scene.history.redo",
            scene(),
            &["sceneId"],
            false,
        ),
    ]
}

fn tools() -> Vec<Tool> {
    method_schemas()
        .map(|(method, input)| Tool {
            name: method,
            method,
            description: input["description"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Run the PamatCAD `{method}` API command.")),
            input,
            read_only: None,
        })
        .chain(aliases())
        .collect()
}

fn input(tool: &Tool, a: &Value) -> Value {
    match tool.name {
        "add_rectangle" => {
            json!({"sketch":a["sketch"],"primitive":{"type":"rectangle","parameters":{"from":a["from"],"to":a["to"]}}})
        }
        "add_circle" => {
            json!({"sketch":a["sketch"],"primitive":{"type":"circle","parameters":{"center":a["center"],"diameter":a["diameter"]}}})
        }
        "extrude" => {
            json!({"profile":a["profile"],"parameters":{"length1":a["length"],"mode":"newBody"}})
        }
        _ => a.clone(),
    }
}

fn parse_tool_request(tool: &Tool, arguments: &Value) -> serde_json::Result<Request> {
    serde_json::from_value(json!({"method":tool.method,"params":input(tool,arguments)}))
}

async fn call(
    host: &Host,
    session: u64,
    tool: &Tool,
    arguments: Value,
    parsed: Option<Request>,
    changed: impl FnOnce(Change),
) -> Result<Value, Value> {
    if tool.name == "list_scenes" {
        let scenes = host
            .list_scenes()
            .await
            .map_err(|message| json!({"message":message}))?;
        return Ok(
            json!({"items":scenes.iter().map(|s| json!({"id":s.id,"name":s.name,"units":s.units})).collect::<Vec<_>>()}),
        );
    }
    let path = arguments["path"].as_str();
    let file_error = |error: io::Error| json!({"message": error.to_string()});
    let request = match (parsed, tool.name) {
        (Some(request), _) => request,
        (_, "open_document") => Request::SceneOpen(OpenScene {
            base64: STANDARD.encode(std::fs::read(path.unwrap()).map_err(file_error)?),
        }),
        (_, "save_document") => Request::SceneSave(SaveScene {
            scene_id: arguments["sceneId"].as_str().unwrap().into(),
            presentation: None,
        }),
        _ => parse_tool_request(tool, &arguments)
            .map_err(|error| json!({"message":error.to_string()}))?,
    };
    let editor_change = request
        .editor_change()
        .map(|(scene_id, document_changed)| (scene_id.to_owned(), document_changed));
    let response = host
        .execute_for(session, request)
        .await
        .map_err(|message| json!({"message":message}))?
        .map_err(|error| json!(error))?;
    let scene = match &response {
        Response::SceneCreate(data) => Some(data.clone()),
        Response::SceneOpen(opened) => Some(opened.scene.clone()),
        _ => None,
    };
    if let ("save_document", Response::SceneSave(saved)) = (tool.name, &response) {
        let file_path = path.unwrap();
        let bytes = STANDARD
            .decode(&saved.file.base64)
            .map_err(|error| json!({"message":error.to_string()}))?;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(file_path)
            .map_err(file_error)?;
        if let Err(error) = file.write_all(&bytes) {
            drop(file);
            let _ = std::fs::remove_file(file_path);
            return Err(file_error(error));
        }
        return Ok(json!({"path":file_path,"bytes":bytes.len()}));
    }
    if let Some((scene_id, document_changed)) =
        editor_change.or_else(|| scene.as_ref().map(|data| (data.id.clone(), false)))
    {
        let document_changed = match &response {
            Response::SceneUndo(state) | Response::SceneRedo(state) => state.document_changed,
            Response::TimelineRecompute(reports) => reports.iter().any(|report| report.success),
            Response::TimelineReplay(report) => report.success,
            _ => document_changed,
        };
        changed(Change {
            scene_id,
            scene,
            document_changed,
            closed: matches!(&response, Response::SceneClose(_)),
        });
    }
    let value = match (tool.name, response) {
        ("open_document", Response::SceneOpen(opened)) => {
            json!({"scene":opened.scene,"rebuilt":opened.rebuilt})
        }
        (_, response) => {
            serde_json::to_value(response).expect("serializable response")["value"].clone()
        }
    };
    Ok(if value.is_object() {
        value
    } else {
        json!({"items":value})
    })
}

fn reply(id: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

fn error(id: &Value, code: i32, message: impl Into<String>) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message.into()}})
}

#[derive(PartialEq)]
enum Lifecycle {
    New,
    Initialized,
    Ready,
}

enum Message<'a> {
    Ignore,
    Reply(Value),
    Call { id: Value, tool: &'a Tool, arguments: Value },
}

fn dispatch<'a>(
    line: &str,
    tools: &'a [Tool],
    state: &mut Lifecycle,
) -> Message<'a> {
    let Ok(request) = serde_json::from_str::<Value>(line) else {
        return Message::Reply(error(&Value::Null, -32700, "Invalid JSON"));
    };
    let id = &request["id"];
    let method = request["method"].as_str();
    if request["jsonrpc"] != "2.0"
        || method.is_none()
        || request
            .get("id")
            .is_some_and(|id| !id.is_string() && !id.is_number())
    {
        return Message::Reply(error(&Value::Null, -32600, "Invalid MCP request"));
    }
    let method = method.unwrap();
    if request.get("id").is_none() {
        if method == "notifications/initialized" && *state == Lifecycle::Initialized {
            *state = Lifecycle::Ready;
        }
        return Message::Ignore;
    }
    let params = &request["params"];
    Message::Reply(match method {
        "initialize" if *state == Lifecycle::New => {
            let Some(version) = params["protocolVersion"].as_str() else {
                return Message::Reply(error(id, -32602, "Missing protocolVersion"));
            };
            let version = match version {
                "2025-06-18" | PROTOCOL_VERSION => version,
                _ => PROTOCOL_VERSION,
            };
            *state = Lifecycle::Initialized;
            reply(
                id,
                json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"pamatcad","version":env!("CARGO_PKG_VERSION")}}),
            )
        }
        "ping" => reply(id, json!({})),
        _ if *state != Lifecycle::Ready => error(id, -32002, "Initialize the MCP connection first"),
        "tools/list" => reply(
            id,
            json!({"tools":tools.iter().map(Tool::declaration).collect::<Vec<_>>()}),
        ),
        "tools/call" => {
            let Some(name) = params["name"].as_str() else {
                return Message::Reply(error(id, -32602, "Missing tool name"));
            };
            let Some(tool) = tools.iter().find(|tool| tool.name == name) else {
                return Message::Reply(error(id, -32602, format!("Unknown tool {name}")));
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if tool.name != tool.method {
                if let Err(message) = tool.validate(&arguments) {
                    return Message::Reply(tool_result(id, Err(json!({"message":message}))));
                }
            }
            return Message::Call { id: id.clone(), tool, arguments };
        }
        _ => error(id, -32601, format!("Unknown MCP method {method}")),
    })
}

fn tool_result(id: &Value, result: Result<Value, Value>) -> Value {
    let (data, failed) = match result {
        Ok(data) => (data, false),
        Err(data) => (data, true),
    };
    let mut result = json!({"content":[{"type":"text","text":data.to_string()}],"structuredContent":data});
    if failed {
        result["isError"] = json!(true);
    }
    reply(id, result)
}

async fn handle(
    line: &str,
    host: &Host,
    session: u64,
    tools: &[Tool],
    state: &mut Lifecycle,
    changed: &impl Fn(Change),
) -> Option<Value> {
    match dispatch(line, tools, state) {
        Message::Ignore => None,
        Message::Reply(response) => Some(response),
        Message::Call { id, tool, arguments } => {
            Some(tool_result(&id, call(host, session, tool, arguments, None, changed).await))
        }
    }
}

pub struct EditorStartup {
    initialize: String,
    first_call: String,
}

impl EditorStartup {
    pub fn forward(self, editor_input: &mut impl Write, editor_output: &mut impl BufRead) -> io::Result<()> {
        writeln!(editor_input, "{}", self.initialize)?;
        editor_input.flush()?;
        let mut line = String::new();
        editor_output.read_line(&mut line)?;
        let response: Value = serde_json::from_str(&line)?;
        if response["result"]["protocolVersion"].as_str().is_none() {
            return Err(io::Error::other("Could not initialize the PamatCAD editor connection"));
        }
        writeln!(editor_input, "{}", json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        writeln!(editor_input, "{}", self.first_call)?;
        editor_input.flush()
    }
}

pub fn wait_for_editor_call(
    input: &mut impl BufRead,
    output: &mut impl Write,
) -> io::Result<Option<EditorStartup>> {
    let tools = interactive::tools();
    let mut state = Lifecycle::New;
    let mut initialize = String::new();
    for line in input.lines() {
        let line = line?;
        let response = match dispatch(&line, &tools, &mut state) {
            Message::Ignore => continue,
            Message::Reply(mut response) => {
                if initialize.is_empty() && state == Lifecycle::Initialized {
                    response["result"]["instructions"] = json!("Use editor.get_selection for user picks. Before each logical feature call editor.set_activity with its intent and dimensions, including the whole sketch before sketch.create. Use reviewedInputs or reviewedSketch when returned to account for user edits. Do not retry rejected steps. Honor stop requests.");
                    initialize = line;
                }
                response
            }
            Message::Call { id, tool, arguments } => {
                if tool.name.starts_with("editor.") || matches!(tool.name, "list_scenes" | "open_document" | "save_document") {
                    return Ok(Some(EditorStartup { initialize, first_call: line }));
                }
                match parse_tool_request(tool, &arguments) {
                    Ok(_) => return Ok(Some(EditorStartup { initialize, first_call: line })),
                    Err(error) => tool_result(&id, Err(json!({"message":error.to_string()}))),
                }
            }
        };
        serde_json::to_writer(&mut *output, &response)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(None)
}

pub async fn serve_stdio(host: Host, changed: impl Fn(Change) + Send + 'static) -> io::Result<()> {
    let runtime = tokio::runtime::Handle::current();
    let server = host.clone();
    let session = next_session();
    let result = tokio::task::spawn_blocking(move || {
        let tools = tools();
        let mut state = Lifecycle::New;
        let mut output = io::stdout().lock();
        for line in io::stdin().lock().lines() {
            if let Some(response) = runtime.block_on(handle(
                &line?, &server, session, &tools, &mut state, &changed,
            )) {
                serde_json::to_writer(&mut output, &response)?;
                output.write_all(b"\n")?;
                output.flush()?;
            }
        }
        Ok(())
    })
    .await;
    host.disconnect(session).await;
    result.map_err(io::Error::other)?
}
