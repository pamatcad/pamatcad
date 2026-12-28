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
        | MeshFitFlatSurface(r)
        | MeshFitCurvedSurface(r)
        | BaseFlange(r)
        | EdgeFlange(r)
        | Bend(r)
        | ConvertToSolid(r)
        | Cutout(r)
        | SheetHole(r)
        | SheetSlot(r)
        | Punch(r)
        | SheetRectangularPattern(r)
        | SheetCircularPattern(r)
        | SheetMirror(r)
        | Unfold(r)
        | Refold(r)
        | SurfacePatch(r)
        | SurfaceExtrude(r)
        | SurfaceSweep(r)
        | SurfaceRevolve(r)
        | SurfaceLoft(r)
        | SurfaceTrim(r)
        | SurfaceStitch(r)
        | SurfaceUnstitch(r)
        | SurfaceMoveFaces(r)
        | SurfaceDeleteFaces(r)
        | SurfaceReverseNormals(r)
        | SurfaceExtend(r)
        | SurfaceCutByPlane(r)
        | SurfaceEditControlPoints(r)
        | SurfaceImport(r)
        | SolidSplitBody(r) | SolidShell(r) | SolidOffsetFace(r) | SolidFillet(r)
        | SolidChamfer(r) | SolidPattern(r) | SolidMirror(r) | SolidCoil(r) | SolidThread(r)
        | PartApply(r) | MeshImport(r) | MeshRegions(r)
        | MeshGenerateRegions(r) | MeshRegenerateRegions(r) | MeshCombineRegions(r) | MeshSplitRegion(r)
        | MeshCreateRegion(r) | MeshReassignTriangles(r) | MeshAssignSurface(r) | MeshRefitRegions(r) | MeshRemoveRegions(r)
        | MeshScale(r) | MeshCalibrate(r) | MeshOrient(r) | MeshSimplify(r) | MeshTessellate(r) | CutWithPins(r)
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
    pub fn run(
        self,
        engine: &mut crate::Engine,
        mut execute: impl FnMut(&mut crate::Engine, Request) -> Result<Response>,
    ) -> Result<Vec<Item>> {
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
            let known = self.sketch_revisions.get(index);
            let full = matches!(&request, Request::SketchGetProxy(q)
                if !q.preview.unwrap_or(false) && q.regions.unwrap_or(true));
            // Check each item in order, including after any earlier edits in this batch.
            if let (Request::SketchGetProxy(query), Some(Some(token))) = (&request, known) {
                if full && engine.display_digest(&query.sketch).and_then(|cell| cell.get()) == Some(token) {
                    revision = Some(token.clone());
                }
            }
            let result = if revision.is_some() {
                Ok(None)
            } else {
                execute(engine, request).map(|response| {
                    if let (Response::SketchGetProxy(proxy), Some(known)) = (&response, known) {
                        let hash = || {
                            let mut digest = Sha256::new();
                            serde_json::to_writer(&mut digest, proxy).expect("Serializable sketch proxy");
                            format!("{:x}", digest.finalize())
                        };
                        revision = Some(match engine.display_digest(&proxy.sketch) {
                            Some(cell) if full => cell.get_or_init(hash).clone(),
                            _ => hash(),
                        });
                        if &revision == known {
                            return None;
                        }
                    }
                    Some(response)
                })
            };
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
                        .chain(&p.affected_solids).chain(&p.new_surfaces).chain(&p.affected_surfaces)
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
                        let result = execute(engine, Request::SceneGetProxyFor(query.clone())).map(Some);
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
