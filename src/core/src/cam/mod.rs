pub(crate) mod geometry;
mod motion;
mod post;
use crate::{
    error::{CoreError, ErrorCode, Result},
    model::Scene,
    protocol::*,
};
use geometry::*;
pub(crate) use post::post;

type P = [f64; 2];
type V = [f64; 3];
type Paths = Vec<Vec<P>>;
const EPS: f64 = 0.00001;
pub(crate) fn invalid(msg: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, msg)
}

// Only resolved snapshots reach the motion planner. Numeric inputs retain their base units.
fn value<U: Copy + Into<FormulaUnit>>(formula: &Formula<U>) -> Result<f64> {
    match formula {
        Formula::Number(n) => Ok(*n),
        Formula::Evaluated(e) => Ok(e.computed.value * e.computed.unit.into().scale()),
        Formula::Expression(_) => Err(invalid("Unresolved CAM dimension")),
    }
}

impl CamTool {
    pub(crate) fn diameter_mm(&self) -> Result<f64> {
        // Only a bare numeric diameter uses the selected tool unit.
        let diameter = value(&self.diameter)?;
        Ok(if self.inches && matches!(self.diameter, Formula::Number(_)) {
            diameter * 25.4
        } else {
            diameter
        })
    }
}

pub(crate) struct Job<'a> {
    scene: &'a Scene,
    setup: &'a CamSetup,

    travel: V,
    frame: CamFrame,
    model: [V; 2],
    fixtures: Vec<[V; 2]>,
}

impl<'a> Job<'a> {
    pub(crate) fn new(scene: &'a Scene, setup: &'a CamSetup) -> Result<Self> {
        let m = &setup.machine;
        let [x, y, z] = &m.travel;
        let travel = [value(x)?, value(y)?, value(z)?];
        let (top, bottom, side) = (value(&setup.top)?, value(&setup.bottom)?, value(&setup.side)?);
        if setup.id.is_empty()
            || setup.name.trim().is_empty()
            || setup.models.is_empty()
            || !(54..=59).contains(&setup.work_offset)
            || setup.anchor.iter().any(|&a| ![0., 0.5, 1.].contains(&a))
            || setup.anchor == [0.5; 3]
            || [top, bottom, side, m.delay]
                .iter()
                .any(|&a| a < 0.)
            || travel
                .iter()
                .chain(&m.velocity)
                .chain(&m.acceleration)
                .any(|&a| a <= 0.)
            || m.capacity != 1
            || m.min_rpm < 0.
            || m.max_rpm <= 0.
            || (m.variable && m.max_rpm < m.min_rpm)
        {
            return Err(invalid(
                "Invalid machine limits, model, anchor or stock dimensions",
            ));
        }
        let z = unit(setup.z)?;
        let y = unit(cross(z, setup.x))?;
        let mut frame = CamFrame {
            x: cross(y, z),
            y,
            z,
            origin: [0.; 3],
            min: [0.; 3],
            max: [0.; 3],
        };
        let model = bounds(&frame, setup.models.iter().map(|k| &scene.bodies[k]))?;
        let [lo, hi] = if let Some(stock) = &setup.stock {
            bounds(&frame, [&scene.bodies[stock]])?
        } else {
            [
                sub(model[0], [side, side, bottom]),
                add(model[1], [side, side, top]),
            ]
        };
        let size = sub(hi, lo);
        if (0..3).any(|k| size[k] <= EPS || size[k] > travel[k] + EPS) {
            return Err(invalid("Stock exceeds travel or has zero thickness"));
        }
        let zero = std::array::from_fn(|k| lo[k] + size[k] * setup.anchor[k]);
        frame.origin = std::array::from_fn(|k| dot([frame.x[k], frame.y[k], frame.z[k]], zero));
        frame.min = sub(lo, zero);
        frame.max = sub(hi, zero);
        let mut fixtures = vec![];
        for fix in &setup.fixtures {
            let (radial, axial) = (value(&fix.radial)?, value(&fix.axial)?);
            if radial < 0.
                || axial < 0.
                || setup.models.contains(&fix.body)
                || setup.stock.as_ref() == Some(&fix.body)
            {
                return Err(invalid("Invalid fixture selection or clearance"));
            }
            let [a, b] = bounds(&frame, [&scene.bodies[&fix.body]])?;
            let e = [radial, radial, axial];
            fixtures.push([sub(a, e), add(b, e)]);
        }
        Ok(Self {
            scene,
            setup,
            travel,
            frame,
            model: model.map(|v| sub(v, zero)),
            fixtures,
        })
    }

    pub(crate) fn generate(&self, steps: &[CamStep], ids: &[String]) -> Result<CamProgram> {
        let mut paths = Vec::new();
        let mut skipped = false;
        let mut warnings = vec![];
        for step in steps.iter().filter(|s| !s.suppressed) {
            if !ids.is_empty() && !ids.contains(&step.operation.id) {
                skipped = true;
                continue;
            }
            if skipped && step.operation.remaining {
                return Err(invalid(
                    "Include earlier steps required for remaining stock",
                ));
            }
            let path = self
                .plan(step, &paths, &mut warnings)
                .map_err(|e| invalid(&format!("{}: {}", step.operation.name, e.message)))?;
            paths.push(path);
        }
        if !ids.is_empty() && paths.len() != ids.len() {
            return Err(invalid("Unknown, suppressed or repeated operation"));
        }
        // A shared ID can have several physical revisions in one saved job.
        let mut previous: Option<usize> = None;
        for i in 0..paths.len() {
            if paths[i].moves.is_empty() {
                continue;
            }
            if let Some(j) = previous {
                let a = &paths[j].tool;
                let b = &paths[i].tool;
                let change = a.id != b.id
                    || a.revision != b.revision
                    || paths[j].diameter != paths[i].diameter;
                paths[i].tool_change = change;
                paths[j].spindle.stop_after = change;
                // Validate the link at the destination clearance, even across a pause.
                let from = paths[j].moves.last().unwrap().to;
                let to = paths[i].moves[0].to;
                let lift = [from[0], from[1], to[2]];
                let radius = value(&paths[i].tool.shank)?.max(paths[i].diameter) / 2.;
                if self.fixtures.iter().any(|&fixture| {
                    motion::blocked(from, lift, fixture, radius)
                        || motion::blocked(lift, to, fixture, radius)
                }) {
                    return Err(invalid("Inter-operation link intersects fixture clearance"));
                }
            }
            previous = Some(i);
        }
        Ok(CamProgram {
            version: 1,
            units: "mm".into(),
            setup: self.setup.id.clone(),
            frame: self.frame.clone(),
            machine: self.setup.machine.clone(),
            work_offset: self.setup.work_offset,
            paths,
            warnings,
        })
    }
}
