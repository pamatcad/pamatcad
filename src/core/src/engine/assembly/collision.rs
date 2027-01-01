use super::{column, invalid, origin, Build, DrivePreview, Rule, System};
use crate::{
    engine::parts::shape_bounds,
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    model::{
        construction::{cross, dot, plane, sub},
        output::{occurrences, within},
        placement::{compose, inverse, vector, IDENTITY},
        Scene,
    },
    protocol::{AssemblyInterference, AssemblyPair, JointKind, Parts, PlacementMatrix},
};
use std::collections::{BTreeMap, BTreeSet};

// All distances below are millimetres. Match OCCT's Precision::Confusion()
// for touching, with a larger spatial bracket when locating a moving stop.
const TOUCH: f64 = 1e-7;
const RESOLUTION: f64 = 1e-5;
type Point = [f64; 3];
type Bounds = [Point; 2];
type Pose = Vec<PlacementMatrix>;
type Hit = (f64, Vec<AssemblyPair>);

struct Solid<'a> {
    path: String,
    body: &'a str,
    shape: &'a Shape,
    bounds: Bounds,
    rotor: Option<Rotor>,
}

// A fixed pivot stays inside the same world frame for the entire sweep.
// Establish the enclosing radius lazily, only for pairs that survive both
// swept box tests. A failed support query just falls back to exact distance.
struct Rotor {
    center: Point,
    local: PlacementMatrix,
    radius: std::cell::OnceCell<Option<f64>>,
}

// Eight diameters bound a regular 16-gon. Every radial direction is
// within pi/16 of a support normal, including eccentric features.
fn radial_bound(shape: &Shape, local: PlacementMatrix) -> Option<f64> {
    let mut support = 0_f64;
    for i in 0..8 {
        let (s, c) = (i as f64 * std::f64::consts::FRAC_PI_8).sin_cos();
        let direction = vector(local, [c, s, 0.], false);
        let frame = plane(origin(local), direction, None).ok()?;
        let [lo, hi] = shape.axial_bounds(None, frame).ok()?;
        support = support.max(lo.abs()).max(hi.abs());
    }
    let radius = support / (std::f64::consts::PI / 16.).cos();
    Some(radius + TOUCH * (1. + radius))
}

fn rotationally_separated(a: &Solid, b: &Solid, clearance: f64) -> bool {
    if a.rotor.is_none() || b.rotor.is_none() {
        return false;
    }
    let enclosing = |solid: &Solid| {
        let rotor = solid.rotor.as_ref()?;
        let radius = rotor.radius.get_or_init(|| {
            let radial = radial_bound(solid.shape, rotor.local)?;
            let frame = plane(origin(rotor.local), column(rotor.local, 2), None).ok()?;
            let [lo, hi] = solid.shape.axial_bounds(None, frame).ok()?;
            let radius = radial.hypot(lo.abs().max(hi.abs()));
            Some(radius + TOUCH * (1. + radius))
        });
        radius.map(|r| (rotor.center, r))
    };
    let (Some((ca, ra)), Some((cb, rb))) = (enclosing(a), enclosing(b)) else {
        return false;
    };
    let delta = sub(ca, cb);
    dot(delta, delta) > (ra + rb + clearance + TOUCH).powi(2)
}

// A definition owns the shape and local bounds. Only the path and placement
// differ for linked copies. The empty path denotes a fixed root body.
fn solids<'a>(scene: &'a Scene, parts: &Parts) -> Result<Vec<Solid<'a>>> {
    let live = occurrences(parts);
    let mut solids = Vec::new();
    for (body, data) in &scene.bodies {
        if !data.shape.is_solid() {
            continue;
        }
        let mut bounds = shape_bounds(&data.shape)?;
        for i in 0..3 {
            if bounds[0][i] > bounds[1][i] {
                let [lo, hi] = &mut bounds;
                std::mem::swap(&mut lo[i], &mut hi[i]);
            }
        }
        let mut add = |path: &str| {
            solids.push(Solid {
                path: path.to_owned(),
                body,
                shape: &data.shape,
                bounds,
                rotor: None,
            })
        };
        if let Some(owner) = parts.owners.get(body) {
            for (path, occurrence) in &live {
                if occurrence.part == owner {
                    add(path);
                }
            }
        } else {
            add("");
        }
    }
    Ok(solids)
}

fn placements(solids: &[Solid], parts: &Parts) -> Result<Pose> {
    let live = occurrences(parts);
    solids
        .iter()
        .map(|solid| {
            if solid.path.is_empty() {
                return Ok(IDENTITY);
            }
            live.get(&solid.path)
                .map(|p| p.world)
                .ok_or_else(|| invalid("Collision participant no longer exists"))
        })
        .collect()
}

fn corners(bounds: Bounds) -> impl Iterator<Item = Point> {
    (0..8).map(move |mask: usize| std::array::from_fn(|i| bounds[(mask >> i) & 1][i]))
}

// A zero excursion requests a static check including the common volume.
// Leave the ordered decision about first contact on the engine thread.
fn measure<'a>(
    solids: &'a [Solid<'a>],
    pose: &'a Pose,
    queries: &'a [(usize, usize, f64)],
) -> Result<impl Iterator<Item = AssemblyPair> + 'a> {
    let jobs = queries.iter().map(|&(i, j, travel)| {
        (
            [i, j].map(|index| (solids[index].shape, &pose[index])),
            travel <= RESOLUTION,
        )
    });
    let measured = Shape::solid_pairs(jobs).map_err(|(index, error)| {
        let (i, j, _) = queries[index];
        let (a, b) = (&solids[i], &solids[j]);
        CoreError::new(
            error.code,
            format!(
                "Interference check failed for {} / {} and {} / {}: {}",
                a.path, a.body, b.path, b.body, error.message
            ),
        )
    })?;
    Ok(queries
        .iter()
        .zip(measured)
        .map(move |(&(i, j, _), (points, gap, volume))| AssemblyPair {
            a: solids[i].path.clone(),
            b: solids[j].path.clone(),
            body_a: solids[i].body.to_owned(),
            body_b: solids[j].body.to_owned(),
            points,
            gap,
            volume,
        }))
}

pub(crate) fn interference(
    scene: &Scene,
    mut input: AssemblyInterference,
) -> Result<Vec<AssemblyPair>> {
    let clearance = input
        .clearance
        .as_mut()
        .map(|v| v.resolve_in_scene(scene, scene.data.units.length))
        .transpose()?
        .unwrap_or(0.);
    if !(clearance.is_finite() && clearance >= 0.) {
        return Err(invalid("Clearance must be a nonnegative length"));
    }
    let parts = scene.parts();
    let solids = solids(scene, &parts)?;
    let pose = placements(&solids, &parts)?;
    let mut selected = BTreeSet::new();
    if let Some(paths) = input.paths {
        let live = occurrences(&parts);
        if paths.is_empty() {
            return Err(invalid("Select one or more Part occurrences"));
        }
        for path in paths {
            let key = super::key(&path);
            if path.iter().any(|id| id.contains('|'))
                || !live.contains_key(&key)
                || !solids.iter().any(|s| within(&s.path, &key))
                || !selected.insert(key)
            {
                return Err(invalid(
                    "Select distinct Part occurrences containing solids",
                ));
            }
        }
    }
    let include: Vec<_> = solids
        .iter()
        .map(|s| selected.is_empty() || selected.iter().any(|p| within(&s.path, p)))
        .collect();
    let queries: Vec<_> = candidates(&solids, [&pose; 3], clearance, false)
        .into_iter()
        .filter(|&(i, j)| include[i] || include[j])
        .map(|(i, j)| (i, j, 0.))
        .collect();
    let measurements = measure(&solids, &pose, &queries)?;
    Ok(measurements
        .filter(|p| p.gap <= clearance + TOUCH)
        .collect())
}

// Sweep a world-coordinate slab along X. Keep a stable pair order even as
// the moving occurrences change order and two pairs reach contact together.
fn candidates(
    solids: &[Solid],
    poses: [&Pose; 3],
    clearance: f64,
    moving_only: bool,
) -> Vec<(usize, usize)> {
    let mut bounds: Vec<_> = solids
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let frames = poses.map(|p| p[i]);
            let stationary = frames[0] == frames[1] && frames[1] == frames[2];
            (i, envelope(s.bounds, frames), stationary)
        })
        .collect();
    bounds.sort_by(|(_, a, _), (_, b, _)| a[0][0].total_cmp(&b[0][0]));
    let mut contacts = Vec::new();
    let gap = clearance + TOUCH;
    for (k, &(i, a, fixed_a)) in bounds.iter().enumerate() {
        for &(j, b, fixed_b) in &bounds[k + 1..] {
            if b[0][0] > a[1][0] + gap {
                break;
            }
            if moving_only && ((fixed_a && fixed_b) || solids[i].path == solids[j].path) {
                continue;
            }
            if (1..3).any(|axis| b[0][axis] > a[1][axis] + gap || a[0][axis] > b[1][axis] + gap) {
                continue;
            }
            contacts.push((i.min(j), i.max(j)));
        }
    }
    contacts.sort_unstable();
    contacts
}

// Bound a swept occurrence in either world or relative coordinates. Translation
// sweeps a corner along its chord. For a regular rotation plus translation,
// p(t) = center + u cos(th) + v sin(th) + d t on [-1,1]. Midpoint sag is
// u(1-cos h). The orthogonal departure from the chord is bounded by
// |v| h^3/6 <= |v| (1-cos h)/2 for segments up to 30 degrees. This term
// matters when a translation cancels an arc's tangential component.
fn envelope(moving: Bounds, relative: [PlacementMatrix; 3]) -> Bounds {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    let turn = compose(relative[2], inverse(relative[0]));
    let axis = [
        turn[2][1] - turn[1][2],
        turn[0][2] - turn[2][0],
        turn[1][0] - turn[0][1],
    ];
    let norm = dot(axis, axis).sqrt();
    for point in corners(moving) {
        let [a, b, c] = relative.map(|m| vector(m, point, true));
        let bow = std::array::from_fn(|k| b[k] - (a[k] + c[k]) * 0.5);
        let side = if norm > 1e-10 {
            cross(axis, bow).map(|d| d.abs() * 0.5 / norm)
        } else {
            [0.; 3]
        };
        for k in 0..3 {
            lo[k] = lo[k].min(a[k].min(c[k]) + 2. * bow[k].min(0.) - side[k]);
            hi[k] = hi[k].max(a[k].max(c[k]) + 2. * bow[k].max(0.) + side[k]);
        }
    }
    [lo, hi]
}

fn separated(
    reference: Bounds,
    moving: Bounds,
    relative: [PlacementMatrix; 3],
    clearance: f64,
) -> bool {
    let [lo, hi] = envelope(moving, relative);
    (0..3).any(|k| {
        lo[k] - reference[1][k] >= clearance - TOUCH || reference[0][k] - hi[k] >= clearance - TOUCH
    })
}

// Every point of the solid is a convex combination of box corners. Bound
// its excursion from the midpoint using the chord and both arc terms.
fn excursion(bounds: Bounds, relative: [PlacementMatrix; 3]) -> f64 {
    let mut max: f64 = 0.;
    for point in corners(bounds) {
        let [a, b, c] = relative.map(|m| vector(m, point, true));
        let d = sub(c, a);
        let bow = std::array::from_fn(|k| b[k] - (a[k] + c[k]) * 0.5);
        let bound = dot(d, d).sqrt() * 0.5 + 2. * dot(bow, bow).sqrt();
        max = max.max(bound);
    }
    2. * max
}

// Proofs are keyed by solid occurrence, never by Part alone. A directly
// driven joint bounds its travel. A revolute bearing also has a known
// envelope when a motion link or a chain drives it indirectly.
pub(super) struct JointSweep<'a> {
    sys: &'a System,
    cache: &'a mut DrivePreview,
    deltas: [Option<f64>; 6],
    neighbours: BTreeMap<(&'a str, &'a str), f64>,
    attempted: BTreeSet<(usize, usize)>,
}

impl<'a> JointSweep<'a> {
    pub(super) fn new(
        sys: &'a System,
        cache: &'a mut DrivePreview,
        deltas: [Option<f64>; 6],
    ) -> Self {
        let mut neighbours = BTreeMap::new();
        for guide in &sys.guides {
            for (i, j, minimum) in guide.neighbours() {
                let paths = (sys.nodes[i].path.as_str(), sys.nodes[j].path.as_str());
                neighbours.insert(paths, minimum);
                neighbours.insert((paths.1, paths.0), minimum);
            }
        }
        Self {
            sys,
            cache,
            deltas,
            neighbours,
            attempted: BTreeSet::new(),
        }
    }

    fn clear(&mut self, pair: (usize, usize), a: &Solid, b: &Solid) -> bool {
        let gap = self.cache.clearance;
        let paths = (a.path.as_str(), b.path.as_str());
        if let Some(minimum) = self.neighbours.get(&paths) {
            let mut radius = |solid: &Solid| {
                *self
                    .cache
                    .shoe_radii
                    .entry(solid.body.to_owned())
                    .or_insert_with(|| radial_bound(solid.shape, IDENTITY))
            };
            return radius(a)
                .zip(radius(b))
                .is_some_and(|(x, y)| x + y + gap + TOUCH < *minimum);
        }
        for rule in &self.sys.rules {
            let Rule::Joint {
                a: left,
                b: right,
                base,
                tail,
                index,
            } = rule
            else {
                continue;
            };
            let j = *index;
            let joint = &self.sys.joints[j];
            if j != self.cache.joint && joint.kind != JointKind::Revolute {
                continue;
            }
            let pa = self.sys.nodes[left.node].path.as_str();
            let pb = self.sys.nodes[right.node].path.as_str();
            let (a, b) = if paths == (pa, pb) {
                (a, b)
            } else if paths == (pb, pa) {
                (b, a)
            } else {
                continue;
            };
            let axis = match joint.kind {
                JointKind::PinSlot => 0,
                JointKind::Slider
                | JointKind::Cylindrical
                | JointKind::Revolute
                | JointKind::Ball => 2,
                _ => continue,
            };
            let stroke = joint.limits[axis].map_or(Some([0., 0.]), |l| {
                (l.low.is_finite() && l.high.is_finite()).then_some([l.low, l.high])
            });
            // An undriven slide may float during a solve. Only its limits bound it.
            let span = match (joint.limits[axis], self.deltas[axis]) {
                (Some(_), Some(d)) => {
                    let start = self.sys.start.travel[j][axis];
                    [start.min(start + d), start.max(start + d)]
                }
                _ => match stroke {
                    Some(s) => s,
                    None => return false,
                },
            };
            let covers = |[lo, hi]: [f64; 2]| lo <= span[0] && hi >= span[1];
            if self.cache.intervals.get(&pair).copied().is_some_and(covers) {
                return true;
            }
            if !self.attempted.insert(pair) {
                return false;
            }
            // A in B = fb * translation * rotation * inverse(fa). The kernel
            // verifies symmetry before omitting rotation from the envelope.
            let fa = compose(left.local, inverse(*tail));
            let fb = compose(right.local, *base);
            let full = stroke.filter(|&s| covers(s) && s != span);
            for range in full.into_iter().chain([span]) {
                let [lo, hi] = range;
                let frames = [lo, lo * 0.5 + hi * 0.5, hi].map(|value| {
                    let mut slide = IDENTITY;
                    slide[axis][3] = value;
                    compose(fb, compose(slide, inverse(fa)))
                });
                // A slot's translation precedes its spin, so only A's pin
                // has a straight path in B. Inverting that path is unsafe.
                if a.shape
                    .sweep_clear(b.shape, &frames, Some((&fa, joint.kind)), gap)
                    .unwrap_or(false)
                    || (joint.kind != JointKind::PinSlot
                        && b.shape
                            .sweep_clear(
                                a.shape,
                                &frames.map(inverse),
                                Some((&fb, joint.kind)),
                                gap,
                            )
                            .unwrap_or(false))
                {
                    self.cache.intervals.insert(pair, range);
                    return true;
                }
            }
            return false;
        }
        false
    }
}

struct Sweep<'a, F> {
    joint: Option<JointSweep<'a>>,
    solids: &'a [Solid<'a>],
    clearance: f64,
    pose: F,
    budget: usize,
    contact_budget: usize,
}

impl<F: FnMut(f64) -> Result<Parts>> Sweep<'_, F> {
    fn at(&mut self, t: f64) -> Result<Pose> {
        if self.budget == 0 {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Motion clearance is indeterminate. Try a shorter move.",
            ));
        }
        self.budget -= 1;
        placements(self.solids, &(self.pose)(t)?)
    }

    fn trace(
        &mut self,
        start: (f64, &Pose),
        end: (f64, &Pose),
        subset: Option<&[(usize, usize)]>,
    ) -> Result<Option<Hit>> {
        let t = (start.0 + end.0) * 0.5;
        if end.0 - start.0 < f64::EPSILON {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Could not resolve first contact",
            ));
        }
        let mid = self.at(t)?;
        let broad;
        let possible = if let Some(subset) = subset {
            subset
        } else {
            broad = candidates(self.solids, [start.1, &mid, end.1], self.clearance, true);
            &broad
        };
        let mut queries = Vec::new();
        for &(i, j) in possible {
            let a = &self.solids[i];
            let b = &self.solids[j];
            let relative = [start.1, &mid, end.1].map(|p| compose(inverse(p[i]), p[j]));
            if separated(a.bounds, b.bounds, relative, self.clearance)
                || separated(b.bounds, a.bounds, relative.map(inverse), self.clearance)
            {
                continue;
            }
            let travel = excursion(b.bounds, relative);
            // Members moving rigidly together cannot introduce a new clash.
            if travel <= 1e-10 {
                continue;
            }
            if rotationally_separated(a, b, self.clearance)
                || self
                    .joint
                    .as_mut()
                    .is_some_and(|axis| axis.clear((i, j), a, b))
            {
                continue;
            }
            queries.push((i, j, travel));
        }
        let mut uncertain = Vec::new();
        let mut hits = Vec::new();
        let mut narrow = true;
        let measurements = measure(self.solids, &mid, &queries)?;
        for (&(i, j, travel), sample) in queries.iter().zip(measurements) {
            if sample.gap > self.clearance + travel + TOUCH {
                continue;
            }
            let (a, b) = (&self.solids[i], &self.solids[j]);
            if travel > RESOLUTION && sample.gap <= self.clearance + TOUCH {
                let relative = [start.1, &mid, end.1].map(|p| compose(inverse(p[i]), p[j]));
                if b.shape
                    .sweep_clear(a.shape, &relative, None, self.clearance)?
                    || a.shape
                        .sweep_clear(b.shape, &relative.map(inverse), None, self.clearance)?
                {
                    continue;
                }
            }
            if travel <= RESOLUTION {
                let blocked = |p: &AssemblyPair| p.volume > 0. || p.gap + TOUCH < self.clearance;
                if blocked(&sample) {
                    hits.push(sample);
                } else {
                    let last = measure(self.solids, end.1, &[(i, j, 0.)])?.next().unwrap();
                    if blocked(&last) {
                        hits.push(last);
                    } else if travel > TOUCH {
                        narrow = false;
                    } else {
                        // Persistent contact without a separating slab or a
                        // supported swept primitive cannot be certified by
                        // repeating the same near-zero distance test.
                        if self.contact_budget == 0 {
                            return Err(CoreError::new(ErrorCode::InvalidState,
                                format!("Could not verify continuous contact between {} / {} and {} / {}",a.path,a.body,b.path,b.body)));
                        }
                        self.contact_budget -= 1;
                        continue;
                    }
                }
            } else {
                narrow = false;
            }
            uncertain.push((i, j));
        }
        if uncertain.is_empty() {
            return Ok(None);
        }
        if narrow {
            return Ok(Some((start.0, hits)));
        }
        // Never skip an earlier event on another pair. Use the same retained
        // candidates in both halves, including movers driven indirectly.
        if let Some(hit) = self.trace(start, (t, &mid), Some(&uncertain))? {
            return Ok(Some(hit));
        }
        self.trace((t, &mid), end, Some(&uncertain))
    }
}

pub(super) fn sweep(
    build: &Build,
    end: &Parts,
    clearance: f64,
    angular_travel: f64,
    mut breaks: Vec<f64>,
    mut from: f64,
    joint: Option<JointSweep<'_>>,
    pose: impl FnMut(f64) -> Result<Parts>,
) -> Result<Option<Hit>> {
    if !clearance.is_finite() || clearance < 0. || !angular_travel.is_finite() {
        return Err(invalid("Expected finite travel and nonnegative clearance"));
    }
    // Use unwrapped travel. Matching start/end matrices can describe a full
    // turn with a collision in the middle.
    let segments = (angular_travel.abs() / std::f64::consts::FRAC_PI_6)
        .ceil()
        .max(1.) as usize;
    if segments > 4096 {
        return Err(invalid(
            "Split the motion into shorter rotations to check for collisions",
        ));
    }
    if from == 1. {
        return Ok(None);
    }
    let start = build.parts;
    let mut solids = solids(build.scene, start)?;
    if solids.windows(2).all(|s| s[0].path == s[1].path) {
        return Ok(None);
    }
    for rule in &build.system.rules {
        let Rule::Joint {
            a,
            b,
            base,
            tail,
            index,
        } = rule
        else {
            continue;
        };
        // The joint equation fixes the origin of A only for a stationary
        // reference and zero post-rotation offset. Never infer a fixed axis
        // from sampled poses, which may coincide after a whole revolution.
        if build.system.joints[*index].kind != JointKind::Revolute
            || build.system.free_parent(b.node) != 0
            || origin(*tail) != [0.; 3]
        {
            continue;
        }
        let center = origin(compose(b.world(&build.world), *base));
        let offset = sub(origin(a.world(&build.world)), center);
        if dot(offset, offset) > TOUCH * TOUCH {
            continue;
        }
        for solid in &mut solids {
            if solid.path == build.system.nodes[a.node].path {
                solid.rotor = Some(Rotor {
                    center,
                    local: a.local,
                    radius: Default::default(),
                });
            }
        }
    }
    let mut check = Sweep {
        joint,
        solids: &solids,
        clearance,
        pose,
        budget: 16384,
        contact_budget: 16,
    };
    let mut previous = if from == 0. {
        placements(&solids, start)?
    } else {
        check.at(from)?
    };
    breaks.extend((1..=segments).map(|i| i as f64 / segments as f64));
    breaks.sort_by(f64::total_cmp);
    breaks.dedup_by(|a, b| (*a - *b).abs() <= 1e-14);
    for to in breaks {
        if to <= from {
            continue;
        }
        let next = if to == 1. {
            placements(&solids, end)?
        } else {
            check.at(to)?
        };
        if let Some(hit) = check.trace((from, &previous), (to, &next), None)? {
            return Ok(Some(hit));
        }
        previous = next;
        from = to;
    }
    Ok(None)
}
