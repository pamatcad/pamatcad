use super::*;

extern "C" {
    fn pamat_assembly_step(
        rows: i32,
        columns: i32,
        jacobian: *const f64,
        residual: *const f64,
        update: *mut f64,
    ) -> i32;
}
#[derive(Clone, Copy)]
pub(super) struct Limit {
    pub initial: f64,
    pub low: f64,
    pub high: f64,
    pub home: f64,
}
#[derive(Clone, Copy)]
pub(super) struct Anchor {
    pub node: usize,
    pub local: Matrix,
    pub kind: Kind,
}
impl Anchor {
    pub fn world(self, world: &[Matrix]) -> Matrix {
        compose(world[self.node], self.local)
    }
}

pub(super) struct Node {
    pub path: String,
    pub parent: usize,
    pub fixed: bool,
}
pub(super) enum Rule {
    Joint {
        a: Anchor,
        b: Anchor,
        base: Matrix,
        tail: Matrix,
        index: usize,
    },
    Constraint {
        input: Box<AssemblyConstraint>,
        picks: Vec<Anchor>,
        kinds: Vec<Kind>,
        dimension: constraints::Dimension,
    },
    Rigid {
        a: usize,
        b: usize,
        relative: Matrix,
    },
}
pub(super) struct Joint {
    pub kind: JointKind,
    pub id: String,
    pub limits: [Option<Limit>; 6],
    pub reference: Anchor,
    pub max_swing: Option<f64>,
}
#[derive(Clone, Default)]
pub(super) struct Pose {
    pub local: Vec<Matrix>,
    pub travel: Vec<[f64; 6]>,
}
pub(super) struct System {
    pub links: Vec<transmission::Link>,
    pub guides: Vec<transmission::Guide>,
    pub nodes: Vec<Node>,
    pub rules: Vec<Rule>,
    pub joints: Vec<Joint>,
    pub start: Pose,
}
pub(super) enum Target {
    Pose(usize, Matrix),
    Coordinate(usize, usize, f64),
}
#[derive(Clone, Copy)]
enum Variable {
    Body(usize, usize),
    Coordinate(usize, usize),
}

fn equal_pose(a: Matrix, b: Matrix, r: &mut Vec<f64>) {
    r.extend(sub(origin(a), origin(b)));
    // A matrix residual stays continuous through a half turn and also checks parity.
    for i in 0..3 {
        r.extend(sub(column(a, i), column(b, i)).map(|d| d * 10.));
    }
}

impl System {
    pub fn new(parts: &Parts) -> Self {
        let mut result = Self {
            links: vec![],
            guides: vec![],
            nodes: vec![Node {
                path: String::new(),
                parent: 0,
                fixed: true,
            }],
            rules: vec![],
            joints: vec![],
            start: Pose {
                local: vec![IDENTITY],
                travel: vec![],
            },
        };
        for (path, _) in occurrences(parts) {
            let (parent, id) = path.rsplit_once('|').unwrap();
            let item = &parts.instances[id];
            let local = parts
                .placements
                .get(&path)
                .copied()
                .unwrap_or(item.placement);
            let parent = result.find(parent).unwrap();
            let fixed = item.grounded
                || (parent != 0 && !parts.flexible.contains(&result.nodes[parent].path));
            result.nodes.push(Node {
                path,
                parent,
                fixed,
            });
            result.start.local.push(local);
        }
        result
    }
    pub fn find(&self, key: &str) -> Result<usize> {
        self.nodes
            .iter()
            .position(|node| node.path == key)
            .ok_or_else(|| invalid(format!("Unknown or removed assembly occurrence {key}")))
    }
    pub fn world(&self, pose: &Pose) -> Vec<Matrix> {
        let mut w = pose.local.clone();
        for guide in &self.guides {
            guide.place(&pose.travel, &mut w);
        }
        for (i, node) in self.nodes.iter().enumerate().skip(1) {
            if node.parent != 0 {
                w[i] = compose(w[node.parent], w[i]);
            }
        }
        w
    }
    pub fn free_parent(&self, mut i: usize) -> usize {
        while i != 0 && self.nodes[i].fixed {
            i = self.nodes[i].parent;
        }
        i
    }
    pub fn seed(&self, pose: &mut Pose, a: Anchor, b: Anchor, desired: Matrix) {
        let w = self.world(pose);
        let mut delta = compose(desired, inverse(a.world(&w)));
        let mut i = self.free_parent(a.node);
        if i == 0 {
            i = self.free_parent(b.node);
            delta = inverse(delta);
        }
        if i != 0 {
            pose.local[i] = compose(inverse(w[self.nodes[i].parent]), compose(delta, w[i]));
        }
    }
    pub fn apply(&self, parts: &Parts, pose: &Pose) -> Parts {
        let mut p = parts.clone();
        for (i, n) in self.nodes.iter().enumerate().skip(1) {
            if n.parent == 0 {
                p.instances.get_mut(&n.path[1..]).unwrap().placement = pose.local[i];
            } else if pose.local[i] != self.start.local[i] {
                p.placements.insert(n.path.clone(), pose.local[i]);
            }
        }
        p
    }
    fn residual(&self, pose: &Pose, targets: &[Target], rank_only: bool) -> Vec<f64> {
        let mut r = vec![];
        let w = self.world(pose);
        for link in &self.links {
            r.push(
                10. * (pose.travel[link.follower][5]
                    - link.ratio * pose.travel[link.driver][5]
                    - link.phase),
            );
        }
        for rule in &self.rules {
            match rule {
                Rule::Joint {
                    a,
                    b,
                    base,
                    tail,
                    index,
                } => {
                    let relative = compose(*base, compose(motion(pose.travel[*index]), *tail));
                    equal_pose(a.world(&w), compose(b.world(&w), relative), &mut r);
                    if let Some(max) = self.joints[*index].max_swing {
                        let z = column(motion(pose.travel[*index]), 2);
                        let tilt = z[0].hypot(z[1]).atan2(z[2]);
                        r.push(if rank_only {
                            0.
                        } else {
                            10. * (tilt - max).max(0.)
                        });
                    }
                    for (n, l) in self.joints[*index].limits.iter().enumerate() {
                        if let Some(l) = l {
                            let x = pose.travel[*index][n];
                            if l.low == l.high {
                                r.push(x - l.low);
                            } else if l.low.is_finite() || l.high.is_finite() {
                                r.push(if rank_only {
                                    0.
                                } else {
                                    (x - x.clamp(l.low, l.high)) * if n < 3 { 1. } else { 10. }
                                });
                            }
                        }
                    }
                }
                Rule::Constraint {
                    input,
                    picks,
                    kinds,
                    dimension,
                } => {
                    let frames: Vec<_> = picks.iter().map(|p| p.world(&w)).collect();
                    constraints::residual(input, &frames, kinds, *dimension, rank_only, &mut r);
                }
                Rule::Rigid { a, b, relative } => {
                    equal_pose(w[*a], compose(w[*b], *relative), &mut r)
                }
            }
        }
        for target in targets {
            match *target {
                Target::Pose(i, m) => equal_pose(w[i], m, &mut r),
                Target::Coordinate(j, n, x) => {
                    r.push((pose.travel[j][n] - x) * if n < 3 { 1. } else { 10. })
                }
            }
        }
        r
    }
    // Completely unrelated occurrences add free rigid motion but do not
    // need columns or numerical derivatives in this solve.
    fn variables(&self, targets: &[Target]) -> (Vec<Variable>, usize) {
        let mut active = vec![false; self.nodes.len()];
        for rule in &self.rules {
            match rule {
                Rule::Joint { a, b, .. } => {
                    active[a.node] = true;
                    active[b.node] = true;
                }
                Rule::Constraint { picks, .. } => {
                    for p in picks {
                        active[p.node] = true;
                    }
                }
                Rule::Rigid { a, b, .. } => {
                    active[*a] = true;
                    active[*b] = true;
                }
            }
        }
        for target in targets {
            if let Target::Pose(i, _) = target {
                active[*i] = true;
            }
        }
        for i in (1..self.nodes.len()).rev() {
            if active[i] {
                active[self.nodes[i].parent] = true;
            }
        }
        let mut floating = 0;
        let mut v = vec![];
        for (i, node) in self.nodes.iter().enumerate() {
            if !node.fixed && !active[i] {
                floating += 6;
                continue;
            }
            if !node.fixed {
                v.extend((0..6).map(|k| Variable::Body(i, k)));
            }
        }
        for (j, joint) in self.joints.iter().enumerate() {
            for (n, l) in joint.limits.iter().enumerate() {
                if l.is_some_and(|l| l.low < l.high) {
                    v.push(Variable::Coordinate(j, n));
                }
            }
        }
        (v, floating)
    }
    fn step(pose: &mut Pose, var: Variable, amount: f64) {
        match var {
            Variable::Coordinate(j, n) => {
                pose.travel[j][n] += if n < 3 { amount } else { amount / 10. }
            }
            Variable::Body(i, n) if n < 3 => pose.local[i][n][3] += amount,
            Variable::Body(i, n) => {
                let axis = column(IDENTITY, n - 3);
                for k in 0..3 {
                    let v = rotate(column(pose.local[i], k), axis, amount / 10.);
                    for row in 0..3 {
                        pose.local[i][row][k] = v[row];
                    }
                }
            }
        }
    }

    pub fn solve(&self, pose: &mut Pose, targets: &[Target], diagnose: bool) -> Result<usize> {
        let (vars, floating) = self.variables(targets);
        // A rigid pose target can land exactly at 180 degrees, a stationary
        // point of the rotation matrix error. Recover the relative joint
        // coordinate first, choosing the winding nearest the last solve.
        if targets.iter().any(|t| matches!(t, Target::Pose(..))) {
            let w = self.world(pose);
            for rule in &self.rules {
                if let Rule::Joint {
                    a,
                    b,
                    base,
                    tail,
                    index,
                } = rule
                {
                    if targets
                        .iter()
                        .any(|t| matches!(t,Target::Coordinate(j,..) if j==index))
                    {
                        continue;
                    }
                    let relative = compose(
                        inverse(compose(b.world(&w), *base)),
                        compose(a.world(&w), inverse(*tail)),
                    );
                    let q = &mut pose.travel[*index];
                    let angles = [
                        relative[2][1].atan2(relative[2][2]),
                        (-relative[2][0]).clamp(-1., 1.).asin(),
                        relative[1][0].atan2(relative[0][0]),
                    ];
                    for (n, limit) in self.joints[*index].limits.iter().enumerate() {
                        if let Some(l) = limit {
                            if l.low == l.high {
                                continue;
                            }
                            q[n] = if n < 3 {
                                relative[n][3]
                            } else {
                                let raw = angles[n - 3];
                                let tau = std::f64::consts::TAU;
                                if (q[n] - raw).abs() <= std::f64::consts::PI {
                                    raw
                                } else {
                                    raw + ((q[n] - raw) / tau).round() * tau
                                }
                            };
                        }
                    }
                }
            }
        }
        let mut residual = self.residual(pose, targets, false);
        let norm = |r: &[f64]| r.iter().map(|v| v * v).sum::<f64>();
        for _ in 0..60 {
            let done = residual.iter().all(|v| v.abs() < 1e-8);
            if done {
                for guide in &self.guides {
                    guide.place(&pose.travel, &mut pose.local);
                }
            }
            if residual.is_empty() || (done && (!diagnose || vars.is_empty())) {
                return Ok(floating + vars.len());
            }
            if vars.is_empty() {
                break;
            }
            let size = vars
                .len()
                .checked_mul(residual.len())
                .filter(|n| *n <= 16_000_000)
                .ok_or_else(|| invalid("Assembly exceeds the dense solver capacity"))?;
            let mut jacobian = Vec::with_capacity(size);
            let h = 1e-5;
            for &v in &vars {
                let mut trial = pose.clone();
                Self::step(&mut trial, v, h);
                let plus = self.residual(&trial, targets, done && diagnose);
                let mut trial = pose.clone();
                Self::step(&mut trial, v, -h);
                let minus = self.residual(&trial, targets, done && diagnose);
                if plus.len() != residual.len() || minus.len() != residual.len() {
                    return Err(invalid("Unstable assembly constraint"));
                }
                jacobian.extend(plus.iter().zip(minus).map(|(a, b)| (a - b) / (2. * h)));
            }
            let mut update = vec![0.; vars.len()];
            let rank = unsafe {
                pamat_assembly_step(
                    residual.len() as i32,
                    vars.len() as i32,
                    jacobian.as_ptr(),
                    residual.as_ptr(),
                    update.as_mut_ptr(),
                )
            };
            if rank < 0 {
                return Err(invalid("Assembly equations are not finite"));
            }
            if done {
                return Ok(floating + vars.len() - rank as usize);
            }
            let mut factor = 1.;
            let objective = norm(&residual);
            while factor >= 1e-6 {
                let mut trial = pose.clone();
                for (&v, &delta) in vars.iter().zip(&update) {
                    Self::step(&mut trial, v, delta * factor);
                }
                let r = self.residual(&trial, targets, false);
                if norm(&r) < objective {
                    *pose = trial;
                    residual = r;
                    break;
                }
                factor *= 0.5;
            }
            if factor < 1e-6 {
                break;
            }
        }
        Err(invalid("Assembly cannot reach this position. Check conflicting constraints, grounding and joint limits."))
    }
}
