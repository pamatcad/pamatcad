use super::*;
use std::f64::consts::{PI, TAU};
use CamPurpose::*;

fn speed(tool: &CamTool, op: &CamOperation, m: &CamMachine, d: f64) -> Result<CamPreset> {
    let mut p = tool
        .presets
        .iter()
        .find(|p| p.id == op.preset)
        .ok_or_else(|| invalid("Pick a cutting preset"))?
        .clone();
    let o = &op.overrides;
    let rpm = o.rpm.unwrap_or(p.rpm);
    p.rpm = if !m.variable {
        m.max_rpm
    } else if p.surface {
        1000. * rpm / (PI * d)
    } else {
        rpm
    };
    p.feed = o.feed.unwrap_or(p.feed)
        * if p.per_tooth {
            p.rpm * tool.flutes as f64
        } else {
            1.
        };
    p.plunge = o.plunge.unwrap_or(p.plunge);
    p.ramp = o.ramp.unwrap_or(p.ramp);
    p.surface = false;
    p.per_tooth = false;
    if p.rpm < m.min_rpm
        || p.rpm > m.max_rpm
        || [p.feed, p.plunge, p.ramp, p.rpm]
            .iter()
            .any(|v| *v <= 0. || !v.is_finite())
    {
        return Err(invalid("Check spindle range and positive feeds"));
    }
    Ok(p)
}

// Slab intersection with the fixture envelope expanded by cutter/shank radius.
pub(super) fn blocked(a: V, b: V, bounds: [V; 2], radius: f64) -> bool {
    let (mut lo, mut hi) = (0f64, 1f64);
    for k in 0..3 {
        let min = if k == 2 {
            f64::NEG_INFINITY
        } else {
            bounds[0][k] - radius
        };
        let max = bounds[1][k] + if k == 2 { 0. } else { radius };
        let d = b[k] - a[k];
        if d.abs() < EPS {
            if a[k] < min || a[k] > max {
                return false;
            }
            continue;
        }
        let u = (min - a[k]) / d;
        let v = (max - a[k]) / d;
        lo = lo.max(u.min(v));
        hi = hi.min(u.max(v));
    }
    lo <= hi
}
fn interpolate(a: P, b: P, t: f64) -> P {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
fn contour(p: &[P], side: CamSide, r: f64) -> Result<Paths> {
    let shift = match side {
        CamSide::Centre => return Ok(vec![p.to_vec()]),
        CamSide::Left => r,
        CamSide::Right => -r,
    };
    if p.first() == p.last() {
        let direction = area(p).signum();
        let mut path = p.to_vec();
        path.pop();
        if direction < 0. {
            path.reverse();
        }
        let mut paths = offset(&[path], -shift * direction)?;
        for line in &mut paths {
            if direction < 0. {
                line.reverse();
            }
            line.push(line[0]);
        }
        return Ok(paths);
    }
    let normals: Vec<P> = p
        .windows(2)
        .map(|w| {
            let d = dist(w[0], w[1]);
            [(w[0][1] - w[1][1]) / d, (w[1][0] - w[0][0]) / d]
        })
        .collect();
    let mut path = vec![];
    for (i, &v) in p.iter().enumerate() {
        let a = normals[i.saturating_sub(1)];
        let b = normals[i.min(normals.len() - 1)];
        let scale = 1. + a[0] * b[0] + a[1] * b[1];
        if scale < 0.1 {
            return Err(invalid("Open contour corner too sharp"));
        }
        path.push([
            v[0] + shift * (a[0] + b[0]) / scale,
            v[1] + shift * (a[1] + b[1]) / scale,
        ]);
    }
    Ok(vec![path])
}
fn cleared(paths: &[CamPath], z: f64) -> Result<Paths> {
    let mut removed = vec![];
    for path in paths {
        let mut parts = vec![];
        let mut line = vec![];
        for m in &path.moves {
            if m.to[2] <= z + EPS && m.feed > 0. {
                line.push(xy(m.to));
            } else if !line.is_empty() {
                parts.push(std::mem::take(&mut line));
            }
        }
        if !line.is_empty() {
            parts.push(line)
        }
        removed.extend(polygons(4, path.diameter / 2., &parts, &[])?);
    }
    polygons(5, 0., &removed, &[])
}
struct Planner<'a> {
    machine: &'a CamMachine,
    fixtures: &'a [[V; 2]],
    path: CamPath,
    safe: f64,
    retract: f64,
    feed_z: f64,
    bottom: f64,
}
impl Planner<'_> {
    fn go(&mut self, purpose: CamPurpose, to: V) -> Result<()> {
        if self.path.moves.len() >= 200_000 || to.iter().any(|x| !x.is_finite() || x.abs() > 1e8) {
            return Err(invalid("Path size or coordinate limit exceeded"));
        }
        let p = &self.path.preset;
        let feed = match purpose {
            Rapid | Retract => 0.,
            Plunge => p.plunge,
            Ramp => p.ramp,
            _ => p.feed,
        };
        let a = self.path.moves.last().map(|m| m.to).unwrap_or(to);
        let delta = sub(to, a);
        let length = dot(delta, delta).sqrt();
        if !self.path.moves.is_empty() && length < EPS {
            return Ok(());
        }
        let radius = self.path.tool.shank.max(self.path.diameter) / 2.;
        if self.fixtures.iter().any(|&b| blocked(a, to, b, radius)) {
            return Err(invalid("Path intersects fixture clearance"));
        }
        let mut seconds = if feed > 0. { 60. * length / feed } else { 0. };
        for (k, v) in delta.iter().enumerate() {
            let distance = v.abs();
            let axis_time = 60. * distance / self.machine.velocity[k];
            if feed > 0. && axis_time > seconds + EPS {
                return Err(invalid("Feed exceeds axis velocity"));
            }
            seconds = seconds.max(axis_time);
        }
        for (k, v) in delta.iter().enumerate() {
            seconds = seconds.max(2. * (v.abs() / self.machine.acceleration[k]).sqrt());
        }
        self.path.seconds += seconds;
        self.path.moves.push(CamMotion {
            purpose,
            to,
            feed,
            seconds,
        });
        Ok(())
    }
    fn mill(&mut self, op: &CamOperation, line: &[P], top: f64, z: f64) -> Result<()> {
        if line.len() < 2 {
            return Err(invalid("Collapsed path"));
        }
        // A helix needs a tangent at the entry. Start midway along a long
        // edge rather than forcing half the helix outside a polygon corner.
        let mut rotated = Vec::new();
        let line = if op.entry == CamEntry::Helix {
            if line.first() != line.last() {
                return Err(invalid("Helix requires a closed path"));
            }
            let i = line
                .windows(2)
                .enumerate()
                .max_by(|(_, a), (_, b)| dist(a[0], a[1]).total_cmp(&dist(b[0], b[1])))
                .unwrap()
                .0;
            let mid = interpolate(line[i], line[i + 1], 0.5);
            rotated.push(mid);
            rotated.extend_from_slice(&line[i + 1..]);
            rotated.extend_from_slice(&line[1..=i]);
            rotated.push(mid);
            &rotated[..]
        } else {
            line
        };
        let start = line[0];
        let end = line[line.len() - 1];
        let length: f64 = line.windows(2).map(|p| dist(p[0], p[1])).sum();
        if length < EPS {
            return Err(invalid("Path too short"));
        }
        let lead = interpolate(start, line[1], -op.lead_in / dist(start, line[1]));
        self.go(Rapid, xyz(lead, self.safe))?;
        self.go(Rapid, xyz(lead, self.retract))?;
        self.go(Rapid, xyz(lead, self.feed_z))?;
        let slope = op.ramp_angle.to_radians().tan();
        if op.entry != CamEntry::Plunge
            && (!(0.1..=45.).contains(&op.ramp_angle) || op.lead_in > 0.)
        {
            return Err(invalid(
                "Use a ramp angle from 0.1 to 45 degrees without a lead-in",
            ));
        }
        match op.entry {
            CamEntry::Plunge => {
                if !op.tool.centre_cutting {
                    return Err(invalid("Tool cannot plunge"));
                }
                self.go(Plunge, xyz(lead, z))?;
                self.go(Lead, xyz(start, z))?;
            }
            CamEntry::Ramp => {
                self.go(Ramp, xyz(start, top))?;
                let n = ((top - z) / (length * slope)).ceil().max(1.);
                let mut distance = 0.;
                for k in 0..n as usize {
                    for i in 1..line.len() {
                        let j = if k % 2 == 0 { i } else { line.len() - 1 - i };
                        let prev = if k % 2 == 0 { j - 1 } else { j + 1 };
                        distance += dist(line[prev], line[j]);
                        self.go(
                            Ramp,
                            xyz(line[j], top - (top - z) * (distance / (n * length)).min(1.)),
                        )?;
                    }
                }
                if n as usize % 2 == 1 {
                    for &v in line.iter().rev() {
                        self.go(Cut, xyz(v, z))?;
                    }
                }
            }
            CamEntry::Helix => {
                let r = self.path.diameter * 0.25;
                let turns = ((top - z) / (TAU * r * slope)).ceil().max(1.);
                if turns > 3000. {
                    return Err(invalid("Helix too long"));
                }
                let count = turns as usize * 48;
                let side = if area(line) < 0. { -1. } else { 1. };
                let d = dist(start, line[1]);
                let u = [(line[1][0] - start[0]) / d, (line[1][1] - start[1]) / d];
                let v = [-u[1] * side, u[0] * side];
                for k in 0..=count {
                    let a = TAU * k as f64 / 48.;
                    let pt = std::array::from_fn(|i| {
                        start[i] + r * (u[i] * a.sin() + v[i] * (1. - a.cos()))
                    });
                    if k < 48 && !inside(pt, line) {
                        return Err(invalid("Helical entry does not fit the closed path"));
                    }
                    self.go(Ramp, xyz(pt, top - (top - z) * k as f64 / count as f64))?;
                }
            }
        }
        let mut intervals = vec![];
        for t in &op.tabs {
            if t.width <= 0.
                || t.height <= 0.
                || !(0.0..=1.0).contains(&t.position)
                || t.width >= length
                || t.height >= top - self.bottom
                || op.entry != CamEntry::Plunge
            {
                return Err(invalid(
                    "Check tab dimensions and use plunge entry for tabs",
                ));
            }
            // The centre must rise one radius before the tab and clear its far end.
            let span = t.width + self.path.diameter;
            let a = t.position * length - span / 2.;
            let b = a + span;
            if a <= 0. || b >= length {
                return Err(invalid("Move tab away from entry"));
            }
            intervals.push((a, b, self.bottom + t.height));
        }
        let mut at = 0.;
        for pair in line.windows(2) {
            let len = dist(pair[0], pair[1]);
            if len < EPS {
                continue;
            }
            let mut stops = vec![at, at + len];
            for &(a, b, _) in &intervals {
                for d in [a, b] {
                    if d > at && d < at + len {
                        stops.push(d)
                    }
                }
            }
            stops.sort_by(f64::total_cmp);
            for w in stops.windows(2) {
                let mid = (w[0] + w[1]) / 2.;
                let height = intervals
                    .iter()
                    .filter(|(a, b, _)| *a <= mid && mid <= *b)
                    .fold(z, |h, x| h.max(x.2));
                let p = |s: f64| xyz(interpolate(pair[0], pair[1], (s - at) / len), height);
                self.go(Plunge, p(w[0]))?;
                self.go(Cut, p(w[1]))?;
            }
            at += len;
        }
        let prev = line[line.len() - 2];
        let exit = interpolate(end, prev, -op.lead_out / dist(end, prev));
        self.go(Lead, xyz(exit, z))?;
        self.go(Retract, xyz(exit, self.retract))?;
        self.go(Retract, xyz(exit, self.safe))
    }
}
fn inside(q: P, line: &[P]) -> bool {
    let mut yes = false;
    for w in line.windows(2) {
        let (a, b) = (w[0], w[1]);
        if dist(a, q) < EPS {
            return true;
        }
        if (a[1] > q[1]) != (b[1] > q[1])
            && q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            yes = !yes
        }
    }
    yes
}
impl Job<'_> {
    pub(super) fn plan(
        &self,
        step: &CamStep,
        prior: &[CamPath],
        warnings: &mut Vec<String>,
    ) -> Result<CamPath> {
        let op = &step.operation;
        let t = &op.tool;
        let d = t.diameter * if t.inches { 25.4 } else { 1. };
        if d < EPS
            || t.flutes == 0
            || t.shank <= 0.
            || t.stickout < t.cutting_length
            || [op.radial, op.axial, op.lead_in, op.lead_out]
                .iter()
                .any(|&a| a < 0.)
        {
            return Err(invalid("Invalid tool or allowances"));
        }
        let preset = speed(t, op, &self.setup.machine, d)?;
        let (geometry, level) = self.geometry(op)?;
        let length = |text: &str| {
            Formula::Expression(text.replace("tool.diameter", &format!("({d} mm)")))
                .resolve_in_scene(self.scene, LengthUnit::Mm)
        };
        let height = |h: &CamHeight| -> Result<f64> {
            Ok(length(&h.offset)?
                + match h.reference {
                    CamReference::Geometry => level,
                    CamReference::Zero => 0.,
                    CamReference::StockTop => self.frame.max[2],
                    CamReference::StockBottom => self.frame.min[2],
                    CamReference::ModelTop => self.model[1][2],
                    CamReference::ModelBottom => self.model[0][2],
                })
        };
        let top = height(&op.top)?;
        let bottom = height(&op.bottom)? + op.axial;
        let safe = height(&op.clearance)?;
        let retract = height(&op.retract)?;
        let feed_z = height(&op.feed_height)?;
        let down = length(&op.stepdown)?;
        if down < EPS
            || top - bottom <= EPS
            || (op.entry != CamEntry::Plunge && top < self.frame.max[2] - EPS && !op.remaining)
            || safe < retract
            || retract < feed_z
            || feed_z < top.max(self.frame.max[2])
            || safe <= self.frame.max[2]
            || top.max(self.frame.max[2]) - bottom > t.cutting_length + EPS
            || (top - bottom) / down > 1000.
        {
            return Err(invalid("Check heights, stepdown and cutting length"));
        }
        let mut planner = Planner {
            machine: &self.setup.machine,
            fixtures: &self.fixtures,
            safe,
            retract,
            feed_z,
            bottom,
            path: CamPath {
                tool_change: true,
                spindle: CamSpindle {
                    rpm: preset.rpm,
                    manual: self.setup.machine.manual,
                    dwell: self.setup.machine.delay,
                    stop_after: true,
                },
                id: op.id.clone(),
                name: op.name.clone(),
                preset,
                tool: t.clone(),
                diameter: d,
                moves: vec![],
                seconds: self.setup.machine.delay,
            },
        };
        let r = d / 2.;
        let pocket = step.kind == CamKind::Pocket;
        let mut step_over = d * 0.6;
        let mut base = vec![];
        if pocket {
            if geometry.iter().any(|p| p.first() != p.last())
                || !op.tabs.is_empty()
                || op.lead_in > 0.
                || op.lead_out > 0.
            {
                return Err(invalid(
                    "Pocket requires closed regions without tabs or tangential leads",
                ));
            }
            step_over = length(if op.stepover.is_empty() {
                "0.6 * tool.diameter"
            } else {
                &op.stepover
            })?;
            if step_over < EPS || step_over > d {
                return Err(invalid(
                    "Stepover must be positive and no larger than diameter",
                ));
            }
            base = offset(&polygons(1, 0., &geometry, &[])?, -r - op.radial)?;
            if base.is_empty() {
                return Err(invalid("Tool does not fit pocket"));
            }
        } else {
            for p in &geometry {
                base.extend(contour(p, op.side, r + op.radial)?);
            }
            if base.is_empty() {
                return Err(invalid("Contour offset collapsed"));
            }
        }
        let mut z = top;
        while z > bottom + EPS {
            z = (z - down).max(bottom);
            let mut stock = self.stock(z)?;
            if op.remaining {
                stock = polygons(2, 0., &stock, &cleared(prior, z)?)?;
            }
            if stock.is_empty() {
                continue;
            }
            let contact = offset(&stock, r - EPS)?;
            if pocket {
                let mut rings = polygons(3, 0., &base, &contact)?;
                let mut passes = 0;
                while !rings.is_empty() {
                    for path in &rings {
                        let mut line = path.clone();
                        if op.climb != op.reverse {
                            line.reverse();
                        }
                        line.push(line[0]);
                        planner.mill(op, &line, top, z)?;
                    }
                    passes += 1;
                    if passes > 4096 {
                        return Err(invalid("Too many pocket offsets"));
                    }
                    // A final narrow region may disappear before the opposing
                    // cutter sweeps meet. Add a finishing loop for that core.
                    let next = offset(&rings, -step_over)?;
                    rings = if next.is_empty() && step_over > r {
                        offset(&rings, -(r - EPS).max(EPS))?
                    } else {
                        next
                    };
                }
            } else {
                for path in &base {
                    let mut segments = if op.remaining {
                        polygons(6, 0., std::slice::from_ref(path), &contact)?
                    } else {
                        vec![path.clone()]
                    };
                    // Preserve positions measured on the entire original chain.
                    if !segments.is_empty() && (!op.tabs.is_empty() || op.entry == CamEntry::Helix)
                    {
                        segments = vec![path.clone()];
                    }
                    for mut line in segments {
                        if op.reverse ^ (op.climb && op.side == CamSide::Left) {
                            line.reverse();
                        }
                        planner.mill(op, &line, top, z)?;
                    }
                }
            }
        }
        if planner.path.moves.is_empty() {
            warnings.push(format!("{}: no remaining stock", op.name));
        }
        for k in 0..3 {
            let (lo, hi) = planner
                .path
                .moves
                .iter()
                .fold((self.frame.min[k], self.frame.max[k]), |(lo, hi), m| {
                    (lo.min(m.to[k]), hi.max(m.to[k]))
                });
            if hi - lo > self.setup.machine.travel[k] + EPS {
                return Err(invalid("Path exceeds machine travel"));
            }
        }
        Ok(planner.path)
    }
}
