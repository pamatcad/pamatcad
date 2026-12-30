use super::*;
use serde_json::Value;
use std::collections::BTreeSet;

fn add_body_set(graph: &mut DependencyGraph, id: &str, writers: &BTreeMap<String, String>) {
    let query = format!("{id}:body-set");
    graph.nodes.push(DependencyNode {
        id: query.clone(),
        kind: "query".into(),
        label: "Bodies before this feature".into(),
        feature: Some(id.to_owned()),
        definition_version: fingerprint(
            &serde_json::to_value(&writers).unwrap(),
        ),
        outputs: vec![],
        diagnostics: vec![],
    });
    for (body, producer) in writers {
        edge(
            graph,
            producer,
            &query,
            "queryMember",
            "inputs.targets[*]",
            body,
        );
    }
    edge(
        graph,
        &query,
        id,
        "bodySetQuery",
        "inputs.targets",
        "all bodies at input boundary",
    );
}

// Deterministic definition fingerprint, deliberately independent of display names
// and evaluated numeric values. The immutable definition itself remains in the
// feature/sketch record; fingerprints never stand in for reference identities.
pub(super) fn fingerprint(value: &Value) -> String {
    fn clean(value: &Value) -> Value {
        match value {
            Value::Object(fields) => Value::Object(
                fields
                    .iter()
                    .filter(|(k, _)| {
                        // Loft handle positions and their display samples are evaluated output.
                        if k.as_str() == "connections" && matches!(fields.get("type").and_then(Value::as_str), Some("loft" | "surfaceLoft")) {
                            return false;
                        }
                        !matches!(
                            k.as_str(),
                            "name"
                                | "computed"
                                | "revision"
                                | "status"
                                | "warning"
                                | "frame"
                                | "completed"
                                | "outputKeys" | "faceOrigins" | "resolvedMode" | "resolvedAngle" | "resolvedAxis" | "resolved" | "guide" | "chains"
                        )
                    })
                    .map(|(k, v)| (k.clone(), clean(v)))
                    .collect(),
            ),
            Value::Array(items) => Value::Array(items.iter().map(clean).collect()),
            _ => value.clone(),
        }
    }
    let bytes = serde_json::to_vec(&clean(value)).unwrap();
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ *b as u64).wrapping_mul(0x100000001b3)
    });
    format!("v1-{hash:016x}")
}
fn edge(
    graph: &mut DependencyGraph,
    source: &str,
    target: &str,
    role: &str,
    path: &str,
    reference: &str,
) {
    if source == target {
        return;
    }
    graph.edges.push(DependencyEdge {
        source: source.into(),
        target: target.into(),
        role: role.into(),
        input_path: path.into(),
        reference: reference.into(),
    });
}
fn body_input(
    graph: &mut DependencyGraph,
    body: &str,
    target: &str,
    role: &str,
    path: &str,
    writers: &BTreeMap<String, String>,
) {
    edge(
        graph,
        writers
            .get(body)
            .map(String::as_str)
            .unwrap_or(&format!("missing:{body}")),
        target,
        role,
        path,
        body,
    );
}
fn face_input(
    graph: &mut DependencyGraph,
    face: &FaceRef,
    target: &str,
    role: &str,
    path: &str,
    writers: &BTreeMap<String, String>,
    topology: &crate::model::FaceTopology,
    input_faces: Option<&crate::model::FaceTopology>,
) {
    let (FaceRef::Named { body_id, .. } | FaceRef::Origin { body_id, .. } | FaceRef::Selected { body_id, .. }) = face;
    let owners = match face {
        FaceRef::Named {face_key,..} => input_faces.and_then(|faces| faces.bindings.get(face_key)),
        _ => None,
    };
    if let Some(owners) = owners {
        for (body, _) in owners { body_input(graph, body, target, role, path, writers); }
    } else { body_input(graph, body_id, target, role, path, writers); }
    if let FaceRef::Named{face_key,..} = face {
        if let Some(definition) = topology.definitions.get(face_key) {
            edge(graph,definition.feature(),target,role,path,face_key);
        } else {
            edge(graph,&format!("missing:{face_key}"),target,role,path,face_key);
        }
    }
}
fn parameter_input(
    graph: &mut DependencyGraph,
    reference: &FormulaValueRef,
    target: &str,
    path: &str,
) {
    match reference {
        FormulaValueRef::Dimension(r) if r.sketch_id != target => edge(graph,&reference.node_id(),target,"formula",path,&r.id),
        FormulaValueRef::Parameter(r) => edge(graph,&r.parameter_id,target,"parameter",path,&r.parameter_id),
        _ => {},
    }
}
fn formula_inputs<U>(graph: &mut DependencyGraph, formula: &Formula<U>, target: &str, path: &str) {
    if let Formula::Evaluated(value) = formula {
        for reference in &value.references {
            parameter_input(graph, &reference.reference(), target, path);
        }
    }
}
// Construction uses the same canonical references as sketches and solids. Walk only
// its definition; evaluated geometry and display metadata never become inputs.
fn construction_inputs(graph:&mut DependencyGraph,value:&Value,target:&str,path:&str,writers:&BTreeMap<String,String>,topology:&crate::model::FaceTopology,input_faces:Option<&crate::model::FaceTopology>) {
    if let Some(fields)=value.as_object() {
        if fields.contains_key("sceneId") {
            if fields.contains_key("faceKey") || fields.contains_key("faceId") || fields.contains_key("origin") {
                if let Ok(face)=serde_json::from_value::<FaceRef>(value.clone()){face_input(graph,&face,target,"construction",path,writers,topology,input_faces);return;}
            }
            if let Some(sketch)=fields.get("sketchId").and_then(Value::as_str) {
                edge(graph,sketch,target,"construction",path,fields.get("id").and_then(Value::as_str).unwrap_or(sketch));return;
            }
            if let Some(body)=fields.get("bodyId").and_then(Value::as_str){body_input(graph,body,target,"construction",path,writers);return;}
            if let Some(id)=fields.get("id").and_then(Value::as_str){if writers.contains_key(id){body_input(graph,id,target,"construction",path,writers);}else{edge(graph,id,target,"construction",path,id);}return;}
        }
        if let Some(references)=fields.get("references").and_then(Value::as_array) {
            for reference in references {if let Ok(r)=serde_json::from_value::<FormulaReference>(reference.clone()){parameter_input(graph,&r.reference(),target,path);}}
        }
        for (key,value) in fields {if key!="references" {construction_inputs(graph,value,target,&format!("{path}.{key}"),writers,topology,input_faces);}}
    } else if let Some(items)=value.as_array(){for (i,value) in items.iter().enumerate(){construction_inputs(graph,value,target,&format!("{path}.{i}"),writers,topology,input_faces);}}
}
impl Engine {
    pub(super) fn graph_for_scene(scene: &Scene, history: Option<&super::timeline::TimelineHistory>) -> DependencyGraph {
        let mut graph = DependencyGraph::default();
        for axis in scene.data.construction.axes.iter().filter(|a| !scene.features.contains_key(&a.reference.id)) {
            graph.nodes.push(DependencyNode {
                id: axis.reference.id.clone(), kind: "axis".into(), label: axis.name.clone(), feature: None,
                definition_version: fingerprint(&serde_json::to_value(&axis.geometry).unwrap()), outputs: vec![], diagnostics: vec![],
            });
        }
        for plane in scene.data.construction.planes.iter().filter(|p| !scene.features.contains_key(&p.reference.id) && !p.reference.id.contains(":plane:")) {
            graph.nodes.push(DependencyNode {id:plane.reference.id.clone(),kind:"plane".into(),label:plane.name.clone(),feature:None,
                definition_version:fingerprint(&serde_json::to_value(plane.frame).unwrap()),outputs:vec![],diagnostics:vec![]});
        }
        for parameter in scene.parameters.values() {
            graph.nodes.push(DependencyNode {id:parameter.id.clone(),kind:"parameter".into(),label:parameter.name.clone(),feature:None,
                definition_version:fingerprint(&serde_json::to_value(parameter).unwrap()),outputs:vec![],diagnostics:vec![]});
            formula_inputs(&mut graph,&parameter.formula,&parameter.id,"formula");
        }
        let mut writers = BTreeMap::<String, String>::new();
        let mut mesh_writers=BTreeMap::<String,String>::new();
        let mut placements=BTreeMap::<String,String>::new();
        for entry in &scene.timeline {
            let first_edge=graph.edges.len();
            let input_faces = history.and_then(|h| h.input_faces(entry.id()));
            match entry {
                TimelineEntry::Sketch { id } => {
                    let Some(current) = scene.sketches.get(id) else { continue };
                    let sketch = current.saved.as_deref().unwrap_or(current);
                    let state = serde_json::to_value(sketch.state()).unwrap();
                    graph.nodes.push(DependencyNode {
                        id: id.clone(),
                        kind: "sketch".into(),
                        label: sketch.data.name.clone().unwrap_or_else(|| id.clone()),
                        feature: Some(id.clone()),
                        definition_version: fingerprint(&state),
                        outputs: vec![],
                        diagnostics: sketch.status.warnings.clone(),
                    });
                    if let SketchSupport::Plane(plane) = &sketch.data.plane { edge(&mut graph,&plane.id,id,"construction","support",&plane.id); }
                    if let SketchSupport::Face(face) = &sketch.data.plane {
                        face_input(&mut graph, face, id, "support", "support", &writers, &scene.face_topology, input_faces);
                    }
                    for projection in sketch.projections.values() {
                        let path = format!("projections.{}.source", projection.id);
                        if !projection.faces.is_empty() {
                            for face in &projection.faces {
                                face_input(&mut graph, face, id, "projection", &path, &writers, &scene.face_topology, input_faces);
                            }
                            continue;
                        }
                        match &projection.source {
                            ProjectionSource::Axis(reference) => {
                                if !reference.id.contains(":origin:") {
                                    edge(&mut graph, &reference.id, id, "projection", &path, &reference.id);
                                }
                            }
                            ProjectionSource::SketchCurve(reference) => edge(
                                &mut graph, &reference.sketch_id, id, "projection", &path, &reference.id,
                            ),
                            ProjectionSource::Face(reference) => {
                                face_input(&mut graph, reference, id, "projection", &path, &writers, &scene.face_topology, input_faces)
                            }
                            ProjectionSource::Edge(reference) => body_input(
                                &mut graph,
                                &reference.body_id,
                                id,
                                "projection",
                                &path,
                                &writers,
                            ),
                            ProjectionSource::Vertex(reference) => body_input(
                                &mut graph,
                                &reference.body_id,
                                id,
                                "projection",
                                &path,
                                &writers,
                            ),
                        }
                    }
                    for d in sketch.dimensions.values() {
                        let key = format!("{id}:{}", d.id);
                        graph.nodes.push(DependencyNode {
                            id: key.clone(),
                            kind: "parameter".into(),
                            label: format!(
                                "{} · {}",
                                sketch.data.name.as_deref().unwrap_or(id),
                                d.parameters.name.as_deref().unwrap_or(&d.id)
                            ),
                            feature: Some(id.clone()),
                            definition_version: fingerprint(&serde_json::to_value(d).unwrap()),
                            outputs: vec![],
                            diagnostics: vec![],
                        });
                        edge(&mut graph, id, &key, "dimension", "dimensions", &d.id);
                        for reference in &d.dependencies {
                            parameter_input(
                                &mut graph,
                                reference,
                                id,
                                &format!("dimensions.{}.dependencies", d.id),
                            );
                        }
                    }
                    for (key, text) in &sketch.texts {
                        formula_inputs(
                            &mut graph,
                            &text.parameters.size,
                            id,
                            &format!("texts.{key}.size"),
                        );
                    }
                    for reference in sketch.offset_dependencies() {
                        parameter_input(&mut graph, &reference, id, "offsets.distance");
                    }
                    for pattern in sketch.patterns.values() {
                        if let SketchPatternParameters::Grid { directions, .. } = &pattern.parameters {
                            for (i, direction) in directions.iter().enumerate() {
                                if let Some(axis) = &direction.axis {
                                    edge(&mut graph, &axis.id, id, "axis", &format!("patterns.{}.directions.{i}.axis", pattern.id), &axis.id);
                                }
                            }
                        }
                        for reference in pattern.parameters.dependencies() {
                            parameter_input(&mut graph, &reference, id, &format!("patterns.{}.parameters",pattern.id));
                        }
                    }
                }
                TimelineEntry::Branch { id } => graph.nodes.push(DependencyNode {
                    id: id.clone(),
                    kind: "branch".into(),
                    label: id.clone(),
                    feature: Some(id.clone()),
                    definition_version: "branch".into(),
                    outputs: vec![],
                    diagnostics: vec![],
                }),
                TimelineEntry::IntersectSketch { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let Operation::IntersectSketch { inputs, .. } = &stored.data.operation else { continue };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"intersectSketch".into(), label:id.clone(),
                        feature:Some(id.clone()), definition_version:fingerprint(&serde_json::to_value(inputs).unwrap()),
                        outputs:vec![], diagnostics:vec![] });
                    for (name, source) in [("first", &inputs.first), ("second", &inputs.second)] {
                        edge(&mut graph, &source.sketch.id, id, "sketch", name, &source.sketch.id);
                    }
                }
                TimelineEntry::Construction{id,..} | TimelineEntry::MeshPointsToPlane{id} | TimelineEntry::MeshPointsToPerpendicularPlane{id} | TimelineEntry::MeshPointsToParallelPlane{id} | TimelineEntry::MeshCrossSections{id} | TimelineEntry::MeshParallelPlanes{id} | TimelineEntry::Helix{id} => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let operation = &stored.data.operation;
                    graph.nodes.push(DependencyNode{id:id.clone(),kind:"construction".into(),label:id.clone(),feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(operation).unwrap()),outputs:vec![],diagnostics:vec![]});
                    if let Operation::MeshPointsToParallelPlane { inputs, .. } = operation {
                        edge(&mut graph, &inputs.reference.id, id, "construction", "inputs.reference", &inputs.reference.id);
                    }
                    if let Operation::MeshPointsToPerpendicularPlane { inputs, .. } = operation {
                        for (i, plane) in inputs.references.iter().enumerate() {
                            edge(&mut graph, &plane.id, id, "construction", &format!("inputs.references.{i}"), &plane.id);
                        }
                    }
                    if let Operation::MeshCrossSections { inputs, resolved } = operation {
                        body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                        construction_inputs(&mut graph,&serde_json::to_value(&inputs.plane).unwrap(),id,"inputs.plane",&writers,&scene.face_topology,input_faces);
                        if let Some(axis) = &inputs.axis { edge(&mut graph,&axis.id,id,"construction","inputs.axis",&axis.id); }
                        if let Some(f) = &inputs.offset { formula_inputs(&mut graph,f,id,"inputs.offset"); }
                        if let Some(f) = &inputs.spacing { formula_inputs(&mut graph,f,id,"inputs.spacing"); }
                        if let Some(f) = &inputs.angle { formula_inputs(&mut graph,f,id,"inputs.angle"); }
                        for plane in resolved {
                            let output = parallel_plane_id(id, plane.key);
                            graph.nodes.push(DependencyNode {
                                id: output.clone(), kind: "plane".into(), feature: Some(id.clone()),
                                label: format!("Cross Section {}", plane.key),
                                definition_version: fingerprint(&serde_json::to_value(plane).unwrap()),
                                outputs: vec![], diagnostics: vec![],
                            });
                            edge(&mut graph, id, &output, "feature", "planes", id);
                        }
                    }
                    if let Operation::MeshParallelPlanes { inputs, .. } = operation {
                        for plane in &inputs.planes {
                            let output = parallel_plane_id(id, plane.key);
                            graph.nodes.push(DependencyNode {
                                id: output.clone(), kind: "plane".into(), feature: Some(id.clone()),
                                label: format!("Parallel Plane {}", plane.key),
                                definition_version: fingerprint(&serde_json::to_value(plane).unwrap()),
                                outputs: vec![], diagnostics: vec![],
                            });
                            edge(&mut graph, id, &output, "feature", "planes", id);
                        }
                    }
                    if let Operation::Helix{inputs,..}=operation { construction_inputs(&mut graph,&serde_json::to_value(&inputs.definition).unwrap(),id,"definition",&writers,&scene.face_topology,input_faces); }
                    if let Operation::Construction{definition,..}=operation {
                        construction_inputs(&mut graph,&serde_json::to_value(definition).unwrap(),id,"definition",&writers,&scene.face_topology,input_faces);
                    }
                },
                TimelineEntry::Remove { id, target } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    graph.nodes.push(DependencyNode {
                        id: id.clone(), kind: "remove".into(), label: id.clone(), feature: Some(id.clone()),
                        definition_version: fingerprint(&serde_json::to_value(target).unwrap()),
                        outputs: vec![], diagnostics: vec![],
                    });
                    match target {
                        RemoveTarget::Body { id: body } => {
                            let sources = if mesh_writers.contains_key(body) { &mesh_writers } else { &writers };
                            body_input(&mut graph, body, id, "body", "target", sources);
                        }
                        RemoveTarget::Part { occurrence } => {
                            for instance in occurrence.split('|').filter(|key| !key.is_empty()) {
                                edge(&mut graph, instance, id, "part", "target.occurrence", instance);
                            }
                        }
                        RemoveTarget::Sketch { id: object } | RemoveTarget::Construction { id: object } => {
                            edge(&mut graph, object, id, "remove", "target", object);
                        }
                    }
                    if let Operation::Remove { objects, .. } = &stored.data.operation {
                        for object in objects {
                            writers.remove(object);
                            mesh_writers.remove(object);
                        }
                    }
                }
                TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let definition = serde_json::to_value(&stored.data.operation).unwrap();
                    let inputs = &definition["inputs"];
                    graph.nodes.push(DependencyNode {id:id.clone(), kind:definition["type"].as_str().unwrap().into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(inputs), outputs:vec![], diagnostics:vec![]});
                    construction_inputs(&mut graph, inputs, id, "inputs", &writers, &scene.face_topology, input_faces);
                    for previous in scene.timeline.iter().take_while(|entry| entry.id()!=id) {
                        if let Some(feature) = scene.features.get(previous.id()) {
                            if feature.data.operation.assembly_result().is_some() || matches!(feature.data.operation, Operation::Part {..} | Operation::Align {..} | Operation::Remove {..}) {
                                edge(&mut graph, previous.id(), id, "part", "assembly", previous.id());
                            }
                        }
                    }
                    if let Some(result)=stored.data.operation.assembly_result() {
                        for path in result.placements.keys() {
                            if let Some(key)=path.rsplit('|').next(){placements.insert(key.to_owned(),id.clone());}
                        }
                    }
                    add_body_set(&mut graph, id, &writers);
                }
                TimelineEntry::Part { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let Operation::Part { inputs, .. } = &stored.data.operation else { unreachable!() };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"part".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(inputs).unwrap()), outputs:vec![], diagnostics:vec![] });
                    if let PartAction::Place {transform,..}|PartAction::MoveSketches {transform,..}=&inputs.action {
                        construction_inputs(&mut graph,&serde_json::to_value(transform).unwrap(),id,"transform",&writers,&scene.face_topology,input_faces);
                    }
                    match &inputs.action {
                        PartAction::Create {frame:Some(frame),..} => construction_inputs(&mut graph,&serde_json::to_value(frame).unwrap(),id,"frame",&writers,&scene.face_topology,input_faces),
                        PartAction::Place {pivot_reference:Some(pivot),..} => construction_inputs(&mut graph,&serde_json::to_value(pivot).unwrap(),id,"pivotReference",&writers,&scene.face_topology,input_faces),
                        _ => {}
                    }
                    for reference in inputs.action.references() {
                        let source = placements.get(reference).or_else(||writers.get(reference)).map(String::as_str).unwrap_or(reference);
                        edge(&mut graph, source, id, "part", "action", reference);
                    }
                    for b in &stored.data.affected_solids {writers.insert(b.id.clone(),id.clone());}
                }
                TimelineEntry::ImportSolid { id } | TimelineEntry::MeshImport{id} | TimelineEntry::MeshMove{id} | TimelineEntry::MeshRegions {id}
                    | TimelineEntry::MeshGenerateRegions {id}
                    | TimelineEntry::MeshRegenerateRegions {id}
                    | TimelineEntry::MeshCombineRegions {id}
                    | TimelineEntry::MeshSplitRegion {id}
                    | TimelineEntry::MeshCreateRegion {id}
                    | TimelineEntry::MeshReassignTriangles {id}
                    | TimelineEntry::MeshAssignSurface {id}
                    | TimelineEntry::MeshRefitRegions {id}
                    | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale{id} | TimelineEntry::MeshCalibrate{id} | TimelineEntry::MeshOrient{id} | TimelineEntry::MeshSimplify{id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate{id} => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let outputs:Vec<_>=feature.new_solids.iter().chain(&feature.affected_solids).chain(&feature.new_meshes).chain(&feature.affected_meshes).cloned().collect();
                    macro_rules! support_inputs {
                        ($inputs:ident, $name:literal) => {{
                            let sources = if mesh_writers.contains_key(&$inputs.body.id) { &mesh_writers } else { &writers };
                            body_input(&mut graph, &$inputs.body.id, id, "body", "inputs.body", sources);
                            let mut fields = serde_json::to_value($inputs).unwrap();
                            let object = fields.as_object_mut().unwrap();
                            object.remove("body");
                            object.remove("points");
                            if let Some(SupportCutoffPlane::Triangle { body, .. }) = &$inputs.base_plane {
                                object.remove("basePlane");
                                body_input(&mut graph, &body.id, id, "basePlane", "inputs.basePlane.body", &mesh_writers);
                            }
                            construction_inputs(&mut graph, &fields, id, "inputs", &writers, &scene.face_topology, input_faces);
                            $name
                        }};
                    }
                    macro_rules! region_inputs {
                        ($i:ident, $kind:literal, generation) => {{
                            if let Some(angle) = &$i.angle_degrees {
                                formula_inputs(&mut graph, angle, id, "inputs.angleDegrees");
                            }
                            if let Some(angle) = &$i.smoothness_angle_degrees {
                                formula_inputs(&mut graph, angle, id, "inputs.smoothnessAngleDegrees");
                            }
                            region_inputs!($i, $kind)
                        }};
                        ($i:ident, $kind:literal) => {{
                            body_input(&mut graph, &$i.body.id, id, "body", "inputs.body", &mesh_writers);
                            if let Some(tolerance) = &$i.tolerance_mm {
                                formula_inputs(&mut graph, tolerance, id, "inputs.toleranceMm");
                            }
                            $kind
                        }};
                    }
                    let kind=match &feature.operation {
                        Operation::CutWithPins { inputs, .. } => {
                            let sources = if mesh_writers.contains_key(&inputs.body.id) { &mesh_writers } else { &writers };
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", sources);
                            construction_inputs(&mut graph, &serde_json::to_value(inputs).unwrap(), id, "inputs", sources, &scene.face_topology, input_faces);
                            "cutWithPins"
                        }
                        Operation::MembraneSlot { inputs, .. } => {
                            let sources = if mesh_writers.contains_key(&inputs.body.id) { &mesh_writers } else { &writers };
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", sources);
                            construction_inputs(&mut graph, &serde_json::json!({"thickness": inputs.thickness, "separation": inputs.separation}), id, "inputs", sources, &scene.face_topology, input_faces);
                            if let Some(cutoff) = &inputs.cutoff_plane {
                                match cutoff {
                                    SupportCutoffPlane::Triangle { body, .. } => body_input(&mut graph, &body.id, id, "cutoffPlane", "inputs.cutoffPlane.body", &mesh_writers),
                                    _ => construction_inputs(&mut graph, &serde_json::to_value(cutoff).unwrap(), id, "inputs.cutoffPlane", &writers, &scene.face_topology, input_faces),
                                }
                            }
                            "membraneSlot"
                        }
                        Operation::MembraneBottom { inputs, .. } => support_inputs!(inputs, "membraneBottom"),
                        Operation::BranchedBottom { inputs, .. } => support_inputs!(inputs, "branchedBottom"),
                        Operation::MembraneSide { inputs, .. } => support_inputs!(inputs, "membraneSide"),
                        Operation::BranchedSide { inputs, .. } => support_inputs!(inputs, "branchedSide"),
                        Operation::BranchedSlot { inputs, .. } => {
                            let sources = if mesh_writers.contains_key(&inputs.body.id) { &mesh_writers } else { &writers };
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", sources);
                            construction_inputs(&mut graph, &serde_json::json!({"thickness": inputs.thickness, "separation": inputs.separation, "surfaces": inputs.surfaces, "branchSpacing": inputs.branch_spacing}), id, "inputs", sources, &scene.face_topology, input_faces);
                            if let Some(cutoff) = &inputs.cutoff_plane {
                                match cutoff {
                                    SupportCutoffPlane::Triangle { body, .. } => body_input(&mut graph, &body.id, id, "cutoffPlane", "inputs.cutoffPlane.body", &mesh_writers),
                                    _ => construction_inputs(&mut graph, &serde_json::to_value(cutoff).unwrap(), id, "inputs.cutoffPlane", &writers, &scene.face_topology, input_faces),
                                }
                            }
                            "branchedSlot"
                        }
                        Operation::MeshTessellate { inputs } => {
                            if let Some(q) = &inputs.mesh {
                                formula_inputs(&mut graph, &q.surface_deviation_mm, id, "inputs.mesh.surfaceDeviationMm");
                                formula_inputs(&mut graph, &q.angular_deviation_degrees, id, "inputs.mesh.angularDeviationDegrees");
                            }
                            for (i, body) in inputs.bodies.iter().enumerate() {
                                body_input(&mut graph, &body.id, id, "body", &format!("inputs.bodies[{i}]"), &writers);
                            }
                            for body in &feature.removed_solids {
                                writers.remove(&body.id);
                            }
                            "meshTessellate"
                        }
                        Operation::MeshRegions { inputs } => region_inputs!(inputs, "meshRegions", generation),
                        Operation::MeshGenerateRegions { inputs } => region_inputs!(inputs, "meshGenerateRegions", generation),
                        Operation::MeshRegenerateRegions { inputs } => region_inputs!(inputs, "meshRegenerateRegions", generation),
                        Operation::MeshCombineRegions { inputs } => region_inputs!(inputs, "meshCombineRegions"),
                        Operation::MeshSplitRegion { inputs } => region_inputs!(inputs, "meshSplitRegion"),
                        Operation::MeshCreateRegion { inputs } => region_inputs!(inputs, "meshCreateRegion"),
                        Operation::MeshReassignTriangles { inputs } => region_inputs!(inputs, "meshReassignTriangles"),
                        Operation::MeshAssignSurface { inputs } => region_inputs!(inputs, "meshAssignSurface"),
                        Operation::MeshRefitRegions { inputs } => region_inputs!(inputs, "meshRefitRegions"),
                        Operation::MeshRemoveRegions { inputs } => {
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                            "meshRemoveRegions"
                        }
                        Operation::MeshScale { inputs, .. } => {
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                            construction_inputs(&mut graph, &serde_json::to_value(&inputs.multiplier).unwrap(), id, "inputs.multiplier", &writers, &scene.face_topology, input_faces);
                            "meshScale"
                        }
                        Operation::MeshCalibrate { inputs, .. } => {
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                            construction_inputs(&mut graph, &serde_json::to_value(&inputs.distances).unwrap(), id, "inputs.distances", &writers, &scene.face_topology, input_faces);
                            "meshCalibrate"
                        }
                        Operation::MeshOrient { inputs, .. } => {
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                            for (i, (name, plane)) in [("xy",&inputs.xy),("xz",&inputs.xz),("yz",&inputs.yz)].into_iter().enumerate() {
                                edge(&mut graph, &plane.id, id, "construction", &format!("inputs.{name}"), &plane.id);
                                if inputs.copy_construction {
                                    let output = parallel_plane_id(id, i as u32 + 1);
                                    graph.nodes.push(DependencyNode {
                                        id: output.clone(), kind: "plane".into(), feature: Some(id.clone()),
                                        label: format!("Oriented {}", name.to_uppercase()),
                                        definition_version: fingerprint(&serde_json::to_value(inputs).unwrap()),
                                        outputs: vec![], diagnostics: vec![],
                                    });
                                    edge(&mut graph, id, &output, "feature", "planes", id);
                                }
                            }
                            "meshOrient"
                        }
                        Operation::MeshSimplify { inputs, .. } => {
                            formula_inputs(&mut graph, &inputs.feature_angle, id, "inputs.featureAngle");
                            if let Some(tolerance) = &inputs.tolerance_mm {
                                formula_inputs(&mut graph, tolerance, id, "inputs.toleranceMm");
                            }
                            body_input(&mut graph, &inputs.body.id, id, "body", "inputs.body", &mesh_writers);
                            "meshSimplify"
                        }
                        Operation::MeshMove{inputs:input,..}=>{
                            for b in &input.bodies{body_input(&mut graph,&b.id,id,"body","inputs.bodies",&mesh_writers);}
                            let pivot_writers=if matches!(&input.pivot,Some(ConstructionPointInput::Vertex{vertex,..}) if mesh_writers.contains_key(&vertex.body_id)){&mesh_writers}else{&writers};
                            construction_inputs(&mut graph,&serde_json::json!({"pivot":input.pivot,"translation":input.translation,"rotation":input.rotation}),id,"inputs",pivot_writers,&scene.face_topology,input_faces);
                            "meshMove"
                        },
                        Operation::MeshImport{inputs,..}=>{
                            construction_inputs(&mut graph,&serde_json::json!({"translation":inputs.translation,"rotation":inputs.rotation}),id,"inputs",&writers,&scene.face_topology,input_faces);
                            "meshImport"
                        },
                        _=>"importSolid",
                    };
                    graph.nodes.push(DependencyNode {
                        id: id.clone(), kind: kind.into(), label: id.clone(), feature: Some(id.clone()),
                        definition_version: fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs: outputs.clone(), diagnostics: vec![],
                    });
                    let outputs_by_body=if feature.new_solids.is_empty() { &mut mesh_writers } else { &mut writers };
                    for body in &outputs { outputs_by_body.insert(body.id.clone(), id.clone()); }
                }
                TimelineEntry::Boolean { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::Boolean { inputs } = &feature.operation else { unreachable!() };
                    let outputs: Vec<_> = feature.affected_solids.iter().chain(&feature.new_solids).cloned().collect();
                    graph.nodes.push(DependencyNode {
                        id: id.clone(), kind: "boolean".into(), label: id.clone(), feature: Some(id.clone()),
                        definition_version: fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs: outputs.clone(), diagnostics: vec![],
                    });
                    body_input(&mut graph, &inputs.main.id, id, "target", "inputs.main", &writers);
                    for (i, tool) in inputs.tools.iter().enumerate() {
                        body_input(&mut graph, &tool.id, id, "tool", &format!("inputs.tools.{i}"), &writers);
                    }
                    for body in &feature.removed_solids { writers.remove(&body.id); }
                    for body in outputs { writers.insert(body.id, id.clone()); }
                }
                TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} => {
                    let Some(stored)=scene.features.get(id) else { continue };
                    let feature=&stored.data;
                    let value=serde_json::to_value(&feature.operation).unwrap();
                    let outputs:Vec<_>=feature.new_surfaces.iter().chain(&feature.affected_surfaces)
                        .chain(&feature.new_solids).chain(&feature.affected_solids).cloned().collect();
                    graph.nodes.push(DependencyNode {id:id.clone(),kind:value["type"].as_str().unwrap().into(),label:id.clone(),
                        feature:Some(id.clone()),definition_version:fingerprint(&value),outputs:outputs.clone(),diagnostics:vec![]});
                    construction_inputs(&mut graph,&value["inputs"],id,"inputs",&writers,&scene.face_topology,input_faces);
                    if let Operation::SurfaceExtrude { inputs } = &feature.operation {
                        if inputs.parameters.as_ref().is_some_and(ExtrudeParameters::through_all) {
                            add_body_set(&mut graph, id, &writers);
                        }
                    }
                    for r in feature.removed_solids.iter().chain(&feature.removed_surfaces) {writers.remove(&r.id);}
                    for r in outputs {writers.insert(r.id,id.clone());}
                }
                TimelineEntry::SplitBody { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::SplitBody { inputs } = &feature.operation else { unreachable!() };
                    let outputs: Vec<_> = feature.affected_solids.iter().chain(&feature.new_solids).cloned().collect();
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"splitBody".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs:outputs.clone(), diagnostics:vec![] });
                    body_input(&mut graph, &inputs.target.id, id, "target", "inputs.target", &writers);
                    for (index, tool) in inputs.tools.iter().enumerate() {
                        let path = format!("inputs.tools.{index}");
                        match tool {
                            SplitBodyTool::Plane { plane } =>
                                edge(&mut graph, &plane.id, id, "construction", &path, &plane.id),
                            SplitBodyTool::Face { face } =>
                                face_input(&mut graph, face, id, "cutter", &path, &writers, &scene.face_topology, input_faces),
                        }
                    }
                    for body in outputs { writers.insert(body.id, id.clone()); }
                }
                TimelineEntry::Shell { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::Shell { inputs } = &feature.operation else { unreachable!() };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"shell".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs:feature.affected_solids.clone(), diagnostics:vec![] });
                    body_input(&mut graph,&inputs.body.id,id,"target","inputs.body",&writers);
                    for face in &inputs.faces {
                        face_input(&mut graph,face,id,"face","inputs.faces",&writers,&scene.face_topology,input_faces);
                    }
                    formula_inputs(&mut graph,&inputs.thickness,id,"inputs.thickness");
                    if let Some(value) = &inputs.outside_thickness { formula_inputs(&mut graph,value,id,"inputs.outsideThickness"); }
                    if let Some(value) = &inputs.internal_fillet { formula_inputs(&mut graph,value,id,"inputs.internalFillet"); }
                    if let Some(value) = &inputs.external_fillet { formula_inputs(&mut graph,value,id,"inputs.externalFillet"); }
                    for (i,wall) in inputs.walls.iter().enumerate() {
                        let path = format!("inputs.walls.{i}");
                        face_input(&mut graph,&wall.face,id,"face",&format!("{path}.face"),&writers,&scene.face_topology,input_faces);
                        formula_inputs(&mut graph,&wall.thickness,id,&format!("{path}.thickness"));
                        if let Some(value) = &wall.outside_thickness { formula_inputs(&mut graph,value,id,&format!("{path}.outsideThickness")); }
                    }
                    for body in &feature.affected_solids { writers.insert(body.id.clone(),id.clone()); }
                }
                TimelineEntry::OffsetFace { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::OffsetFace { inputs } = &feature.operation else { unreachable!() };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"offsetFace".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs:feature.affected_solids.clone(), diagnostics:vec![] });
                    for face in &inputs.faces {
                        face_input(&mut graph,face,id,"face","inputs.faces",&writers,&scene.face_topology,input_faces);
                    }
                    formula_inputs(&mut graph,&inputs.distance,id,"inputs.distance");
                    for body in &feature.affected_solids {
                        if let Some(previous)=writers.get(&body.id) { edge(&mut graph,previous,id,"bodyVersion","effects",&body.id); }
                        writers.insert(body.id.clone(),id.clone());
                    }
                }
                TimelineEntry::Chamfer { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::Chamfer { inputs, parameters } = &feature.operation else { unreachable!() };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"chamfer".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs:feature.affected_solids.clone(), diagnostics:vec![] });
                    for selected in &inputs.edges {
                        body_input(&mut graph,&selected.edge.body_id,id,"edge","inputs.edges",&writers);
                        for face in &selected.faces {
                            face_input(&mut graph,face,id,"edge","inputs.edges.faces",&writers,&scene.face_topology,input_faces);
                        }
                        if let Some(face) = &selected.reference_face {
                            face_input(&mut graph,face,id,"face","inputs.edges.referenceFace",&writers,&scene.face_topology,input_faces);
                        }
                    }
                    match parameters.as_ref() {
                        ChamferParameters::EqualDistance { distance } => formula_inputs(&mut graph,distance,id,"parameters.distance"),
                        ChamferParameters::TwoDistances { distance1, distance2 } => {
                            formula_inputs(&mut graph,distance1,id,"parameters.distance1");
                            formula_inputs(&mut graph,distance2,id,"parameters.distance2");
                        }
                        ChamferParameters::DistanceAngle { distance, angle } => {
                            formula_inputs(&mut graph,distance,id,"parameters.distance");
                            formula_inputs(&mut graph,angle,id,"parameters.angle");
                        }
                        ChamferParameters::ConstantThroat { throat } => formula_inputs(&mut graph,throat,id,"parameters.throat"),
                        ChamferParameters::ThroatWithPenetration { offset, throat } => {
                            formula_inputs(&mut graph,offset,id,"parameters.offset");
                            formula_inputs(&mut graph,throat,id,"parameters.throat");
                        }
                    }
                    for body in &feature.affected_solids {
                        if let Some(previous)=writers.get(&body.id) { edge(&mut graph,previous,id,"bodyVersion","effects",&body.id); }
                        writers.insert(body.id.clone(),id.clone());
                    }
                }
                TimelineEntry::Fillet { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let Operation::Fillet { inputs, parameters } = &feature.operation else { unreachable!() };
                    graph.nodes.push(DependencyNode { id:id.clone(), kind:"fillet".into(), label:id.clone(), feature:Some(id.clone()),
                        definition_version:fingerprint(&serde_json::to_value(&feature.operation).unwrap()),
                        outputs:feature.affected_solids.clone(), diagnostics:vec![] });
                    for selected in &inputs.edges {
                        body_input(&mut graph,&selected.edge.body_id,id,"edge","inputs.edges",&writers);
                        for face in &selected.faces { face_input(&mut graph,face,id,"edge","inputs.edges.faces",&writers,&scene.face_topology,input_faces); }
                    }
                    match parameters.radius_type {
                        FilletRadiusType::Constant | FilletRadiusType::StartEnd => {
                            formula_inputs(&mut graph,&parameters.radius,id,"parameters.radius");
                            if parameters.radius_type == FilletRadiusType::StartEnd {
                                if let Some(radius) = &parameters.end_radius { formula_inputs(&mut graph,radius,id,"parameters.endRadius"); }
                            }
                        },
                        FilletRadiusType::PerEdge => {
                            for (i, radius) in parameters.edge_radii.iter().enumerate() { formula_inputs(&mut graph,radius,id,&format!("parameters.edgeRadii[{i}]")); }
                            if let FilletConnection::Smooth { transition_size } = &parameters.connection { formula_inputs(&mut graph,transition_size,id,"parameters.connection.transitionSize"); }
                        },
                        FilletRadiusType::Variable => for (i, point) in parameters.control_points.iter().enumerate() { formula_inputs(&mut graph,&point.radius,id,&format!("parameters.controlPoints[{i}].radius")); },
                    }
                    for body in &feature.affected_solids {
                        if let Some(previous)=writers.get(&body.id) { edge(&mut graph,previous,id,"bodyVersion","effects",&body.id); }
                        writers.insert(body.id.clone(),id.clone());
                    }
                }
                TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let (kind, definition, source) = match &feature.operation {
                        Operation::Pattern { parameters, .. } => {
                            construction_inputs(&mut graph,&serde_json::to_value(&parameters.layout).unwrap(),id,"layout",&writers,&scene.face_topology,input_faces);
                            ("pattern", serde_json::to_value(parameters), Some(&parameters.source))
                        }
                        Operation::Align { inputs, .. } => {
                            let definition = serde_json::to_value(inputs);
                            construction_inputs(&mut graph, definition.as_ref().unwrap(), id, "inputs", &writers, &scene.face_topology, input_faces);
                            for instance in inputs.instance_references() {
                                let source = placements.get(instance).unwrap_or(instance);
                                edge(&mut graph,source,id,"part","inputs",instance);
                            }
                            ("align", definition, None)
                        }
                        Operation::Move { inputs, .. } => {
                            for body in &inputs.bodies {
                                body_input(&mut graph, &body.id, id, "body", "inputs.bodies", &writers);
                            }
                            construction_inputs(&mut graph, &serde_json::json!({"pivot": inputs.pivot, "translation": inputs.translation, "rotation": inputs.rotation}), id, "inputs", &writers, &scene.face_topology, input_faces);
                            ("move", serde_json::to_value(inputs), None)
                        }
                        Operation::Mirror { inputs, .. } => {
                            construction_inputs(&mut graph, &serde_json::to_value(&inputs.plane).unwrap(), id, "inputs.plane", &writers, &scene.face_topology, input_faces);
                            ("mirror", serde_json::to_value(inputs), Some(&inputs.source))
                        }
                        _ => unreachable!(),
                    };
                    graph.nodes.push(DependencyNode {id:id.clone(),kind:kind.into(),label:id.clone(),feature:Some(id.clone()),
                        definition_version:fingerprint(&definition.unwrap()),
                        outputs:feature.new_solids.iter().chain(&feature.affected_solids).cloned().collect(),diagnostics:vec![]});
                    match source {
                        None => {},
                        Some(SolidPatternSources::Bodies{bodies})=>for b in bodies{body_input(&mut graph,&b.id,id,"body","source.bodies",&writers);},
                        Some(SolidPatternSources::Features{features})=>{
                            for source in features {
                                edge(&mut graph,source,id,"feature","source.features",source);
                                match scene.features.get(source).and_then(|f| f.data.operation.pattern_body_mode()) {
                                    None | Some((ExtrudeMode::NewBody,_)) => {},
                                    Some((_,Some(targets))) => for body in targets {
                                        body_input(&mut graph,&body.id,id,"target","targets",&writers);
                                    },
                                    Some((_,None)) => for (body,writer) in &writers {
                                        edge(&mut graph,writer,id,"bodyVersion","targets",body);
                                    }
                                }
                            }
                        }
                    }
                    for body in &feature.removed_solids{writers.remove(&body.id);}
                    for body in feature.new_solids.iter().chain(&feature.affected_solids){writers.insert(body.id.clone(),id.clone());}
                }
                TimelineEntry::Extrude { id } | TimelineEntry::Revolve { id } | TimelineEntry::Loft { id } | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } => {
                    let Some(stored) = scene.features.get(id) else { continue };
                    let feature = &stored.data;
                    let (profile, target_selection, mode, through_all) = match &feature.operation {
                        Operation::Remove {..} | Operation::MeshImport {..} | Operation::MeshMove {..} | Operation::MeshRegions {..}
                            | Operation::MeshGenerateRegions {..}
                            | Operation::MeshRegenerateRegions {..}
                            | Operation::MeshCombineRegions {..}
                            | Operation::MeshSplitRegion {..}
                            | Operation::MeshCreateRegion {..}
                            | Operation::MeshReassignTriangles {..}
                            | Operation::MeshAssignSurface {..}
                            | Operation::MeshRefitRegions {..}
                            | Operation::MeshRemoveRegions {..} | Operation::MeshScale {..} | Operation::MeshCalibrate {..} | Operation::MeshOrient {..} | Operation::MeshSimplify {..} | Operation::CutWithPins {..} | Operation::MembraneSlot {..} | Operation::BranchedSlot {..} | Operation::MembraneBottom {..} | Operation::BranchedBottom {..} | Operation::MembraneSide {..} | Operation::BranchedSide {..} | Operation::MeshTessellate {..} | Operation::AssemblyConnector {..} | Operation::AssemblyJoint {..} | Operation::AssemblyConstraint {..} | Operation::AssemblyRigidGroup {..} | Operation::AssemblyMotionLink {..} | Operation::AssemblyGuidedChain {..} | Operation::AssemblyFlexibility {..} | Operation::AssemblyPosition {..} | Operation::AssemblyMove {..} | Operation::AssemblyDrive {..} | Operation::Part{..} | Operation::ImportSolid{..} | Operation::Pattern{..} | Operation::Align{..} | Operation::Move{..} | Operation::Mirror{..} | Operation::IntersectSketch{..} | Operation::MeshPointsToPlane{..} | Operation::MeshPointsToPerpendicularPlane{..} | Operation::MeshPointsToParallelPlane{..} | Operation::MeshCrossSections{..} | Operation::MeshParallelPlanes{..} | Operation::Construction{..} | Operation::Fillet{..} | Operation::Shell {..} | Operation::OffsetFace{..} | Operation::MeshFitFlatSurface {..} | Operation::MeshFitCurvedSurface {..} | Operation::BaseFlange {..} | Operation::EdgeFlange {..} | Operation::Bend {..} | Operation::Cutout {..} | Operation::SheetHole {..} | Operation::SheetSlot {..} | Operation::Punch {..} | Operation::SheetRectangularPattern {..} | Operation::SheetCircularPattern {..} | Operation::SheetMirror {..} | Operation::Unfold {..} | Operation::Refold {..} | Operation::ConvertToSolid {..} | Operation::SurfacePatch {..} | Operation::SurfaceExtrude {..} | Operation::SurfaceSweep {..} | Operation::SurfaceRevolve {..} | Operation::SurfaceLoft {..} | Operation::SurfaceTrim {..} | Operation::SurfaceStitch {..} | Operation::SurfaceUnstitch {..} | Operation::SurfaceMoveFaces {..} | Operation::SurfaceDeleteFaces {..} | Operation::SurfaceReverseNormals {..} | Operation::SurfaceExtend {..} | Operation::SurfaceCutByPlane {..} | Operation::SurfaceEditControlPoints {..} | Operation::SurfaceImport {..} | Operation::SplitBody{..} | Operation::Boolean{..} | Operation::Chamfer{..} => unreachable!(),
                        Operation::Extrude {inputs,parameters,..} => (inputs.profile.clone(), &inputs.targets, parameters.mode, matches!(parameters.extent1,Some(ExtrudeExtent::ThroughAll)) || matches!(parameters.extent2,Some(ExtrudeExtent::ThroughAll))),
                        Operation::Loft { inputs, .. } => {
                            for (i, section) in inputs.sections.iter().enumerate() {
                                let path = format!("inputs.sections.{i}.profile");
                                let profile = match section {
                                    LoftSection::Point { point, .. } => {
                                        construction_inputs(&mut graph, &serde_json::to_value(point).unwrap(), id,
                                            &format!("inputs.sections.{i}.point"), &writers, &scene.face_topology, input_faces);
                                        continue;
                                    }
                                    LoftSection::Profile { profile, strength, .. } => {
                                        if let Some(value) = strength {
                                            formula_inputs(&mut graph, value, id, &format!("inputs.sections.{i}.strength"));
                                        }
                                        profile
                                    }
                                };
                                match profile {
                                    ProfileRef::Region(r) => edge(&mut graph, &r.sketch_id, id, "profile", &path, &r.id),
                                    ProfileRef::Face(f) => face_input(&mut graph, f, id, "profile", &path, &writers, &scene.face_topology, input_faces),
                                }
                            }
                            for (name, end) in [("start", &inputs.start), ("end", &inputs.end)] {
                                if let Some(LoftEnd::Tangent { faces } | LoftEnd::Curvature { faces }) = end {
                                    for (index, face) in faces.iter().enumerate() {
                                        face_input(&mut graph, face, id, "support", &format!("inputs.{name}.faces.{index}"), &writers, &scene.face_topology, input_faces);
                                    }
                                }
                            }
                            construction_inputs(&mut graph, &serde_json::to_value(&inputs.rails).unwrap(), id, "inputs.rails", &writers, &scene.face_topology, input_faces);
                            (Profiles::Multiple(vec![]), &inputs.targets, inputs.mode, false)
                        },
                        Operation::Helix {..} => unreachable!(),
                        Operation::Coil {inputs} => {
                            construction_inputs(&mut graph,&serde_json::to_value(inputs).unwrap(),id,"inputs",&writers,&scene.face_topology,input_faces);
                            (Profiles::Multiple(vec![]),&inputs.targets,inputs.mode,false)
                        }
                        Operation::Thread {inputs,..} => {
                            construction_inputs(&mut graph,&serde_json::to_value(inputs).unwrap(),id,"inputs",&writers,&scene.face_topology,input_faces);
                            (Profiles::Multiple(vec![]),&None,None,false)
                        }
                        Operation::Sweep {inputs,parameters,..} => {
                            construction_inputs(&mut graph, &serde_json::to_value(&inputs.path).unwrap(), id, "inputs.path", &writers, &scene.face_topology, input_faces);
                            construction_inputs(&mut graph, &serde_json::to_value(parameters).unwrap(), id, "parameters", &writers, &scene.face_topology, input_faces);
                            (inputs.profile.clone(), &inputs.targets, parameters.mode, false)
                        },
                        Operation::Revolve {inputs,parameters,..} => {
                            if let Some(sketch)=inputs.profile.sketch_id() { edge(&mut graph,sketch,id,"profile","inputs.profile",sketch); }
                            match &inputs.axis {
                                RevolveAxis::Global{axis} => {
                                    let axis = scene.global_axis(*axis);
                                    edge(&mut graph,&axis.id,id,"axis","inputs.axis",&axis.id);
                                },
                                RevolveAxis::Construction{axis} => edge(&mut graph,&axis.id,id,"axis","inputs.axis",&axis.id),
                                RevolveAxis::SketchLine{line} => edge(&mut graph,&line.sketch_id,id,"axis","inputs.axis",&line.id),
                                RevolveAxis::Edge{edge,faces,..} => {
                                    body_input(&mut graph,&edge.body_id,id,"axis","inputs.axis",&writers);
                                    for face in faces { face_input(&mut graph,face,id,"axis","inputs.axis.faces",&writers, &scene.face_topology, input_faces); }
                                }
                            }
                            match &parameters.extent {
                                RevolveExtent::FullCircle => {},
                                RevolveExtent::ToObject{object,..} => match object {
                                    RevolveLimit::Body(b) => body_input(&mut graph,&b.id,id,"extent","parameters.extent.object",&writers),
                                    RevolveLimit::Face(f) => face_input(&mut graph,f,id,"extent","parameters.extent.object",&writers, &scene.face_topology, input_faces),
                                },
                                RevolveExtent::Partial{angle1,angle2,..} => {
                                    formula_inputs(&mut graph,angle1,id,"parameters.extent.angle1");
                                    if let Some(angle)=angle2 {formula_inputs(&mut graph,angle,id,"parameters.extent.angle2");}
                                }
                            }
                            (inputs.profile.profiles(scene),&inputs.targets,parameters.mode,false)
                        }
                    };
                    graph.nodes.push(DependencyNode {
                        id: id.clone(),
                        kind: if matches!(feature.operation,Operation::Coil{..}) {"coil"} else if matches!(feature.operation,Operation::Thread{..}) {"thread"} else if matches!(feature.operation,Operation::Loft{..}) {"loft"} else if matches!(feature.operation,Operation::Sweep{..}) {"sweep"} else if matches!(feature.operation,Operation::Revolve{..}) {"revolve"} else {"extrude"}.into(),
                        label: id.clone(),
                        feature: Some(id.clone()),
                        definition_version: fingerprint(
                            &serde_json::to_value(&feature.operation).unwrap(),
                        ),
                        outputs: feature
                            .new_solids
                            .iter()
                            .chain(&feature.affected_solids)
                            .cloned()
                            .collect(),
                        diagnostics: vec![],
                    });
                    match &profile {
                        Profiles::Single(region) => edge(
                            &mut graph,
                            &region.sketch_id,
                            id,
                            "profile",
                            "inputs.profile",
                            &region.id,
                        ),
                        Profiles::Multiple(regions) => {
                            for region in regions {
                                edge(
                                    &mut graph,
                                    &region.sketch_id,
                                    id,
                                    "profile",
                                    "inputs.profile",
                                    &region.id,
                                );
                            }
                        }
                        Profiles::Face(face) => {
                            face_input(&mut graph, face, id, "profile", "inputs.profile", &writers, &scene.face_topology, input_faces)
                        }
                        Profiles::Faces(faces) => {
                            for face in faces {
                                face_input(
                                    &mut graph,
                                    face,
                                    id,
                                    "profile",
                                    "inputs.profile",
                                    &writers, &scene.face_topology, input_faces);
                            }
                        }
                    }
                    if let Some(targets) = target_selection {
                        for body in targets {
                            body_input(
                                &mut graph,
                                &body.id,
                                id,
                                "target",
                                "inputs.targets",
                                &writers,
                            );
                        }
                    }
                    if let Operation::Extrude {parameters,..} = &feature.operation {
                    for (path, formula) in [
                        ("length1", &parameters.length1),
                        ("length2", &parameters.length2),
                    ] {
                        if let Some(formula) = formula {
                            formula_inputs(&mut graph, formula, id, &format!("parameters.{path}"));
                        }
                    }
                    for (path, formula) in [
                        ("taperAngle1", &parameters.taper_angle1),
                        ("taperAngle2", &parameters.taper_angle2),
                    ] {
                        if let Some(formula) = formula {
                            formula_inputs(&mut graph, formula, id, &format!("parameters.{path}"));
                        }
                    }
                    match &parameters.start {
                        Some(ExtrudeStart::Object { face }) => {
                            face_input(&mut graph, face, id, "start", "parameters.start", &writers, &scene.face_topology, input_faces)
                        }
                        Some(ExtrudeStart::Offset { offset }) => {
                            formula_inputs(&mut graph, offset, id, "parameters.start.offset")
                        }
                        _ => {}
                    }
                    for (path, extent) in [
                        ("extent1", &parameters.extent1),
                        ("extent2", &parameters.extent2),
                    ] {
                        if let Some(ExtrudeExtent::ToObject { body: Some(body), .. }) = extent {
                            body_input(
                                &mut graph,
                                &body.id,
                                id,
                                "extent",
                                &format!("parameters.{path}"),
                                &writers,
                            );
                        } else if let Some(ExtrudeExtent::ToObject { face: Some(face), .. }) = extent {
                            face_input(&mut graph, face, id, "extent", &format!("parameters.{path}.face"), &writers, &scene.face_topology, input_faces);
                        }
                    }
                    }
                    if target_selection.is_none()
                        && (mode.unwrap_or(ExtrudeMode::NewBody) != ExtrudeMode::NewBody || through_all)
                    {
                        add_body_set(&mut graph, id, &writers);
                    }
                    // Output identities survive source-only archive loading;
                    // evaluated face-slot maps do not exist until rebuilding.
                    let outputs = feature.new_solids.iter().chain(&feature.affected_solids).map(|b| &b.id);
                    for body in outputs.clone().chain(feature.removed_solids.iter().map(|b| &b.id))
                    {
                        if let Some(previous) = writers.get(body) {
                            edge(&mut graph, previous, id, "bodyVersion", "effects", body);
                        }
                    }
                    for removed in &feature.removed_solids {
                        writers.remove(&removed.id);
                    }
                    for body in outputs {
                        writers.insert(body.clone(), id.clone());
                    }
                }
            }
            // The producer of a sketch stays the same when its evaluated placement changes.
            // Record the intervening placement so an edit invalidates later consumers.
            let links:Vec<_>=graph.edges[first_edge..].iter().filter_map(|edge|{
                let writer=placements.get(&edge.source).or_else(||placements.get(&edge.reference))?;
                (writer!=&edge.source && writer!=&edge.target).then(||(writer.clone(),edge.target.clone(),edge.reference.clone()))
            }).collect();
            for (writer,target,reference) in links {edge(&mut graph,&writer,&target,"part","placement",&reference);}
            if let Some(feature)=scene.features.get(entry.id()) {
                if let Some(owner)=&feature.data.owner_part {edge(&mut graph,owner,entry.id(),"part","owner",owner);}
                let placed = match &feature.data.operation {
                    Operation::Align { inputs, .. } => match &inputs.objects {
                        AlignObjects::Instances { instances } => Some((instances, inputs.copy)),
                        _ => None,
                    },
                    Operation::Part { inputs, .. } => match &inputs.action {
                        PartAction::Place {instances,copy,..}|PartAction::MoveSketches {sketches:instances,copy,..} => Some((instances,*copy)),
                        PartAction::Ground {instance,..} => {
                            placements.insert(instance.clone(),entry.id().into());
                            None
                        }
                        PartAction::Transfer {objects,..}|PartAction::Create {objects,..} => {
                            for object in objects {placements.insert(object.clone(),entry.id().into());}
                            None
                        }
                        _ => None,
                    },
                    _ => None,
                };
                if let Some((instances,copy))=placed {
                    for source in instances {
                        let key=if copy {format!("{}/{source}",entry.id())} else {source.clone()};
                        if copy {
                            graph.nodes.push(DependencyNode {id:key.clone(),kind:"placement".into(),label:key.clone(),feature:Some(entry.id().into()),definition_version:entry.id().into(),outputs:vec![],diagnostics:vec![]});
                            edge(&mut graph,entry.id(),&key,"part","copy",entry.id());
                        }
                        placements.insert(key,entry.id().into());
                    }
                }
            } else if let Some(owner)=scene.sketches.get(entry.id()).and_then(|s|s.data.owner_part.as_ref()) {
                edge(&mut graph,owner,entry.id(),"part","owner",owner);
            }
        }
        graph.edges.sort();
        graph.edges.dedup();
        let ids: BTreeSet<_> = graph.nodes.iter().map(|n| n.id.clone()).collect();
        for e in &graph.edges {
            if !ids.contains(&e.source) {
                let diagnostic = format!(
                    "Missing input {} at {}.{}",
                    e.source, e.target, e.input_path
                );
                graph.diagnostics.push(diagnostic.clone());
                if let Some(node) = graph.nodes.iter_mut().find(|n| n.id == e.target) {
                    node.diagnostics.push(diagnostic);
                }
            }
            graph
                .inputs
                .entry(e.target.clone())
                .or_default()
                .push(e.source.clone());
            graph
                .consumers
                .entry(e.source.clone())
                .or_default()
                .push(e.target.clone());
        }
        for values in graph
            .inputs
            .values_mut()
            .chain(graph.consumers.values_mut())
        {
            values.sort();
            values.dedup();
        }
        for id in &ids {
            graph.inputs.entry(id.clone()).or_default();
            graph.consumers.entry(id.clone()).or_default();
            let mut seen = BTreeSet::new();
            let mut pending = graph.consumers[id].clone();
            while let Some(next) = pending.pop() {
                if !seen.insert(next.clone()) {
                    continue;
                }
                if let Some(consumers) = graph.consumers.get(&next) {
                    pending.extend(consumers.iter().cloned());
                }
            }
            if seen.remove(id) {
                graph
                    .diagnostics
                    .push(format!("Dependency cycle involving {id}"));
            }
            graph
                .affected
                .insert(id.clone(), seen.into_iter().collect());
        }
        graph.diagnostics.sort();
        graph.diagnostics.dedup();
        graph
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct EvaluationKey {
    pub definition: String,
    pub inputs: BTreeMap<String, String>,
}

// Keys contain the declared definition and the versions/values actually read at
// this boundary. Query membership is read from the boundary, never the old result.
pub(super) fn evaluation_key(
    scene: &Scene,
    entry: &TimelineEntry,
    graph: &DependencyGraph,
    bodies: &BTreeMap<String, u64>,
    features: &BTreeMap<String, std::rc::Rc<crate::model::StoredFeature>>,
    sketches: &BTreeMap<String, std::rc::Rc<Sketch>>,
    topology: &crate::model::FaceTopology,
    construction: &Construction,
) -> EvaluationKey {
    let id = entry.id();
    let definition = match entry {
        TimelineEntry::Sketch { id } => scene.sketches.get(id).map_or(Value::Null, |sketch| serde_json::to_value(sketch.state()).unwrap()),
        TimelineEntry::Extrude { id } | TimelineEntry::Revolve { id } | TimelineEntry::Loft { id } | TimelineEntry::Helix {id} | TimelineEntry::Coil {id} | TimelineEntry::Thread {id} | TimelineEntry::Sweep { id } | TimelineEntry::Pattern { id } | TimelineEntry::Align { id } | TimelineEntry::Move { id } | TimelineEntry::Mirror { id } | TimelineEntry::Fillet { id } | TimelineEntry::Shell {id} | TimelineEntry::OffsetFace {id} | TimelineEntry::MeshFitFlatSurface {id} | TimelineEntry::MeshFitCurvedSurface {id} | TimelineEntry::BaseFlange {id} | TimelineEntry::EdgeFlange {id} | TimelineEntry::Bend {id} | TimelineEntry::Cutout {id} | TimelineEntry::SheetHole {id} | TimelineEntry::SheetSlot {id} | TimelineEntry::Punch {id} | TimelineEntry::SheetRectangularPattern {id} | TimelineEntry::SheetCircularPattern {id} | TimelineEntry::SheetMirror {id} | TimelineEntry::Unfold {id} | TimelineEntry::Refold {id} | TimelineEntry::ConvertToSolid {id} | TimelineEntry::SurfacePatch {id} | TimelineEntry::SurfaceExtrude {id} | TimelineEntry::SurfaceSweep {id} | TimelineEntry::SurfaceRevolve {id} | TimelineEntry::SurfaceLoft {id} | TimelineEntry::SurfaceTrim {id} | TimelineEntry::SurfaceStitch {id} | TimelineEntry::SurfaceUnstitch {id} | TimelineEntry::SurfaceMoveFaces {id} | TimelineEntry::SurfaceDeleteFaces {id} | TimelineEntry::SurfaceReverseNormals {id} | TimelineEntry::SurfaceExtend {id} | TimelineEntry::SurfaceCutByPlane {id} | TimelineEntry::SurfaceEditControlPoints {id} | TimelineEntry::SurfaceImport {id} | TimelineEntry::SplitBody {id} | TimelineEntry::Boolean {id} | TimelineEntry::Chamfer {id} | TimelineEntry::AssemblyConnector {id} | TimelineEntry::AssemblyJoint {id} | TimelineEntry::AssemblyConstraint {id} | TimelineEntry::AssemblyRigidGroup {id} | TimelineEntry::AssemblyMotionLink {id} | TimelineEntry::AssemblyGuidedChain {id} | TimelineEntry::AssemblyFlexibility {id} | TimelineEntry::AssemblyPosition {id} | TimelineEntry::AssemblyMove {id} | TimelineEntry::AssemblyDrive {id} | TimelineEntry::Part {id} | TimelineEntry::MeshImport {id} | TimelineEntry::MeshMove {id} | TimelineEntry::MeshRegions {id}
            | TimelineEntry::MeshGenerateRegions {id}
            | TimelineEntry::MeshRegenerateRegions {id}
            | TimelineEntry::MeshCombineRegions {id}
            | TimelineEntry::MeshSplitRegion {id}
            | TimelineEntry::MeshCreateRegion {id}
            | TimelineEntry::MeshReassignTriangles {id}
            | TimelineEntry::MeshAssignSurface {id}
            | TimelineEntry::MeshRefitRegions {id}
            | TimelineEntry::MeshRemoveRegions {id} | TimelineEntry::MeshScale {id} | TimelineEntry::MeshCalibrate {id} | TimelineEntry::MeshOrient {id} | TimelineEntry::MeshSimplify {id} | TimelineEntry::CutWithPins {id} | TimelineEntry::MembraneSlot {id} | TimelineEntry::BranchedSlot {id} | TimelineEntry::MembraneBottom {id} | TimelineEntry::BranchedBottom {id} | TimelineEntry::MembraneSide {id} | TimelineEntry::BranchedSide {id} | TimelineEntry::MeshTessellate {id} | TimelineEntry::Remove {id,..} | TimelineEntry::ImportSolid {id} | TimelineEntry::IntersectSketch { id } | TimelineEntry::MeshPointsToPlane {id} | TimelineEntry::MeshPointsToPerpendicularPlane {id} | TimelineEntry::MeshPointsToParallelPlane {id} | TimelineEntry::MeshCrossSections {id} | TimelineEntry::MeshParallelPlanes {id} | TimelineEntry::Construction { id, .. } => {
            scene.features.get(id).map_or(Value::Null, |feature| serde_json::to_value(&feature.data.operation).unwrap())
        }
        TimelineEntry::Branch { .. } => Value::String("branch".into()),
    };
    let mut inputs = BTreeMap::new();
    // Membership changes can invalidate a previously successful cached operation,
    // including references to mesh bodies and paths with no solid revision.
    for (key, feature) in features {
        if let Operation::Remove { target, objects } = &feature.data.operation {
            inputs.insert(format!("removal {key}"), fingerprint(&serde_json::json!([target, objects])));
        }
    }
    for edge in graph.edges.iter().filter(|edge| edge.target == id) {
        let value = if topology.definitions.contains_key(&edge.reference) {
            serde_json::json!([crate::model::face_identity::NAMING_VERSION,
                topology.bindings.get(&edge.reference).map(|locations| locations.iter()
                    .map(|(owner,slot)| (owner,slot,bodies.get(owner))).collect::<Vec<_>>())])
        } else { match edge.role.as_str() {
            "part" | "remove" if edge.source.contains(":plane:") =>
                construction.planes.iter().find(|p| p.reference.id == edge.source)
                    .map(|p| serde_json::to_value(p.frame).unwrap()).unwrap_or(Value::Null),
            "part" => features.get(&edge.source).map(|f|Value::from(f.tool_revision))
                .or_else(||sketches.get(&edge.reference).map(|s|Value::from(s.revision))).unwrap_or(Value::Null),
            "feature" => features.get(&edge.reference).map(|f|Value::from(f.tool_revision)).unwrap_or(Value::Null),
            "bodySetQuery" => serde_json::to_value(bodies).unwrap(),
            "parameter" => scene.parameters.get(&edge.reference).map(|p| serde_json::to_value(&p.computed).unwrap()).unwrap_or(Value::Null),
            "formula" => {
                let reference = edge.source.split_once(':');
                reference
                    .and_then(|(s, d)| sketches.get(s).and_then(|s| s.dimensions.get(d)))
                    .map(|d| serde_json::to_value(&d.computed).unwrap())
                    // Forward formula definitions are validated separately; retaining a missing
                    // value in the key ensures a later resolution cannot incorrectly reuse it.
                    .unwrap_or(Value::Null)
            }
            "axis" if construction.axes.iter().any(|axis| axis.reference.id == edge.reference) => {
                serde_json::to_value(&construction.axes.iter().find(|axis| axis.reference.id == edge.reference).unwrap().geometry).unwrap()
            }
            "construction" if construction.planes.iter().any(|p|p.reference.id==edge.reference) => {
                // The fingerprint cleaner ignores a field named frame, so hash its value directly.
                serde_json::to_value(construction.planes.iter().find(|p|p.reference.id==edge.reference).unwrap().frame).unwrap()
            },
            "construction" if construction.axes.iter().any(|a|a.reference.id==edge.reference) => serde_json::to_value(&construction.axes.iter().find(|a|a.reference.id==edge.reference).unwrap().geometry).unwrap(),
            "construction" if construction.helices.iter().any(|h|h.reference.id==edge.reference) => serde_json::to_value(construction.helices.iter().find(|h|h.reference.id==edge.reference).unwrap()).unwrap(),
            "construction" if construction.points.iter().any(|p|p.reference.id==edge.reference) => serde_json::to_value(construction.points.iter().find(|p|p.reference.id==edge.reference).unwrap().position).unwrap(),
            "sketch" | "profile" | "axis" | "construction" | "projection" if sketches.contains_key(&edge.source) => {
                Value::String(sketches[&edge.source].revision.to_string())
            }
            "construction" if features.get(&edge.source).is_some_and(|f| matches!(f.data.operation, Operation::IntersectSketch { .. })) =>
                serde_json::json!([edge.source, features[&edge.source].tool_revision]),
            // Mesh bodies have no solid revision. Track the feature that last
            // wrote this mesh so changes propagate through Move and Simplify.
            _ if features.get(&edge.source).is_some_and(|writer| {
                writer.data.new_meshes.iter().chain(&writer.data.affected_meshes)
                    .any(|mesh| mesh.id == edge.reference)
            }) => serde_json::json!([edge.source, features[&edge.source].tool_revision]),
            _ => bodies
                .get(&edge.reference)
                .map(|revision| Value::String(revision.to_string()))
                .unwrap_or(Value::Null),
        }};
        inputs.insert(
            format!("{} · {} · {}", edge.role, edge.input_path, edge.reference),
            fingerprint(&serde_json::json!([edge.reference, value])),
        );
    }
    inputs.insert(
        "document units".into(),
        fingerprint(&serde_json::to_value(scene.data.units).unwrap()),
    );
    EvaluationKey {
        definition: fingerprint(&definition),
        inputs,
    }
}
