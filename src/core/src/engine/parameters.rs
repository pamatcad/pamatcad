use super::*;
use crate::formula::{Expression, FormulaEvaluator, Quantity};
use std::collections::BTreeSet;

fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

// Rewrite whole reference tokens, never substrings of names or numeric literals.
fn rewrite_symbols(source: &str, mut replace: impl FnMut(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = source;
    let mut operand = true;
    let mut condition_start = false;
    while !rest.is_empty() {
        let first = rest.chars().next().unwrap();
        if first.is_ascii_alphabetic() || first == '_' {
            let mut brackets = 0i32;
            let mut end = 0;
            for (i, c) in rest.char_indices() {
                if c == '[' {
                    brackets += 1;
                }
                if c == ']' {
                    brackets -= 1;
                }
                if brackets == 0 && !(c.is_alphanumeric() || matches!(c, '_' | '.' | ']')) {
                    break;
                }
                end = i + c.len_utf8();
            }
            let token = &rest[..end];
            let after = &rest[end..];
            let logical = (!operand && matches!(token, "and" | "or"))
                || (condition_start && token == "not" && crate::formula::is_negation(after));
            let call = token == "if" && after.trim_start().starts_with('(');
            out.push_str(&if operand && !logical && !call {
                replace(token).unwrap_or_else(|| token.into())
            } else {
                token.into()
            });
            rest = after;
            operand = logical;
            condition_start = logical || call;
        } else if first.is_ascii_digit() || first == '.' {
            let bytes = rest.as_bytes();
            let mut end = bytes
                .iter()
                .take_while(|c| c.is_ascii_digit() || **c == b'.')
                .count();
            if matches!(bytes.get(end), Some(b'e' | b'E')) {
                end += 1;
                if matches!(bytes.get(end), Some(b'+' | b'-')) {
                    end += 1;
                }
                end += bytes[end..]
                    .iter()
                    .take_while(|c| c.is_ascii_digit())
                    .count();
            }
            out.push_str(&rest[..end]);
            rest = &rest[end..];
            operand = false;
            condition_start = false;
        } else {
            out.push(first);
            rest = &rest[first.len_utf8()..];
            if first != '(' && !first.is_whitespace() {
                condition_start = false;
            }
            if matches!(first, '+' | '-' | '*' | '/' | '(' | ',' | '<' | '>' | '=') {
                operand = true;
            } else if first == ')' {
                operand = false;
            }
        }
    }
    out
}
fn literal(parameter: &DocumentParameter) -> String {
    let unit = serde_json::to_value(parameter.unit).unwrap();
    let suffix = unit.as_str().unwrap();
    if suffix == "scalar" {
        format!("({})", parameter.computed.value)
    } else {
        format!("({} {suffix})", parameter.computed.value)
    }
}
fn rewrite_formula<U: Clone>(
    formula: &mut Formula<U>,
    bindings: Option<&mut BTreeMap<String, FormulaValueRef>>,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    let mut refs: BTreeMap<String, FormulaValueRef> =
        bindings.as_deref().cloned().unwrap_or_default();
    if let Formula::Evaluated(value) = formula {
        refs.extend(
            value
                .references
                .iter()
                .map(|r| (r.symbol().into(), r.reference())),
        );
    }
    let source = match formula {
        Formula::Expression(s) => s,
        Formula::Evaluated(e) => &mut e.expression,
        Formula::Number(_) => return,
    };
    let mut rebound = refs.clone();
    *source = rewrite_symbols(source, |symbol| {
        let id = match refs.get(symbol) {
            Some(FormulaValueRef::Parameter(r)) => Some(r.parameter_id.clone()),
            Some(_) => None,
            None => old
                .values()
                .find(|p| p.name == symbol || format!("parameters[{}]", p.name) == symbol)
                .map(|p| p.id.clone()),
        }?;
        let previous = old.get(&id)?;
        let replacement = next.get(&id).map_or_else(
            || literal(previous),
            |p| {
                if symbol.starts_with("parameters[") {
                    format!("parameters[{}]", p.name)
                } else {
                    p.name.clone()
                }
            },
        );
        if let Some(reference) = rebound.remove(symbol) {
            if next.contains_key(&id) {
                rebound.insert(replacement.clone(), reference);
            }
        }
        Some(replacement)
    });
    if let Formula::Evaluated(e) = formula {
        e.references = rebound
            .iter()
            .map(|(symbol, r)| FormulaReference::new(symbol.clone(), r.clone()))
            .collect();
    }
    if let Some(bindings) = bindings {
        *bindings = rebound;
    }
}
fn rewrite_sketch(
    sketch: &mut Sketch,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    for d in sketch.dimensions.values_mut() {
        if let Some(formula) = &mut d.parameters.value {
            rewrite_formula(formula, sketch.bindings.get_mut(&d.id), old, next);
        }
        d.dependencies.retain(|r| match r {
            FormulaValueRef::Parameter(p) => next.contains_key(&p.parameter_id),
            _ => true,
        });
    }
    for text in sketch.texts.values_mut() {
        rewrite_formula(&mut text.parameters.size, None, old, next);
    }
    for offset in sketch.offsets.values_mut() {
        rewrite_formula(&mut offset.distance1, None, old, next);
        if let Some(formula) = &mut offset.distance2 {
            rewrite_formula(formula, None, old, next);
        }
    }
    for pattern in sketch.patterns.values_mut() {
        for f in pattern.parameters.counts_mut() {rewrite_formula(f,None,old,next);}
        for f in pattern.parameters.lengths_mut() {rewrite_formula(f,None,old,next);}
        for f in pattern.parameters.angles_mut() {rewrite_formula(f,None,old,next);}
    }
    if let Some(saved) = &mut sketch.saved {
        rewrite_sketch(saved, old, next);
    }
}
fn rewrite_cam<U: Clone>(
    f: &mut Formula<U>,
    name: &str,
    usage: &mut BTreeMap<String, BTreeSet<String>>,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    if let Formula::Evaluated(e) = f {
        for r in &e.references {
            if let FormulaReference::Parameter { parameter, .. } = r {
                usage.entry(parameter.parameter_id.clone()).or_default().insert(name.to_string());
            }
        }
    }
    rewrite_formula(f, None, old, next);
}

fn rewrite_operation(
    operation: &mut Operation,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    macro_rules! rewrite_regions {
        ($i:ident $(, $angle:ident)*) => {{
            if let Some(f) = &mut $i.tolerance_mm { rewrite_formula(f, None, old, next); }
            $(if let Some(f) = &mut $i.$angle { rewrite_formula(f, None, old, next); })*
            return;
        }};
    }
    match operation {
        Operation::AssemblyJoint { inputs, .. } => {
            if let Some(value) = &mut inputs.offset { rewrite_formula(value,None,old,next); }
            if let Some(value) = &mut inputs.rotation { rewrite_formula(value,None,old,next); }
            if let Some(value) = &mut inputs.max_swing { rewrite_formula(value,None,old,next); }
            if let Some(f)=inputs.collision.as_mut().and_then(|c|c.clearance.as_mut()) { rewrite_formula(f,None,old,next); }
            if let Some(c) = &mut inputs.coordinates {
                for q in [&mut c.x,&mut c.y,&mut c.z].into_iter().flatten() {
                    for f in [&mut q.initial,&mut q.min,&mut q.max,&mut q.home,&mut q.lock].into_iter().flatten() { rewrite_formula(f,None,old,next); }
                }
                for q in [&mut c.rx,&mut c.ry,&mut c.rz].into_iter().flatten() {
                    for f in [&mut q.initial,&mut q.min,&mut q.max,&mut q.home,&mut q.lock].into_iter().flatten() { rewrite_formula(f,None,old,next); }
                }
            }
            return;
        }
        Operation::AssemblyMotionLink { inputs, .. } => {
            rewrite_formula(&mut inputs.ratio, None, old, next);
            if let Some(f) = &mut inputs.phase { rewrite_formula(f, None, old, next); }
            return;
        }
        Operation::AssemblyGuidedChain { inputs, .. } => {
            rewrite_formula(&mut inputs.pitch, None, old, next);
            rewrite_formula(&mut inputs.teeth, None, old, next);
            if let Some(f) = &mut inputs.phase { rewrite_formula(f, None, old, next); }
            if let Some(f) = &mut inputs.offset { rewrite_formula(f, None, old, next); }
            return;
        }
        Operation::AssemblyDrive { inputs, .. } => {
            if let Some(c) = &mut inputs.coordinates {
                for f in [&mut c.x, &mut c.y, &mut c.z].into_iter().flatten() {
                    rewrite_formula(f, None, old, next);
                }
                for f in [&mut c.rx, &mut c.ry, &mut c.rz].into_iter().flatten() {
                    rewrite_formula(f, None, old, next);
                }
            }
            if let Some(f)=&mut inputs.angle { rewrite_formula(f,None,old,next); }
            if let Some(f)=&mut inputs.distance { rewrite_formula(f,None,old,next); }
            if let Some(f)=inputs.collision.as_mut().and_then(|c|c.clearance.as_mut()) { rewrite_formula(f,None,old,next); }
            return;
        }
        Operation::AssemblyMove { inputs, .. } => {
            for f in &mut inputs.translation { rewrite_formula(f,None,old,next); }
            for f in &mut inputs.rotation { rewrite_formula(f,None,old,next); }
            if let Some(f)=inputs.collision.as_mut().and_then(|c|c.clearance.as_mut()) { rewrite_formula(f,None,old,next); }
            return;
        }
        Operation::AssemblyConstraint { inputs, .. } => {
            for value in [&mut inputs.offset, &mut inputs.min_distance, &mut inputs.max_distance].into_iter().flatten() {
                rewrite_formula(value, None, old, next);
            }
            for value in [&mut inputs.angle, &mut inputs.min_angle, &mut inputs.max_angle].into_iter().flatten() {
                rewrite_formula(value, None, old, next);
            }
            return;
        }
        Operation::MeshTessellate { inputs } => {
            if let Some(q) = &mut inputs.mesh {
                rewrite_formula(&mut q.surface_deviation_mm, None, old, next);
                rewrite_formula(&mut q.angular_deviation_degrees, None, old, next);
            }
            return;
        }
        Operation::MeshSimplify { inputs, .. } => {
            rewrite_formula(&mut inputs.feature_angle, None, old, next);
            if let Some(f) = &mut inputs.tolerance_mm { rewrite_formula(f, None, old, next); }
            return;
        }
        Operation::MeshRegions { inputs } => rewrite_regions!(inputs, angle_degrees, smoothness_angle_degrees),
        Operation::MeshGenerateRegions { inputs } => rewrite_regions!(inputs, angle_degrees, smoothness_angle_degrees),
        Operation::MeshRegenerateRegions { inputs } => rewrite_regions!(inputs, angle_degrees, smoothness_angle_degrees),
        Operation::MeshCombineRegions { inputs } => rewrite_regions!(inputs),
        Operation::MeshSplitRegion { inputs } => rewrite_regions!(inputs),
        Operation::MeshCreateRegion { inputs } => rewrite_regions!(inputs),
        Operation::MeshReassignTriangles { inputs } => rewrite_regions!(inputs),
        Operation::MeshAssignSurface { inputs } => rewrite_regions!(inputs),
        Operation::MeshRefitRegions { inputs } => rewrite_regions!(inputs),
        Operation::SurfaceExtrude {inputs} => {
            if let Some(p) = &mut inputs.parameters { rewrite_extrude(p, old, next); }
            if let Some(d) = &mut inputs.distance { rewrite_formula(d,None,old,next); }
            if let Some(angle)=&mut inputs.taper{rewrite_formula(angle,None,old,next);}
        }
        Operation::SurfaceExtend {inputs} => {
            if let Some(d) = &mut inputs.distance { rewrite_formula(d,None,old,next); }
        }
        Operation::SurfaceRevolve { inputs, .. } => {
            if let Some(angle) = &mut inputs.angle { rewrite_formula(angle, None, old, next); }
            if let Some(parameters) = &mut inputs.parameters { rewrite_revolve(parameters, old, next); }
        }
        Operation::MeshFitFlatSurface {inputs} => {
            if let Some(value) = &mut inputs.offset { rewrite_formula(value, None, old, next); }
        }
        Operation::MeshFitCurvedSurface {inputs} => {
            let offset = match inputs.as_mut() {
                CurvedSurfaceInputs::Guides(fit) => &mut fit.offset,
                CurvedSurfaceInputs::Legacy(fit) => {
                    if let Some(value) = &mut fit.tolerance { rewrite_formula(value, None, old, next); }
                    &mut fit.offset
                }
            };
            if let Some(value) = offset { rewrite_formula(value, None, old, next); }
        }
        Operation::BaseFlange { inputs } => if let Some(rule) = &mut inputs.overrides {
            for f in [&mut rule.thickness, &mut rule.radius, &mut rule.gap, &mut rule.relief_width, &mut rule.relief_depth].into_iter().flatten() {
                rewrite_formula(f,None,old,next);
            }
            if let Some(k) = &mut rule.k_factor { rewrite_formula(k,None,old,next); }
        },
        Operation::EdgeFlange { inputs } => {
            rewrite_formula(&mut inputs.length,None,old,next);
            if let Some(k)=&mut inputs.k_factor { rewrite_formula(k,None,old,next); }
            for k in inputs.edge_k_factors.iter_mut().flatten().flatten() {rewrite_formula(k,None,old,next);}
            rewrite_formula(&mut inputs.angle,None,old,next);
            for f in [&mut inputs.radius,&mut inputs.gap,&mut inputs.start_offset,&mut inputs.end_offset].into_iter().flatten() {
                rewrite_formula(f,None,old,next);
            }
        },
        Operation::Bend { inputs } => {
            if let Some(k)=&mut inputs.k_factor {rewrite_formula(k,None,old,next);}
            for f in [&mut inputs.relief_width,&mut inputs.relief_depth,&mut inputs.start_offset,&mut inputs.end_offset].into_iter().flatten(){rewrite_formula(f,None,old,next);}
            for item in inputs.overrides.iter_mut().flatten() {
                if let Some(f)=&mut item.k_factor {rewrite_formula(f,None,old,next);}
                if let Some(f)=&mut item.angle {rewrite_formula(f,None,old,next);}
                if let Some(f)=&mut item.radius {rewrite_formula(f,None,old,next);}
            }
            rewrite_formula(&mut inputs.angle,None,old,next);
            if let Some(r) = &mut inputs.radius { rewrite_formula(r,None,old,next); }
        },
        Operation::SurfacePatch {inputs} => if let Some(grid)=&mut inputs.grid {
            rewrite_formula(&mut grid.width,None,old,next);
            rewrite_formula(&mut grid.height,None,old,next);
            if let Some(value)=&mut grid.offset{rewrite_formula(value,None,old,next);}
        },
        Operation::SurfaceStitch {inputs} => if let Some(value)=&mut inputs.tolerance{rewrite_formula(value,None,old,next);},
        Operation::Loft { inputs, .. } => for section in &mut inputs.sections {
            if let LoftSection::Profile { strength: Some(value), .. } = section {
                rewrite_formula(value, None, old, next);
            }
        },
        Operation::SurfaceLoft { inputs, .. } => for section in &mut inputs.sections {
            if let SurfaceLoftSection::Curves { strength: Some(value), .. }
                | SurfaceLoftSection::Profile { strength: Some(value), .. } = section {
                rewrite_formula(value, None, old, next);
            }
        },
        Operation::SurfaceSweep {inputs} => {
            if let Some(value)=&mut inputs.scale { rewrite_formula(value,None,old,next); }
            if let Some(p) = &mut inputs.parameters {
                rewrite_formula(&mut p.placement.rotation, None, old, next);
                match &mut p.section {
                    Some(SurfaceSweepSection::Scale { end_percent }) => rewrite_formula(end_percent, None, old, next),
                    Some(SurfaceSweepSection::Sections { sections }) => for station in sections {
                        rewrite_formula(&mut station.percentage, None, old, next);
                    },
                    _ => {}
                }
            }
        },
        Operation::SurfaceEditControlPoints {inputs} => for change in &mut inputs.changes {
            for value in [&mut change.x,&mut change.y,&mut change.z,&mut change.normal].into_iter().flatten(){rewrite_formula(value,None,old,next);}
            if let Some(value)=&mut change.weight{rewrite_formula(value,None,old,next);}
        },
        _=>{}
    }
    if matches!(operation, Operation::MeshFitFlatSurface {..} | Operation::MeshFitCurvedSurface {..} | Operation::BaseFlange {..} | Operation::EdgeFlange {..} | Operation::Bend {..} | Operation::Cutout {..} | Operation::SheetHole {..} | Operation::SheetSlot {..} | Operation::Punch {..} | Operation::SheetRectangularPattern {..} | Operation::SheetCircularPattern {..} | Operation::SheetMirror {..} | Operation::Unfold {..} | Operation::Refold {..} | Operation::ConvertToSolid {..} | Operation::SurfacePatch {..} | Operation::SurfaceExtrude {..} | Operation::SurfaceSweep {..} | Operation::SurfaceRevolve {..} | Operation::SurfaceLoft {..} | Operation::SurfaceTrim {..} | Operation::SurfaceStitch {..} | Operation::SurfaceUnstitch {..} | Operation::SurfaceDeleteFaces {..} | Operation::SurfaceReverseNormals {..} | Operation::SurfaceExtend {..} | Operation::SurfaceCutByPlane {..} | Operation::SurfaceEditControlPoints {..} | Operation::SurfaceImport {..}){return;}
    if matches!(operation, Operation::Remove { .. }) { return; }
    if let Operation::Part { inputs, .. }=operation {
        if let PartAction::Place {transform,..}|PartAction::MoveSketches {transform,..}=&mut inputs.action {
            if let SpatialTransform::Move {translation,rotation,..}=transform {
                for f in translation {rewrite_formula(f,None,old,next);}
                for f in rotation {rewrite_formula(f,None,old,next);}
            }
        }
    }
    if let Operation::MeshCrossSections { inputs, .. } = operation {
        for value in [&mut inputs.spacing, &mut inputs.offset].into_iter().flatten() {
            rewrite_formula(value, None, old, next);
        }
        for value in [&mut inputs.angle, &mut inputs.start_angle].into_iter().flatten() {
            rewrite_formula(value, None, old, next);
        }
        return;
    }
    if let Operation::MeshCalibrate { inputs, .. } = operation {
        for distance in &mut inputs.distances { rewrite_formula(&mut distance.length, None, old, next); }
        return;
    }
    if let Operation::MeshScale { inputs, .. } = operation {
        match &mut inputs.multiplier {
            MeshScaleMultiplier::Proportional(value) => rewrite_formula(value, None, old, next),
            MeshScaleMultiplier::Independent { x, y, z } => {
                for value in [x, y, z] {
                    rewrite_formula(value, None, old, next);
                }
            }
        }
        return;
    }
    if let Operation::MeshImport{inputs,..}=operation {
        for f in inputs.translation.iter_mut().flatten(){rewrite_formula(f,None,old,next);}
        for f in inputs.rotation.iter_mut().flatten(){rewrite_formula(f,None,old,next);}
    }
    if let Operation::Align { inputs, .. } = operation {
        if let Some(f) = &mut inputs.offset { rewrite_formula(f, None, old, next); }
        if let Some(f) = &mut inputs.rotation { rewrite_formula(f, None, old, next); }
        return;
    }
    if let Some((translation,rotation))=match operation {
        Operation::Move{inputs,..}=>Some((&mut inputs.translation,&mut inputs.rotation)),
        Operation::SurfaceMoveFaces{inputs}=>Some((&mut inputs.translation,&mut inputs.rotation)),
        Operation::MeshMove{inputs,..}=>Some((&mut inputs.translation,&mut inputs.rotation)),
        _=>None,
    } {
        for f in translation { rewrite_formula(f, None, old, next); }
        for f in rotation { rewrite_formula(f, None, old, next); }
        return;
    }
    if let Operation::Pattern { parameters, .. } = operation {
        match &mut parameters.layout {
            SolidPatternLayout::Transform {transform,..} => if let SpatialTransform::Move {translation,rotation,..}=transform {
                for f in translation {rewrite_formula(f,None,old,next);}
                for f in rotation {rewrite_formula(f,None,old,next);}
            },
            SolidPatternLayout::Rectangular { directions,.. } => for dir in directions {
                for side in std::iter::once(&mut dir.positive).chain(dir.negative.iter_mut()) {
                    rewrite_formula(&mut side.count,None,old,next);
                    rewrite_formula(&mut side.length,None,old,next);
                }
            },
            SolidPatternLayout::Circular {count,start_angle,end_angle,..} => {
                rewrite_formula(count,None,old,next);
                for angle in start_angle.iter_mut().chain(end_angle.iter_mut()){rewrite_formula(angle,None,old,next);}
            },
            SolidPatternLayout::Line {count,distance,..} => {
                rewrite_formula(count,None,old,next);
                rewrite_formula(distance,None,old,next);
            }
        }
        return;
    }
    let rewrite_path = |d:&mut HelixDefinition|{
        match &mut d.shape {
            HelixShape::Circular{diameter,..}=>rewrite_formula(diameter,None,old,next),
            HelixShape::Conical{diameter,end_diameter,taper,..}=>{
                rewrite_formula(diameter,None,old,next);
                if let Some(v)=end_diameter {rewrite_formula(v,None,old,next)}
                if let Some(v)=taper {rewrite_formula(v,None,old,next)}
            }
            HelixShape::Round{diameter:Some(v),..}=>rewrite_formula(v,None,old,next),
            _=>{}
        }
        match &mut d.extent{
            HelixExtent::PitchHeight{pitch,height}=>{rewrite_formula(pitch,None,old,next);rewrite_formula(height,None,old,next);}
            HelixExtent::PitchTurns{pitch,turns}|HelixExtent::HeightTurns{height:pitch,turns}=>{rewrite_formula(pitch,None,old,next);rewrite_formula(turns,None,old,next);}
            HelixExtent::ToPlane{pitch,..}=>rewrite_formula(pitch,None,old,next),
            HelixExtent::Variable{stations}=>for s in stations{rewrite_formula(&mut s.turn,None,old,next);rewrite_formula(&mut s.pitch,None,old,next);}
        }
        if let Some(v)=&mut d.start_offset{rewrite_formula(v,None,old,next)}
        if let Some(v)=&mut d.start_angle{rewrite_formula(v,None,old,next)}
        if let Some(v)=&mut d.end_scale{rewrite_formula(v,None,old,next)}
    };
    match operation {
        Operation::Helix{inputs,..}=>{rewrite_path(&mut inputs.definition);return;}
        Operation::Coil{inputs}=>{
            if let CoilPath::Inline{definition}=&mut inputs.trajectory{rewrite_path(definition)}
            if let Some(v)=&mut inputs.rotation{rewrite_formula(v,None,old,next)}
            if let Some(v)=&mut inputs.end_scale{rewrite_formula(v,None,old,next)}
            match &mut inputs.section{
                CoilSection::Square{size:v}|CoilSection::Circle{diameter:v}=>rewrite_formula(v,None,old,next),
                CoilSection::Triangle{width,height}|CoilSection::Rectangle{width,height}=>for v in [width,height]{rewrite_formula(v,None,old,next)},
                CoilSection::Trapezoid{width,height,top_width}=>for v in [width,height,top_width]{rewrite_formula(v,None,old,next)},
                _=>{}
            }
            return;
        }
        Operation::Thread{inputs:t,..}=>{
            rewrite_formula(&mut t.diameter,None,old,next);rewrite_formula(&mut t.pitch,None,old,next);
            if let Some(v)=&mut t.starts{rewrite_formula(v,None,old,next)}
            for v in [&mut t.start_angle,&mut t.start_chamfer_angle,&mut t.finish_chamfer_angle,&mut t.contact_angle].into_iter().flatten(){rewrite_formula(v,None,old,next)}
            for v in [&mut t.length,&mut t.start_offset,&mut t.clearance,&mut t.radial_offset,&mut t.left_offset,&mut t.right_offset,&mut t.crest_offset,&mut t.root_offset,&mut t.minimum_crest,&mut t.crest_radius,&mut t.root_radius,&mut t.left_crest_radius,&mut t.right_crest_radius,&mut t.left_root_radius,&mut t.right_root_radius,&mut t.start_depth,&mut t.finish_depth,&mut t.ball_diameter,&mut t.groove_radius,&mut t.ball_center_diameter].into_iter().flatten(){rewrite_formula(v,None,old,next)}
            return;
        }
        _=>{}
    }
    if let Operation::Construction { definition, .. } = operation {
        match definition.as_mut() {
            ConstructionDefinition::OffsetPlane{offset,..} => rewrite_formula(offset,None,old,next),
            ConstructionDefinition::AnglePlane{angle,..}|ConstructionDefinition::TangentPlane{angle,..} => rewrite_formula(angle,None,old,next),
            ConstructionDefinition::PathPlane{percentage,..}|ConstructionDefinition::PathPoint{percentage,..} => rewrite_formula(percentage,None,old,next),
            _=>{},
        }
        return;
    }
    if let Operation::Shell { inputs } = operation {
        rewrite_formula(&mut inputs.thickness,None,old,next);
        if let Some(value) = &mut inputs.outside_thickness { rewrite_formula(value,None,old,next); }
        if let Some(value) = &mut inputs.internal_fillet { rewrite_formula(value,None,old,next); }
        if let Some(value) = &mut inputs.external_fillet { rewrite_formula(value,None,old,next); }
        for wall in &mut inputs.walls {
            rewrite_formula(&mut wall.thickness,None,old,next);
            if let Some(value) = &mut wall.outside_thickness { rewrite_formula(value,None,old,next); }
        }
        return;
    }
    if let Operation::OffsetFace { inputs } = operation {
        rewrite_formula(&mut inputs.distance,None,old,next);
        return;
    }
    if let Operation::Chamfer { parameters, .. } = operation {
        use crate::protocol::ChamferParameters;
        match parameters.as_mut() {
            ChamferParameters::EqualDistance { distance } => rewrite_formula(distance,None,old,next),
            ChamferParameters::TwoDistances { distance1, distance2 } => {
                rewrite_formula(distance1,None,old,next);
                rewrite_formula(distance2,None,old,next);
            }
            ChamferParameters::DistanceAngle { distance, angle } => {
                rewrite_formula(distance,None,old,next);
                rewrite_formula(angle,None,old,next);
            }
            ChamferParameters::ConstantThroat { throat } => rewrite_formula(throat,None,old,next),
            ChamferParameters::ThroatWithPenetration { offset, throat } => {
                rewrite_formula(offset,None,old,next);
                rewrite_formula(throat,None,old,next);
            }
        }
        return;
    }
    if let Operation::Fillet { parameters, .. } = operation {
        use crate::protocol::{FilletRadiusType, FilletConnection};
        match parameters.radius_type {
            FilletRadiusType::Constant | FilletRadiusType::StartEnd => {
                rewrite_formula(&mut parameters.radius,None,old,next);
                if parameters.radius_type == FilletRadiusType::StartEnd {
                    if let Some(radius) = &mut parameters.end_radius { rewrite_formula(radius,None,old,next); }
                }
            },
            FilletRadiusType::PerEdge => {
                for radius in &mut parameters.edge_radii { rewrite_formula(radius,None,old,next); }
                if let FilletConnection::Smooth { transition_size } = &mut parameters.connection { rewrite_formula(transition_size,None,old,next); }
            },
            FilletRadiusType::Variable => for point in &mut parameters.control_points { rewrite_formula(&mut point.radius,None,old,next); },
        }
        return;
    }
    if let Operation::Sweep { parameters, .. } = operation {
        rewrite_formula(&mut parameters.placement.rotation, None, old, next);
        match &mut parameters.section {
            SweepSection::Scale { end_percent } => rewrite_formula(end_percent, None, old, next),
            SweepSection::Sections { sections } => for station in sections { rewrite_formula(&mut station.percentage, None, old, next); },
            SweepSection::Constant => {},
        }
        return;
    }
    if let Operation::Revolve { parameters, .. } = operation {
        rewrite_revolve(parameters, old, next);
        return;
    }
    // Parameter edits visit the entire timeline, including formula-free mesh operations.
    if let Operation::Extrude { parameters, .. } = operation {
        rewrite_extrude(parameters, old, next);
    }
}

fn rewrite_revolve(
    parameters: &mut RevolveParameters,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    if let RevolveExtent::Partial { angle1, angle2, .. } = &mut parameters.extent {
        rewrite_formula(angle1, None, old, next);
        if let Some(angle) = angle2 { rewrite_formula(angle, None, old, next); }
    }
}

fn rewrite_extrude(
    parameters: &mut ExtrudeParameters,
    old: &BTreeMap<String, DocumentParameter>,
    next: &BTreeMap<String, DocumentParameter>,
) {
    for f in [&mut parameters.length1, &mut parameters.length2]
        .into_iter()
        .flatten()
    {
        rewrite_formula(f, None, old, next);
    }
    for f in [&mut parameters.taper_angle1, &mut parameters.taper_angle2]
        .into_iter()
        .flatten()
    {
        rewrite_formula(f, None, old, next);
    }
    if let Some(ExtrudeStart::Offset { offset }) = &mut parameters.start {
        rewrite_formula(offset, None, old, next);
    }
}
pub(super) fn evaluate_parameters(
    scene: &str,
    parameters: &mut BTreeMap<String, DocumentParameter>,
) -> Result<()> {
    fn visit(
        id: &str,
        scene: &str,
        parameters: &mut BTreeMap<String, DocumentParameter>,
        path: &mut BTreeSet<String>,
        done: &mut BTreeSet<String>,
    ) -> Result<()> {
        if done.contains(id) {
            return Ok(());
        }
        let parameter = parameters
            .get(id)
            .cloned()
            .ok_or_else(|| invalid("Referenced parameter was removed"))?;
        if !path.insert(id.into()) {
            return Err(invalid(format!(
                "Parameter dependency cycle involving {}",
                parameter.name
            )));
        }
        let saved = match &parameter.formula {
            Formula::Evaluated(e) => e.references.as_slice(),
            _ => &[],
        };
        let mut references = vec![];
        let evaluated = FormulaEvaluator::evaluate_with(
            &parameter.formula,
            parameter.unit,
            &mut |symbol| {
                let key = match saved.iter().find(|r| r.symbol() == symbol) {
                Some(FormulaReference::Parameter {parameter:r,..}) if r.scene_id == scene => Some(r.parameter_id.clone()),
                Some(_) => None,
                None => parameters.values().find(|p| p.name == symbol || format!("parameters[{}]",p.name) == symbol).map(|p| p.id.clone()),
            }.ok_or_else(|| invalid(format!("Unknown parameter {symbol}; parameter formulas may use only constants and other parameters")))?;
                visit(&key, scene, parameters, path, done)?;
                let value = &parameters[&key];
                references.push(FormulaReference::Parameter {
                    symbol: symbol.into(),
                    parameter: ParameterRef {
                        scene_id: scene.into(),
                        parameter_id: key,
                    },
                });
                Ok(Quantity::from_base(
                    Expression::number(value.computed.value * value.unit.scale()), value.unit,
                ))
            },
        )?;
        let mut evaluated = evaluated;
        evaluated.references = references;
        let parameter = parameters.get_mut(id).unwrap();
        parameter.computed = evaluated.computed.clone();
        parameter.formula = Formula::Evaluated(evaluated);
        path.remove(id);
        done.insert(id.into());
        Ok(())
    }
    let mut done = BTreeSet::new();
    for id in parameters.keys().cloned().collect::<Vec<_>>() {
        visit(&id, scene, parameters, &mut BTreeSet::new(), &mut done)?;
    }
    Ok(())
}
impl Engine {
    fn parameter_revision(&self, id: &str) -> String {
        let working = self
            .scene(id)
            .ok()
            .and_then(|s| s.sketches.values().find(|s| !s.data.completed));
        format!(
            "{}:{}",
            self.timelines[id].revision,
            working.map_or(String::new(), |s| format!("{}:{}", s.data.id, s.revision))
        )
    }
    pub(super) fn list_parameters(&self, input: SceneQuery) -> Result<ParameterTable> {
        self.scene(&input.scene_id)?;
        Ok(ParameterTable {
            revision: self.parameter_revision(&input.scene_id),
            parameters: self.timelines[&input.scene_id]
                .parameters
                .values()
                .cloned()
                .collect(),
            removals: vec![],
        })
    }
    pub(super) fn change_parameters(&mut self, input: ParameterChanges) -> Result<ParameterTable> {
        let id = &input.scene_id;
        self.scene(id)?;
        if input.expected_revision != self.parameter_revision(id) {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Parameters or their users changed; refresh the parameter table",
            ));
        }
        if !input.preview && self.previews.keys().any(|(_, s)| s == id) {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Finish or cancel the solid tool before editing parameters",
            ));
        }
        let old = self.timelines[id].parameters.clone();
        let mut next = old.clone();
        let mut next_id = self.next_id;
        let mut changed_ids = BTreeSet::new();
        for draft in input.parameters {
            let key = if let Some(key) = draft.id {
                if !old.contains_key(&key) {
                    return Err(CoreError::new(
                        ErrorCode::NotFound,
                        "Parameter does not exist",
                    ));
                }
                key
            } else {
                next_id += 1;
                format!("parameter-{next_id}")
            };
            if !changed_ids.insert(key.clone()) {
                return Err(invalid("Parameter is listed more than once"));
            }
            if input.remove.contains(&key) {
                return Err(invalid("Cannot update and remove the same parameter"));
            }
            let name = draft.name;
            if !name
                .bytes()
                .next()
                .is_some_and(|c| c.is_ascii_lowercase() || c == b'_')
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
            {
                return Err(invalid(
                    "Parameter names must match [a-z_][a-z0-9_]*: start with a lowercase letter or underscore, then use lowercase letters, digits or underscores",
                ));
            }
            let mut formula = match draft.formula {
                Formula::Number(n) => Formula::Expression(n.to_string()),
                f => f,
            };
            if old.get(&key).is_some_and(|p| {
                serde_json::to_value(p.unit).unwrap() != serde_json::to_value(draft.unit).unwrap()
            }) {
                if let Formula::Evaluated(e) = &mut formula {
                    e.dimension = draft.unit.dimension();
                    e.implicit_unit = None;
                }
            }
            next.insert(
                key.clone(),
                DocumentParameter {
                    id: key,
                    name,
                    unit: draft.unit,
                    formula,
                    computed: FormulaQuantity {
                        value: 0.,
                        unit: draft.unit,
                    },
                },
            );
        }
        let mut names = BTreeSet::new();
        for p in next.values() {
            if !input.remove.contains(&p.id) && !names.insert(p.name.clone()) {
                return Err(invalid("Parameter names must be unique"));
            }
        }
        for key in &input.remove {
            if next.remove(key).is_none() {
                return Err(CoreError::new(
                    ErrorCode::NotFound,
                    "Parameter does not exist or is removed twice",
                ));
            }
            changed_ids.insert(key.clone());
        }
        let declared = next.clone();
        for p in next.values_mut() {
            rewrite_formula(&mut p.formula, None, &old, &declared);
        }
        evaluate_parameters(id, &mut next)?;
        let mut working = self
            .scene(id)?
            .sketches
            .values()
            .find(|s| !s.data.completed)
            .cloned();
        let mut cam = self.cam_state(id)?;
        let mut cam_usage = BTreeMap::new();
        for group in &mut cam.groups {
            let setup = &mut group.setup;
            let name = setup.name.clone();
            for f in setup.lengths_mut() {
                rewrite_cam(f, &name, &mut cam_usage, &old, &next);
            }
            for f in setup.tools.iter_mut().flat_map(CamTool::lengths_mut) {
                rewrite_cam(f, &name, &mut cam_usage, &old, &next);
            }
            for step in &mut group.steps {
                let op = &mut step.operation;
                let label = format!("{name} / {}", op.name);
                for f in op.tool.lengths_mut() {
                    rewrite_cam(f, &label, &mut cam_usage, &old, &next);
                }
                for f in op.lengths_mut() {
                    rewrite_cam(f, &label, &mut cam_usage, &old, &next);
                }
                rewrite_cam(&mut op.ramp_angle, &label, &mut cam_usage, &old, &next);
            }
        }
        let mut removals = vec![];
        for key in &input.remove {
            let parameter = &old[key];
            let parameters = old.values().filter(|p| match &p.formula { Formula::Evaluated(e) => e.references.iter().any(|r| matches!(r,FormulaReference::Parameter {parameter,..} if &parameter.parameter_id == key)), _ => false }).map(|p| p.name.clone()).collect();
            let mut branches = vec![];
            for (branch, data) in &self.timelines[id].branches {
                let graph = Self::graph_for_scene(&self.branch_definitions(id, branch)?, Some(&self.timelines[id].branches[branch].history));
                let features: BTreeSet<_> = graph
                    .affected
                    .get(key)
                    .into_iter()
                    .flatten()
                    .filter_map(|n| {
                        graph
                            .nodes
                            .iter()
                            .find(|n2| &n2.id == n)
                            .and_then(|n| n.feature.clone())
                    })
                    .collect();
                if !features.is_empty() {
                    branches.push(BranchImpact {
                        branch: data.info.id.clone(),
                        features: features.into_iter().collect(),
                    });
                }
            }
            let working_sketch = working
                .as_ref()
                .filter(|s| {
                    let mut view = self.scene(id).unwrap().clone();
                    view.sketches.insert(s.data.id.clone(), (*s).clone());
                    if !view.timeline.iter().any(|e| e.id() == s.data.id) {
                        view.timeline.push(TimelineEntry::Sketch {
                            id: s.data.id.clone(),
                        });
                    }
                    let mut active = (*s).clone();
                    active.saved = None;
                    view.sketches.insert(s.data.id.clone(), active);
                    Self::graph_for_scene(&view, self.histories.get(id))
                        .affected
                        .get(key)
                        .is_some_and(|features| features.contains(&s.data.id))
                })
                .map(|s| s.data.id.clone());
            removals.push(ParameterUsage {
                id: key.clone(),
                name: parameter.name.clone(),
                computed: parameter.computed.clone(),
                parameters,
                branches,
                working_sketch,
                cam: cam_usage.remove(key).unwrap_or_default().into_iter().collect(),
            });
        }
        let used = removals.iter().any(|r| {
            !r.parameters.is_empty() || !r.branches.is_empty() || r.working_sketch.is_some() || !r.cam.is_empty()
        });
        if input.preview {
            return Ok(ParameterTable {
                revision: input.expected_revision,
                parameters: next.values().cloned().collect(),
                removals,
            });
        }
        if used && !input.replace_used {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Parameter is used; confirm replacing its references with the current value",
            ));
        }
        let mut candidate = self.timelines[id].clone();
        candidate.parameters = next.clone();
        for sketch in candidate.sketches.values_mut() {
            rewrite_sketch(sketch, &old, &next);
        }
        for operation in candidate.operations.values_mut() {
            rewrite_operation(operation, &old, &next);
        }
        if let Some(working) = &mut working {
            rewrite_sketch(working, &old, &next);
        }
        let active = candidate.active.clone();
        let before_cursor = self.timeline_views.get(id).map(|s| s.timeline.len());
        let editing = self.sketch_edits.get(id).map(|edit| {
            (
                edit.sketch.clone(),
                edit.previous_view.as_ref().map(|v| v.timeline.len()),
            )
        });
        let mut definitions = self.branch_definitions(id, &active)?;
        definitions.parameters = next.clone();
        for (key, s) in &mut definitions.sketches {
            if let Some(d) = candidate.sketches.get(key) {
                *s = d.clone();
            }
        }
        for (key, f) in &mut definitions.features {
            if let Some(d) = candidate.operations.get(key) {
                std::rc::Rc::make_mut(f).data.operation = d.clone();
            }
        }
        let mut affected = BTreeMap::new();
        for branch in candidate.branches.keys() {
            let graph = Self::graph_for_scene(&self.branch_definitions(id, branch)?, Some(&self.timelines[id].branches[branch].history));
            let mut features = BTreeSet::new();
            for key in &changed_ids {
                if serde_json::to_value(old.get(key)).unwrap()
                    != serde_json::to_value(next.get(key)).unwrap()
                {
                    features.extend(graph.affected.get(key).into_iter().flatten().filter_map(
                        |node| {
                            graph
                                .nodes
                                .iter()
                                .find(|n| &n.id == node)
                                .and_then(|n| n.feature.clone())
                        },
                    ));
                }
            }
            affected.insert(branch.clone(), features);
        }
        let active_affected = !affected[&active].is_empty();
        let through = if active_affected { definitions.timeline.len() } else { before_cursor.unwrap_or(definitions.timeline.len()) };
        let (mut rebuilt, report) = self.evaluate_timeline(id, &active, &definitions, through, None, None)?;
        let existing = &self.timelines[id].branches[&active].info.diagnostics;
        if let Some(diagnostic) = report.diagnostics.iter().find(|d|
            matches!(d.kind.as_str(), "failed" | "blocked") && !existing.iter().any(|old|
                old.feature == d.feature && old.kind == d.kind && old.message == d.message
            )
        ) {
            return Err(CoreError::new(ErrorCode::InvalidState, diagnostic.message.clone()));
        }
        rebuilt.next_id = rebuilt.next_id.max(next_id);
        // Prepare the complete working edit and return cursor before publishing anything.
        let mut edit_view = None;
        let mut return_view = None;
        if let Some(mut working) = working {
            let mut view = if editing.is_some() {
                rebuilt.checkpoint_scene(id, before_cursor.unwrap())?
            } else {
                rebuilt.scenes[id].clone()
            };
            let saved = view.sketches.get(&working.data.id).cloned();
            working.saved = None;
            working.data.completed = false;
            let reference = SketchRef {
                scene_id: id.clone(),
                id: working.data.id.clone(),
            };
            view.sketches.insert(working.data.id.clone(), working);
            let mut draft = Engine {
                glyph_cache: self.glyph_cache.clone(),
                ..Engine::default()
            };
            draft.scenes.insert(id.clone(), view);
            let support = draft.scenes[id].sketches[&reference.id].data.plane.clone();
            let frame = match support {
                SketchSupport::Plane(p) => draft.scenes[id].plane(&p).ok().map(|p|p.frame),
                SketchSupport::Face(f) => draft.face_frame(&f).ok(),
            };
            if let Some(frame) = frame {
                draft
                    .scenes
                    .get_mut(id)
                    .unwrap()
                    .sketches
                    .get_mut(&reference.id)
                    .unwrap()
                    .frame = frame;
            }
            draft.refresh_projections(&reference)?;
            if editing.is_some() {
                draft
                    .scenes
                    .get_mut(id)
                    .unwrap()
                    .sketches
                    .get_mut(&reference.id)
                    .unwrap()
                    .saved = saved.map(Box::new);
            }
            edit_view = draft.scenes.remove(id);
        }
        // A full rebuild must not advance a sketch's cancel boundary past the
        // displayed edit cursor, even when later geometry is already available.
        if let Some(cursor) = before_cursor {
            let after = editing.as_ref().and_then(|(_, previous)| *previous).unwrap_or(cursor).min(cursor);
            if editing.is_none() || after < definitions.timeline.len() {
                return_view = Some(rebuilt.checkpoint_scene(id, after)?);
            }
        }
        let doc = self.timelines.get_mut(id).unwrap();
        cam.resolve(&rebuilt.scenes[id])?;
        doc.cam = std::rc::Rc::new(cam);
        doc.parameters = next;
        doc.sketches = candidate.sketches;
        doc.operations = candidate.operations;
        let mut pending = Vec::new();
        for (branch, features) in affected {
            let data = doc.branches.get_mut(&branch).unwrap();
            if !features.is_empty() {
                if let Some(first) = data.info.entries.iter().position(|e| features.contains(e.id())) {
                    data.history.invalidate_after(first);
                    if branch == active {
                        if let Some(history) = self.histories.get_mut(id) { history.invalidate_after(first); }
                    }
                }
                if branch != active {
                    pending.push((branch, data.cursor));
                }
                let info = &mut data.info;
                info.state = BranchState::Stale;
                info.changed.extend(features);
                info.changed.sort();
                info.changed.dedup();
                info.diagnostics.clear();
            } else if data.info.state == BranchState::UpToDate {
                // No geometry consumes the changed inputs, so this branch needs no rebuild.
                data.scene.parameters = doc.parameters.clone();
            }
        }
        self.publish_branch_result(id, &active, &definitions, &mut rebuilt, &report);
        if let Some(cursor) = before_cursor {
            self.timelines.get_mut(id).unwrap().branches.get_mut(&active).unwrap().cursor = cursor;
        }
        let mut updated = Vec::new();
        if active_affected {
            updated.push(active.clone());
        }
        for (branch, cursor) in pending {
            match self.recompute_branch(id, &branch, None, cursor, true, &updated) {
                Ok(_) => updated.push(branch),
                Err(error) => {
                    // Feature errors are published as diagnostics. A failed checkpoint
                    // restore must not discard the other branches' committed results.
                    self.timelines.get_mut(id).unwrap().branches.get_mut(&branch).unwrap().info.state = BranchState::Failed;
                    self.log_timeline(id, &branch, None, "error", error.message);
                }
            }
        }
        if let Some((sketch, _)) = editing {
            self.timeline_views.insert(id.clone(), edit_view.unwrap());
            self.sketch_edits.insert(
                id.clone(),
                super::timeline::SketchEdit {
                    sketch,
                    previous_view: return_view,
                },
            );
        } else if let Some(view) = edit_view {
            for (key, sketch) in view.sketches.into_iter().filter(|(_, s)| !s.data.completed) {
                self.scenes
                    .get_mut(id)
                    .unwrap()
                    .sketches
                    .insert(key, sketch);
            }
        } else if let Some(view) = return_view {
            self.timeline_views.insert(id.clone(), view);
        }
        self.trim_cache();
        for key in changed_ids {
            let before = old.get(&key);
            let after = self.timelines[id].parameters.get(&key);
            if serde_json::to_value(before).unwrap() == serde_json::to_value(after).unwrap() {
                continue;
            }
            let text = match (before, after) {
                (Some(p), None) => format!(
                    "Removed parameter {}; replaced references with {}",
                    p.name,
                    literal(p)
                ),
                (_, Some(p)) => format!("Parameter {} = {}", p.name, literal(p)),
                _ => continue,
            };
            self.log_timeline(id, &active, None, "info", text);
        }
        self.list_parameters(SceneQuery {
            scene_id: id.clone(),
        })
    }
}
