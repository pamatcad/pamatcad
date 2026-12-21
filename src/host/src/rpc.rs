use crate::Host;
use pamatcad_core::protocol::{Request, METHODS};
use serde_json::{json, Value};

fn error(id: Value, code: i32, message: &str, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

pub async fn handle(host: &Host, session: u64, text: &str) -> Option<Value> {
    let request: Value = match serde_json::from_str(text) {
        Ok(request) => request,
        Err(_) => return Some(error(Value::Null, -32700, "Invalid JSON", None)),
    };
    let Value::Array(requests) = request else {
        return match parse(&request) {
            Ok((id, command)) => {
                let response = host.execute_for(session, command).await;
                id.map(|id| match response {
                    Err(message) => error(id, -32603, message, None),
                    Ok(result) => reply(id, result),
                })
            }
            Err(response) => response,
        };
    };
    if requests.is_empty() || requests.len() > 64 {
        return Some(error(
            Value::Null,
            -32600,
            "Expected 1 to 64 requests",
            None,
        ));
    }
    // Standard JSON-RPC batches continue on errors. The SDK can additionally
    // request ordered, fail-fast execution for dependent commands.
    let stop = requests[0].get("stopOnError") == Some(&Value::Bool(true));
    let mut batch = pamatcad_core::batch::Batch {
        stop_on_error: stop,
        ..Default::default()
    };
    let mut slots = Vec::new();
    let mut invalid = false;
    for request in &requests {
        slots.push(match parse(request) {
            Ok((id, command)) => {
                if !invalid || !stop {
                    batch.requests.push(command);
                }
                Ok(id)
            }
            Err(response) => {
                invalid = true;
                Err(response)
            }
        });
    }
    let mut results = if batch.requests.is_empty() {
        Vec::new()
    } else {
        match host.execute_batch(session, batch).await {
            Ok(results) => results,
            Err(e) => return Some(error(Value::Null, -32603, &e.message, None)),
        }
    }
    .into_iter();
    let responses: Vec<_> = slots
        .into_iter()
        .filter_map(|slot| match slot {
            Err(response) => response,
            Ok(id) => {
                let item = results.next();
                id.map(|id| match item {
                    Some(item) => reply(
                        id,
                        item.result
                            .map(|value| value.expect("No conditional reads in RPC")),
                    ),
                    None => error(id, -32001, "Skipped after an earlier error", None),
                })
            }
        })
        .collect();
    (!responses.is_empty()).then_some(Value::Array(responses))
}

fn parse(request: &Value) -> Result<(Option<Value>, Request), Option<Value>> {
    let id = request.get("id").cloned();
    let method = request.get("method").and_then(Value::as_str);
    if request.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || method.is_none()
        || id
            .as_ref()
            .is_some_and(|id| !id.is_null() && !id.is_string() && !id.is_number())
    {
        return Err(Some(error(
            Value::Null,
            -32600,
            "Invalid JSON-RPC request",
            None,
        )));
    }
    let method = method.unwrap();
    if !METHODS.contains(&method) {
        return Err(id.map(|id| error(id, -32601, "Unknown method", None)));
    }
    match serde_json::from_value::<Request>(json!({
        "method": method,
        "params": request.get("params").cloned().unwrap_or_else(|| json!({})),
    })) {
        Ok(command) => Ok((id, command)),
        Err(failure) => Err(id.map(|id| error(id, -32602, &failure.to_string(), None))),
    }
}

fn reply(
    id: Value,
    result: pamatcad_core::error::Result<pamatcad_core::protocol::Response>,
) -> Value {
    match result {
        Err(failure) => error(id, -32000, &failure.message, Some(json!(failure))),
        Ok(response) => {
            let mut response =
                serde_json::to_value(response).expect("Core responses contain finite values");
            json!({ "jsonrpc": "2.0", "id": id, "result": response["value"].take() })
        }
    }
}
