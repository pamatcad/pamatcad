//! Transport envelope only. Each item still runs through the normal command dispatcher.
use crate::{
    error::{CoreError, ErrorCode, Result},
    protocol::*,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Instant;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Batch {
    pub requests: Vec<Request>,
    #[serde(default)]
    pub stop_on_error: bool,
    #[serde(default)]
    pub preview_proxies: bool,
    #[serde(default)]
    pub sketch_revisions: Vec<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub result: Result<Option<Response>>,
    elapsed_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    proxy: Option<ProxyQuery>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

fn preview(response: &Response) -> Option<&FeaturePreview> {
    use Response::*;
    let result = match response {
        SolidExtrude(r) | SolidRevolve(r) | SolidSweep(r) | SolidLoft(r) | SolidBoolean(r)
        | SolidSplitBody(r) | SolidShell(r) | SolidOffsetFace(r) | SolidFillet(r)
        | SolidChamfer(r) | SolidPattern(r) | SolidMirror(r) | SolidCoil(r) | SolidThread(r)
        | PartApply(r) | MeshImport(r) | MeshSimplify(r) | MeshTessellate(r) | CutWithPins(r)
        | MembraneSlot(r) | BranchedSlot(r) | MembraneBottom(r) | BranchedBottom(r)
        | MembraneSide(r) | BranchedSide(r) => r,
        _ => return None,
    };
    match result {
        FeatureResult::Preview(p) if p.pin_mesh.is_none() => Some(p),
        _ => None,
    }
}

impl Batch {
    pub fn run(self, mut execute: impl FnMut(Request) -> Result<Response>) -> Result<Vec<Item>> {
        if !(1..=64).contains(&self.requests.len())
            || self.preview_proxies && self.requests.len() != 1
        {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Invalid command batch size",
            ));
        }
        let mut items = Vec::with_capacity(self.requests.len());
        for (index, request) in self.requests.into_iter().enumerate() {
            let start = Instant::now();
            let mut revision = None;
            let result = execute(request).map(|response| {
                // Local sketch edit counters can repeat after undo or on another branch.
                // Compare the entire display including regions, frame and linked geometry.
                if let (Response::SketchGetProxy(proxy), Some(known)) =
                    (&response, self.sketch_revisions.get(index))
                {
                    let mut digest = Sha256::new();
                    serde_json::to_writer(&mut digest, proxy).expect("Serializable sketch proxy");
                    revision = Some(format!("{:x}", digest.finalize()));
                    if &revision == known {
                        return None;
                    }
                }
                Some(response)
            });
            let failed = result.is_err();
            items.push(Item {
                result,
                elapsed_ms: start.elapsed().as_secs_f64() * 1000.,
                proxy: None,
                revision,
            });
            if failed && self.stop_on_error {
                break;
            }
        }
        if self.preview_proxies {
            if let Ok(Some(response)) = &items[0].result {
                if let Some(p) = preview(response) {
                    let queries: Vec<_> = p
                        .new_solids
                        .iter()
                        .chain(&p.affected_solids)
                        .chain(&p.new_meshes)
                        .chain(&p.affected_meshes)
                        .take(16)
                        .map(|body| ProxyQuery {
                            body: body.clone(),
                            revision: Some(p.revision.clone()),
                            preview: Some(true),
                        })
                        .collect();
                    for query in queries {
                        let start = Instant::now();
                        let result = execute(Request::SceneGetProxyFor(query.clone())).map(Some);
                        items.push(Item {
                            result,
                            elapsed_ms: start.elapsed().as_secs_f64() * 1000.,
                            proxy: Some(query),
                            revision: None,
                        });
                    }
                }
            }
        }
        Ok(items)
    }
}
