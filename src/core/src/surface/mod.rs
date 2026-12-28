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
        if matches!(operation, Operation::SurfaceReverseNormals { .. }) {
            shapes[0].reversed_from = Some(sources[0].revision);
        }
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

// Samples and local guides are snapshots. Rebuild the derived loop from the
// original picks on every edit so changes to the offset never compound.
fn fit_boundary(
    b: &mut SheetBuilder,
    boundary: &[MeshBoundaryPoint],
    interior: &[[f64; 3]],
    planar: bool,
    parallel: Option<PlaneFrame>,
    offset: f64,
    tolerance: f64,
) -> Result<()> {
    use crate::model::construction::{dot, sub};
    use crate::model::mesh::regions::{fit_planes, sample_center};

    if boundary.len() < 3 {
        return Err(invalid("Pick at least three boundary points"));
    }
    if b.edges.is_empty() && boundary.iter().any(|p| p.edge_to_next.is_some()) {
        return Err(invalid("Linked surface edges require Curve network"));
    }
    let mut samples: Vec<_> = boundary.iter().map(|p| p.position).collect();
    samples.extend_from_slice(interior);
    let center = sample_center(&samples)?;
    let normal = match parallel {
        Some(frame) => frame.normal,
        None if planar => fit_planes(&[&samples])?.1,
        None => [0.; 3],
    };
    b.params.extend([boundary.len() as f64, tolerance, interior.len() as f64]);
    for (index, p) in samples.into_iter().enumerate() {
        let v = sub(p, center);
        let point: [f64; 3] = if planar {
            let travel = offset - dot(normal, v);
            std::array::from_fn(|k| p[k] + travel * normal[k])
        } else {
            let r = dot(v, v).sqrt();
            if r <= 1e-10 {
                p
            } else {
                if r + offset <= 1e-7 {
                    return Err(invalid("Offset would collapse a sample or move it past the centroid"));
                }
                std::array::from_fn(|k| p[k] + offset * v[k] / r)
            }
        };
        b.params.extend(point);
        if let Some(marker) = boundary.get(index) {
            b.params.push(u8::from(marker.sharp) as f64);
        }
    }
    Ok(())
}

surface_command!(MeshFitFlatSurface, i, s, b, src, {
    let parallel = i.parallel_to.as_ref().map(|r| s.support_frame(r)).transpose()?;
    let offset = i.offset.as_mut().map(|v| v.resolve_in_scene(s, s.data.units.length)).transpose()?.unwrap_or(0.);
    fit_boundary(&mut b, &i.boundary, &[], true, parallel, offset, 0.)?;
    SheetOp::FitFlat
});

impl ModelingCommand for CurvedSurfaceInputs {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(match self {
            Self::Guides(fit) => &fit.scene_id,
            Self::Legacy(fit) => &fit.scene_id,
        })
    }
    fn operation(self) -> Operation { Operation::MeshFitCurvedSurface { inputs: Box::new(self) } }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.evaluate_preview(scene, &mut PreviewData::default())
    }
    fn evaluate_preview(mut self, scene: &Scene, data: &mut PreviewData) -> Result<ProposedChanges> {
        let shapes = match &mut self {
            Self::Guides(fit) => fit.fit(scene, data)?,
            Self::Legacy(fit) => fit.fit(scene, data)?,
        };
        if data.guides.as_ref().is_some_and(|g| !g.output.validated) {
            return Ok(ProposedChanges {
                operation: self.operation(), created: vec![], updated: vec![], removed: vec![],
                intersection: None, pattern_tools: vec![],
            });
        }
        finish(self.operation(), shapes, vec![])
    }
}

impl LegacyCurvedSurface {
    fn fit(&mut self, scene: &Scene, data: &mut PreviewData) -> Result<Vec<Shape>> {
        if self.points.is_empty() {
            return Err(invalid("Pick at least one interior surface point"));
        }
        let unit = scene.data.units.length;
        let offset = self.offset.as_mut().map(|v| v.resolve_in_scene(scene, unit)).transpose()?.unwrap_or(0.);
        let tolerance = self.tolerance.as_mut().map(|v| v.resolve_in_scene(scene, unit)).transpose()?.unwrap_or(0.01);
        if !tolerance.is_finite() || tolerance <= 0. {
            return Err(invalid("Use a positive interior tolerance"));
        }
        let mut b = SheetBuilder::default();
        fit_boundary(&mut b, &self.boundary, &self.points, false, None, offset, tolerance)?;
        let influence = self.tangency_influence.unwrap_or(50.);
        if !(0.0..=100.0).contains(&influence) {
            return Err(invalid("Tangency influence must be between 0 and 100 percent"));
        }
        let count = self.boundary.len() + self.points.len();
        if !self.guides.is_empty() && self.guides.len() != count {
            return Err(invalid("Expected one guide per boundary and surface point"));
        }
        // Keep the measurements in the operation even while guidance is disabled.
        let enabled = self.follow_mesh_tangency.unwrap_or(true);
        b.params.push(if enabled { influence / 100. } else { 0. });
        for guide in &self.guides {
            if let Some(g) = guide {
                let length = g.normal.iter().map(|x| x*x).sum::<f64>().sqrt();
                if !length.is_finite() || length < 1e-10 || !(0.0..=1.0).contains(&g.confidence) {
                    return Err(invalid("Invalid local surface measurement"));
                }
                b.params.extend(g.normal.map(|x| x / length));
                b.params.push(g.confidence);
            } else {
                b.params.extend([0.; 4]);
            }
        }
        let mut error = 0.;
        let shapes = b.build_with_outputs(SheetOp::FitCurved, None, Some(&mut error), None)?;
        data.max_point_error_mm = Some(error);
        Ok(shapes)
    }
}

impl MeshFitCurvedSurface {
    fn fit(&mut self, scene: &Scene, data: &mut PreviewData) -> Result<Vec<Shape>> {
        let smoothing = self.smoothing.unwrap_or(0.);
        if !(0.0..=100.0).contains(&smoothing) {
            return Err(invalid("Smoothing must be between 0 and 100 percent"));
        }
        if self.lines.is_empty() {
            return Err(invalid("Complete at least one guide line"));
        }
        let offset = self.offset.as_mut().map(|v| v.resolve_in_scene(scene, scene.data.units.length)).transpose()?.unwrap_or(0.);
        let radial = matches!(self.offset_mode, Some(MeshFitOffsetMode::Radial));
        let mut b = SheetBuilder::default();
        let mut uses = vec![0; self.nodes.len()];
        for line in &self.lines {
            if line.len() < 2 {
                return Err(invalid("A guide needs at least two points"));
            }
            let mut seen = std::collections::HashSet::new();
            for (i, &id) in line.iter().enumerate() {
                let node = self.nodes.get(id).ok_or_else(|| invalid("Unknown guide point"))?;
                if !seen.insert(id) {
                    return Err(invalid("A guide cannot visit the same point twice"));
                }
                if i > 0 && i+1 < line.len() && matches!(node, MeshGuideNode::Boundary {..}) {
                    return Err(invalid("Only guide endpoints may lie on the boundary"));
                }
                uses[id] += 1;
            }
        }
        let network = matches!(self.method, Some(MeshFitMethod::CurveNetwork));
        let origins = self.slide_origins.as_deref().unwrap_or_default();
        if self.straighten.is_some() || !origins.is_empty() {
            if !network || radial && offset != 0. {
                return Err(invalid("Straighten requires Curve network without radial displacement"));
            }
            if let Some((line, amount)) = self.straighten {
                if self.lines.get(line).is_none_or(|x| x.len()<4) || !(0.0..=100.0).contains(&amount) {
                    return Err(invalid("Choose a guide with at least two interior picks and an amount from 0 to 100"));
                }
            }
            let mut seen = std::collections::HashSet::new();
            for &(i, j, point) in origins {
                if self.lines.get(i).is_none_or(|l| j==0 || j>=l.len()-1)
                    || !seen.insert((i,j)) || point.iter().any(|x| !x.is_finite()) {
                    return Err(invalid("Invalid crossing guide source pick"));
                }
            }
        }
        let extra = self.additional_boundaries.as_deref_mut().unwrap_or_default();
        if !extra.is_empty() && !network {
            return Err(invalid("Multiple boundaries require Curve network"));
        }
        // Flatten only for the kernel. Saved anchors and references stay local to each loop.
        let mut starts = vec![0];
        for rim in std::iter::once(&self.boundary).chain(extra.iter()) {
            if rim.len() < 3 {
                return Err(invalid("Pick at least three points on each boundary"));
            }
            starts.push(starts.last().unwrap() + rim.len());
        }
        // Parallel slices of original edges and sheets keep the supporting
        // faces available for differential constraints and trial sewing.
        let mut links = vec![];
        for (segment, marker) in self.boundary.iter_mut().chain(extra.iter_mut().flatten()).enumerate() {
            let Some(link) = &mut marker.edge_to_next else { continue };
            if !network || offset != 0. {
                return Err(invalid("Linked surface edges require Curve network and zero offset"));
            }
            let shape = scene.construction_curve(&mut link.curve)?;
            let ConstructionCurve::Edge { faces, .. } = &link.curve else {
                return Err(invalid("Select a free edge of a surface"));
            };
            let [support] = faces.as_slice() else {
                return Err(invalid("Select a free edge of a surface"));
            };
            let (body, _) = scene.resolve_face(support)?;
            if body.shape.is_solid() {
                return Err(invalid("Select a free edge of a surface"));
            }
            b.edges.push(shape);
            b.bodies.push(body.shape.clone());
            let order = match link.continuity.unwrap_or(LoftContinuity::G1) {
                LoftContinuity::G0 => 0., LoftContinuity::G1 => 1., LoftContinuity::G2 => 2.,
            };
            links.extend([segment as f64, u8::from(link.reversed) as f64, order]);
        }
        if network {
            for line in &self.lines {
                for id in [line[0], line[line.len()-1]] {
                    if matches!(self.nodes[id], MeshGuideNode::Boundary { .. }) {
                        if uses[id] != 1 {
                            return Err(invalid("Choose distinct boundary endpoints for each guide"));
                        }
                    } else if uses[id] < 2 {
                        return Err(invalid("End each guide on the boundary or at a shared fit point"));
                    }
                }
            }
            if matches!(self.continuity, Some(LoftContinuity::G2)) {
                return Err(invalid("Choose G0 or G1 for the guide"));
            }
        } else if self.continuity.is_some() {
            return Err(invalid("Guide continuity requires Curve network"));
        }
        // Pack unique mesh picks first. A shared point has a single positional
        // constraint and a single vote in the centroid, regardless of valence.
        let mut picks = vec![];
        let mut anchors = vec![];
        let mut indices = vec![0; self.nodes.len()];
        let mut flags = vec![];
        let relax = !network && !self.preserve_points.unwrap_or(true) && smoothing > 0.;
        for (i, node) in self.nodes.iter().enumerate() {
            if uses[i] == 0 { return Err(invalid("Unconnected guide point")); }
            match *node {
                MeshGuideNode::Point { position, sharp } => {
                    indices[i] = picks.len();
                    picks.push(position);
                    flags.extend([u8::from(sharp) as f64, u8::from(relax && uses[i] == 1) as f64]);
                }
                MeshGuideNode::Boundary { boundary_index, segment, parameter } => {
                    let rim = boundary_index.unwrap_or(0);
                    if rim >= starts.len()-1 || segment >= starts[rim+1]-starts[rim] || !(0.0..=1.0).contains(&parameter) {
                        return Err(invalid("Invalid location on the boundary"));
                    }
                    anchors.push((i, starts[rim]+segment, parameter));
                }
            }
        }
        let combined;
        let rim = if extra.is_empty() { &self.boundary } else {
            combined = self.boundary.iter().chain(extra.iter().flatten()).cloned().collect();
            &combined
        };
        fit_boundary(&mut b, rim, &picks, false, None, if radial { offset } else { 0. }, 1e-5)?;
        b.params.extend([smoothing / 100., if radial { 0. } else { offset }]);
        b.params.extend(flags);
        for (j, (id, segment, t)) in anchors.into_iter().enumerate() {
            indices[id] = picks.len() + j;
            b.params.extend([segment as f64, t]);
        }
        for line in &self.lines {
            b.paths.push(line.len() as i32);
            b.slots.extend(line.iter().map(|&id| indices[id]));
        }
        let mut error = 0.;
        let op = if network {
            b.params.push(if matches!(self.continuity, Some(LoftContinuity::G0)) { 0. } else { 1. });
            b.params.extend(starts[1..starts.len()-1].iter().map(|&i| i as f64));
            if self.straighten.is_some() || !origins.is_empty() {
                let (line, amount) = self.straighten.unwrap_or((self.lines.len(), 0.));
                b.params.extend([-1., line as f64, amount/100.]);
                for &(i,j,point) in origins {
                    b.params.extend([i as f64, j as f64]);
                    b.params.extend(point);
                }
            }
            b.params.extend(links);
            SheetOp::FitGuide
        } else {
            SheetOp::FitNetwork
        };
        let shapes = b.build_with_guides(op, None, Some(&mut error), Some(&mut data.fit_diagnostics),
            data.guides.as_mut().map(|g| (&mut g.cache, &mut g.output, g.send_all)))?;
        data.max_point_error_mm = Some(error);
        Ok(shapes)
    }
}

surface_command!(SurfacePatch, i, s, b, src, {
    if i.boundary.is_none() && (i.conditions.is_some() || i.interior_points.is_some() || i.guides.is_some()) {
        return Err(invalid("Edge conditions, points and guides require a boundary"));
    }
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
            if let Some(rows) = &i.conditions {
                if rows.len() != p.curves.len() {
                    return Err(invalid("Provide one Patch condition per boundary edge"));
                }
                if i.continuity.is_some() || i.supports.is_some() {
                    return Err(invalid("Choose individual edge conditions or a single boundary continuity"));
                }
            }
            // One order per input curve, then XYZ constraints. Only smooth
            // edges consume a support, in the same original selection order.
            for (index, curve) in p.curves.iter().enumerate() {
                let row = i.conditions.as_ref().map(|rows| &rows[index]);
                let order = row.map(|r| r.continuity).or(i.continuity).unwrap_or(LoftContinuity::G0);
                let error = |reason: &str| {
                    let mut e = invalid(&format!("Patch edge {} {reason}", index + 1));
                    e.patch_issues = Some(vec![PatchIssue::Support { edges: vec![index] }]);
                    e
                };
                let chosen = row.and_then(|r| r.support.as_ref());
                let level = match order {
                    LoftContinuity::G0 => 0.,
                    LoftContinuity::G1 => 1.,
                    LoftContinuity::G2 => 2.,
                };
                b.params.push(level);
                if level == 0. {
                    if chosen.is_some() { return Err(error("does not need a support at G0")); }
                    continue;
                }
                let ConstructionCurve::Edge { faces, .. } = curve else {
                    return Err(error("needs a body edge for G1 or G2"));
                };
                let (body, slot) = if let Some(face) = chosen {
                    s.resolve_face(face)?
                } else if row.is_some() {
                    let [face] = faces.as_slice() else {
                        return Err(error("needs an adjoining support face"));
                    };
                    s.resolve_face(face)?
                } else {
                    // Legacy support lists are unordered. Preserve first-match selection.
                    let mut found = None;
                    for face in i.supports.iter().flatten() {
                        let (body, slot) = s.resolve_face(face)?;
                        if faces.iter().any(|f| s.resolve_face(f).is_ok_and(|(b, k)|
                            b.reference == body.reference && k == slot)) {
                            found = Some((body, slot));
                            break;
                        }
                    }
                    found.ok_or_else(|| error("needs an adjoining support face"))?
                };
                b.bodies.push(body.shape.clone());
                b.slots.push(slot);
            }
            for point in i.points.iter().flatten() {
                b.params.extend(point);
            }
            for point in i.interior_points.iter_mut().flatten() {
                b.params.extend(s.construction_point(point)?);
            }
            for guide in i.guides.iter_mut().flatten() {
                path(s, &mut b, guide)?;
            }
            SheetOp::Patch
        }
        _ => return Err(invalid("Choose one boundary or control grid")),
    }
});
// Keep the exact trimmed loops as separate paths, including interior boundaries.
fn profile_boundaries(scene: &Scene, b: &mut SheetBuilder, curves: &mut Option<ConstructionPath>,
                      regions: &[RegionRef], faces: &[FaceRef], planar: bool) -> Result<Option<[f64; 3]>> {
    let mut normal = None;
    if let Some(chain) = curves {
        path(scene, b, chain)?;
        normal = chain.curves.iter().find_map(|c| match c {
            ConstructionCurve::Sketch { curve } => scene.sketches.get(&curve.sketch_id).map(|k| k.frame.normal),
            _ => None,
        });
    }
    let mut seen = std::collections::BTreeSet::new();
    for region in regions {
        let sketch = scene.sketches.get(&region.sketch_id)
            .filter(|s| s.data.completed && region.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select a region in a completed sketch"))?;
        if !seen.insert((&region.sketch_id, &region.id)) { return Err(invalid("Duplicate profile region")); }
        normal.get_or_insert(sketch.frame.normal);
        let crate::sketch::Boundary::Profile(profile) = sketch.profile(region)?;
        let edges = profile.shape.revolve_boundary(None)?;
        b.paths.push(edges.len() as i32);
        b.edges.extend(edges);
    }
    let mut seen = std::collections::BTreeSet::new();
    for face in faces {
        let (body, slot) = scene.resolve_face(face)?;
        if !seen.insert((&body.reference.id, slot)) { return Err(invalid("Duplicate profile face")); }
        if planar { normal.get_or_insert(body.shape.face_frame(slot)?.normal); }
        let edges = body.shape.revolve_boundary(Some(slot))?;
        b.paths.push(edges.len() as i32);
        b.edges.extend(edges);
    }
    Ok(normal)
}

surface_command!(SurfaceExtrude, i, s, b, src, {
    let normal = profile_boundaries(s, &mut b, &mut i.profile, &i.regions, &i.faces, true)?;
    if b.edges.is_empty() { return Err(invalid("Select an extrusion profile")); }
    let normal = match i.normal_from {
        Some(ExtrudeNormalSource::Face) => {
            let (body, slot) = s.resolve_face(i.faces.first().ok_or_else(|| invalid("Missing profile face"))?)?;
            Some(body.shape.face_frame(slot)?.normal)
        }
        Some(ExtrudeNormalSource::Region) => {
            let region = i.regions.first().ok_or_else(|| invalid("Missing profile region"))?;
            Some(s.sketches[&region.sketch_id].frame.normal)
        }
        None => normal,
    };
    let dir = i.direction.or(normal).ok_or_else(|| invalid("Set an extrusion direction"))?;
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
        profile_boundaries(scene, &mut b, &mut input.profile, &input.regions, &input.faces, false)?;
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

impl SurfaceSweep {
    fn build_sweep(self, s: &Scene, op: SheetOp) -> Result<ProposedChanges> {
        let mut i = self.bind_references(s)?;
        i.draft = None;
        let mut b = SheetBuilder::default();
        if i.parameters.is_none() && i.additional_profiles.is_empty() && matches!(i.profile, SurfaceSweepProfile::Curves(_)) {
            let SurfaceSweepProfile::Curves(profile) = &mut i.profile else { unreachable!() };
            path(s, &mut b, profile)?;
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
        } else {
            use crate::solid::sweep::{add_station, end_scale, resolve_profile, sweep_options};
            if i.fixed.is_some() || i.guide.is_some() || i.scale.is_some() {
                return Err(invalid("Use Sweep parameters without legacy fixed, guide or scale fields"));
            }
            let p = i.parameters.get_or_insert_with(Default::default);
            path(s, &mut b, &mut i.path)?;
            // Paths 0 and 1 are spine and guide. Each subsequent path is a
            // profile, with a zero count for a face from the bodies array.
            b.paths.push(0);
            let mut extra = i.additional_profiles.iter().cloned().map(SurfaceSweepProfile::Profile).collect::<Vec<_>>();
            let mut profiles = vec![&mut i.profile];
            b.params.push(0.);
            if let Some(SurfaceSweepSection::Sections { sections }) = &mut p.section {
                if !extra.is_empty() { return Err(invalid("Choose one profile per section")); }
                if sections.is_empty() { return Err(invalid("Select a final section at 100 percent")); }
                for station in sections {
                    add_station(s, &mut b.params, &mut station.percentage)?;
                    profiles.push(&mut station.profile);
                }
                if (b.params.last().unwrap() - 100.).abs() > 1e-9 {
                    return Err(invalid("The final section must be at 100 percent"));
                }
            }
            // Parallel profiles all start at station zero. Later stations are strictly increasing.
            let batch = !extra.is_empty();
            b.params.extend(extra.iter().map(|_| 0.));
            profiles.extend(extra.iter_mut());
            let mut seen = std::collections::BTreeSet::new();
            for profile in profiles {
                let frame = match profile {
                    SurfaceSweepProfile::Curves(chain) => {
                        path(s, &mut b, chain)?;
                        match chain.curves.first() {
                            Some(ConstructionCurve::Sketch { curve }) if chain.curves.iter().all(|c|
                                matches!(c, ConstructionCurve::Sketch {curve: r} if r.sketch_id == curve.sketch_id)) =>
                                s.sketches.get(&curve.sketch_id).map(|sketch| sketch.frame),
                            _ => None,
                        }
                    }
                    SurfaceSweepProfile::Profile(reference) => {
                        if batch && !seen.insert(serde_json::to_string(reference).unwrap()) {
                            return Err(invalid("Select distinct Sweep profiles"));
                        }
                        let (shape, slot, frame) = resolve_profile(s, reference)?;
                        b.paths.push(0);
                        b.bodies.push(shape);
                        b.slots.push(slot.unwrap_or(usize::MAX));
                        Some(frame)
                    }
                };
                // Preserve the sketch axes even for an isolated straight line.
                if let Some(f) = frame { b.params.extend([f.origin, f.u, f.normal].concat()); }
                else { b.params.extend([0.; 9]); }
            }
            let scaling = matches!(p.section, Some(SurfaceSweepSection::Scale { .. }));
            let (mut options, guide, supports) = sweep_options(s, PlaneFrame::builtin(Plane::Xy), i.path.reverse,
                &mut p.orientation, &mut p.placement, p.transition, scaling)?;
            if matches!(p.orientation, SweepOrientation::FixedFrame { frame: None }) {
                options.frame = [0.; 12]; // use the first section plane in OCCT
            }
            if options.contact == 2 && !batch && b.paths.len() > 3 {
                return Err(invalid("Guide contact on border requires a single section"));
            }
            if let Some(SurfaceSweepSection::Scale { end_percent }) = &mut p.section {
                options.end_scale = end_scale(s, end_percent)?;
            }
            b.paths[1] = guide.len() as i32;
            b.edges.splice(i.path.curves.len()..i.path.curves.len(), guide);
            for (shape, slot) in supports {
                b.bodies.push(shape.clone());
                b.slots.push(slot);
            }
            b.sweep = Some(options);
        }
        finish(i.operation(), b.build(op)?, vec![])
    }
}

impl ModelingCommand for SurfaceSweep {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn provisional(&self) -> bool {
        self.draft == Some(true)
    }
    fn operation(mut self) -> Operation {
        self.draft = None;
        Operation::SurfaceSweep { inputs: Box::new(self) }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.build_sweep(scene, SheetOp::Sweep)
    }
    fn evaluate_preview(self, scene: &Scene, _: &mut PreviewData) -> Result<ProposedChanges> {
        let op = if self.provisional() { SheetOp::SweepDraft } else { SheetOp::Sweep };
        self.build_sweep(scene, op)
    }
}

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
        let count = input.sections.len();
        let mut tips = [[0.; 3]; 2];
        let mut strengths = vec![1.; count];
        for (i, section) in input.sections.iter_mut().enumerate() {
            if let SurfaceLoftSection::Profile { strength: Some(value), continuity, .. }
                | SurfaceLoftSection::Curves { strength: Some(value), continuity, .. } = section {
                strengths[i] = crate::solid::loft::resolve_strength(scene, value,
                    matches!(continuity, Some(LoftContinuity::G1 | LoftContinuity::G2)))?;
            }
            match section {
                SurfaceLoftSection::Point { point, anchor } => {
                    crate::solid::loft::resolve_tip(scene, point, anchor, i, count, &mut tips)?;
                    paths.push(i32::MIN);
                }
                SurfaceLoftSection::Profile { profile, .. } => {
                    let (shape, slot, _) = crate::solid::sweep::resolve_profile(scene, profile)?;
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
        if profiles.is_empty() {
            return Err(invalid("Loft needs at least one curve or profile section"));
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
            SurfaceLoftSection::Point { .. } => (None, Some(LoftContinuity::G0), &[][..]),
            SurfaceLoftSection::Profile { offset, continuity, points, .. } => (*offset, *continuity, points.as_slice()),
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
        let (shape, connections) = Shape::loft(&profiles, &rows, false, &paths, &strengths, &tips, &rails,
            input.smooth.unwrap_or(false), modes, walls)?;
        finish(Operation::SurfaceLoft { inputs: Box::new(input), connections }, vec![shape], vec![])
    }
}

const STITCH_TOLERANCE: f64 = 1e-6;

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
        .unwrap_or(STITCH_TOLERANCE);
    if tol <= 0. {
        return Err(invalid("Use a positive tolerance"));
    }
    b.params.push(tol);
    SheetOp::Stitch
});
surface_command!(SurfaceUnstitch, i, s, b, src, {
    if !i.edges.is_empty() {
        if !i.faces.is_empty() || i.keep_connected.is_some() {
            return Err(invalid("Choose either faces or shared edges to unstitch"));
        }
        for curve in &mut i.edges {
            if !matches!(curve, ConstructionCurve::Edge { .. }) {
                return Err(invalid("Select shared body edges"));
            }
            let shape = s.construction_curve(curve)?;
            let ConstructionCurve::Edge { faces, .. } = curve else { unreachable!() };
            if faces.len() != 2 {
                return Err(invalid("Select an edge shared by two different faces"));
            }
            let (body, _) = s.resolve_face(&faces[0])?;
            if src.is_empty() {
                src.push(body);
                b.bodies.push(body.shape.clone());
            }
            if src[0].reference != body.reference {
                return Err(invalid("Select shared edges of one body"));
            }
            b.edges.push(shape);
        }
        b.paths.push(b.edges.len() as i32);
    } else if i.faces.is_empty() {
        return Err(invalid("Select faces or shared edges to detach"));
    }
    b.params.push(if i.keep_connected.unwrap_or(false) { 1. } else { 0. });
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

impl ModelingCommand for SurfaceReverseNormals {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::SurfaceReverseNormals { inputs: Box::new(self) }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let input = self.bind_references(scene)?;
        let refs = match &input.body {
            Some(body) if input.bodies.is_empty() => std::slice::from_ref(body),
            Some(_) => return Err(invalid("Specify body or bodies, not both")),
            None => input.bodies.as_slice(),
        };
        if refs.is_empty() {
            return Err(invalid("Select surfaces to reverse"));
        }
        let mut seen = std::collections::HashSet::new();
        let mut sources = Vec::with_capacity(refs.len());
        for r in refs {
            if !seen.insert(&r.id) {
                return Err(invalid("Duplicate surface"));
            }
            sources.push(sheet(scene, r)?);
        }
        let flips = if input.mode == Some(SurfaceNormalsMode::Consistent) {
            if refs.len() < 2 {
                return Err(invalid("Select at least two adjoining surfaces"));
            }
            let reference = input.reference.as_ref().unwrap_or(&refs[0]);
            let index = refs.iter().position(|r| r == reference)
                .ok_or_else(|| invalid("Choose a reference from the selected surfaces"))?;
            let group = SheetBuilder {
                bodies: sources.iter().map(|body| body.shape.clone()).collect(),
                ..Default::default()
            };
            let mut flips = group.orientation(index, STITCH_TOLERANCE)?;
            if input.flip.unwrap_or(false) {
                for flag in &mut flips {
                    *flag ^= 1;
                }
            }
            flips
        } else {
            if input.reference.is_some() || input.flip.is_some() {
                return Err(invalid("Reference and group flip require Make consistent"));
            }
            vec![1; refs.len()]
        };
        let mut changes = ProposedChanges {
            operation: input.operation(), created: vec![], updated: vec![], removed: vec![],
            intersection: None, pattern_tools: vec![],
        };
        for (body, flip) in sources.into_iter().zip(flips) {
            if flip == 0 {
                continue;
            }
            let builder = SheetBuilder { bodies: vec![body.shape.clone()], ..Default::default() };
            let part = finish(changes.operation.clone(), builder.build(SheetOp::Reverse)?, vec![body])?;
            changes.updated.extend(part.updated);
        }
        Ok(changes)
    }
}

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
    if let Some(cutters) = &mut i.cutters {
        if cutters.is_empty() {
            return Err(invalid("Select at least one Trim cutter"));
        }
        if i.boundary.is_some() || i.cutter.is_some() || i.inside.is_some() || i.keep.is_some() {
            return Err(invalid("Use cutters or a single legacy Trim input"));
        }
        let regions = i.regions.as_deref().unwrap_or_default();
        let mode = i.mode.unwrap_or(SurfaceTrimMode::Remove);
        if mode == SurfaceTrimMode::Both && !regions.is_empty() {
            return Err(invalid("Keep both sides does not take region picks"));
        }
        if mode != SurfaceTrimMode::Both && regions.is_empty() {
            return Err(invalid("Select at least one trim region"));
        }
        // Values 0 and 1 retain the legacy encoding. The new modes are
        // followed by a normal per sketch path and then the region picks.
        b.params.push(match mode {
            SurfaceTrimMode::Both => 2.,
            SurfaceTrimMode::Keep => 3.,
            SurfaceTrimMode::Remove => 4.,
        });
        // The native tool list groups bodies before projected paths.
        b.slots.extend(cutters.iter().enumerate().filter_map(|(i, c)|
            matches!(c, SurfaceTrimCutter::Surface { .. }).then_some(i)));
        for (index, cutter) in cutters.iter_mut().enumerate() {
            match cutter {
                SurfaceTrimCutter::Surface { body } => {
                    if body == &i.body {
                        return Err(invalid("The target surface cannot also be a cutter"));
                    }
                    b.bodies.push(sheet(s, body)?.shape.clone());
                }
                SurfaceTrimCutter::Sketch { path: chain } => {
                    let bad = || invalid(&format!("Trim cutter {} needs curves from one planar sketch", index + 1));
                    let Some(ConstructionCurve::Sketch { curve }) = chain.curves.first() else {
                        return Err(bad());
                    };
                    if chain.curves.iter().any(|c| !matches!(c, ConstructionCurve::Sketch {curve: other}
                        if other.sketch_id == curve.sketch_id)) {
                        return Err(bad());
                    }
                    let sketch = s.sketches.get(&curve.sketch_id).ok_or_else(bad)?;
                    b.slots.push(index);
                    b.params.extend(sketch.frame.normal);
                    path(s, &mut b, chain)?;
                }
            }
        }
        for point in regions {
            b.params.extend(point);
        }
    } else {
        if i.mode.is_some() || i.regions.is_some() {
            return Err(invalid("Select Trim cutters for region selection"));
        }
        match (&i.cutter, &mut i.boundary) {
            (Some(r), None) if r != &i.body => b.bodies.push(sheet(s, r)?.shape.clone()),
            (None, Some(p)) => path(s, &mut b, p)?,
            _ => return Err(invalid("Select one cutting surface or closed boundary")),
        }
        b.params.push(i.inside.unwrap_or(false) as u8 as f64);
        if let Some(pt) = i.keep {
            b.params.extend(pt);
        }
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
        let curves = match (&mut input.edge, &mut input.edges) {
            (Some(edge), None) => std::slice::from_mut(edge),
            (None, Some(edges)) if !edges.is_empty() => edges.as_mut_slice(),
            _ => return Err(invalid("Select one free edge or a connected chain of free edges")),
        };
        let loop_pick = input.entire_loop.unwrap_or(false);
        if loop_pick && curves.len() != 1 {
            return Err(invalid("Select one edge to extend its entire boundary loop"));
        }
        let ConstructionCurve::Edge { edge, .. } = &curves[0] else {
            return Err(invalid("Select a free edge"));
        };
        let body = sheet(scene, &BodyRef {
            scene_id: edge.scene_id.clone(),
            id: edge.body_id.clone(),
        })?;
        let mut b = SheetBuilder::default();
        b.bodies.push(body.shape.clone());
        b.paths.push(curves.len() as i32);
        for curve in curves {
            if !matches!(curve, ConstructionCurve::Edge { edge, .. } if edge.body_id == body.reference.id) {
                return Err(invalid("Select connected free edges on one surface"));
            }
            b.edges.push(scene.construction_curve(curve)?);
        }
        let distance = match (&mut input.distance, &input.target) {
            (Some(d), None) => d.resolve_in_scene(scene, scene.data.units.length)?,
            (None, Some(_)) => 0.,
            _ => return Err(invalid("Choose either an extension distance or a target")),
        };
        // Slots encode loop selection, extent, and an optional limiting face.
        b.slots.push(usize::from(loop_pick));
        match &input.target {
            None => b.slots.push(0),
            Some(SurfaceExtendTarget::Plane(plane)) => {
                let frame = scene.plane(plane)?.frame;
                b.slots.push(1);
                b.params.extend(frame.origin);
                b.params.extend(frame.normal);
            }
            Some(target) => {
                let limit = match target {
                    SurfaceExtendTarget::Face(face) => {
                        let (owner, slot) = scene.resolve_face(face)?;
                        b.slots.extend([2, slot]);
                        owner
                    }
                    SurfaceExtendTarget::Body(r) => {
                        b.slots.push(3);
                        scene.bodies.get(&r.id).filter(|b| b.reference == *r)
                            .ok_or_else(|| invalid("Select a target body in the active part"))?
                    }
                    SurfaceExtendTarget::Plane(_) => unreachable!(),
                };
                if limit.reference == body.reference {
                    return Err(invalid("Select a different surface or solid as the target"));
                }
                b.bodies.push(limit.shape.clone());
            }
        }
        let mode = match input.mode {
            None | Some(SurfaceExtendMode::Natural) => 0.,
            Some(SurfaceExtendMode::Straight) => 1.,
            Some(SurfaceExtendMode::Tangent) => 2.,
        };
        b.params.extend([distance, mode]);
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
        let show_handle = input.target.is_none();
        let mut resolved = Vec::new();
        let shapes = b.build_with_outputs(SheetOp::Extend, Some((&mut handle, &mut resolved)), None, None)?;
        data.extend_edges = Some(resolved);
        if show_handle {
            let [x, y, z, dx, dy, dz] = handle;
            data.extend_handle = Some(AxisGeometry { origin: [x, y, z], direction: [dx, dy, dz] });
        }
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
        if c.normal.is_some() && (c.x.is_some() || c.y.is_some() || c.z.is_some()) {
            return Err(invalid("Choose either XYZ or normal movement"));
        }
        b.params.extend([c.u as f64, c.v as f64]);
        for x in [&mut c.x, &mut c.y, &mut c.z, &mut c.normal] {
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
        if let Some(soft) = &c.soft_selection {
            if !(1..=64).contains(&soft.radius) {
                return Err(invalid("Choose a radius from 1 to 64 grid steps"));
            }
            b.params.extend([soft.radius as f64, if matches!(soft.falloff, SurfaceFalloff::Smooth) { 1. } else { 0. }]);
        } else {
            b.params.extend([0., 0.]);
        }
        if let Some(smooth) = &c.smoothing {
            if !(0.0..=100.0).contains(&smooth.strength) || !(1..=64).contains(&smooth.passes) {
                return Err(invalid("Choose a smoothing strength of 0 to 100% and 1 to 64 passes"));
            }
            b.params.extend([
                smooth.strength / 100.,
                smooth.passes as f64,
                if smooth.preserve_boundary.unwrap_or(true) { 1. } else { 0. },
            ]);
        } else {
            b.params.extend([0., 0., 0.]);
        }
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
