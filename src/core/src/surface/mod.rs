use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, PreviewData, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{Shape, SheetBuilder, SheetOp},
    model::{Body, Scene},
    protocol::*,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};

fn invalid(msg: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, msg)
}

fn sheet<'a>(s: &'a Scene, r: &BodyRef) -> Result<&'a Body> {
    s.bodies
        .get(&r.id)
        .filter(|b| b.reference == *r && !b.shape.is_solid())
        .ok_or_else(|| invalid("Select a surface in the active part"))
}

fn path(s: &Scene, b: &mut SheetBuilder, p: &mut ConstructionPath) -> Result<()> {
    if p.curves.is_empty() {
        return Err(invalid("Select a connected chain of curves"));
    }
    for c in &mut p.curves {
        b.edges.push(s.construction_curve(c)?);
    }
    b.paths
        .push((if p.reverse { -1 } else { 1 }) * p.curves.len() as i32);
    Ok(())
}

fn net_input(b: &mut SheetBuilder, n: &SurfaceNet) -> Result<()> {
    if !(2..=1024).contains(&n.u)
        || !(2..=1024).contains(&n.v)
        || n.u * n.v != n.poles.len()
        || n.weights
            .as_ref()
            .is_some_and(|w| w.len() != n.poles.len() || w.iter().any(|a| *a <= 0.))
        || !(1..n.u).contains(&n.degree_u)
        || !(1..n.v).contains(&n.degree_v)
    {
        return Err(invalid(
            "Invalid control grid dimensions, degrees or weights",
        ));
    }
    let ku = n.knots_u.as_deref().unwrap_or_default();
    let kv = n.knots_v.as_deref().unwrap_or_default();
    b.params.extend([
        n.u as f64,
        n.v as f64,
        n.degree_u as f64,
        n.degree_v as f64,
        n.periodic_u.unwrap_or(false) as u8 as f64,
        n.periodic_v.unwrap_or(false) as u8 as f64,
        ku.len() as f64,
        kv.len() as f64,
    ]);
    b.params.extend(ku);
    b.params.extend(kv);
    for (i, p) in n.poles.iter().enumerate() {
        b.params.extend(p);
        b.params.push(n.weights.as_ref().map_or(1., |w| w[i]));
    }
    Ok(())
}

fn finish(
    operation: Operation,
    mut shapes: Vec<Shape>,
    sources: Vec<&Body>,
) -> Result<ProposedChanges> {
    if shapes.is_empty() {
        return Err(invalid("No geometry to publish"));
    }
    for shape in &mut shapes {
        let mut offset = 0;
        for body in &sources {
            for i in 0..body.shape.slot_count() {
                let descendants = shape.face_ids(Some(offset..offset + 1))?;
                shape
                    .inherited_faces
                    .push(((body.reference.id.clone(), i), descendants));
                offset += 1;
            }
        }
        shape.record_profile(0);
    }
    let mut updated = vec![];
    let mut removed = sources
        .iter()
        .map(|b| b.reference.clone())
        .collect::<Vec<_>>();
    if sources.len() == 1 && shapes[0].kind() == sources[0].shape.kind() {
        updated.push(BodyUpdate {
            body: Body {
                shape: shapes.remove(0),
                ..sources[0].clone()
            },
            material_changed: true,
        });
        removed.clear();
    }
    Ok(ProposedChanges {
        operation,
        created: shapes,
        updated,
        removed,
        intersection: None,
        pattern_tools: vec![],
    })
}

macro_rules! surface_command {
    ($name:ident,$input:ident,$scene:ident,$builder:ident,$sources:ident,$body:block) => {
        impl ModelingCommand for $name {
            const REUSE_PREVIEW: bool = true;
            fn scene_id(&self) -> Result<&str> {
                Ok(&self.scene_id)
            }
            fn operation(self) -> Operation {
                Operation::$name {
                    inputs: Box::new(self),
                }
            }
            fn evaluate(self, $scene: &Scene) -> Result<ProposedChanges> {
                #[allow(unused_mut)]
                let mut $input = self.bind_references($scene)?;
                #[allow(unused_mut)]
                let mut $sources: Vec<&Body> = vec![];
                let mut $builder = SheetBuilder::default();
                let op: SheetOp = $body;
                finish($input.operation(), $builder.build(op)?, $sources)
            }
        }
    };
}

surface_command!(SurfacePatch, i, s, b, src, {
    match (&mut i.grid, &mut i.boundary, &i.net) {
        (Some(grid), None, None) => {
            let frame = s.plane(&grid.plane)?.frame;
            let unit = s.data.units.length;
            let w = grid.width.resolve_in_scene(s, unit)?;
            let h = grid.height.resolve_in_scene(s, unit)?;
            let z = grid
                .offset
                .as_mut()
                .map(|d| d.resolve_in_scene(s, unit))
                .transpose()?
                .unwrap_or(0.);
            let u = grid.u.unwrap_or(4);
            let v = grid.v.unwrap_or(4);
            if !(2..=1024).contains(&u) || !(2..=1024).contains(&v) || w <= 0. || h <= 0. {
                return Err(invalid(
                    "Use positive grid dimensions and at least two points per side",
                ));
            }
            let mut poles = Vec::with_capacity(u * v);
            for a in 0..u {
                for c in 0..v {
                    poles.push(std::array::from_fn(|k| {
                        frame.origin[k]
                            + frame.u[k] * w * a as f64 / (u - 1) as f64
                            + frame.v[k] * h * c as f64 / (v - 1) as f64
                            + frame.normal[k] * z
                    }));
                }
            }
            net_input(
                &mut b,
                &SurfaceNet {
                    u,
                    v,
                    poles,
                    degree_u: grid.degree_u.unwrap_or(3.min(u - 1)),
                    degree_v: grid.degree_v.unwrap_or(3.min(v - 1)),
                    weights: None,
                    knots_u: None,
                    knots_v: None,
                    periodic_u: None,
                    periodic_v: None,
                },
            )?;
            SheetOp::Net
        }
        (None, None, Some(n)) => {
            net_input(&mut b, n)?;
            SheetOp::Net
        }
        (None, Some(p), None) => {
            path(s, &mut b, p)?;
            b.params
                .push(match i.continuity.unwrap_or(LoftContinuity::G0) {
                    LoftContinuity::G0 => 0.,
                    LoftContinuity::G1 => 1.,
                    LoftContinuity::G2 => 2.,
                });
            if let Some(points) = &i.points {
                for point in points {
                    b.params.extend(point);
                }
            }
            for face in i.supports.iter().flatten() {
                let (body, slot) = s.resolve_face(face)?;
                b.bodies.push(body.shape.clone());
                b.slots.push(slot);
            }
            if b.params[0] != 0. && b.bodies.is_empty() {
                return Err(invalid("Select support faces for the smooth boundary"));
            }
            SheetOp::Patch
        }
        _ => return Err(invalid("Choose one boundary or control grid")),
    }
});
surface_command!(SurfaceExtrude, i, s, b, src, {
    path(s, &mut b, &mut i.profile)?;
    let dir = i
        .direction
        .or_else(|| {
            i.profile.curves.iter().find_map(|c| match c {
                ConstructionCurve::Sketch { curve } => {
                    s.sketches.get(&curve.sketch_id).map(|k| k.frame.normal)
                }
                _ => None,
            })
        })
        .ok_or_else(|| invalid("Set an extrusion direction"))?;
    if i.parameters.is_some() && (i.distance.is_some() || i.taper.is_some()) {
        return Err(invalid("Use parameters or the legacy distance and taper fields"));
    }
    let mut legacy = ExtrudeParameters {
        length1: i.distance.take(),
        taper_angle1: i.taper.take(),
        ..Default::default()
    };
    let params = i.parameters.as_mut().unwrap_or(&mut legacy);
    if params.mode.is_some() {
        return Err(invalid("Surface Extrude does not accept a Boolean mode"));
    }
    let mut frame = crate::model::construction::plane([0.; 3], dir, None)?;
    let object_limit = [&params.extent1, &params.extent2].into_iter()
        .any(|e| matches!(e, Some(ExtrudeExtent::ToObject { .. })));
    if params.through_all() || object_limit || matches!(params.start, Some(ExtrudeStart::Object { .. })) {
        // The reference station must come from the selected geometry, including
        // model edges and offset sketches, never from display samples.
        let z = b.edges[0].axial_bounds(None, frame)?[0];
        frame.origin = frame.normal.map(|n| n * z);
        for edge in &b.edges {
            let [lo, hi] = edge.axial_bounds(None, frame)?;
            if lo.abs().max(hi.abs()) > 1e-6 {
                return Err(invalid("Object limits need curves in one plane perpendicular to the extrusion direction"));
            }
        }
    }
    let bounds = if params.through_all() { s.bodies.values().collect() } else { Vec::new() };
    b.extrusion = Some(params.resolve(s, frame, &bounds)?);
    if i.parameters.is_none() {
        i.distance = legacy.length1;
        i.taper = legacy.taper_angle1;
    }
    SheetOp::Extrude
});
impl ModelingCommand for SurfaceRevolve {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceRevolve {
            inputs: Box::new(self),
            resolved_angle: None,
            resolved_axis: None,
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = self.bind_references(scene)?;
        let mut b = SheetBuilder::default();
        if let Some(profile) = &mut input.profile {
            path(scene, &mut b, profile)?;
        }
        for region in &input.regions {
            let sketch = scene.sketches.get(&region.sketch_id)
                .ok_or_else(|| invalid("Revolve sketch is missing"))?;
            let crate::sketch::Boundary::Profile(profile) = sketch.profile(region)?;
            let edges = profile.shape.revolve_boundary(None)?;
            b.paths.push(edges.len() as i32);
            b.edges.extend(edges);
        }
        for face in &input.faces {
            let (body, slot) = scene.resolve_face(face)?;
            let edges = body.shape.revolve_boundary(Some(slot))?;
            b.paths.push(edges.len() as i32);
            b.edges.extend(edges);
        }
        if b.edges.is_empty() {
            return Err(invalid("Select curves, sketch regions or faces to revolve"));
        }
        if input.parameters.is_some() && input.angle.is_some() {
            return Err(invalid("Use parameters or the legacy angle"));
        }
        let mut parameters = input.parameters.take().unwrap_or(RevolveParameters {
            extent: RevolveExtent::FullCircle,
            mode: None,
        });
        if parameters.mode.is_some() {
            return Err(invalid("Surface Revolve does not accept a Boolean mode"));
        }
        if let Some(angle1) = input.angle.take() {
            parameters.extent = RevolveExtent::Partial {
                angle1, angle2: None, sides: ExtrudeType::OneSide, symmetric_angle: None, direction: None,
            };
        }
        let mut axis = input.axis.resolve(scene)?;
        let sections: Vec<_> = b.edges.iter().collect();
        let (first, second, _) = parameters.resolve(scene, &mut axis, &sections)?;
        b.params.extend(axis.origin);
        b.params.extend(axis.direction);
        b.params.extend([first.to_radians(), second.to_radians()]);
        input.parameters = Some(parameters);
        let operation = Operation::SurfaceRevolve {
            inputs: Box::new(input),
            resolved_axis: Some(axis),
            resolved_angle: Some(first + second),
        };
        finish(operation, b.build(SheetOp::Revolve)?, vec![])
    }
}

surface_command!(SurfaceSweep, i, s, b, src, {
    path(s, &mut b, &mut i.profile)?;
    path(s, &mut b, &mut i.path)?;
    if let Some(p) = &mut i.guide {
        path(s, &mut b, p)?;
    }
    b.params.push(i.fixed.unwrap_or(false) as u8 as f64);
    b.params.push(
        i.scale
            .as_mut()
            .map(|a| a.resolve_in_scene(s, ScalarUnit::Scalar))
            .transpose()?
            .unwrap_or(1.),
    );
    SheetOp::Sweep
});
impl ModelingCommand for SurfaceLoft {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceLoft { inputs: Box::new(self), connections: vec![] }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = self.bind_references(scene)?;
        if input.sections.len() < 2 {
            return Err(invalid("Select at least two sections"));
        }
        let auto_pair = input.sections.len() == 2
            && input.smooth.is_none()
            && input.rails.as_ref().is_none_or(Vec::is_empty)
            && input.sections.iter().all(|section| matches!(section,
                SurfaceLoftSection::Curves { curves, reverse: None, points, .. }
                    if points.is_empty() && matches!(curves.as_slice(), [ConstructionCurve::Edge { .. }])
            ));
        let mut paths = Vec::new();
        let mut profiles = Vec::new();
        for section in &mut input.sections {
            match section {
                SurfaceLoftSection::Profile(row) => {
                    let (shape, slot, _) = crate::solid::sweep::resolve_profile(scene, &row.profile)?;
                    profiles.push((shape, slot));
                    paths.push(0);
                }
                SurfaceLoftSection::Curves { curves, reverse, .. } => {
                    if curves.is_empty() {
                        return Err(invalid("Select connected curves for each section"));
                    }
                    paths.push(curves.len() as i32 * if *reverse.get_or_insert(false) { -1 } else { 1 });
                    for curve in curves {
                        profiles.push((scene.construction_curve(curve)?, None));
                    }
                }
            }
        }
        if auto_pair {
            // Read the oriented line tangents with the same path ordering as Loft.
            // Display polylines can run the other way. Leave curved edges alone.
            let directions = [0, 1].map(|i| {
                Shape::construction_path(std::slice::from_ref(&profiles[i].0), false, 0., true, true)
                    .map(|([_, _, _, x, y, z], _, _)| [x, y, z])
            });
            if let [Ok(a), Ok(b)] = directions {
                if crate::model::construction::dot(a, b) < -1. + 1e-12 {
                    if let SurfaceLoftSection::Curves { reverse, .. } = &mut input.sections[1] {
                        *reverse = Some(true);
                        paths[1] = -1;
                    }
                }
            }
        }
        let rows: Vec<_> = input.sections.iter().map(|section| match section {
            SurfaceLoftSection::Profile(row) => (row.offset, row.continuity, row.points.as_slice()),
            SurfaceLoftSection::Curves { continuity, points, .. } => (None, *continuity, points.as_slice()),
        }).collect();
        let rails = crate::solid::loft::resolve_rails(scene, input.rails.as_deref_mut().unwrap_or_default())?;
        // Preserve the original through-sections and four-sided filling algorithms
        // for legacy files. Editing a row to G0/G1/G2 switches to explicit matching.
        if let Some(smooth) = input.smooth {
            if paths.iter().all(|n| *n != 0) && rows.iter().all(|r| r.1.is_none() && r.2.is_empty()) {
                let mut builder = SheetBuilder::default();
                builder.params.extend([smooth as u8 as f64, paths.len() as f64]);
                builder.paths = paths;
                builder.edges.extend(profiles.into_iter().map(|(shape, _)| shape));
                for (edges, rail) in rails.into_iter().zip(input.rails.iter().flatten()) {
                    builder.paths.push(edges.len() as i32 * if rail.reverse { -1 } else { 1 });
                    builder.edges.extend(edges);
                }
                return finish(input.operation(), builder.build(SheetOp::Loft)?, vec![]);
            }
        }
        let mut modes = [0; 2];
        let mut walls = [vec![], vec![]];
        for (end, index) in [0, rows.len() - 1].into_iter().enumerate() {
            let curvature = match rows[index].1 {
                Some(LoftContinuity::G1) => false,
                Some(LoftContinuity::G2) => true,
                _ => continue,
            };
            modes[end] = if curvature { 4 } else { 1 };
            let SurfaceLoftSection::Curves { curves, supports, .. } = &input.sections[index] else {
                continue;
            };
            if supports.len() > curves.len() {
                return Err(invalid("Too many Loft support faces for this section"));
            }
            // construction_curve has bound each edge to its incident faces. Keep
            // that full set for replay even when only one face controls the blend.
            for (i, curve) in curves.iter().enumerate() {
                let chosen = supports.get(i).and_then(Option::as_ref);
                let ConstructionCurve::Edge { faces, .. } = curve else {
                    if chosen.is_some() {
                        return Err(invalid("Only a body edge can have a Loft support face"));
                    }
                    walls[end].push(None);
                    continue;
                };
                let face = match (chosen, faces.as_slice()) {
                    (Some(face), _) | (None, [face]) => face,
                    (None, []) => return Err(invalid("Loft edge has no adjoining face")),
                    _ => return Err(invalid("Pick the adjoining face to follow for each shared Loft edge")),
                };
                let (body, slot) = scene.resolve_face(face)?;
                walls[end].push(Some((&body.shape, slot)));
            }
            if walls[end].iter().all(Option::is_none) {
                walls[end].clear();
            } else if walls[end].iter().all(Option::is_some) {
                // A mixed section still needs the profile normal for its sketch spans.
                modes[end] = if curvature { 3 } else { 2 };
            }
        }
        let (shape, connections) = Shape::loft(&profiles, &rows, Some(&paths), &rails,
            input.smooth.unwrap_or(false), modes, walls)?;
        finish(Operation::SurfaceLoft { inputs: Box::new(input), connections }, vec![shape], vec![])
    }
}

surface_command!(SurfaceStitch, i, s, b, src, {
    if i.bodies.is_empty() {
        return Err(invalid("Select adjacent sheets"));
    }
    for r in &i.bodies {
        if src.iter().any(|body| body.reference == *r) {
            return Err(invalid("Duplicate sheet"));
        }
        let body = sheet(s, r)?;
        b.bodies.push(body.shape.clone());
        src.push(body);
    }
    let tol = i
        .tolerance
        .as_mut()
        .map(|d| d.resolve_in_scene(s, s.data.units.length))
        .transpose()?
        .unwrap_or(1e-6);
    if tol <= 0. {
        return Err(invalid("Use a positive tolerance"));
    }
    b.params.push(tol);
    SheetOp::Stitch
});
surface_command!(SurfaceUnstitch, i, s, b, src, {
    if i.faces.is_empty() {
        return Err(invalid("Select faces to detach"));
    }
    for f in &i.faces {
        let (body, slot) = s.resolve_face(f)?;
        if src.is_empty() {
            src.push(body);
            b.bodies.push(body.shape.clone());
        }
        if src[0].reference != body.reference || b.slots.contains(&slot) {
            return Err(invalid("Select distinct faces of one body"));
        }
        b.slots.push(slot);
    }
    SheetOp::Unstitch
});
// Resolve each body's selection once, in creation order, before publishing any changes.
fn face_groups<'a>(scene: &'a Scene, faces: &[FaceRef]) -> Result<Vec<(&'a Body, Vec<usize>)>> {
    let mut groups = std::collections::BTreeMap::new();
    for face in faces {
        let (body, slot) = scene.resolve_face(face)?;
        let (_, slots) = groups.entry(body.created_at).or_insert_with(|| (body, vec![]));
        slots.push(slot);
    }
    Ok(groups.into_values().collect())
}

impl ModelingCommand for SurfaceMoveFaces {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceMoveFaces { inputs: Box::new(self) }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = self.bind_references(scene)?;
        if input.faces.is_empty() {
            return Err(invalid("Select faces to move"));
        }
        let groups = face_groups(scene, &input.faces)?;
        let mut transform = SpatialTransform::Move {
            pivot: input.pivot, translation: input.translation, rotation: input.rotation,
        };
        let matrix = transform.resolve(scene)?;
        let SpatialTransform::Move { pivot, translation, rotation } = transform else { unreachable!() };
        input.pivot = pivot;
        input.translation = translation;
        input.rotation = rotation;
        let copy = input.copy;
        let mut changes = ProposedChanges {
            operation: input.operation(), created: vec![], updated: vec![], removed: vec![],
            intersection: None, pattern_tools: vec![],
        };
        for (body, mut slots) in groups {
            // Moving a complete body preserves all of its shells, including internal voids.
            let mut all = body.shape.face_ids(None)?;
            all.sort_unstable();
            slots.sort_unstable();
            let mut pieces = vec![];
            if slots == all {
                pieces.push(body.shape.transformed(&matrix)?);
            } else {
                let builder = SheetBuilder { bodies: vec![body.shape.clone()], slots, ..Default::default() };
                // Keep the original sheet's identity on the stationary remainder.
                if !copy {
                    pieces = builder.build(SheetOp::RemainingFaces)?;
                }
                for component in builder.build(SheetOp::SelectedFaces)? {
                    pieces.push(component.transformed(&matrix)?);
                }
            }
            let sources = if copy { vec![] } else { vec![body] };
            let part = finish(changes.operation.clone(), pieces, sources)?;
            changes.created.extend(part.created);
            changes.updated.extend(part.updated);
            changes.removed.extend(part.removed);
        }
        Ok(changes)
    }
}

impl ModelingCommand for SurfaceDeleteFaces {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceDeleteFaces { inputs: Box::new(self) }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let input = self.bind_references(scene)?;
        if input.faces.is_empty() {
            return Err(invalid("Select faces to delete"));
        }
        let groups = face_groups(scene, &input.faces)?;
        let mut changes = ProposedChanges {
            operation: input.operation(), created: vec![], updated: vec![], removed: vec![],
            intersection: None, pattern_tools: vec![],
        };
        for (body, slots) in groups {
            let builder = SheetBuilder { bodies: vec![body.shape.clone()], slots, ..Default::default() };
            let pieces = builder.build(SheetOp::RemainingFaces)?;
            if pieces.is_empty() {
                changes.removed.push(body.reference.clone());
            } else {
                let part = finish(changes.operation.clone(), pieces, vec![body])?;
                changes.created.extend(part.created);
                changes.updated.extend(part.updated);
                changes.removed.extend(part.removed);
            }
        }
        Ok(changes)
    }
}

surface_command!(SurfaceReverseNormals, i, s, b, src, {
    let body = sheet(s, &i.body)?;
    src.push(body);
    b.bodies.push(body.shape.clone());
    SheetOp::Reverse
});
surface_command!(SurfaceCutByPlane, i, s, b, src, {
    let body = sheet(s, &i.body)?;
    src.push(body);
    b.bodies.push(body.shape.clone());
    let f = s.support_frame(&i.plane)?;
    b.params.extend(f.origin);
    b.params.extend(f.normal);
    SheetOp::Cut
});
surface_command!(SurfaceTrim, i, s, b, src, {
    let body = sheet(s, &i.body)?;
    src.push(body);
    b.bodies.push(body.shape.clone());
    match (&i.cutter, &mut i.boundary) {
        (Some(r), None) if r != &i.body => b.bodies.push(sheet(s, r)?.shape.clone()),
        (None, Some(p)) => path(s, &mut b, p)?,
        _ => return Err(invalid("Select one cutting surface or closed boundary")),
    }
    b.params.push(i.inside.unwrap_or(false) as u8 as f64);
    if let Some(pt) = i.keep {
        b.params.extend(pt);
    }
    SheetOp::Trim
});
impl ModelingCommand for SurfaceExtend {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::SurfaceExtend { inputs: Box::new(self) }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.evaluate_preview(scene, &mut PreviewData::default())
    }

    fn evaluate_preview(self, scene: &Scene, data: &mut PreviewData) -> Result<ProposedChanges> {
        let mut input = self.bind_references(scene)?;
        let ConstructionCurve::Edge { edge, .. } = &input.edge else {
            return Err(invalid("Select a free edge"));
        };
        let body = sheet(scene, &BodyRef {
            scene_id: edge.scene_id.clone(),
            id: edge.body_id.clone(),
        })?;
        let mut b = SheetBuilder::default();
        b.bodies.push(body.shape.clone());
        b.edges.push(scene.construction_curve(&mut input.edge)?);
        b.paths.push(1);
        let mode = match input.mode {
            None | Some(SurfaceExtendMode::Natural) => 0.,
            Some(SurfaceExtendMode::Straight) => 1.,
            Some(SurfaceExtendMode::Tangent) => 2.,
        };
        b.params.extend([input.distance.resolve_in_scene(scene, scene.data.units.length)?, mode]);
        if let Some(axis) = &mut input.direction {
            if mode != 1. {
                return Err(invalid("Only Straight accepts a direction"));
            }
            let axis = axis.resolve(scene).map_err(|_| {
                invalid("Choose an available axis, straight sketch line or straight edge for Extend")
            })?;
            b.params.extend(axis.direction);
        }
        let mut handle = [0.; 6];
        let shapes = b.build_with_handle(SheetOp::Extend, Some(&mut handle))?;
        let [x, y, z, dx, dy, dz] = handle;
        data.extend_handle = Some(AxisGeometry { origin: [x, y, z], direction: [dx, dy, dz] });
        finish(input.operation(), shapes, vec![body])
    }
}

surface_command!(SurfaceEditControlPoints, i, s, b, src, {
    let (body, slot) = s.resolve_face(&i.face)?;
    src.push(body);
    b.bodies.push(body.shape.clone());
    b.slots.push(slot);
    let net = body.shape.control_net(slot)?;
    if i.layout.as_ref().is_some_and(|k| k != &net.layout) {
        return Err(invalid("Control grid changed. Select the points again"));
    }
    if [i.insert_u, i.insert_v]
        .into_iter()
        .flatten()
        .any(|k| k <= 0. || k >= 1.)
    {
        return Err(invalid(
            "Choose an interior knot position between zero and one",
        ));
    }
    if i.degree_u.is_some_and(|degree| degree <= net.net.degree_u)
        || i.degree_v.is_some_and(|degree| degree <= net.net.degree_v)
    {
        return Err(invalid("Choose a higher degree"));
    }
    if i.changes.is_empty()
        && i.degree_u.is_none()
        && i.degree_v.is_none()
        && i.insert_u.is_none()
        && i.insert_v.is_none()
    {
        return Err(invalid("Move a point, edit a weight or refine the surface"));
    }
    i.layout = Some(net.layout);
    b.params.extend([
        i.insert_u.unwrap_or(-1.),
        i.insert_v.unwrap_or(-1.),
        i.degree_u.unwrap_or(0) as f64,
        i.degree_v.unwrap_or(0) as f64,
    ]);
    for c in &mut i.changes {
        b.params.extend([c.u as f64, c.v as f64]);
        for x in [&mut c.x, &mut c.y, &mut c.z] {
            b.params.push(
                x.as_mut()
                    .map(|v| v.resolve_in_scene(s, s.data.units.length))
                    .transpose()?
                    .unwrap_or(0.),
            );
        }
        let weight = c
            .weight
            .as_mut()
            .map(|v| v.resolve_in_scene(s, ScalarUnit::Scalar))
            .transpose()?;
        if weight.is_some_and(|a| a <= 0.) {
            return Err(invalid("Weights must be positive"));
        }
        b.params.push(weight.unwrap_or(0.));
    }
    SheetOp::Edit
});
impl ModelingCommand for SurfaceImport {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceImport {
            inputs: Box::new(self),
        }
    }
    fn evaluate(self, _: &Scene) -> Result<ProposedChanges> {
        let bytes = STANDARD
            .decode(&self.base64)
            .map_err(|_| invalid("Invalid surface data"))?;
        let format = match self.filename.to_ascii_lowercase().rsplit('.').next() {
            Some("step" | "stp") => 3,
            Some("brep" | "brp") => 2,
            _ => return Err(invalid("Choose a STEP or BREP file")),
        };
        finish(
            self.operation(),
            Shape::read_shapes(&bytes, format, 1.)?,
            vec![],
        )
    }
}
