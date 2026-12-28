use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{PrismOptions, PrismSide, Shape, SheetChange},
    model::{Body, Scene},
    protocol::*,
    sketch::Boundary,
};
mod dxf;
pub(crate) use dxf::export;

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
        || r.corner_extension_factor.is_some_and(|v| !v.is_finite() || v < 0.)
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

struct Sheet {
    rule: SheetRule,
    frame: PlaneFrame,
    folded: Shape,
    blank: Shape,
    bends: Vec<FlatBend>,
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
            blank: folded.clone(),
            folded,
            bends: vec![],
        })
    }

    fn pattern(&self) -> Result<FlatPattern> {
        let mut pattern = FlatPattern {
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

    fn cut(&mut self, scene: &Scene, input: &Cutout) -> Result<()> {
        if input.profiles.is_empty() {
            return Err(invalid("Select cutout profiles"));
        }
        for region in &input.profiles {
            let (tool, frame) = profile(scene, region)?;
            let t = self.rule.thickness;
            if dot(frame.normal, self.frame.normal).abs() < 1. - 1e-9
                || dot(sub(frame.origin, self.frame.origin), self.frame.normal).abs()
                    > t / 2. + 1e-6
            {
                return Err(invalid("Select a profile on the base panel"));
            }
            let mut data = SheetChange::default();
            // The sketch may be on either skin or the original support plane.
            data.leg = dot(sub(self.frame.origin, frame.origin), self.frame.normal);
            data.normal = self.frame.normal;
            data.thickness = t;
            let before = self.folded.volume()? - self.blank.volume()?;
            self.folded = self.folded.sheet_change(Some(tool), &data)?;
            self.blank = self.blank.sheet_change(Some(tool), &data)?;
            if (self.folded.volume()? - self.blank.volume()? - before).abs() > 1e-6 {
                return Err(invalid("Cutout crosses a bend or a second panel"));
            }
        }
        Ok(())
    }

    fn change(&mut self, scene: &Scene, operation: &mut Operation) -> Result<()> {
        match operation {
            Operation::EdgeFlange { inputs } => self.extend(scene, inputs),
            Operation::Bend { inputs } => self.fold(scene, inputs),
            Operation::Cutout { inputs } => self.cut(scene, inputs),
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
            );
        }
    }
    false
}

fn model(scene: &Scene, body: &BodyRef) -> Result<Sheet> {
    if body.scene_id != scene.data.id || !scene.bodies.contains_key(&body.id) {
        return Err(invalid("Select a sheet body"));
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
        }
    }
    sheet.ok_or_else(|| invalid("Select a sheet metal body"))
}

pub(crate) fn flat(scene: &Scene, body: &BodyRef) -> Result<FlatPattern> {
    if !active_sheet(scene, body) {
        return Err(invalid("Select an active sheet metal body"));
    }
    let sheet = model(scene, body)?;
    let mut pattern = sheet.pattern()?;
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
        let update = BodyUpdate {
            body: body.clone(),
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
            created: vec![sheet.folded],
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
            fn scene_id(&self) -> Result<&str> {
                Ok(&self.body.scene_id)
            }
            fn operation(self) -> Operation {
                Operation::$name {
                    inputs: Box::new(self),
                }
            }
            fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
                let mut sheet = model(scene, &self.body)?;
                let body = &scene.bodies[&self.body.id];
                let mut operation = self.operation();
                sheet.change(scene, &mut operation)?;
                let update = BodyUpdate {
                    body: Body {
                        reference: body.reference.clone(),
                        created_at: body.created_at,
                        revision: 0,
                        shape: sheet.folded,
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

mod bends;
