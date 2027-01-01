use super::modeling::{ModelingCommand, PreviewData, ProposedChanges};
use crate::{
    error::{CoreError, ErrorCode, Result},
    model::{
        construction::{cross, dot, plane, rotate, sub, unit},
        output::occurrences,
        placement::{compose, inverse, IDENTITY},
        Scene,
    },
    protocol::*,
    solid::align::Kind,
};
use std::collections::{BTreeMap, BTreeSet};

macro_rules! modeling {
    ($reuse:literal; $($name:ident),*) => {$(
        impl ModelingCommand for $name {
            const PART_SCOPED: bool = false;
            const REUSE_PREVIEW: bool = $reuse;
            fn scene_id(&self)->Result<&str>{Ok(&self.scene_id)}
            fn operation(self)->Operation{Operation::$name{ inputs: Box::new(self),result:None }}
            fn evaluate(self,scene:&Scene)->Result<ProposedChanges>{
                self.evaluate_preview(scene, &mut PreviewData::default())
            }
            fn evaluate_preview(self,scene:&Scene,data:&mut PreviewData)->Result<ProposedChanges>{
                let mut operation=self.operation();
                let solved=evaluate(scene,&mut operation,&mut data.drive)?;
                if let Operation::$name{result,..}=&mut operation{*result=Some(Box::new(solved));}
                Ok(ProposedChanges{operation,intersection:None,pattern_tools:vec![],created:vec![],updated:vec![],removed:vec![]})
            }
        }
    )*};
}
modeling!(false;
    AssemblyConnector,
    AssemblyJoint,
    AssemblyConstraint,
    AssemblyRigidGroup,
    AssemblyGuidedChain,
    AssemblyMotionLink,
    AssemblyFlexibility,
    AssemblyPosition,
    AssemblyMove
);
modeling!(true; AssemblyDrive);

fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
mod collision;
mod constraints;
mod solve;
mod transmission;
pub(super) use collision::interference;
use solve::*;
type Matrix = PlacementMatrix;
type Point = [f64; 3];
const NEW: &str = "$new";
const AXES: [&str; 6] = ["x", "y", "z", "rx", "ry", "rz"];

fn key(path: &[String]) -> String {
    if path.is_empty() {
        String::new()
    } else {
        format!("|{}", path.join("|"))
    }
}
fn origin(m: Matrix) -> Point {
    m.map(|r| r[3])
}
fn column(m: Matrix, n: usize) -> Point {
    m.map(|r| r[n])
}
fn frame(point: Point, z: Point, x: Option<Point>) -> Result<Matrix> {
    let f = plane(point, z, x)?;
    Ok(std::array::from_fn(|i| {
        [f.u[i], f.v[i], f.normal[i], f.origin[i]]
    }))
}
fn motion(values: [f64; 6]) -> Matrix {
    let mut m = IDENTITY;
    for i in 0..3 {
        if values[i + 3] != 0. {
            let axis = column(IDENTITY, i);
            for j in 0..3 {
                let v = rotate(column(m, j), axis, values[i + 3]);
                for k in 0..3 {
                    m[k][j] = v[k];
                }
            }
        }
        m[i][3] = values[i];
    }
    m
}
fn number<U: Copy + Into<FormulaUnit>>(
    value: &mut Option<Formula<U>>,
    scene: &Scene,
    unit: U,
    default: f64,
) -> Result<f64> {
    value
        .as_mut()
        .map(|v| v.resolve_in_scene(scene, unit))
        .transpose()
        .map(|v| v.unwrap_or(default))
}
fn coord<U: Copy + Into<FormulaUnit> + ts_rs::TS>(
    limit: Option<&mut AssemblyLimit<U>>,
    scene: &Scene,
    unit: U,
    enabled: bool,
    angular: bool,
) -> Result<Option<Limit>> {
    if !enabled && limit.is_some() {
        return Err(invalid("Coordinate is unavailable on this joint"));
    }
    if !enabled {
        return Ok(None);
    }
    let mut l = Limit {
        initial: 0.,
        low: f64::NEG_INFINITY,
        high: f64::INFINITY,
        home: 0.,
    };
    if let Some(v) = limit {
        l.low = number(&mut v.min, scene, unit, l.low)?;
        l.high = number(&mut v.max, scene, unit, l.high)?;
        l.initial = number(&mut v.initial, scene, unit, 0.)?;
        if v.lock.is_some() {
            let lock = number(&mut v.lock, scene, unit, 0.)?;
            if lock < l.low || lock > l.high {
                return Err(invalid("Lock is outside the joint limits"));
            }
            l.low = lock;
            l.high = lock;
            if v.initial.is_none() {
                l.initial = lock;
            }
        }
        l.home = number(&mut v.home, scene, unit, l.initial)?;
        if l.low > l.high
            || [l.initial, l.home]
                .iter()
                .any(|q| *q < l.low || *q > l.high)
        {
            return Err(invalid(
                "Check the joint limits, initial value, home and lock",
            ));
        }
        if angular {
            for q in [&mut l.initial, &mut l.low, &mut l.high, &mut l.home] {
                *q = q.to_radians();
            }
        }
    }
    Ok(Some(l))
}

fn joint_limits(input: &mut AssemblyJoint, scene: &Scene) -> Result<[Option<Limit>; 6]> {
    use JointKind::*;
    let k = input.kind;
    let u = &scene.data.units;
    let mut c = input.coordinates.as_mut();
    Ok([
        coord(
            c.as_mut().and_then(|c| c.x.as_mut()),
            scene,
            u.length,
            matches!(k, Planar | PinSlot),
            false,
        )?,
        coord(
            c.as_mut().and_then(|c| c.y.as_mut()),
            scene,
            u.length,
            k == Planar,
            false,
        )?,
        coord(
            c.as_mut().and_then(|c| c.z.as_mut()),
            scene,
            u.length,
            matches!(k, Slider | Cylindrical),
            false,
        )?,
        coord(
            c.as_mut().and_then(|c| c.rx.as_mut()),
            scene,
            u.angle,
            k == Ball,
            true,
        )?,
        coord(
            c.as_mut().and_then(|c| c.ry.as_mut()),
            scene,
            u.angle,
            k == Ball,
            true,
        )?,
        coord(
            c.as_mut().and_then(|c| c.rz.as_mut()),
            scene,
            u.angle,
            matches!(k, Revolute | Cylindrical | Planar | PinSlot | Ball),
            true,
        )?,
    ])
}

struct Build<'a> {
    scene: &'a Scene,
    parts: &'a Parts,
    system: System,
    connectors: BTreeMap<String, Anchor>,
    world: Vec<Matrix>,
    frames: Vec<Matrix>,
    targets: Vec<Target>,
    seed: Pose,
}

impl Build<'_> {
    fn geometry(&self, r: &mut AlignReference) -> Result<Anchor> {
        let node = self.system.find(&key(&r.path))?;
        let a = r.resolve(self.scene, self.parts, inverse(self.world[node]))?;
        let z = a.axis.unwrap_or([0., 0., 1.]);
        let mut local = frame(a.point, z, a.radial)?;
        // An occurrence can contain a reflection. Keep the world frame right handed.
        let w = self.world[node];
        if dot(column(w, 2), cross(column(w, 0), column(w, 1))) < 0. {
            for row in &mut local {
                row[1] = -row[1];
            }
        }
        Ok(Anchor {
            node,
            local,
            kind: a.kind,
        })
    }
    fn anchor(&self, r: &mut AssemblyReference) -> Result<Anchor> {
        match r {
            AssemblyReference::Geometry(g) => self.geometry(g),
            AssemblyReference::Connector(c) => self
                .connectors
                .get(&c.connector)
                .copied()
                .ok_or_else(|| invalid("Joint origin is unavailable")),
        }
    }
    fn paths(&self, paths: &[Vec<String>]) -> Result<Vec<usize>> {
        let mut seen = BTreeSet::new();
        if paths.is_empty() {
            return Err(invalid("Select Part occurrences"));
        }
        paths
            .iter()
            .map(|p| {
                if p.is_empty()
                    || paths
                        .iter()
                        .any(|other| p.len() > other.len() && p.starts_with(other))
                    || !seen.insert(p)
                {
                    return Err(invalid("Select distinct Parts without their descendants"));
                }
                self.system.find(&key(p))
            })
            .collect()
    }
    fn add(&mut self, id: &str, op: &mut Operation) -> Result<()> {
        let fresh = id == NEW;
        let scene = self.scene;
        let previous = op
            .assembly_result()
            .map(|r| r.frames.clone())
            .unwrap_or_default();
        match op {
            Operation::AssemblyMotionLink { inputs, .. } if !inputs.suppressed.unwrap_or(false) => {
                self.link(inputs, fresh)?;
            }
            Operation::AssemblyGuidedChain { inputs, .. }
                if !inputs.suppressed.unwrap_or(false) =>
            {
                self.guide(inputs)?;
            }
            Operation::AssemblyConnector { inputs: c, .. } => {
                if c.name.trim().is_empty() {
                    return Err(invalid("Enter a joint origin name"));
                }
                let a = self.geometry(&mut c.origin)?;
                let point = origin(a.world(&self.world));
                let direction = |r: &mut AlignReference| -> Result<Point> {
                    let anchor = self.geometry(r)?;
                    if anchor.node != a.node {
                        return Err(invalid(
                            "Choose joint origin geometry on the same occurrence",
                        ));
                    }
                    let f = anchor.world(&self.world);
                    if anchor.kind == Kind::Point {
                        unit(sub(origin(f), point))
                    } else {
                        Ok(column(f, 2))
                    }
                };
                let z =
                    c.z.as_mut()
                        .map(direction)
                        .transpose()?
                        .unwrap_or(column(a.world(&self.world), 2));
                let x =
                    c.x.as_mut()
                        .map(direction)
                        .transpose()?
                        .or_else(|| c.z.is_none().then(|| column(a.world(&self.world), 0)));
                let w = self.world[a.node];
                let axes = frame(
                    origin(a.local),
                    crate::model::placement::vector(inverse(w), z, false),
                    x.map(|v| crate::model::placement::vector(inverse(w), v, false)),
                )?;
                let m = frame(
                    point,
                    z,
                    Some(crate::model::placement::vector(w, column(axes, 0), false)),
                )?;
                self.connectors.insert(
                    id.to_owned(),
                    Anchor {
                        node: a.node,
                        local: compose(inverse(self.world[a.node]), m),
                        kind: Kind::Frame,
                    },
                );
                if fresh {
                    self.frames.push(m);
                }
            }
            Operation::AssemblyRigidGroup { inputs: g, .. } if !g.suppressed.unwrap_or(false) => {
                let ids = self.paths(&g.paths)?;
                if ids.len() < 2 {
                    return Err(invalid("A rigid group needs at least two Parts"));
                }
                let b = ids[0];
                for (i, &a) in ids.iter().enumerate().skip(1) {
                    let relative = if fresh {
                        compose(inverse(self.world[b]), self.world[a])
                    } else {
                        *previous
                            .get(i - 1)
                            .ok_or_else(|| invalid("Missing rigid group frame"))?
                    };
                    if fresh {
                        self.frames.push(relative);
                    }
                    self.system.rules.push(Rule::Rigid { a, b, relative });
                }
            }
            Operation::AssemblyJoint { inputs: j, .. } if !j.suppressed.unwrap_or(false) => {
                let a = self.anchor(&mut j.a)?;
                let b = self.anchor(&mut j.b)?;
                if a.node == b.node {
                    return Err(invalid("Select two different occurrences for the joint"));
                }
                let offset = number(&mut j.offset, scene, scene.data.units.length, 0.)?;
                let rotation =
                    number(&mut j.rotation, scene, scene.data.units.angle, 0.)?.to_radians();
                let flip = if j.flip.unwrap_or(false) {
                    std::f64::consts::PI
                } else {
                    0.
                };
                let base = motion([0., 0., offset, flip, 0., rotation]);
                if let Some(c) = &mut j.collision {
                    if number(&mut c.clearance, scene, scene.data.units.length, 0.)? < 0. {
                        return Err(invalid("Clearance must be nonnegative"));
                    }
                }
                let mut limits = joint_limits(j, scene)?;
                let max_swing = j
                    .max_swing
                    .as_mut()
                    .map(|f| f.resolve_in_scene(scene, scene.data.units.angle))
                    .transpose()?;
                if let Some(max) = max_swing {
                    if j.kind != JointKind::Ball || !(0.0..=180.).contains(&max) {
                        return Err(invalid("Maximum swing requires a ball joint and an angle from 0 to 180 degrees"));
                    }
                    for value in [|l: Limit| l.initial, |l: Limit| l.home] {
                        let tilt = (value(limits[3].unwrap()).cos()
                            * value(limits[4].unwrap()).cos())
                        .clamp(-1., 1.)
                        .acos();
                        if tilt > max.to_radians() + 1e-8 {
                            return Err(invalid("Initial value or home is outside the swing cone"));
                        }
                    }
                    if max == 0. {
                        for n in [3, 4] {
                            let l = limits[n].as_mut().unwrap();
                            if l.initial != 0. || l.home != 0. {
                                return Err(invalid(
                                    "A zero swing cone requires zero X and Y angles",
                                ));
                            }
                            l.low = 0.;
                            l.high = 0.;
                        }
                    }
                }
                let max_swing = max_swing.map(f64::to_radians);
                let initial = limits.map(|l| l.map_or(0., |l| l.initial));
                let aw = a.world(&self.world);
                let bw = b.world(&self.world);
                let tail = if j.placement == Some(JointPlacement::AsBuilt) {
                    if offset != 0. || rotation != 0. || flip != 0. {
                        return Err(invalid(
                            "As-built placement preserves the current offset and rotation",
                        ));
                    }
                    if fresh {
                        compose(inverse(compose(bw, motion(initial))), aw)
                    } else {
                        *previous
                            .get(2)
                            .ok_or_else(|| invalid("Missing as-built frame"))?
                    }
                } else {
                    IDENTITY
                };
                let index = self.system.joints.len();
                self.system.joints.push(Joint {
                    kind: j.kind,
                    id: id.to_owned(),
                    limits,
                    reference: b,
                    max_swing,
                });
                self.system.start.travel.push(initial);
                self.seed.travel.push(initial);
                self.system.rules.push(Rule::Joint {
                    a,
                    b,
                    base,
                    tail,
                    index,
                });
                if fresh {
                    self.frames = vec![bw, aw, tail];
                    let desired = compose(bw, compose(base, compose(motion(initial), tail)));
                    self.system.seed(&mut self.seed, a, b, desired);
                    for (n, l) in limits.iter().enumerate() {
                        if l.is_some_and(|l| l.low != l.high) {
                            self.targets.push(Target::Coordinate(index, n, initial[n]));
                        }
                    }
                }
            }
            Operation::AssemblyConstraint { inputs: c, .. } if !c.suppressed.unwrap_or(false) => {
                let mut picks = vec![self.anchor(&mut c.a)?, self.anchor(&mut c.b)?];
                for r in [&mut c.c, &mut c.d].into_iter().flatten() {
                    picks.push(self.anchor(r)?);
                }
                let a = picks[0];
                if picks.iter().all(|p| p.node == a.node) {
                    return Err(invalid("Select references on different occurrences"));
                }
                if c.kind == AssemblyConstraintKind::Insert
                    && picks.len() == 4
                    && (a.node != picks[2].node || picks[1].node != picks[3].node)
                {
                    return Err(invalid("Choose a seat on each corresponding Part"));
                }
                if c.kind == AssemblyConstraintKind::Width && picks[0].node != picks[1].node {
                    return Err(invalid("Choose both tab faces on the same occurrence"));
                }
                let kinds: Vec<_> = picks.iter().map(|p| p.kind).collect();
                let frames: Vec<_> = picks.iter().map(|p| p.world(&self.world)).collect();
                let dimension = constraints::validate(c, scene, &kinds, &frames)?;
                if fresh {
                    let desired = constraints::seed(c, &frames, &kinds, dimension);
                    let b = picks.iter().find(|p| p.node != a.node).unwrap();
                    self.system.seed(&mut self.seed, a, *b, desired);
                    self.frames = frames;
                }
                self.system.rules.push(Rule::Constraint {
                    input: c.clone(),
                    picks,
                    kinds,
                    dimension,
                });
            }
            Operation::AssemblyFlexibility { inputs: f, .. } if fresh => {
                let i = self.system.find(&key(&f.path))?;
                if i == 0 || !self.system.nodes.iter().any(|n| n.parent == i) {
                    return Err(invalid("Choose a subassembly containing child Parts"));
                }
            }
            Operation::AssemblyPosition { inputs: p, .. } if fresh => {
                if p.name.trim().is_empty() {
                    return Err(invalid("Enter a position name"));
                }
                if let Some(id) = &p.restore {
                    let Some(Operation::AssemblyPosition {
                        result: Some(r), ..
                    }) = scene.features.get(id).map(|f| &f.data.operation)
                    else {
                        return Err(invalid("Saved position is unavailable"));
                    };
                    for (path, &m) in &r.placements {
                        let i = self.system.find(path)?;
                        if !self.system.nodes[i].fixed {
                            self.seed.local[i] = m;
                        }
                    }
                    let w = self.system.world(&self.seed);
                    for (path, &m) in &r.placements {
                        let i = self.system.find(path)?;
                        self.targets
                            .push(Target::Pose(i, compose(w[self.system.nodes[i].parent], m)));
                    }
                    for (j, joint) in self.system.joints.iter().enumerate() {
                        if let Some(values) = r.coordinates.get(&joint.id) {
                            for (n, axis) in AXES.iter().enumerate() {
                                if let Some(v) = values.get(*axis) {
                                    let q = if n < 3 { *v } else { v.to_radians() };
                                    self.targets.push(Target::Coordinate(j, n, q));
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn load<'a>(scene: &'a Scene, parts: &'a Parts) -> Result<Build<'a>> {
        let system = System::new(parts);
        let mut build = Build {
            scene,
            parts,
            world: system.world(&system.start),
            seed: system.start.clone(),
            system,
            connectors: BTreeMap::new(),
            frames: vec![],
            targets: vec![],
        };
        let mut last = None;
        for entry in &scene.timeline {
            let Some(op) = scene.features.get(entry.id()).map(|f| &f.data.operation) else {
                continue;
            };
            if let Some(r) = op.assembly_result() {
                // Motion events contribute the most recent pose, never additional equations.
                if matches!(
                    op,
                    Operation::AssemblyJoint { .. }
                        | Operation::AssemblyConnector { .. }
                        | Operation::AssemblyConstraint { .. }
                        | Operation::AssemblyRigidGroup { .. }
                        | Operation::AssemblyGuidedChain { .. }
                        | Operation::AssemblyMotionLink { .. }
                ) {
                    build
                        .add(entry.id(), &mut op.clone())
                        .map_err(|mut error| {
                            error.message =
                                format!("Assembly feature {}. {}", entry.id(), error.message);
                            error
                        })?;
                }
                last = Some(r);
            }
        }
        if let Some(r) = last {
            for (j, joint) in build.system.joints.iter().enumerate() {
                if let Some(values) = r.coordinates.get(&joint.id) {
                    for (n, axis) in AXES.iter().enumerate() {
                        if let Some(value) = values.get(*axis) {
                            build.system.start.travel[j][n] =
                                if n < 3 { *value } else { value.to_radians() };
                        }
                    }
                }
            }
        }
        build.seed = build.system.start.clone();
        Ok(build)
    }
}

enum Travel {
    Drive {
        j: usize,
        deltas: [Option<f64>; 6],
    },
    Move {
        nodes: Vec<usize>,
        basis: Matrix,
        values: [f64; 6],
    },
}
impl Build<'_> {
    fn seed_at(&self, travel: &Travel, fraction: f64) -> (Pose, Vec<Target>) {
        let sys = &self.system;
        let mut pose = sys.start.clone();
        let mut targets = vec![];
        match travel {
            Travel::Drive { j, deltas } => {
                for (n, delta) in deltas.iter().enumerate() {
                    if let Some(delta) = delta {
                        let value = sys.start.travel[*j][n] + delta * fraction;
                        pose.travel[*j][n] = value;
                        targets.push(Target::Coordinate(*j, n, value));
                    }
                }
                for rule in &sys.rules {
                    if let Rule::Joint {
                        a,
                        b,
                        base,
                        tail,
                        index,
                    } = rule
                    {
                        if index == j {
                            let desired = compose(
                                b.world(&self.world),
                                compose(*base, compose(motion(pose.travel[*j]), *tail)),
                            );
                            sys.seed(&mut pose, *a, *b, desired);
                        }
                    }
                }
            }
            Travel::Move {
                nodes,
                basis,
                values,
            } => {
                let delta = compose(
                    *basis,
                    compose(motion(values.map(|v| v * fraction)), inverse(*basis)),
                );
                // A 360 degree ring drag and no motion have the same final
                // matrix. Pass the signed winding to coaxial joints explicitly.
                let turns: Vec<_> = (0..3).filter(|k| values[k + 3] != 0.).collect();
                if let [axis] = turns.as_slice() {
                    let parity = dot(
                        column(*basis, 2),
                        cross(column(*basis, 0), column(*basis, 1)),
                    );
                    for rule in &sys.rules {
                        let Rule::Joint {
                            a, b, base, index, ..
                        } = rule
                        else {
                            continue;
                        };
                        let joint = &sys.joints[*index];
                        if !nodes.contains(&a.node)
                            || sys.free_parent(b.node) != 0
                            || joint.limits[5].is_none()
                        {
                            continue;
                        }
                        // Rz Ry Rx. Each rotation axis is carried by the
                        // preceding factors, including an already tilted ball.
                        let mut axes = compose(b.world(&self.world), *base);
                        for k in (0..3).rev() {
                            let n = k + 3;
                            if joint.limits[n].is_none() {
                                continue;
                            }
                            let projection = dot(column(*basis, *axis), column(axes, k));
                            if projection.abs() > 1. - 1e-10 {
                                let q = pose.travel[*index][n]
                                    + (projection * parity).signum() * values[*axis + 3] * fraction;
                                pose.travel[*index][n] = q;
                                targets.push(Target::Coordinate(*index, n, q));
                                break;
                            }
                            let mut step = [0.; 6];
                            step[n] = pose.travel[*index][n];
                            axes = compose(axes, motion(step));
                        }
                    }
                }
                for &i in nodes {
                    let goal = compose(delta, self.world[i]);
                    let body = Anchor {
                        node: i,
                        local: IDENTITY,
                        kind: Kind::Frame,
                    };
                    sys.seed(&mut pose, body, Anchor { node: 0, ..body }, goal);
                    targets.push(Target::Pose(i, goal));
                }
            }
        }
        for target in &targets {
            if let Target::Coordinate(j, 5, _) = *target {
                sys.seed_followers(&mut pose, j);
            }
        }
        (pose, targets)
    }
    fn at(&self, travel: &Travel, fraction: f64) -> Result<Pose> {
        let (mut pose, targets) = self.seed_at(travel, fraction);
        self.system.solve(&mut pose, &targets, false)?;
        Ok(pose)
    }
}
// The preview overlay owns these proofs for one session, scene and document
// revision. Solid indices follow the ordered body and occurrence maps.
pub(super) struct DrivePreview {
    joint: usize,
    mode: CollisionMode,
    clearance: f64,
    prefix: Option<(usize, f64)>,
    intervals: BTreeMap<(usize, usize), [f64; 2]>,
    shoe_radii: BTreeMap<String, Option<f64>>,
}

fn evaluate(
    scene: &Scene,
    op: &mut Operation,
    preview: &mut Option<DrivePreview>,
) -> Result<AssemblyResult> {
    let previous = preview.take();
    let mut parts = scene.parts();
    if let Operation::AssemblyFlexibility { inputs: f, .. } = op {
        let path = key(&f.path);
        parts.flexible.retain(|p| p != &path);
        if f.flexible {
            parts.flexible.push(path);
        }
    }
    let mut build = Build::load(scene, &parts)?;
    let check_redundant = match op {
        Operation::AssemblyJoint { inputs, .. } => !inputs.suppressed.unwrap_or(false),
        Operation::AssemblyRigidGroup { inputs, .. } => !inputs.suppressed.unwrap_or(false),
        Operation::AssemblyConstraint { inputs, .. } => {
            !inputs.suppressed.unwrap_or(false)
                && inputs.min_angle.is_none()
                && inputs.max_angle.is_none()
                && inputs.min_distance.is_none()
                && inputs.max_distance.is_none()
        }
        _ => false,
    };
    let before = if check_redundant {
        Some(
            build
                .system
                .solve(&mut build.system.start.clone(), &[], true)?,
        )
    } else {
        None
    };
    build.add(NEW, op)?;
    let sys = &build.system;
    let mut stop = None;
    let mut contacts = vec![];
    let mut travel = None;
    let mut angular = 0.;
    let mut reference = None;
    match op {
        Operation::AssemblyDrive { inputs: d, .. } => {
            let j = sys
                .joints
                .iter()
                .position(|joint| joint.id == d.joint)
                .ok_or_else(|| invalid("Select an active joint to drive"))?;
            // Capture the selected defaults with the operation. Later edits to
            // the joint must not silently change a recorded Drive on replay.
            if d.collision.is_none() {
                if let Operation::AssemblyJoint { inputs, .. } =
                    &scene.features[&d.joint].data.operation
                {
                    d.collision = inputs.collision.clone();
                }
            }
            let limits = sys.joints[j].limits;
            let mut deltas = [None; 6];
            let home = d.home.unwrap_or(false);
            if let Some(c) = &mut d.coordinates {
                if d.axis.is_some() || d.distance.is_some() || d.angle.is_some() || home {
                    return Err(invalid("Choose coordinates or a single axis or Home"));
                }
                for (i, f) in [&mut c.x, &mut c.y, &mut c.z].into_iter().enumerate() {
                    if let Some(f) = f {
                        deltas[i] = Some(f.resolve_in_scene(scene, scene.data.units.length)?);
                    }
                }
                for (i, f) in [&mut c.rx, &mut c.ry, &mut c.rz].into_iter().enumerate() {
                    if let Some(f) = f {
                        deltas[i + 3] = Some(
                            f.resolve_in_scene(scene, scene.data.units.angle)?
                                .to_radians(),
                        );
                    }
                }
            } else if let Some(axis) = d.axis {
                let n = axis as usize;
                deltas[n] = match (&mut d.angle, &mut d.distance, home) {
                    (Some(a), None, false) if n >= 3 => Some(
                        a.resolve_in_scene(scene, scene.data.units.angle)?
                            .to_radians(),
                    ),
                    (None, Some(l), false) if n < 3 => {
                        Some(l.resolve_in_scene(scene, scene.data.units.length)?)
                    }
                    (None, None, true) => limits[n].map(|l| l.home),
                    _ => {
                        return Err(invalid(
                            "Enter the corresponding angle or distance, or choose Home",
                        ))
                    }
                };
            } else if home && d.angle.is_none() && d.distance.is_none() {
                deltas = limits.map(|l| l.filter(|l| l.low != l.high).map(|l| l.home));
            }
            if deltas.iter().all(Option::is_none) {
                return Err(invalid("Select at least one available joint coordinate"));
            }
            let adjust = match d.adjust_tilt {
                Some(BallTilt::Rx) => Some(3),
                Some(BallTilt::Ry) => Some(4),
                None => None,
            };
            if let Some(axis) = adjust {
                if sys.joints[j].kind != JointKind::Ball
                    || d.coordinates.is_none()
                    || deltas[axis].is_none()
                {
                    return Err(invalid("Select a requested ball tilt to adjust"));
                }
            }
            // Read the held tilt before converting either target to a delta.
            let initial = sys.start.travel[j];
            let held = adjust.map(|axis| deltas[7 - axis].unwrap_or(initial[7 - axis]));
            // Interpolate the resulting targets together, including at a physical stop.
            let mut fraction = 1_f64;
            let compound = [3, 4]
                .iter()
                .all(|&n| deltas[n].is_some_and(|v| v != sys.start.travel[j][n]));
            for (n, value) in deltas.iter_mut().enumerate() {
                let Some(desired) = *value else { continue };
                let l = limits[n]
                    .ok_or_else(|| invalid("This joint does not allow the selected motion"))?;
                if l.low == l.high {
                    return Err(invalid("The selected joint coordinate is locked"));
                }
                let start = sys.start.travel[j][n];
                let mut target = desired.clamp(l.low, l.high);
                if n == 5 && !sys.links.is_empty() {
                    target = sys.clamp_linked(j, target);
                }
                if let Some(max) = sys.joints[j].max_swing {
                    if adjust == Some(n) || (adjust.is_none() && !compound && (n == 3 || n == 4)) {
                        let other = held.unwrap_or(initial[7 - n]);
                        target =
                            constraints::limit_tilt(start, target, other, max).clamp(l.low, l.high);
                    }
                }
                if desired != target && (desired != start || adjust == Some(n)) {
                    if d.reach != Some(AssemblyReach::StopAtBoundary) {
                        return Err(invalid("Drive target exceeds the joint limit"));
                    }
                    stop = Some("limit".into());
                    if adjust == Some(n) {
                        *value = Some(target - start);
                        continue;
                    }
                    fraction = fraction.min(((target - start) / (desired - start)).max(0.));
                }
                *value = Some(desired - start);
            }
            if let Some(max) = sys.joints[j]
                .max_swing
                .filter(|_| compound || adjust.is_some())
            {
                let tilt = [3, 4].map(|n| (initial[n], deltas[n].unwrap_or(0.) * fraction));
                let progress = constraints::swing_fraction(tilt, max)?;
                if progress < 1. {
                    if d.reach != Some(AssemblyReach::StopAtBoundary) {
                        return Err(invalid("Drive target exceeds the joint swing limit"));
                    }
                    stop = Some("constraint".into());
                    fraction *= progress;
                }
            }
            for (n, delta) in deltas.iter_mut().enumerate() {
                if let Some(v) = delta {
                    *v *= fraction;
                    if n >= 3 {
                        angular += v.abs();
                    }
                }
            }
            reference = Some(sys.joints[j].reference);
            travel = Some((Travel::Drive { j, deltas }, d.reach, &mut d.collision));
        }
        Operation::AssemblyMove { inputs: m, .. } => {
            let nodes = build.paths(&m.paths)?;
            let first = nodes[0];
            if nodes.iter().any(|&i| sys.nodes[i].fixed) {
                return Err(invalid(
                    "Select an ungrounded Part in a flexible parent or move the parent",
                ));
            }
            let mut basis = match m.space.unwrap_or(MoveSpace::Local) {
                MoveSpace::Local => build.world[first],
                MoveSpace::Parent => build.world[sys.nodes[first].parent],
                MoveSpace::World => IDENTITY,
            };
            let pivot = if let Some(r) = &mut m.pivot {
                r.placement_point(scene, &parts, IDENTITY)?
            } else {
                origin(build.world[first])
            };
            let mut values = [0.; 6];
            for i in 0..3 {
                basis[i][3] = pivot[i];
                values[i] = m.translation[i].resolve_in_scene(scene, scene.data.units.length)?;
                values[i + 3] = m.rotation[i]
                    .resolve_in_scene(scene, scene.data.units.angle)?
                    .to_radians();
                angular += values[i + 3].abs();
            }
            // Project interactive linear handle motion onto the reference
            // directions of a grounded guide. Exact API requests keep all
            // components, including the ones that make a goal infeasible.
            if m.reach == Some(AssemblyReach::StopAtBoundary) && nodes.len() == 1 && angular == 0. {
                for rule in &sys.rules {
                    let Rule::Joint {
                        a, b, base, index, ..
                    } = rule
                    else {
                        continue;
                    };
                    if a.node != first || sys.free_parent(b.node) != 0 {
                        continue;
                    }
                    let limits = sys.joints[*index].limits;
                    if limits[..3].iter().all(Option::is_none) {
                        continue;
                    }
                    let guide = compose(b.world(&build.world), *base);
                    let relative = compose(inverse(guide), basis);
                    let original = [values[0], values[1], values[2]];
                    let mut projected = crate::model::placement::vector(relative, original, false);
                    for i in 0..3 {
                        if limits[i].is_none_or(|l| l.low == l.high) {
                            projected[i] = 0.;
                        }
                    }
                    let adjusted =
                        crate::model::placement::vector(inverse(relative), projected, false);
                    if dot(sub(original, adjusted), sub(original, adjusted)) > 1e-16 {
                        stop = Some("constraint".into());
                        values[..3].copy_from_slice(&adjusted);
                    }
                }
            }
            build.frames.push(basis);
            travel = Some((
                Travel::Move {
                    nodes,
                    basis,
                    values,
                },
                m.reach,
                &mut m.collision,
            ));
        }
        _ => {}
    }
    let pose = if let Some((travel, reach, policy)) = travel {
        let (mode, clearance) = if let Some(c) = policy {
            (
                c.mode,
                number(&mut c.clearance, scene, scene.data.units.length, 0.)?,
            )
        } else {
            (CollisionMode::Stop, 0.)
        };
        if clearance < 0. {
            return Err(invalid("Clearance must be nonnegative"));
        }
        // A faster linked wheel can sweep a full turn before the input
        // moves one tooth. Size the checks for the fastest coordinate.
        if !sys.links.is_empty() {
            let (goal, _) = build.seed_at(&travel, 1.);
            for (a, b) in sys.start.travel.iter().zip(goal.travel) {
                angular = angular.max((a[5] - b[5]).abs());
            }
        }
        let (fraction, mut end) = constraints::reachable(&build, &travel, angular, reach)?;
        if fraction < 1. {
            stop = Some("constraint".into());
        }
        if mode != CollisionMode::Off {
            // Only reuse a clear interval for the same path. A Drive pose at
            // any coordinate is solved from the committed pose, independent
            // of earlier samples. General placement moves do not share this key.
            let mut from = 0.;
            let mut sweep = None;
            if let Travel::Drive { j, deltas } = travel {
                let mut axes = deltas
                    .into_iter()
                    .enumerate()
                    .filter_map(|(n, v)| v.map(|d| (n, d)));
                let single = axes
                    .next()
                    .filter(|(_, delta)| fraction == 1. && *delta != 0. && axes.next().is_none());
                let cache = preview.insert(
                    previous
                        .filter(|old| {
                            old.joint == j && old.mode == mode && old.clearance == clearance
                        })
                        .unwrap_or_else(|| DrivePreview {
                            joint: j,
                            mode,
                            clearance,
                            prefix: None,
                            intervals: BTreeMap::new(),
                            shoe_radii: BTreeMap::new(),
                        }),
                );
                let prior = cache.prefix.take();
                if let Some((n, delta)) = single {
                    let mut certified = delta;
                    if let Some((_, old)) =
                        prior.filter(|&(axis, old)| axis == n && old.signum() == delta.signum())
                    {
                        from = (old / delta).min(1.);
                        if from == 1. {
                            certified = old;
                        }
                    }
                    cache.prefix = Some((n, certified));
                }
                sweep = Some(collision::JointSweep::new(
                    sys,
                    cache,
                    deltas.map(|d| d.map(|v| v * fraction)),
                ));
            }
            let end_parts = sys.apply(&parts, &end);
            if let Some((t, pairs)) = collision::sweep(
                &build,
                &end_parts,
                clearance,
                angular * fraction,
                sys.handoffs(&end)?,
                from,
                sweep,
                |t| Ok(sys.apply(&parts, &build.at(&travel, t * fraction)?)),
            )? {
                *preview = None;
                contacts = pairs;
                if mode == CollisionMode::Stop {
                    if reach != Some(AssemblyReach::StopAtBoundary) {
                        return Err(invalid(
                            "Collision or clearance violation prevents the requested motion",
                        ));
                    }
                    stop = Some("contact".into());
                    end = build.at(&travel, t * fraction)?;
                }
            }
        }
        end
    } else {
        let mut p = build.seed.clone();
        sys.solve(&mut p, &build.targets, false)?;
        p
    };
    let mut result = result_for(sys, pose, build.frames, reference, stop, contacts)?;
    if before == Some(result.freedoms) {
        result.warnings.push("This relationship removes no additional freedom at this position. Check for redundant constraints.".into());
    }
    Ok(result)
}
fn result_for(
    sys: &System,
    mut pose: Pose,
    mut frames: Vec<Matrix>,
    reference: Option<Anchor>,
    stop: Option<String>,
    contacts: Vec<AssemblyPair>,
) -> Result<AssemblyResult> {
    let freedoms = sys.solve(&mut pose, &[], true)?;
    let world = sys.world(&pose);
    if let Some(b) = reference {
        frames.push(b.world(&world));
    }
    let mut coordinates = BTreeMap::new();
    for (j, joint) in sys.joints.iter().enumerate() {
        let mut values = BTreeMap::new();
        for (n, limit) in joint.limits.iter().enumerate() {
            if let Some(l) = limit {
                let x = pose.travel[j][n];
                if x < l.low - 1e-8 || x > l.high + 1e-8 {
                    return Err(invalid(format!(
                        "Joint {} exceeds its {} limit",
                        joint.id, AXES[n]
                    )));
                }
                values.insert(AXES[n].into(), if n < 3 { x } else { x.to_degrees() });
            }
        }
        coordinates.insert(joint.id.clone(), values);
    }
    let placements = sys
        .nodes
        .iter()
        .enumerate()
        .skip(1)
        .map(|(i, node)| (node.path.clone(), pose.local[i]))
        .collect();
    Ok(AssemblyResult {
        placements,
        coordinates,
        frames,
        freedoms,
        stop,
        contacts,
        warnings: vec![],
    })
}

impl Scene {
    pub(crate) fn solve_placement(
        &self,
        instances: &[String],
        context: &[String],
        matrix: Matrix,
        hold: Option<&[String]>,
    ) -> Result<Option<Box<AssemblyResult>>> {
        if !self.timeline.iter().any(|entry| {
            matches!(
                entry,
                TimelineEntry::AssemblyJoint { .. }
                    | TimelineEntry::AssemblyConstraint { .. }
                    | TimelineEntry::AssemblyRigidGroup { .. }
                    | TimelineEntry::AssemblyGuidedChain { .. }
                    | TimelineEntry::AssemblyMotionLink { .. }
                    | TimelineEntry::AssemblyFlexibility { .. }
                    | TimelineEntry::AssemblyMove { .. }
            )
        }) {
            return Ok(None);
        }
        let parts = self.parts();
        let build = Build::load(self, &parts)?;
        let sys = &build.system;
        let mut pose = sys.start.clone();
        let mut targets = vec![];
        if let Some(path) = hold {
            let i = sys.find(&key(path))?;
            targets.push(Target::Pose(i, build.world[i]));
        }
        for id in instances {
            let path = format!("{}|{}", key(context), id);
            let i = sys.find(&path)?;
            let node = &sys.nodes[i];
            if node.fixed {
                return Err(invalid(
                    "Move the parent or enable subassembly flexibility first",
                ));
            }
            pose.local[i] = compose(matrix, pose.local[i]);
            targets.push(Target::Pose(
                i,
                compose(build.world[node.parent], pose.local[i]),
            ));
        }
        sys.solve(&mut pose, &targets, false)?;
        Ok(Some(Box::new(result_for(
            sys,
            pose,
            vec![],
            None,
            None,
            vec![],
        )?)))
    }
}

pub(super) fn inspect(scene: &Scene) -> Result<AssemblyResult> {
    let parts = scene.parts();
    let build = Build::load(scene, &parts)?;
    let sys = &build.system;
    let frames = sys
        .joints
        .iter()
        .map(|j| j.reference.world(&build.world))
        .collect();
    result_for(sys, sys.start.clone(), frames, None, None, vec![])
}
