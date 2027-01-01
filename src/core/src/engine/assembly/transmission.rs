use super::*;
use std::f64::consts::TAU;

pub(super) struct Link {
    pub driver: usize,
    pub follower: usize,
    pub ratio: f64,
    pub phase: f64,
}

pub(super) struct Guide {
    pub driver: usize,
    pub phase: f64,
    pub step: f64,
    basis: Matrix,
    paths: Vec<usize>,
    pitch: f64,
    span: usize,
    half: usize,
}

impl Guide {
    // Neighbours share a pin. Their half-pitch vectors bend by at most
    // one tooth angle, including the transition onto either straight run.
    pub(super) fn neighbours(&self) -> impl Iterator<Item = (usize, usize, f64)> + '_ {
        let minimum = self.pitch * (self.step * 0.5).cos();
        self.paths
            .iter()
            .zip(self.paths.iter().cycle().skip(1))
            .map(move |(&a, &b)| (a, b, minimum))
    }

    // At a tooth handoff the last pin on the run becomes the first pin
    // on the wheel. Both descriptions give the same point since the chord
    // subtended by one tooth angle is exactly one pitch.
    pub fn place(&self, travel: &[[f64; 6]], local: &mut [Matrix]) {
        let q = (travel[self.driver][5] + self.phase) / self.step;
        let station = q.round();
        let delta = (q - station) * self.step;
        let count = self.paths.len();
        let index = station.rem_euclid(count as f64) as usize;
        let radius = self.pitch / (2. * (self.step * 0.5).sin());
        let width = self.span as f64 * self.pitch;
        let (s, c) = delta.sin_cos();
        // Evaluate the lower run and the drive wheel. The return run
        // and idler are their point reflections in the span midpoint.
        let pin = |i: usize| {
            let k = (i + index) % count;
            let n = k % (self.span + self.half);
            let (x, y) = if n < self.span {
                (n as f64 * self.pitch + radius * s, -radius * c)
            } else {
                let (u, v) = (delta + (n - self.span) as f64 * self.step).sin_cos();
                (width + radius * u, -radius * v)
            };
            if k < self.span + self.half {
                (x, y)
            } else {
                (width - x, -y)
            }
        };
        let mut a = pin(0);
        for (i, &node) in self.paths.iter().enumerate() {
            let b = pin(i + 1);
            let dx = (b.0 - a.0) / self.pitch;
            let dy = (b.1 - a.1) / self.pitch;
            local[node] = compose(
                self.basis,
                [
                    [dx, -dy, 0., (a.0 + b.0) * 0.5],
                    [dy, dx, 0., (a.1 + b.1) * 0.5],
                    [0., 0., 1., 0.],
                ],
            );
            a = b;
        }
    }
}

impl System {
    // Break the sweep at every transition between straight and circular
    // motion. A single smooth arc bound cannot straddle a handoff.
    pub fn handoffs(&self, end: &Pose) -> Result<Vec<f64>> {
        let mut cuts = Vec::new();
        for guide in &self.guides {
            let station = |pose: &Pose| (pose.travel[guide.driver][5] + guide.phase) / guide.step;
            let a = station(&self.start);
            let b = station(end);
            if (a - b).abs() > 4096. {
                return Err(invalid("Split the chain travel into shorter drives"));
            }
            let first = (a.min(b) - 0.5).ceil() + 0.5;
            for i in 0..(a - b).abs().ceil() as usize {
                let t = (first + i as f64 - a) / (b - a);
                if t > 1e-14 && t < 1. - 1e-14 {
                    cuts.push(t);
                }
            }
        }
        Ok(cuts)
    }

    fn revolute(&self, id: &str) -> Result<usize> {
        self.joints
            .iter()
            .position(|j| j.id == id && j.kind == JointKind::Revolute)
            .ok_or_else(|| invalid("Select an active revolute joint"))
    }

    // The coupling graph is a forest. Traversing edges in either direction
    // preserves winding even when the target is an exact multiple of 360°.
    fn rotations(&self, root: usize, value: f64) -> Vec<Option<f64>> {
        let mut values = vec![None; self.joints.len()];
        values[root] = Some(value);
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            let q = values[node].unwrap();
            for link in &self.links {
                let (other, angle) = if link.driver == node {
                    (link.follower, link.ratio * q + link.phase)
                } else if link.follower == node {
                    (link.driver, (q - link.phase) / link.ratio)
                } else {
                    continue;
                };
                if values[other].is_none() {
                    values[other] = Some(angle);
                    stack.push(other);
                }
            }
        }
        values
    }

    pub fn seed_followers(&self, pose: &mut Pose, root: usize) {
        if self.links.is_empty() {
            return;
        }
        let values = self.rotations(root, pose.travel[root][5]);
        for rule in &self.rules {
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
            let Some(angle) = values[*index] else {
                continue;
            };
            if *index == root || !angle.is_finite() {
                continue;
            }
            let lock = self.joints[*index].limits[5].unwrap();
            if lock.low == lock.high {
                continue;
            }
            pose.travel[*index][5] = angle;
            let desired = compose(
                b.world(&self.world(pose)),
                compose(*base, compose(motion(pose.travel[*index]), *tail)),
            );
            self.seed(pose, *a, *b, desired);
        }
    }

    pub fn clamp_linked(&self, root: usize, target: f64) -> f64 {
        let start = self.start.travel[root][5];
        let mut fraction: f64 = 1.;
        for (i, value) in self.rotations(root, target).into_iter().enumerate() {
            let Some(q) = value else { continue };
            let limit = self.joints[i].limits[5].unwrap();
            let from = self.start.travel[i][5];
            let clipped = q.clamp(limit.low, limit.high);
            if clipped != q && q != from {
                fraction = fraction.min(((clipped - from) / (q - from)).max(0.));
            }
        }
        if fraction == 1. {
            target
        } else {
            start + fraction * (target - start)
        }
    }
}

impl Build<'_> {
    pub fn link(&mut self, input: &mut AssemblyMotionLink, fresh: bool) -> Result<()> {
        let sys = &mut self.system;
        let driver = sys.revolute(&input.driver)?;
        let follower = sys.revolute(&input.follower)?;
        if sys.rotations(driver, 0.)[follower].is_some() {
            return Err(invalid(
                "Select different joints without an existing motion link or cycle",
            ));
        }
        let ratio = input
            .ratio
            .resolve_in_scene(self.scene, ScalarUnit::Scalar)?;
        if !ratio.is_finite() || ratio == 0. {
            return Err(invalid("Enter a nonzero motion ratio"));
        }
        let phase = number(
            &mut input.phase,
            self.scene,
            self.scene.data.units.angle,
            0.,
        )?
        .to_radians();
        sys.links.push(transmission::Link {
            driver,
            follower,
            ratio,
            phase,
        });
        if fresh {
            let q = self.seed.travel[driver][5];
            sys.seed_followers(&mut self.seed, driver);
            self.targets.push(Target::Coordinate(driver, 5, q));
        }
        Ok(())
    }

    pub fn guide(&mut self, input: &mut AssemblyGuidedChain) -> Result<()> {
        let driver = self.system.revolute(&input.driver)?;
        let idler = self.system.revolute(&input.idler)?;
        let axis = |j| {
            for rule in &self.system.rules {
                if let Rule::Joint {
                    a, b, base, index, ..
                } = rule
                {
                    if *index == j && self.system.free_parent(b.node) == 0 {
                        return Ok((a.node, compose(b.world(&self.world), *base)));
                    }
                }
            }
            Err(invalid(
                "Ground the reference side of both guided chain wheels",
            ))
        };
        let (wheel, drive) = axis(driver)?;
        let (other, idle) = axis(idler)?;
        if driver == idler || wheel == other {
            return Err(invalid("Select two different wheels for the guided chain"));
        }
        let z = column(drive, 2);
        let mismatch = sub(column(idle, 2), z);
        if dot(mismatch, mismatch) > 1e-16 {
            return Err(invalid(
                "Wheel axes must be parallel and point in the same direction",
            ));
        }
        let d = sub(origin(drive), origin(idle));
        let span_vector: Point = std::array::from_fn(|i| d[i] - dot(d, z) * z[i]);
        let distance = dot(span_vector, span_vector).sqrt();
        let units = &self.scene.data.units;
        let pitch = input.pitch.resolve_in_scene(self.scene, units.length)?;
        let teeth = input
            .teeth
            .resolve_in_scene(self.scene, ScalarUnit::Scalar)?;
        let phase = number(&mut input.phase, self.scene, units.angle, 0.)?.to_radians();
        let offset = number(&mut input.offset, self.scene, units.length, 0.)?;
        if teeth < 4. || teeth % 2. != 0. {
            return Err(invalid("Use an even tooth count of at least four"));
        }
        if pitch <= 1e-7 {
            return Err(invalid("Enter a positive chain pitch"));
        }
        let spans = (distance / pitch).round();
        if spans < 1. || (spans * pitch - distance).abs() > 1e-6 {
            return Err(invalid(format!(
                "Wheel spacing {distance:.6} mm must be a whole number of pitches"
            )));
        }
        if 2. * spans + teeth != input.paths.len() as f64 {
            return Err(invalid(format!(
                "Select {} ordered links for these wheels and pitch",
                2. * spans + teeth
            )));
        }
        let paths = self.paths(&input.paths)?;
        for &i in &paths {
            let node = &self.system.nodes[i];
            let m = self.world[i];
            if node.parent != 0
                || node.fixed
                || i == wheel
                || i == other
                || dot(cross(column(m, 0), column(m, 1)), column(m, 2)) < 0.
            {
                return Err(invalid("Select ungrounded, unmirrored top-level links outside any existing guide, excluding wheels"));
            }
        }
        let start = std::array::from_fn(|i| drive[i][3] - span_vector[i] + offset * z[i]);
        let basis = frame(start, z, Some(span_vector))?;
        for &i in &paths {
            self.system.nodes[i].fixed = true;
        }
        self.system.guides.push(Guide {
            driver,
            phase,
            step: TAU / teeth,
            basis,
            paths,
            pitch,
            span: spans as usize,
            half: teeth as usize / 2,
        });
        Ok(())
    }
}
