mod mesh;
pub(crate) use mesh::tessellate_body;

use super::placement::{compose, IDENTITY};
use super::Scene;
use crate::{
    capture,
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    protocol::{
        BodyRef, CaptureScene, EncodedFile, ExportEncoding, ExportScene, ExportScope, ExportTarget,
        Parts, PlacementMatrix, ShapeFormat, StepSchema,
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
};

struct ExportBody<'a> {
    name: String,
    occurrence: Option<String>,
    shape: Cow<'a, Shape>,
}

pub(crate) struct Occurrence<'a> {
    pub(crate) part: &'a str,
    name: &'a str,
    pub(crate) world: PlacementMatrix,
}

pub(crate) fn occurrences(parts: &Parts) -> BTreeMap<String, Occurrence<'_>> {
    fn visit<'a>(
        parent: Option<&'a str>,
        path: &str,
        world: PlacementMatrix,
        children: &BTreeMap<Option<&'a str>, Vec<(&'a str, &'a crate::protocol::PartInstance)>>,
        parts: &'a Parts,
        out: &mut BTreeMap<String, Occurrence<'a>>,
    ) {
        if let Some(instances) = children.get(&parent) {
            for &(id, instance) in instances {
                let path = format!("{path}|{id}");
                let part = instance.part.as_str();
                let world = compose(world, parts.placements.get(&path).copied().unwrap_or(instance.placement));
                let name = parts.definitions.get(part).map_or(part, String::as_str);
                out.insert(path.clone(), Occurrence { part, name, world });
                visit(Some(part), &path, world, children, parts, out);
            }
        }
    }
    let mut children = BTreeMap::<_, Vec<_>>::new();
    for (id, instance) in &parts.instances {
        children
            .entry(instance.parent.as_deref())
            .or_default()
            .push((id.as_str(), instance));
    }
    let mut out = BTreeMap::new();
    visit(None, "", IDENTITY, &children, parts, &mut out);
    if !parts.removed_occurrences.is_empty() {
        out.retain(|path, _| !parts.removed_occurrences.iter().any(|removed| within(path, removed)));
    }
    out
}

pub(crate) fn within(path: &str, parent: &str) -> bool {
    path == parent
        || path
            .strip_prefix(parent)
            .is_some_and(|tail| tail.starts_with('|'))
}

impl Scene {
    fn selected_shapes(&self, selection: Option<&[BodyRef]>) -> Result<Vec<&Shape>> {
        let shapes: Vec<_> = if let Some(refs) = selection {
            let mut seen = BTreeSet::new();
            let mut shapes = Vec::with_capacity(refs.len());
            for body in refs {
                if body.scene_id != self.data.id || !seen.insert(&body.id) {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Select distinct bodies in this scene",
                    ));
                }
                let body = self
                    .bodies
                    .get(&body.id)
                    .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Body does not exist"))?;
                shapes.push(&body.shape);
            }
            shapes
        } else {
            self.bodies.values().map(|b| &b.shape).collect()
        };
        if shapes.is_empty() {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "No committed bodies to export or capture",
            ));
        }
        Ok(shapes)
    }

    pub fn export(&self, request: &ExportScene) -> Result<EncodedFile> {
        let invalid = |message| CoreError::new(ErrorCode::InvalidParameter, message);
        if request.scope.is_some() && request.bodies.is_some() {
            return Err(invalid("Specify an export scope or a body list"));
        }
        let is_mesh = matches!(
            request.format,
            ShapeFormat::Stl | ShapeFormat::Obj | ShapeFormat::ThreeMf
        );
        if !is_mesh && request.mesh.is_some()
            || request.step_schema.is_some() && !matches!(request.format, ShapeFormat::Step)
            || request.encoding.is_some()
                && !matches!(request.format, ShapeFormat::Stl | ShapeFormat::Brep)
        {
            return Err(invalid("Export options do not apply to this format"));
        }
        if matches!(request.format, ShapeFormat::Step)
            && request.scope.is_none()
            && request.step_schema.is_none()
        {
            let bytes = Shape::write_step(&self.selected_shapes(request.bodies.as_deref())?)?;
            return Ok(EncodedFile {
                media_type: "model/step".into(),
                base64: STANDARD.encode(bytes),
            });
        }

        let parts = self.parts();
        let occurrences = occurrences(&parts);
        let mut bodies = Vec::new();
        // Validate explicit mesh targets even when the writer only accepts solids.
        let imported = if is_mesh || matches!(request.scope, Some(ExportScope::Selected { .. })) {
            self.mesh_bodies()
        } else {
            BTreeMap::new()
        };
        let mut mesh_entries=Vec::new();
        if let Some(refs) = &request.bodies {
            let mut selected=Vec::new();
            let mut seen=BTreeSet::new();
            for body in refs{
                if body.scene_id!=self.data.id || !seen.insert(&body.id){return Err(invalid("Select distinct bodies in this scene"));}
                if let Some(mesh)=imported.get(&body.id){mesh_entries.push(mesh.clone());}else{selected.push(body.clone());}
            }
            if !selected.is_empty(){bodies = self
                .selected_shapes(Some(&selected))?
                .into_iter()
                .zip(&selected)
                .map(|(shape, body)| ExportBody {
                    name: body.id.clone(),
                    occurrence: None,
                    shape: Cow::Borrowed(shape),
                })
                .collect();}
        } else {
            let scope = request.scope.as_ref().unwrap_or(&ExportScope::All);
            let hidden = match scope {
                ExportScope::Visible { hidden } => hidden.iter().map(String::as_str).collect(),
                _ => BTreeSet::new(),
            };
            if let ExportScope::Selected { targets } = scope {
                let absent =
                    || CoreError::new(ErrorCode::NotFound, "An export selection no longer exists");
                for target in targets {
                    match target {
                        ExportTarget::Body { id, occurrence } => {
                            if !self.bodies.contains_key(id) && !imported.contains_key(id) {
                                return Err(absent());
                            }
                            if let Some(path) = occurrence {
                                let occurrence = occurrences.get(path).ok_or_else(absent)?;
                                if parts.owners.get(id).map(String::as_str) != Some(occurrence.part)
                                {
                                    return Err(absent());
                                }
                            }
                        }
                        ExportTarget::Part { occurrence }
                            if !occurrences.contains_key(occurrence) =>
                        {
                            return Err(absent())
                        }
                        ExportTarget::Part { .. } => {}
                    }
                }
            }
            let mut placed = BTreeMap::<&str, Vec<(&str, &Occurrence)>>::new();
            for (path, occurrence) in &occurrences {
                placed
                    .entry(occurrence.part)
                    .or_default()
                    .push((path, occurrence));
            }
            let mesh_ids = imported.keys().filter(|_| is_mesh);
            for (index,id) in self.bodies.keys().chain(mesh_ids).enumerate() {
                let matching = |path: Option<&str>| match scope {
                    ExportScope::All => true,
                    ExportScope::Visible { .. } => {
                        !hidden.contains(id.as_str())
                            && path.is_none_or(|path| {
                                !hidden.iter().any(|parent| within(path, parent))
                                    && !hidden.contains(format!("{path}#{id}").as_str())
                            })
                    }
                    ExportScope::Selected { targets } => {
                        targets.iter().any(|target| match target {
                            ExportTarget::Body {
                                id: target,
                                occurrence,
                            } => {
                                target == id
                                    && occurrence
                                        .as_deref()
                                        .is_none_or(|selected| Some(selected) == path)
                            }
                            ExportTarget::Part { occurrence } => {
                                path.is_some_and(|path| within(path, occurrence))
                            }
                        })
                    }
                };
                if let Some(mesh)=imported.get(id){
                    if let Some(owner)=parts.owners.get(id){
                        for &(path,occurrence) in placed.get(owner.as_str()).into_iter().flatten(){
                            if matching(Some(path)){let mut m=mesh.clone();m.matrix=compose(occurrence.world,m.matrix);mesh_entries.push(m);}
                        }
                    }else if matching(None){mesh_entries.push(mesh.clone());}
                    continue;
                }
                let body=&self.bodies[id];
                let name = format!("Body {}", index + 1);
                if let Some(owner) = parts.owners.get(id) {
                    for &(path, occurrence) in placed.get(owner.as_str()).into_iter().flatten() {
                        if matching(Some(path)) {
                            bodies.push(ExportBody {
                                name: name.clone(),
                                occurrence: Some(path.to_owned()),
                                shape: Cow::Owned(body.shape.transformed(&occurrence.world)?),
                            });
                        }
                    }
                } else if matching(None) {
                    bodies.push(ExportBody {
                        name,
                        occurrence: None,
                        shape: Cow::Borrowed(&body.shape),
                    });
                }
            }
        }
        if bodies.is_empty() && mesh_entries.is_empty() {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "No committed bodies match the export scope",
            ));
        }

        let (bytes, media_type) = match request.format {
            ShapeFormat::Step => {
                let mut entries = Vec::new();
                let mut labels = BTreeMap::new();
                for body in &bodies {
                    let mut parent = -1;
                    if let Some(path) = &body.occurrence {
                        for end in path
                            .match_indices('|')
                            .map(|(n, _)| n)
                            .skip(1)
                            .chain([path.len()])
                        {
                            let ancestor = &path[..end];
                            parent = *labels.entry(ancestor).or_insert_with(|| {
                                let index = entries.len() as i32;
                                entries.push((occurrences[ancestor].name, None, parent));
                                index
                            });
                        }
                    }
                    entries.push((&body.name, Some(body.shape.as_ref()), parent));
                }
                (
                    Shape::write_step_assembly(
                        &entries,
                        !matches!(request.step_schema, Some(StepSchema::Ap214)),
                    )?,
                    "model/step",
                )
            }
            ShapeFormat::Brep => {
                let shapes: Vec<_> = bodies.iter().map(|body| body.shape.as_ref()).collect();
                (
                    Shape::write_brep(
                        &shapes,
                        matches!(request.encoding, Some(ExportEncoding::Binary)),
                    )?,
                    "application/octet-stream",
                )
            }
            _ => mesh::export(self, request, &bodies, &mesh_entries)?,
        };
        Ok(EncodedFile {
            media_type: media_type.into(),
            base64: STANDARD.encode(bytes),
        })
    }

    pub fn capture(&self, request: &CaptureScene) -> Result<EncodedFile> {
        let bodies = self.selected_shapes(request.bodies.as_deref())?;
        let bytes = capture::jpeg(&bodies, request)?;
        Ok(EncodedFile {
            media_type: "image/jpeg".into(),
            base64: STANDARD.encode(bytes),
        })
    }
}
