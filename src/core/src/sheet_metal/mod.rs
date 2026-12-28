use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, PreviewData, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{PrismOptions, PrismSide, Shape, SheetChange},
    model::{Body, Scene},
    protocol::*,
    sketch::Boundary,
};
mod dxf;
mod unfold;
pub(crate) use dxf::export;
use unfold::Development;

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

pub(crate) fn rules() -> Result<Vec<SheetRule>> {
    serde_json::from_str(include_str!("rules.json")).map_err(|e| invalid(&e.to_string()))
}

// Formula numbers use document units. The native kernel and all stored rules use mm and degrees.
fn resolved<U: Copy + Into<FormulaUnit>>(
    formula: &mut Formula<U>,
    scene: &Scene,
    unit: U,
) -> Result<f64> {
    let numeric = matches!(formula, Formula::Number(_));
    let value = formula.resolve_in_scene(scene, unit)?;
    Ok(if numeric {
        value * unit.into().scale()
    } else {
        value
    })
}

fn rule(input: &mut BaseFlange, scene: &Scene) -> Result<SheetRule> {
    let mut r = input.rule.clone();
    if let Some(changes) = &mut input.overrides {
        for (formula, value) in [
            (&mut changes.thickness, &mut r.thickness),
            (&mut changes.radius, &mut r.radius),
            (&mut changes.gap, &mut r.gap),
            (&mut changes.relief_width, &mut r.relief_width),
            (&mut changes.relief_depth, &mut r.relief_depth),
        ] {
            if let Some(f) = formula {
                *value = resolved(f, scene, scene.data.units.length)?;
            }
        }
        if let Some(k) = &mut changes.k_factor {
            r.k_factor = k.resolve_in_scene(scene, ScalarUnit::Scalar)?;
        }
    }
    if r.id.trim().is_empty()
        || r.name.trim().is_empty()
        || r.corner_extension_factor
            .is_some_and(|v| !v.is_finite() || v < 0.)
        || !(0.0..=1.0).contains(&r.k_factor)
        || [r.thickness, r.radius, r.relief_width, r.relief_depth]
            .iter()
            .any(|v| !v.is_finite() || *v <= 1e-6 || *v > 1e8)
        || !r.gap.is_finite()
        || r.gap < 0.
        || r.gap > 1e8
    {
        return Err(invalid("Check sheet rule dimensions and K-factor"));
    }
    Ok(r)
}

type Point = [f64; 3];
fn add(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] + b[i])
}
fn sub(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}
fn scale(a: Point, s: f64) -> Point {
    a.map(|x| x * s)
}
fn dot(a: Point, b: Point) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn length(a: Point) -> f64 {
    dot(a, a).sqrt()
}
fn unit(a: Point) -> Result<Point> {
    let l = length(a);
    if !l.is_finite() || l < 1e-6 {
        return Err(invalid("Select a straight sheet edge"));
    }
    Ok(scale(a, 1. / l))
}
fn local(frame: PlaneFrame, p: Point) -> [f64; 2] {
    let v = sub(p, frame.origin);
    [dot(v, frame.u), dot(v, frame.v)]
}

#[derive(Clone)]
pub(crate) struct Sheet {
    rule: SheetRule,
    frame: PlaneFrame,
    folded: Shape,
    blank: Shape,
    bends: Vec<FlatBend>,
    base: Shape,
    steps: Vec<(SheetChange, Option<Shape>)>,
    open: Option<Development>,
}

fn profile<'a>(scene: &'a Scene, r: &RegionRef) -> Result<(&'a Shape, PlaneFrame)> {
    let sketch = scene
        .sketches
        .get(&r.sketch_id)
        .filter(|s| s.data.completed && r.scene_id == scene.data.id)
        .ok_or_else(|| invalid("Select a completed sketch in this document"))?;
    let Boundary::Profile(profile) = sketch.profile(r)?;
    Ok((&profile.shape, sketch.frame))
}

impl Sheet {
    fn base(input: &mut BaseFlange, scene: &Scene) -> Result<Self> {
        let r = rule(input, scene)?;
        let (source, mut frame) = profile(scene, &input.profile)?;
        let offset = match input.direction {
            Some(SheetDirection::Negative) => -r.thickness,
            Some(SheetDirection::Symmetric) => -r.thickness / 2.,
            _ => 0.,
        };
        let side = PrismSide::new(None, r.thickness, 0., 0);
        let mut solids = Shape::extrude_profiles(
            &[source],
            &PrismOptions {
                normal: frame.normal,
                origin: frame.origin,
                offset,
                sides: [side, side],
                two_sides: 0,
            },
        )?;
        if solids.len() != 1 {
            return Err(invalid("Base flange needs one connected profile"));
        }
        frame.origin = add(frame.origin, scale(frame.normal, offset + r.thickness / 2.));
        let folded = solids.remove(0);
        Ok(Self {
            rule: r,
            frame,
            base: folded.clone(),
            steps: vec![],
            open: None,
            blank: folded.clone(),
            folded,
            bends: vec![],
        })
    }

    pub(crate) fn bind_unfold(&mut self, id: &str) {
        if let Some(open) = &mut self.open {
            open.id = id.to_owned();
        }
    }

    fn evaluated_shape(self) -> Result<Shape> {
        // Attach only to the published wrapper. The underlying shapes inside
        // the evaluation never point back to it or to older evaluations.
        let mut shape = self.display_shape()?;
        shape.sheet = std::cell::OnceCell::from(std::rc::Rc::new(self));
        Ok(shape)
    }

    fn pattern(&self) -> Result<FlatPattern> {
        let mut pattern = FlatPattern {
            panels: vec![],
            unfold_id: self.open.as_ref().map(|d| d.id.clone()),
            normal: self.frame.normal,
            circular_outline: false,
            edges: vec![],
            contours: vec![],
            circles: vec![],
            bends: self.bends.clone(),
            thickness: self.rule.thickness,
            width: 0.,
            height: 0.,
        };
        let mut top = self.frame;
        top.origin = add(top.origin, scale(top.normal, self.rule.thickness / 2.));
        self.blank.sheet_contours(top, &mut pattern)?;
        for edge in &mut pattern.edges {
            edge.start = self.frame.point([edge.start[0], edge.start[1]]);
            edge.end = self.frame.point([edge.end[0], edge.end[1]]);
        }
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for (x, y, r) in pattern
            .contours
            .iter()
            .flatten()
            .map(|&[x, y]| (x, y, 0.))
            .chain(pattern.circles.iter().map(|&[x, y, r]| (x, y, r)))
        {
            for (i, p) in [x, y].into_iter().enumerate() {
                min[i] = min[i].min(p - r);
                max[i] = max[i].max(p + r);
            }
        }
        pattern.width = max[0] - min[0];
        pattern.height = max[1] - min[1];
        if !pattern.width.is_finite() || pattern.width <= 0. || pattern.height <= 0. {
            return Err(invalid("Empty flat pattern"));
        }

        Ok(pattern)
    }

    fn cut(&mut self, scene: &Scene, input: &mut Cutout) -> Result<()> {
        if input.profiles.is_empty() {
            return Err(invalid("Select cutout profiles"));
        }
        let offset = input
            .offset
            .as_mut()
            .map(|f| resolved(f, scene, scene.data.units.length))
            .transpose()?
            .unwrap_or_default();
        for region in &input.profiles {
            let (tool, frame) = profile(scene, region)?;
            let (index, inv) = self.support(frame)?;
            let mut face = if inv == crate::model::placement::IDENTITY {
                tool.clone()
            } else {
                tool.transformed(&inv)?
            };
            if offset.abs() > 1e-8 {
                face = Shape::sheet_profile(Some(&face), [[0.; 3]; 3], 0, offset, 0., 0.)?;
            }
            let origin = crate::model::placement::vector(inv, frame.origin, true);
            let d = SheetChange {
                leg: dot(sub(self.frame.origin, origin), self.frame.normal),
                thickness: self.rule.thickness,
                normal: self.frame.normal,
                flat: 1.,
                ..Default::default()
            };
            if matches!(input.mode, Some(CutMode::AcrossBends))
                || (index > 0 && input.mode.is_none())
            {
                self.remove(face, d)?;
            } else {
                let before = self.folded.volume()? - self.blank.volume()?;
                let mut local = d.clone();
                let pose = crate::model::placement::inverse(inv);
                let pose = self.open.as_ref().map_or(pose, |o| {
                    crate::model::placement::compose(crate::model::placement::inverse(o.pose), pose)
                });
                local.normal = crate::model::placement::vector(pose, d.normal, false);
                let placed = if pose == crate::model::placement::IDENTITY {
                    face.clone()
                } else {
                    face.transformed(&pose)?
                };
                self.folded = self.folded.sheet_change(Some(&placed), &local)?;
                self.blank = self.blank.sheet_change(Some(&face), &d)?;
                if (self.folded.volume()? - self.blank.volume()? - before).abs() > 1e-6 {
                    return Err(invalid(
                        "Cutout crosses a bend or a second panel. Use Across bends",
                    ));
                }
                self.record_cut(d, face);
            }
        }
        Ok(())
    }

    fn record_cut(&mut self, d: SheetChange, face: Shape) {
        if let Some(o) = &mut self.open {
            o.cuts.push((d, face))
        } else {
            self.steps.push((d, Some(face)))
        }
    }
    fn remove(&mut self, face: Shape, d: SheetChange) -> Result<()> {
        let panels = self.active_panels();
        self.blank = self.blank.sheet_change(Some(&face), &d)?;
        self.folded = if self.open.is_some() && panels.is_empty() {
            self.blank.clone()
        } else {
            self.folded.sheet_cut(&face, &d, &panels)?
        };
        self.record_cut(d, face);
        Ok(())
    }
    fn preset(
        &mut self,
        center: [f64; 2],
        kind: i32,
        w: f64,
        h: f64,
        r: f64,
        angle: f64,
    ) -> Result<()> {
        let (s, c) = angle.to_radians().sin_cos();
        let f = self.frame;
        let face = Shape::sheet_profile(
            None,
            [
                f.point(center),
                add(scale(f.u, c), scale(f.v, s)),
                sub(scale(f.v, c), scale(f.u, s)),
            ],
            kind,
            w,
            h,
            r,
        )?;
        self.remove(
            face,
            SheetChange {
                normal: f.normal,
                thickness: self.rule.thickness,
                flat: 1.,
                ..Default::default()
            },
        )
    }
    fn cuts(&self) -> impl Iterator<Item = (&SheetChange, &Shape)> {
        self.steps
            .iter()
            .filter_map(|(d, t)| t.as_ref().map(|t| (d, t)))
            .chain(
                self.open
                    .iter()
                    .flat_map(|o| o.cuts.iter().map(|(d, t)| (d, t))),
            )
    }
    fn instances(
        &mut self,
        seed: u32,
        n: u32,
        transform: impl Fn(u32) -> ([f64; 2], f64, bool),
    ) -> Result<()> {
        if !(2..=1000).contains(&n) {
            return Err(invalid("Use 2 to 1000 instances including the seed"));
        }
        let (d, tool) = self
            .cuts()
            .nth(seed as usize)
            .map(|(d, t)| (d.clone(), t.clone()))
            .ok_or_else(|| invalid("Select a previous cut"))?;
        let f = self.frame;
        for i in 1..n {
            let (point, angle, mirror) = transform(i);
            let (s, c) = angle.to_radians().sin_cos();
            let sign = if mirror { -1. } else { 1. };
            let u = add(scale(f.u, c), scale(f.v, s));
            let v = scale(sub(scale(f.v, c), scale(f.u, s)), sign);
            let mut m: PlacementMatrix = std::array::from_fn(|i| {
                std::array::from_fn(|j| {
                    if j == 3 {
                        0.
                    } else {
                        u[i] * f.u[j] + v[i] * f.v[j] + f.normal[i] * f.normal[j]
                    }
                })
            });
            let p = f.point(point);
            let delta = if !mirror && angle == 0. {
                sub(p, f.origin)
            } else {
                sub(p, crate::model::placement::vector(m, p, true))
            };
            for j in 0..3 {
                m[j][3] = delta[j];
            }
            self.remove(tool.transformed(&m)?, d.clone())?;
        }
        Ok(())
    }
    fn change(&mut self, scene: &Scene, operation: &mut Operation) -> Result<()> {
        if self.open.is_some()
            && !matches!(
                operation,
                Operation::Refold { .. }
                    | Operation::Cutout { .. }
                    | Operation::SheetHole { .. }
                    | Operation::SheetSlot { .. }
                    | Operation::Punch { .. }
                    | Operation::SheetRectangularPattern { .. }
                    | Operation::SheetCircularPattern { .. }
                    | Operation::SheetMirror { .. }
            )
        {
            return Err(invalid("Refold this sheet before adding another bend"));
        }
        match operation {
            Operation::Unfold { inputs } => self.unfold(inputs),
            Operation::Refold { inputs } => self.refold(inputs),
            Operation::EdgeFlange { inputs } => self.extend(scene, inputs),
            Operation::Bend { inputs } => self.fold_lines(scene, inputs),
            Operation::Cutout { inputs } => self.cut(scene, inputs),
            Operation::SheetHole { inputs: x } => {
                self.preset(x.center, 0, x.diameter, x.diameter, 0., 0.)
            }
            Operation::SheetSlot { inputs: x } => {
                self.preset(x.center, 3, x.length, x.width, 0., x.angle)
            }
            Operation::Punch { inputs: x } => self.preset(
                x.center,
                x.shape.clone() as i32,
                x.width,
                x.height,
                x.radius,
                x.angle,
            ),
            Operation::SheetRectangularPattern { inputs: x } => {
                self.instances(x.seed, x.rows.saturating_mul(x.columns), |i| {
                    (
                        [
                            (i % x.columns) as f64 * x.pitch[0],
                            (i / x.columns) as f64 * x.pitch[1],
                        ],
                        0.,
                        false,
                    )
                })
            }
            Operation::SheetCircularPattern { inputs: x } => {
                if x.step == 0. {
                    return Err(invalid("Use a nonzero angular step"));
                }
                self.instances(x.seed, x.count, |i| (x.center, i as f64 * x.step, false))
            }
            Operation::SheetMirror { inputs: x } => {
                self.instances(x.seed, 2, |_| (x.point, 2. * x.angle, true))
            }
            _ => Err(invalid("A later solid edit prevents unfolding this sheet")),
        }
    }
}

// Inspect the most recent writer so that an ordinary solid operation cannot
// accidentally reuse an earlier manufacturing definition.
pub(crate) fn active_sheet(scene: &Scene, body: &BodyRef) -> bool {
    for entry in scene.timeline.iter().rev() {
        let Some(stored) = scene.features.get(entry.id()) else {
            continue;
        };
        let feature = &stored.data;
        if feature.new_solids.contains(body) || feature.affected_solids.contains(body) {
            return matches!(
                feature.operation,
                Operation::BaseFlange { .. }
                    | Operation::EdgeFlange { .. }
                    | Operation::Bend { .. }
                    | Operation::Cutout { .. }
                    | Operation::SheetHole { .. }
                    | Operation::SheetSlot { .. }
                    | Operation::Punch { .. }
                    | Operation::SheetRectangularPattern { .. }
                    | Operation::SheetCircularPattern { .. }
                    | Operation::SheetMirror { .. }
                    | Operation::Unfold { .. }
                    | Operation::Refold { .. }
            );
        }
    }
    false
}

fn model(scene: &Scene, body: &BodyRef) -> Result<Sheet> {
    if body.scene_id != scene.data.id || !scene.bodies.contains_key(&body.id) {
        return Err(invalid("Select a sheet body"));
    }
    if !active_sheet(scene, body) {
        return Err(invalid("Select an active sheet metal body"));
    }
    let cached = &scene.bodies[&body.id].shape.sheet;
    if let Some(sheet) = cached.get() {
        return Ok(sheet.as_ref().clone());
    }
    let mut sheet = None;
    for entry in &scene.timeline {
        let Some(stored) = scene.features.get(entry.id()) else {
            continue;
        };
        let feature = &stored.data;
        if feature.new_solids.contains(body) {
            let Operation::BaseFlange { inputs } = &feature.operation else {
                continue;
            };
            sheet = Some(Sheet::base(&mut inputs.clone(), scene)?);
        } else if sheet.is_some() && feature.affected_solids.contains(body) {
            sheet
                .as_mut()
                .ok_or_else(|| invalid("Missing sheet base"))?
                .change(scene, &mut feature.operation.clone())?;
            if let Some(open) = sheet.as_mut().and_then(|s| s.open.as_mut()) {
                if open.id.is_empty() {
                    open.id = feature.id.clone();
                }
            }
        }
    }
    let sheet = sheet.ok_or_else(|| invalid("Select a sheet metal body"))?;
    let _ = cached.set(std::rc::Rc::new(sheet.clone()));
    Ok(sheet)
}

pub(crate) fn info(scene: &Scene, body: &BodyRef) -> Result<SheetInfo> {
    let sheet = model(scene, body)?;
    Ok(SheetInfo {
        panels: sheet.panel_frames(),
        parents: sheet.parents(),
        rule: sheet.rule.clone(),
        cut_count: sheet.cuts().count() as u32,
        open_bends: sheet
            .open
            .iter()
            .flat_map(|o| {
                o.selected
                    .iter()
                    .enumerate()
                    .filter_map(|(i, b)| b.then_some(i as u32))
            })
            .collect(),
        axes: sheet.bend_axes(),
        thickness: sheet.rule.thickness,
        bends: sheet.bends,
        unfold_id: sheet.open.map(|o| o.id),
    })
}

pub(crate) fn flat(scene: &Scene, body: &BodyRef) -> Result<FlatPattern> {
    let sheet = model(scene, body)?;
    let mut pattern = sheet.pattern()?;
    pattern.panels = sheet.panel_frames();
    pattern.edges = sheet.free_edges(&pattern);
    Ok(pattern)
}

impl ModelingCommand for ConvertToSolid {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::ConvertToSolid {
            inputs: Box::new(self),
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let body = scene
            .bodies
            .get(&self.body.id)
            .filter(|b| b.reference == self.body && active_sheet(scene, &self.body))
            .ok_or_else(|| invalid("Select a sheet to convert"))?;
        let mut converted = body.clone();
        converted.shape.sheet.take();
        let update = BodyUpdate {
            body: converted,
            material_changed: true,
        };
        Ok(ProposedChanges {
            operation: self.operation(),
            created: vec![],
            updated: vec![update],
            removed: vec![],
            intersection: None,
            pattern_tools: vec![],
        })
    }
}

impl ModelingCommand for BaseFlange {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.profile.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::BaseFlange {
            inputs: Box::new(self),
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let sheet = Sheet::base(&mut self, scene)?;
        Ok(ProposedChanges {
            operation: self.operation(),
            created: vec![sheet.evaluated_shape()?],
            updated: vec![],
            removed: vec![],
            intersection: None,
            pattern_tools: vec![],
        })
    }
}

macro_rules! sheet_command {
    ($name:ident) => {
        impl ModelingCommand for $name {
            const REUSE_PREVIEW: bool = true;
            const SHEET_INPUT: bool = true;
            fn scene_id(&self) -> Result<&str> {
                Ok(&self.body.scene_id)
            }
            fn operation(self) -> Operation {
                Operation::$name {
                    inputs: Box::new(self),
                }
            }
            fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
                self.evaluate_preview(scene, &mut PreviewData::default())
            }
            fn evaluate_preview(
                self,
                scene: &Scene,
                data: &mut PreviewData,
            ) -> Result<ProposedChanges> {
                let body = scene
                    .bodies
                    .get(&self.body.id)
                    .filter(|b| b.reference == self.body)
                    .ok_or_else(|| invalid("Select a sheet body"))?;
                let mut sheet = if let Some(cache) = &mut data.sheet {
                    match &cache.input {
                        Some((id, revision, input))
                            if *id == self.body && *revision == body.revision =>
                        {
                            input.clone()
                        }
                        _ => {
                            let input = model(scene, &self.body)?;
                            cache.input = Some((self.body.clone(), body.revision, input.clone()));
                            input
                        }
                    }
                } else {
                    model(scene, &self.body)?
                };
                let mut operation = self.operation();
                sheet.change(scene, &mut operation)?;
                if let Operation::Bend { inputs } = &operation {
                    if let Some(bend) = sheet.bends.last() {
                        let a = sheet.frame.point(bend.start);
                        let b = sheet.frame.point(bend.end);
                        let u = cross(unit(sub(b, a))?, sheet.frame.normal);
                        let v = scale(sheet.frame.normal, bend.angle.signum());
                        let offset = match inputs.position {
                            Some(BendPosition::Start) => -bend.allowance / 2.,
                            Some(BendPosition::End) => bend.allowance / 2.,
                            _ => 0.,
                        };
                        let handle = PlaneFrame {
                            origin: add(scale(add(a, b), 0.5), scale(u, offset)),
                            u,
                            v,
                            normal: cross(u, v),
                        };
                        data.bend_handle = Some(sheet.place_handle(handle));
                    }
                }
                let update = BodyUpdate {
                    body: Body {
                        reference: body.reference.clone(),
                        created_at: body.created_at,
                        revision: 0,
                        shape: sheet.evaluated_shape()?,
                    },
                    material_changed: true,
                };
                Ok(ProposedChanges {
                    operation,
                    created: vec![],
                    updated: vec![update],
                    removed: vec![],
                    intersection: None,
                    pattern_tools: vec![],
                })
            }
        }
    };
}
sheet_command!(EdgeFlange);
sheet_command!(Bend);
sheet_command!(Cutout);
sheet_command!(SheetHole);
sheet_command!(SheetSlot);
sheet_command!(Punch);
sheet_command!(SheetRectangularPattern);
sheet_command!(SheetCircularPattern);
sheet_command!(SheetMirror);
sheet_command!(Unfold);
sheet_command!(Refold);

mod bends;
