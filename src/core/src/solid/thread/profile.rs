use super::*;
type Point = [f64; 2];
type Segment = [f64; 4]; // endpoint (axial, radial), then tangent intersection for a circular arc
fn line(p: Point) -> Segment {
    [p[0], p[1], p[0], p[1]]
}
fn direction(a: Point, b: Point) -> (Point, f64) {
    let x = b[0] - a[0];
    let y = b[1] - a[1];
    let n = x.hypot(y);
    ([x / n, y / n], n)
}
fn rounded(vertices: &[Point], radii: &[f64]) -> Result<Vec<Segment>> {
    let mut out = vec![line(vertices[0])];
    let mut prev = 0.;
    for (i, p) in vertices.iter().enumerate().skip(1) {
        let (u, available) = direction(vertices[i - 1], *p);
        let mut trim = 0.;
        let mut v = [0.; 2];
        if i + 1 < vertices.len() && radii[i] > 0. {
            v = direction(*p, vertices[i + 1]).0;
            let cosine = (u[0] * v[0] + u[1] * v[1]).clamp(-1., 1.);
            trim = radii[i] * ((1. - cosine) / (1. + cosine)).sqrt();
        }
        if prev + trim > available + 1e-8 || !trim.is_finite() {
            return Err(invalid("Fillet radii overlap or consume a thread segment"));
        }
        if available - prev - trim > 1e-8 {
            out.push(line([p[0] - u[0] * trim, p[1] - u[1] * trim]))
        }
        if trim > 1e-8 {
            out.push([p[0] + v[0] * trim, p[1] + v[1] * trim, p[0], p[1]])
        }
        prev = trim;
    }
    Ok(out)
}
fn sample(edges: &[Segment]) -> Vec<Point> {
    let mut out = vec![[edges[0][0], edges[0][1]]];
    for e in edges.windows(2) {
        let [x, y, _, _] = e[0];
        let [a, b, c, d] = e[1];
        if a != c || b != d {
            let u = direction([x, y], [c, d]).0;
            let v = direction([c, d], [a, b]).0;
            let w = ((1. + u[0] * v[0] + u[1] * v[1]) / 2.).sqrt();
            for i in 1..10 {
                let t = i as f64 / 10.;
                let f = (1. - t) * (1. - t);
                let g = 2. * w * t * (1. - t);
                let h = t * t;
                out.push([
                    (f * x + g * c + h * a) / (f + g + h),
                    (f * y + g * d + h * b) / (f + g + h),
                ]);
            }
        }
        out.push([a, b])
    }
    out
}
pub(super) fn generate(
    t: &mut Thread,
    scene: &Scene,
    form: &str,
    d: f64,
    p: f64,
    stock: f64,
    internal: bool,
) -> Result<(ThreadSection, Vec<Segment>)> {
    let sign = if internal { -1. } else { 1. };
    let c = length(&mut t.clearance, scene, 0.)?;
    let shift = length(&mut t.radial_offset, scene, 0.)?;
    let left = length(&mut t.left_offset, scene, 0.)?;
    let right = length(&mut t.right_offset, scene, 0.)?;
    let tip = length(&mut t.crest_offset, scene, 0.)?;
    let floor = length(&mut t.root_offset, scene, 0.)?;
    let min = length(&mut t.minimum_crest, scene, 0.)?;
    if c < 0. || min < 0. {
        return Err(invalid(
            "Clearance and minimum crest width must be nonnegative",
        ));
    }
    let (angle_l, angle_r, depth, flat): (f64, f64, f64, f64) = match form {
        "v60" => (30., 30., 5. * 3f64.sqrt() / 16., 0.125),
        "pipe60" => (30., 30., 0.8, (1. - 1.6 / 3f64.sqrt()) / 2.),
        "print45" => (45., 45., 0.3, 0.2),
        "whitworth" => (27.5, 27.5, 0.640327, 1. / 6.),
        "acme" => (14.5, 14.5, 0.5, 0.5 - 0.5 * 14.5f64.to_radians().tan()),
        "tr" => (15., 15., 0.5, 0.5 - 0.5 * 15f64.to_radians().tan()),
        "square" => (0., 0., 0.5, 0.5),
        "buttress" => (7., 45., 0.6, 0.16),
        _ => (0., 0., 0.5, 0.25),
    };
    let (mut l, mut r) = (angle_l.to_radians().tan(), angle_r.to_radians().tan());
    let h = depth * p;
    let mut width = flat * p;
    if internal {
        width = p - width - h * (l + r);
        std::mem::swap(&mut l, &mut r)
    }
    let basic = d / 2. - if internal { h } else { 0. };
    let crest = match t.fit.unwrap_or(ThreadFit::Match) {
        ThreadFit::Preserve => stock,
        ThreadFit::Reject if (basic - stock).abs() > 1e-5 => {
            return Err(invalid("Selected face differs from nominal crest diameter"))
        }
        _ => basic,
    } + shift;
    // A Whitworth crest consists of two tangent arcs spanning the
    // truncation of the sharp V. Limit automatic radii to the available flat.
    let automatic = form == "whitworth";
    let default = if automatic {
        p / (12. * 31.25f64.to_radians().tan())
    } else {
        0.
    };
    let cr = length(&mut t.crest_radius, scene, default)?;
    let rr = length(&mut t.root_radius, scene, default)?;
    let radii = [
        0.,
        length(&mut t.left_root_radius, scene, rr)?,
        length(&mut t.left_crest_radius, scene, cr)?,
        length(&mut t.right_crest_radius, scene, cr)?,
        length(&mut t.right_root_radius, scene, rr)?,
        0.,
    ];
    if radii.iter().any(|a| *a < 0.) {
        return Err(invalid("Use nonnegative fillet radii"));
    }
    let sl = l.hypot(1.);
    let sr = r.hypot(1.);
    let max = (width + h * (l + r) / 2. + left * sl + right * sr) / (sl + sr);
    if c >= max {
        return Err(invalid("Clearance leaves no tooth at the pitch diameter"));
    }
    let mut pointed = false;
    let mut edges;
    let nominal;
    let mate;
    if matches!(form, "ball" | "gothic") {
        if [left, right, floor, tip, min, cr, rr]
            .iter()
            .chain(radii.iter())
            .any(|x| *x != 0.)
        {
            return Err(invalid(
                "Use groove radius and ball center for ball-screw sections",
            ));
        }
        let ball = length(&mut t.ball_diameter, scene, p * 0.6)? / 2.;
        let groove = length(&mut t.groove_radius, scene, ball * 1.04)?;
        let contact = angle(&mut t.contact_angle, scene, 45.)?;
        let center = length(&mut t.ball_center_diameter, scene, 2. * crest)? / 2.;
        if ball <= 0. || groove <= ball || contact <= 0. || contact >= std::f64::consts::FRAC_PI_2 {
            return Err(invalid(
                "Check ball radius, groove conformity and contact angle",
            ));
        }
        let dx = if form == "gothic" {
            (groove - ball) * contact.sin()
        } else {
            0.
        };
        let dy = if dx > 0. {
            (groove - ball) * contact.cos()
        } else {
            groove - ball
        };
        let cy = center + sign * dy;
        let groove = groove + c;
        let depth = (cy - crest) * sign;
        let span = (groove * groove - depth * depth).sqrt() - dx;
        if depth < 0. || !span.is_finite() || span <= 0. || span >= p / 2. {
            return Err(invalid("Ball groove must meet the wall within one pitch"));
        }
        edges = vec![line([0., crest]), line([p / 2. - span, crest])];
        for side in [-1., 1.] {
            let cx = p / 2. - side * dx;
            let z = if side < 0. { p / 2. } else { p / 2. + span };
            let start = edges.last().unwrap();
            let a = (start[1] - cy).atan2(start[0] - cx);
            let b = (-sign * (groove * groove - (z - cx).powi(2)).sqrt()).atan2(z - cx);
            let k = groove / ((b - a) / 2.).cos();
            edges.push([
                z,
                cy + groove * b.sin(),
                cx + k * ((a + b) / 2.).cos(),
                cy + k * ((a + b) / 2.).sin(),
            ]);
        }
        edges.push(line([p, crest]));
        let actual = sample(&edges);
        nominal = actual
            .iter()
            .map(|&[x, y]| {
                if y == crest {
                    return [x, y];
                }
                let cx = p / 2. + if x < p / 2. { dx } else { -dx };
                [
                    cx + (x - cx) * (1. - c / groove),
                    cy + (y - cy) * (1. - c / groove),
                ]
            })
            .collect();
        mate = actual.iter().map(|&[x, y]| [x, 2. * center - y]).collect();
    } else {
        let root = crest - sign * (h + c - floor);
        let mut top = crest - sign * (c - tip);
        let center = p / 2. + h * (l - r) / 2.;
        let a = center - width / 2.;
        let b = center + width / 2.;
        nominal = vec![
            [0., crest - sign * h],
            [a - h * l, crest - sign * h],
            [a, crest],
            [b, crest],
            [b + h * r, crest - sign * h],
            [p, crest - sign * h],
        ];
        // Opposite material side, centered in the same pitch. Offset
        // both flanks along their own normals, then intersect the lands.
        let mate_top = basic + sign * c;
        let mate_root = mate_top - sign * h;
        let ml = a - c * (sl - l);
        let mr = b + c * (sr - r);
        let mut mate_vertices = vec![
            [0., mate_root],
            [ml - h * l, mate_root],
            [ml, mate_top],
            [mr, mate_top],
            [mr + h * r, mate_root],
            [p, mate_root],
        ];
        if (ml - h * l <= 0. || mr + h * r >= p) && l + r > 0. {
            // Adjacent flanks meet before reaching the nominal land.
            let drop = ((p - (mr - ml)) / (l + r)).max(0.);
            let meet = ml - drop * l;
            mate_vertices = vec![
                [meet, mate_top - sign * drop],
                [ml, mate_top],
                [mr, mate_top],
                [meet + p, mate_top - sign * drop],
            ];
        }
        mate = mate_vertices;
        let mut x = a + (c - left) * sl - (c - tip) * l;
        let mut y = b - (c - right) * sr + (c - tip) * r;
        let u = a + (c - left) * sl - (h + c - floor) * l;
        let v = b - (c - right) * sr + (h + c - floor) * r;
        if y - x < min + 1e-7 {
            if l + r == 0. {
                return Err(invalid("Crest width cannot be achieved"));
            }
            let delta = (min - y + x) / (l + r);
            x -= l * delta;
            y += r * delta;
            top -= sign * delta;
            pointed = min < 1e-7;
        }
        if (top - root) * sign <= 1e-6
            || v - u >= p - 1e-6
            || v <= u
            || u > x + 1e-8
            || v < y - 1e-8
        {
            return Err(invalid(
                "Offsets collapse the thread or overlap adjacent turns",
            ));
        }
        let split = (u + v - p) / 2.;
        let mut vertices = vec![
            [split, root],
            [u, root],
            [x, top],
            [y, top],
            [v, root],
            [split + p, root],
        ];
        let mut radii = radii.to_vec();
        if automatic {
            let k = 31.25f64.to_radians().tan();
            for (i, individual) in [
                (1, &t.left_root_radius),
                (2, &t.left_crest_radius),
                (3, &t.right_crest_radius),
                (4, &t.right_root_radius),
            ] {
                let land = i == 2 || i == 3;
                let shared = if land {
                    &t.crest_radius
                } else {
                    &t.root_radius
                };
                if individual.is_none() && shared.is_none() {
                    let space = if land { (y - x) / 2. } else { u - split };
                    radii[i] = default.min(space.max(0.) / k);
                }
            }
        }
        if pointed {
            vertices.remove(3);
            radii.remove(3);
        }
        edges = rounded(&vertices, &radii)?;
    }
    let points = sample(&edges);
    let major = 2.
        * points
            .iter()
            .map(|q| q[1])
            .fold(f64::NEG_INFINITY, f64::max);
    let minor = 2. * points.iter().map(|q| q[1]).fold(f64::INFINITY, f64::min);
    if minor <= 0. || major <= minor {
        return Err(invalid("Thread reaches the axis or has zero depth"));
    }
    Ok((
        ThreadSection {
            annotation: None,
            internal,
            points,
            nominal,
            mate,
            major,
            minor,
            pitch_diameter: if l + r > 0. {
                2. * (crest - sign * (p / 2. - width) / (l + r))
            } else {
                (major + minor) / 2.
            },
            maximum_clearance: max,
            pointed,
        },
        edges,
    ))
}
