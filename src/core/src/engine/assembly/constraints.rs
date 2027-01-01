use super::{
    column, cross, dot, frame, invalid, number, origin, rotate, sub, unit, AssemblyConstraint,
    AssemblyConstraintKind::*, Kind, Matrix, Point, Result, Scene,
};

fn mixed(kinds: &[Kind]) -> bool {
    matches!(
        (kinds[0], kinds[1]),
        (Kind::Plane, Kind::Axis | Kind::Center) | (Kind::Axis | Kind::Center, Kind::Plane)
    )
}

#[derive(Clone, Copy)]
pub(super) struct Dimension {
    low: f64,
    high: f64,
}

pub(super) fn validate(
    input: &mut AssemblyConstraint,
    scene: &Scene,
    kinds: &[Kind],
    frames: &[Matrix],
) -> Result<Dimension> {
    let count = match input.kind {
        Midpoint | Symmetry => 3,
        Width => 4,
        Insert if input.c.is_some() || input.d.is_some() => 4,
        _ => 2,
    };
    if input.c.is_some() != (count >= 3)
        || input.d.is_some() != (count == 4)
        || kinds.len() != count
        || frames.len() != count
    {
        return Err(invalid(format!(
            "Select exactly {count} references for this constraint"
        )));
    }
    let point = |k| matches!(k, Kind::Point | Kind::Center | Kind::Frame);
    let axis = |k| matches!(k, Kind::Axis | Kind::Center | Kind::Frame);
    let plane = |k| matches!(k, Kind::Plane | Kind::Frame);
    let (a, b) = (kinds[0], kinds[1]);
    let compatible = match input.kind {
        Coincident | Midpoint => kinds.iter().copied().all(point),
        PointOnLine => point(a) && axis(b),
        PointOnPlane => point(a) && plane(b),
        LineInPlane => axis(a) && plane(b),
        Coaxial | Insert => axis(a) && axis(b) && kinds[2..].iter().copied().all(plane),
        Width | Mate | Flush => kinds.iter().copied().all(plane),
        ProfileCenter => kinds
            .iter()
            .all(|k| matches!(k, Kind::Center | Kind::Plane | Kind::Frame)),
        Orientation => kinds.iter().all(|k| *k == Kind::Frame),
        Parallel | Perpendicular | Angle => a != Kind::Point && b != Kind::Point,
        Distance => true,
        Symmetry => (a == b || (point(a) && point(b))) && plane(kinds[2]),
    };
    if !compatible {
        return Err(invalid(format!(
            "Incompatible geometry for {:?}. Check the reference types and order",
            input.kind
        )));
    }
    if input.flip == Some(true)
        && !matches!(
            input.kind,
            Coaxial | Mate | Flush | Insert | ProfileCenter | Orientation
        )
        && !(input.kind == Parallel && !mixed(kinds))
        && !(input.kind == Perpendicular && mixed(kinds))
    {
        return Err(invalid("Flip requires matched directions"));
    }
    if input.lock_rotation == Some(true) && !matches!(input.kind, Coaxial | Insert | ProfileCenter)
    {
        return Err(invalid(
            "Lock rotation requires coaxial, insert or profile center",
        ));
    }
    if input.offset.is_some()
        && !matches!(
            input.kind,
            Distance | Mate | Flush | PointOnPlane | LineInPlane | Width | Insert | ProfileCenter
        )
    {
        return Err(invalid("Offset is unavailable for this constraint"));
    }
    let distances = input.min_distance.is_some() || input.max_distance.is_some();
    let angles = input.min_angle.is_some() || input.max_angle.is_some();
    if distances && (input.kind != Distance || input.offset.is_some()) {
        return Err(invalid("Choose distance limits or an exact distance"));
    }
    if angles && (input.kind != Angle || input.angle.is_some()) {
        return Err(invalid("Choose angle limits or an exact angle"));
    }
    if (angles || input.angle.is_some()) != (input.kind == Angle) {
        return Err(invalid(
            "Specify an angle or limits only for the Angle constraint",
        ));
    }

    let units = &scene.data.units;
    if input.kind == Angle {
        let angle = number(&mut input.angle, scene, units.angle, 0.)?;
        let low = number(
            &mut input.min_angle,
            scene,
            units.angle,
            if angles { 0. } else { angle },
        )?;
        let high = number(
            &mut input.max_angle,
            scene,
            units.angle,
            if angles { 180. } else { angle },
        )?;
        if low < 0. || high > 180. || high < low {
            return Err(invalid(
                "Use ordered angle values between 0 and 180 degrees",
            ));
        }
        return Ok(Dimension {
            low: low.to_radians(),
            high: high.to_radians(),
        });
    }

    let offset = number(&mut input.offset, scene, units.length, 0.)?;
    let unsigned = input.kind == Distance && !kinds.contains(&Kind::Plane);
    let low = number(
        &mut input.min_distance,
        scene,
        units.length,
        if !distances {
            offset
        } else if unsigned {
            0.
        } else {
            f64::NEG_INFINITY
        },
    )?;
    let high = number(
        &mut input.max_distance,
        scene,
        units.length,
        if distances { f64::INFINITY } else { offset },
    )?;
    if high < low || (unsigned && low < 0.) {
        return Err(invalid(
            "Use ordered distances, nonnegative unless measured from a plane",
        ));
    }
    if count == 4 {
        let parallel = |i: usize, j: usize| {
            let n = cross(column(frames[i], 2), column(frames[j], 2));
            dot(n, n) <= 1e-14
        };
        if input.kind == Insert {
            if !parallel(0, 2) || !parallel(1, 3) {
                return Err(invalid(
                    "Choose a perpendicular seat on each corresponding shaft or bore",
                ));
            }
        } else {
            if !parallel(0, 1) || !parallel(2, 3) {
                return Err(invalid(
                    "Choose two parallel tab faces on one Part and two parallel wall planes",
                ));
            }
            let span = |i: usize| {
                dot(
                    sub(origin(frames[i]), origin(frames[i + 1])),
                    column(frames[i], 2),
                )
                .abs()
            };
            let (tab, gap) = (span(0), span(2));
            if tab <= 1e-7 || gap <= 1e-7 {
                return Err(invalid(
                    "Choose distinct planes for the tab and the opening",
                ));
            }
            if tab + 2. * offset.abs() > gap + 1e-7 {
                return Err(invalid(
                    "The tab does not fit between the walls at this offset",
                ));
            }
        }
    }
    Ok(Dimension { low, high })
}

fn shift(p: Point, v: Point, length: f64) -> Point {
    std::array::from_fn(|i| p[i] + length * v[i])
}
fn transverse(p: Point, axis: Point) -> Point {
    shift(p, axis, -dot(p, axis))
}

// Project A onto the permitted locus with the other inputs held fixed.
// Only constrained components contribute equations. The same projection
// provides a deterministic start at antipodal axes and coincident centers.
struct Target {
    position: Option<Point>,
    direction: Option<Point>,
    radial: Option<Point>,
    scalar: Option<f64>,
}
fn target(
    input: &AssemblyConstraint,
    frames: &[Matrix],
    kinds: &[Kind],
    dimension: Dimension,
) -> Target {
    let (a, b) = (frames[0], frames[1]);
    let (p, q) = (origin(a), origin(b));
    let (az, bz) = (column(a, 2), column(b, 2));
    let (ax, bx) = (column(a, 0), column(b, 0));
    let delta = sub(p, q);
    let flip = input.flip.unwrap_or(false) ^ (input.kind == Mate);
    let aligned = if flip { bz.map(|x| -x) } else { bz };
    let axis_gap = dot(delta, bz);
    let nearest = |n: Point| if dot(az, n) < 0. { n.map(|x| -x) } else { n };
    let fixed = dimension.low == dimension.high;
    let offset = dimension.low;
    let on_plane = || shift(p, bz, offset - axis_gap);
    let tangent = || unit(transverse(az, bz)).unwrap_or(bx);
    let mut goal = Target {
        position: None,
        direction: None,
        radial: None,
        scalar: None,
    };
    if input.lock_rotation == Some(true) || input.kind == Orientation {
        goal.radial = Some(bx);
    }
    match input.kind {
        Coincident => goal.position = Some(q),
        PointOnLine | Coaxial => {
            goal.position = Some(shift(q, bz, axis_gap));
            if input.kind == Coaxial {
                goal.direction = Some(aligned);
            }
        }
        PointOnPlane | LineInPlane => {
            goal.position = Some(on_plane());
            if input.kind == LineInPlane {
                goal.direction = Some(tangent());
            }
        }
        Mate | Flush => {
            goal.direction = Some(aligned);
            goal.position = Some(on_plane());
        }
        Insert | ProfileCenter => {
            let seat_gap = if frames.len() == 4 {
                dot(sub(origin(frames[3]), q), bz)
                    - dot(sub(origin(frames[2]), p), az) * dot(aligned, bz)
            } else {
                0.
            };
            goal.position = Some(shift(q, bz, seat_gap + offset));
            goal.direction = Some(aligned);
        }
        Orientation => goal.direction = Some(aligned),
        Parallel | Perpendicular => {
            goal.direction = Some(if (input.kind == Parallel) ^ mixed(kinds) {
                aligned
            } else {
                tangent()
            });
        }
        Angle => {
            let n = cross(az, bz);
            let actual = dot(n, n).sqrt().atan2(dot(az, bz));
            let angle = actual.clamp(dimension.low, dimension.high);
            if !fixed || (angle != 0. && angle != std::f64::consts::PI) {
                goal.scalar = Some((actual - angle) * 10.);
            }
            let (s, c) = angle.sin_cos();
            goal.direction = Some(shift(bz.map(|x| c * x), tangent(), s));
        }
        Distance => {
            let (first, second) = (kinds[0], kinds[1]);
            let support = |k| matches!(k, Kind::Plane | Kind::Axis);
            if support(first) && support(second) {
                goal.direction = Some(if first == second {
                    nearest(bz)
                } else {
                    tangent()
                });
            }
            let distance = |value: f64| value.clamp(dimension.low, dimension.high);
            if second == Kind::Plane {
                let error = axis_gap - distance(axis_gap);
                goal.position = Some(shift(p, bz, -error));
                goal.scalar = Some(error);
            } else if first == Kind::Plane {
                let n = goal.direction.unwrap_or(az);
                let actual = -dot(delta, n);
                let error = actual - distance(actual);
                goal.position = Some(shift(p, n, error));
                goal.scalar = Some(error);
            } else {
                let (base, radial) = if second == Kind::Axis {
                    (shift(q, bz, axis_gap), bx)
                } else if first == Kind::Axis {
                    (shift(q, az, dot(delta, az)), ax)
                } else {
                    (q, bx)
                };
                let displacement = sub(p, base);
                let actual = dot(displacement, displacement).sqrt();
                let length = distance(actual);
                let dir = unit(displacement).unwrap_or(radial);
                goal.position = Some(shift(base, dir, length));
                if !fixed || length != 0. {
                    goal.scalar = Some(actual - length);
                }
            }
        }
        Midpoint => goal.position = Some(shift(q, sub(origin(frames[2]), q), 0.5)),
        Symmetry => {
            let c = frames[2];
            let n = column(c, 2);
            let reflected = shift(q, n, -2. * dot(sub(q, origin(c)), n));
            let axis = shift(bz, n, -2. * dot(bz, n));
            let gap = dot(sub(p, reflected), axis);
            match kinds[0] {
                Kind::Axis | Kind::Plane => {
                    goal.direction = Some(nearest(axis));
                    goal.position = Some(if kinds[0] == Kind::Plane {
                        shift(p, axis, -gap)
                    } else {
                        shift(reflected, axis, gap)
                    });
                }
                _ => goal.position = Some(reflected),
            }
        }
        Width => {
            let c = frames[2];
            let n = column(c, 2);
            let direction = nearest(n);
            let half_gap = dot(sub(origin(frames[3]), origin(c)), n) * 0.5;
            let half_tab = dot(delta, az) * dot(direction, n) * 0.5;
            goal.direction = Some(direction);
            goal.position = Some(shift(
                p,
                n,
                offset + half_gap + half_tab - dot(sub(p, origin(c)), n),
            ));
        }
    }
    goal
}

pub(super) fn residual(
    input: &AssemblyConstraint,
    frames: &[Matrix],
    kinds: &[Kind],
    dimension: Dimension,
    rank_only: bool,
    out: &mut Vec<f64>,
) {
    let goal = target(input, frames, kinds, dimension);
    // The rank of a scalar distance or angle must remain one even for
    // values close to zero. A projected vector would amplify finite
    // difference errors tangential to a small sphere or narrow cone.
    if let Some(error) = goal.scalar {
        out.push(if rank_only && dimension.low != dimension.high {
            0.
        } else {
            error
        });
        if input.kind == Angle {
            return;
        }
    } else if let Some(p) = goal.position {
        out.extend(sub(origin(frames[0]), p));
    }
    if let Some(z) = goal.direction {
        out.extend(sub(column(frames[0], 2), z).map(|d| d * 10.));
    }
    if let Some(x) = goal.radial {
        out.extend(sub(column(frames[0], 0), x).map(|d| d * 10.));
    }
    if input.kind == Width {
        let n = column(frames[2], 2);
        out.extend(cross(n, column(frames[3], 2)).map(|d| d * 10.));
        let gap = dot(sub(origin(frames[3]), origin(frames[2])), n).abs();
        let tab = dot(sub(origin(frames[0]), origin(frames[1])), n).abs();
        out.push(if rank_only {
            0.
        } else {
            (tab + 2. * dimension.low.abs() - gap).max(0.)
        });
    }
}

pub(super) fn seed(
    input: &AssemblyConstraint,
    frames: &[Matrix],
    kinds: &[Kind],
    dimension: Dimension,
) -> Matrix {
    let goal = target(input, frames, kinds, dimension);
    let a = frames[0];
    let az = column(a, 2);
    let z = goal.direction.unwrap_or(az);
    let x = goal.radial.unwrap_or_else(|| {
        let ax = column(a, 0);
        let turn = cross(az, z);
        let theta = dot(turn, turn).sqrt().atan2(dot(az, z));
        rotate(ax, unit(turn).unwrap_or(ax), theta)
    });
    frame(goal.position.unwrap_or_else(|| origin(a)), z, Some(x)).unwrap_or(a)
}

// cos(swing) = cos(rx) * cos(ry). Twist does not change the swing.
// Stay in the connected interval nearest the committed angle, even for
// targets containing whole turns. A negative held cosine shifts it by pi.
pub(super) fn limit_tilt(start: f64, target: f64, other: f64, max: f64) -> f64 {
    use std::f64::consts::{PI, TAU};
    let c = other.cos();
    let limit = max.cos();
    if c.abs() <= 1e-14 || limit <= -c.abs() || limit > c.abs() + 1e-14 {
        // Unrestricted, or no feasible angle at this held tilt. In the
        // latter case the joint path will stop at its first crossing.
        return target;
    }
    let half = (limit / c.abs()).clamp(-1., 1.).acos();
    let phase = if c < 0. { PI } else { 0. };
    let center = phase + TAU * ((start - phase) / TAU).round();
    let bounded = target.clamp(center - half, center + half);
    if (target - bounded).abs() <= 1e-12 {
        target
    } else {
        bounded
    }
}

// Find the first cone crossing without repeatedly solving the entire
// mechanism at impossible poses. Between consecutive cosine zeros,
// log |cos(x) cos(y)| is concave. A positive product has its minimum
// at an endpoint. A negative product has one possible interior minimum.
pub(super) fn swing_fraction([(x, dx), (y, dy)]: [(f64, f64); 2], max: f64) -> Result<f64> {
    use std::f64::consts::{FRAC_PI_2, PI};
    if max >= PI {
        return Ok(1.);
    }
    if dx.abs() + dy.abs() > 4096. * 15_f64.to_radians() {
        return Err(invalid(
            "Split this rotation into shorter moves to check its geometric limits",
        ));
    }
    let mut cuts = vec![1.];
    for (a, delta) in [(x, dx), (y, dy)] {
        if delta == 0. {
            continue;
        }
        let first = ((a.min(a + delta) - FRAC_PI_2) / PI).ceil();
        for i in 0..=(delta.abs() / PI).ceil() as usize {
            let t = (FRAC_PI_2 + (first + i as f64) * PI - a) / delta;
            if t > 0. && t < 1. {
                cuts.push(t);
            }
        }
    }
    cuts.sort_by(f64::total_cmp);
    let angles = |t: f64| (x + dx * t, y + dy * t);
    let swing = |t| {
        let (a, b) = angles(t);
        a.sin().hypot(a.cos() * b.sin()).atan2(a.cos() * b.cos())
    };
    let mut lo = 0.;
    for end in cuts {
        let mut hi = end;
        let (a, b) = angles((lo + end) * 0.5);
        if a.cos() * b.cos() < 0. {
            // Search the peak magnitude even when both ends are allowed.
            let mut left = lo;
            for _ in 0..52 {
                let mid = (left + hi) * 0.5;
                let (a, b) = angles(mid);
                if dx * a.tan() + dy * b.tan() < 0. {
                    left = mid;
                } else {
                    hi = mid;
                }
            }
        }
        if swing(hi) > max + 1e-12 {
            for _ in 0..52 {
                let mid = (lo + hi) * 0.5;
                if swing(mid) <= max {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            return Ok(lo);
        }
        lo = end;
    }
    Ok(1.)
}

// Checking only the endpoint would allow a full turn through an angle stop
// or a translation through the excluded interior of a distance sphere.
pub(super) fn reachable(
    build: &super::Build<'_>,
    travel: &super::Travel,
    angular: f64,
    reach: Option<super::AssemblyReach>,
) -> Result<(f64, super::Pose)> {
    let limits: Vec<_> = build
        .system
        .rules
        .iter()
        .filter_map(|rule| {
            let super::Rule::Constraint {
                input,
                picks,
                kinds,
                ..
            } = rule
            else {
                return None;
            };
            (input.min_distance.is_some()
                || input.max_distance.is_some()
                || input.min_angle.is_some()
                || input.max_angle.is_some())
            .then_some((input.kind, picks, kinds))
        })
        .collect();
    let mut checkpoints = vec![1.];
    // A ring can return to a valid orientation after crossing a joint stop.
    // Include extrema of the cone angle even for a very narrow excluded arc.
    let ring = angular > 0.
        && match travel {
            super::Travel::Move { .. } => true,
            super::Travel::Drive { j, deltas } => {
                build.system.joints[*j].max_swing.is_some()
                    && [3, 4].iter().all(|&i| deltas[i].is_some_and(|d| d != 0.))
            }
        };
    let cones: Vec<_> = build
        .system
        .rules
        .iter()
        .filter_map(|rule| {
            let super::Rule::Joint {
                a,
                b,
                base,
                tail,
                index,
            } = rule
            else {
                return None;
            };
            // The driven ball was checked directly in tilt space. Retain
            // sampling for indirect motion and other geometric limits.
            (ring
                && !matches!(travel, super::Travel::Drive { j, .. } if j == index)
                && build.system.joints[*index].max_swing.is_some())
            .then(|| (a, b, *base, super::inverse(*tail)))
        })
        .collect();
    if !limits.is_empty()
        || !cones.is_empty()
        || (ring && matches!(travel, super::Travel::Move { .. }) && !build.system.rules.is_empty())
    {
        let intervals = (angular / 15_f64.to_radians()).ceil().max(1.) as usize;
        if intervals > 4096 {
            return Err(invalid(
                "Split this rotation into shorter moves to check its geometric limits",
            ));
        }
        let sample = |t: f64| {
            let world = build.system.world(&build.seed_at(travel, t).0);
            limits
                .iter()
                .map(|(kind, picks, kinds)| {
                    let a = picks[0].world(&world);
                    let b = picks[1].world(&world);
                    let (az, bz) = (column(a, 2), column(b, 2));
                    if *kind == Angle {
                        return dot(az, bz);
                    }
                    let delta = sub(origin(a), origin(b));
                    let gap = match (kinds[0], kinds[1]) {
                        (_, Kind::Plane) => return dot(delta, bz),
                        (Kind::Plane, _) => return -dot(delta, az),
                        (_, Kind::Axis) => transverse(delta, bz),
                        (Kind::Axis, _) => transverse(delta, az),
                        _ => delta,
                    };
                    dot(gap, gap)
                })
                .chain(cones.iter().map(|(a, b, base, tail_inverse)| {
                    let moving = super::compose(a.world(&world), *tail_inverse);
                    let reference = super::compose(b.world(&world), *base);
                    dot(column(moving, 2), column(reference, 2))
                }))
                .collect::<Vec<_>>()
        };
        let mut start = sample(0.);
        for i in 0..intervals {
            let lo = i as f64 / intervals as f64;
            let hi = (i + 1) as f64 / intervals as f64;
            let middle = sample((lo + hi) * 0.5);
            let end = sample(hi);
            let half = angular * (hi - lo) * 0.5;
            for k in 0..start.len() {
                let slope = (end[k] - start[k]) * 0.5;
                let sag = middle[k] - (start[k] + end[k]) * 0.5;
                if sag == 0. {
                    continue;
                }
                // On a translated straight support squared distance is
                // quadratic. For a fixed-axis turn, the dot of the two axes,
                // signed plane gap and squared point distance are harmonic.
                // Recover the extremum from the symmetric three samples.
                let at = if half < 1e-6 {
                    slope / (2. * sag)
                } else {
                    ((0.5 * half).tan() * slope / sag).atan() / half
                };
                if at.abs() < 1. {
                    checkpoints.push((lo + hi + (hi - lo) * at) * 0.5);
                }
            }
            if hi < 1. {
                checkpoints.push(hi);
            }
            start = end;
        }
        checkpoints.sort_by(f64::total_cmp);
        checkpoints.dedup();
    }
    let mut low = 0.;
    let mut best = build.system.start.clone();
    for mut high in checkpoints {
        match build.at(travel, high) {
            Ok(pose) => {
                low = high;
                best = pose;
            }
            Err(error) if reach == Some(super::AssemblyReach::StopAtBoundary) => {
                for _ in 0..40 {
                    let mid = (low + high) * 0.5;
                    match build.at(travel, mid) {
                        Ok(pose) => {
                            low = mid;
                            best = pose;
                        }
                        Err(_) => high = mid,
                    }
                }
                if low < 1e-8 {
                    return Err(error);
                }
                break;
            }
            Err(error) => return Err(error),
        }
    }
    Ok((low, best))
}
