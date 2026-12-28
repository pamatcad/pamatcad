//! Recover editable primitives from a persistent construction section.
use super::*;
use crate::{
    cam::geometry::dist,
    model::{
        construction::{dot, sub},
        mesh::regions::section_circle,
    },
};
use std::f64::consts::{PI, TAU};

type P = [f64; 2];

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

impl FitGeometry {
    pub(crate) fn samples(&self, section: &ConstructionPlane, frame: Frame) -> Result<Vec<Vec<P>>> {
        if section.contours.is_empty() || !frame.coplanar_with(section.frame) {
            return Err(invalid("Select a saved cross section on the sketch plane"));
        }
        if !self.tolerance_mm.is_finite() || self.tolerance_mm <= 0. {
            return Err(invalid("Tolerance must be positive"));
        }
        let local = |&p: &P| {
            let d = sub(section.frame.point(p), frame.origin);
            [dot(d, frame.u), dot(d, frame.v)]
        };
        let path = |i: usize| {
            section
                .contours
                .get(i)
                .ok_or_else(|| invalid("Select a current contour"))
        };
        Ok(match self.selection {
            FitSelection::All => section
                .contours
                .iter()
                .map(|p| p.iter().map(local).collect())
                .collect(),
            FitSelection::Contour(i) => vec![path(i)?.iter().map(local).collect()],
            FitSelection::Interval { contour, from, to } => {
                let p = path(contour)?;
                let closed = p.len() > 1 && p.first() == p.last();
                let count = p.len() - usize::from(closed);
                if from >= count || to >= count || from == to {
                    return Err(invalid("Select two different section vertices"));
                }
                let mut range = if to > from {
                    p[from..=to].to_vec()
                } else if closed {
                    [&p[from..count], &p[..=to]].concat()
                } else {
                    p[to..=from].iter().rev().copied().collect()
                };
                range.iter_mut().for_each(|v| *v = local(v));
                vec![range]
            }
        })
    }
}

fn angle(p: P, c: P) -> f64 {
    (p[1] - c[1]).atan2(p[0] - c[0])
}
fn segment(p: P, a: P, b: P) -> f64 {
    let (x, y) = (b[0] - a[0], b[1] - a[1]);
    let t = (((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y)).clamp(0., 1.);
    dist(p, [a[0] + t * x, a[1] + t * y])
}

// Fit the center along the perpendicular bisector to preserve both joins.
fn arc(points: &[P]) -> Option<ArcParameters> {
    let (a, b) = (points[0], *points.last()?);
    let width = dist(a, b);
    if width <= LINEAR_TOLERANCE || points.len() < 3 {
        return None;
    }
    let m = [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.];
    let n = [(a[1] - b[1]) / width, (b[0] - a[0]) / width];
    let (mut sum, mut weight) = (0., 0.);
    for &p in &points[1..points.len() - 1] {
        let z = (p[0] - m[0]) * n[0] + (p[1] - m[1]) * n[1];
        sum += z * (dist(p, m).powi(2) - width * width / 4.);
        weight += 2. * z * z;
    }
    if weight < 1e-18 * width * width {
        return None;
    }
    let center = std::array::from_fn(|i| m[i] + n[i] * sum / weight);
    let start = angle(a, center);
    let mut sweep: f64 = 0.;
    for w in points.windows(2) {
        let turn = (angle(w[1], center) - angle(w[0], center) + PI).rem_euclid(TAU) - PI;
        if turn * sweep < -1e-10 {
            return None;
        }
        sweep += turn;
    }
    if sweep.abs() >= TAU || sweep.abs() < 1e-7 {
        return None;
    }
    Some(ArcParameters {
        center,
        radius: dist(a, center),
        start: start.to_degrees(),
        end: (start + sweep).to_degrees(),
        construction: false,
    })
}

// Solve a centered, scaled conic A x² + 2B xy + C y² + D x + E y = 1.
// Diagonalizing its quadratic part recovers the principal radii and angle.
fn ellipse(points: &[P]) -> Option<EllipseParameters> {
    if points.len() < 5 {
        return None;
    }
    let mean: P =
        std::array::from_fn(|k| points.iter().map(|p| p[k]).sum::<f64>() / points.len() as f64);
    let scale = points.iter().map(|&p| dist(p, mean)).fold(0., f64::max);
    if scale <= LINEAR_TOLERANCE {
        return None;
    }
    let mut system = [[0.; 6]; 5];
    for p in points {
        let (x, y) = ((p[0] - mean[0]) / scale, (p[1] - mean[1]) / scale);
        let row = [x * x, 2. * x * y, y * y, x, y, 1.];
        for i in 0..5 {
            for j in 0..6 {
                system[i][j] += row[i] * row[j];
            }
        }
    }
    for i in 0..5 {
        let best = (i..5).max_by(|&a, &b| system[a][i].abs().total_cmp(&system[b][i].abs()))?;
        system.swap(i, best);
        let pivot = system[i][i];
        if pivot.abs() < 1e-12 {
            return None;
        }
        system[i] = system[i].map(|x| x / pivot);
        for k in 0..5 {
            if k != i {
                let v = system[k][i];
                for j in i..6 {
                    system[k][j] -= v * system[i][j];
                }
            }
        }
    }
    let [a, b, c, d, e] = system.map(|r| r[5]);
    let det = a * c - b * b;
    if a <= 0. || det <= 0. {
        return None;
    }
    let x = (b * e - c * d) / (2. * det);
    let y = (b * d - a * e) / (2. * det);
    let gap = (a - c).hypot(2. * b);
    let r = 2. - x * d - y * e;
    Some(EllipseParameters {
        center: [mean[0] + scale * x, mean[1] + scale * y],
        angle: 0.5 * (-2. * b).atan2(c - a).to_degrees(),
        major: scale * (r / (a + c - gap)).sqrt(),
        minor: scale * (r / (a + c + gap)).sqrt(),
        construction: false,
    })
}

fn line(p: &[P]) -> Primitive {
    Primitive::Line(LineParameters {
        from: p[0],
        to: p[p.len() - 1],
        construction: false,
        orientation: None,
    })
}

// Manual fits are free to move both ends. Minimize perpendicular error
// and cover the extent of the samples along the principal direction.
fn fitted_line(p: &[P]) -> Option<Primitive> {
    let mean: P = std::array::from_fn(|i| p.iter().map(|q| q[i]).sum::<f64>() / p.len() as f64);
    let (mut xx, mut xy, mut yy) = (0., 0., 0.);
    for q in p {
        let (x, y) = (q[0] - mean[0], q[1] - mean[1]);
        xx += x * x;
        xy += x * y;
        yy += y * y;
    }
    if (xx - yy).hypot(2. * xy) <= f64::EPSILON * (xx + yy) {
        return None;
    }
    let (s, c) = (0.5 * (2. * xy).atan2(xx - yy)).sin_cos();
    let project = |q: &P| (q[0] - mean[0]) * c + (q[1] - mean[1]) * s;
    let mut a = p.iter().map(project).fold(f64::INFINITY, f64::min);
    let mut b = p.iter().map(project).fold(f64::NEG_INFINITY, f64::max);
    if project(p.last()?) < project(&p[0]) {
        std::mem::swap(&mut a, &mut b);
    }
    Some(line(&[a, b].map(|t| [mean[0] + t * c, mean[1] + t * s])))
}

fn circular(p: &[P]) -> Option<Primitive> {
    let (center, r) = section_circle(&p[..p.len() - 1])?;
    Some(Primitive::Circle(CircleParameters {
        center,
        diameter: 2. * r,
        construction: false,
    }))
}

fn radial_error(path: &[P], center: P, r: f64) -> f64 {
    path.windows(2)
        .map(|w| {
            (segment(center, w[0], w[1]) - r)
                .abs()
                .max((dist(w[0], center) - r).abs())
                .max((dist(w[1], center) - r).abs())
        })
        .fold(0., f64::max)
}

fn turn(a: P, b: P, c: P) -> f64 {
    ((angle(c, b) - angle(b, a) + PI).rem_euclid(TAU) - PI).abs()
}

fn pieces(mut p: Vec<P>, mode: FitMode, tolerance: f64) -> Result<Vec<(Primitive, Vec<P>)>> {
    if p.len() < 2 || p.windows(2).any(|w| dist(w[0], w[1]) <= LINEAR_TOLERANCE) {
        return Err(invalid("Degenerate section interval"));
    }
    let last = p.len() - 1;
    let closed = p[0] == p[last];
    let primitive = match mode {
        FitMode::Line if !closed => fitted_line(&p),
        FitMode::Arc if !closed => arc(&p).map(Primitive::Arc),
        FitMode::Circle if closed => circular(&p),
        FitMode::Ellipse if closed => ellipse(&p[..last]).map(Primitive::Ellipse),
        FitMode::Spline => Some(Primitive::Spline(SplineParameters {
            points: p.clone(),
            degree: None,
            fit: true,
            closed,
            construction: false,
        })),
        FitMode::Auto => None,
        _ => return Err(invalid(
            "Use a closed contour for circles and ellipses, or an open interval for lines and arcs",
        )),
    };
    if let Some(geometry) = primitive {
        return Ok(vec![(geometry, p)]);
    }
    if mode != FitMode::Auto {
        return Err(invalid("Samples do not define the requested geometry"));
    }
    if closed {
        if let Some(Primitive::Circle(c)) = circular(&p) {
            if radial_error(&p, c.center, c.diameter / 2.) <= tolerance {
                return Ok(vec![(Primitive::Circle(c), p)]);
            }
        }
        // Put the seam at the sharpest corner, never midway through a flat.
        let corner = |i: usize| turn(p[(i + last - 1) % last], p[i], p[i + 1]);
        let index = (0..last)
            .max_by(|&i, &j| corner(i).total_cmp(&corner(j)))
            .unwrap();
        p[..last].rotate_left(index);
        p[last] = p[0];
    }
    let mut result = Vec::new();
    let (mut start, mut stop) = (0, 0);
    while start < last {
        if start == stop {
            stop = (start + 1..last)
                .find(|&i| turn(p[i - 1], p[i], p[i + 1]) > PI / 4.)
                .unwrap_or(last);
        }
        // Grow a candidate span exponentially, then search for the last fit.
        let candidate = |end: usize| {
            let path = &p[start..=end];
            if dist(p[start], p[end]) <= LINEAR_TOLERANCE {
                return None;
            }
            if path
                .iter()
                .all(|&q| segment(q, p[start], p[end]) <= tolerance)
            {
                return Some(line(path));
            }
            if path.len() < 4 {
                return None;
            }
            let a = arc(path)?;
            (radial_error(path, a.center, a.radius) <= tolerance).then_some(Primitive::Arc(a))
        };
        let mut end = start + 1;
        let mut best = line(&p[start..=end]);
        let mut limit = stop + 1;
        while end + 1 < limit {
            let test = if limit == stop + 1 {
                (start + 2 * (end - start)).min(stop)
            } else {
                (end + limit) / 2
            };
            let trial = candidate(test).map(|fit| (test, fit)).or_else(|| {
                // Three points can define an arc but are insufficient for recognition.
                if test == start + 2 && test < stop {
                    candidate(test + 1).map(|fit| (test + 1, fit))
                } else {
                    None
                }
            });
            if let Some((index, fit)) = trial {
                end = index;
                best = fit;
            } else {
                limit = test;
            }
        }
        result.push((best, p[start..=end].to_vec()));
        start = end;
    }
    Ok(result)
}

impl Sketch {
    pub(crate) fn fit_paths(
        &mut self,
        input: &FitGeometry,
        paths: Vec<Vec<P>>,
    ) -> Result<Vec<(SketchEntityRef, Vec<P>)>> {
        let mut result = vec![];
        let fixed = input.fixed.unwrap_or(false);
        for path in paths {
            let closed = path.first() == path.last();
            let mut joins = vec![];
            for (primitive, samples) in pieces(path, input.mode, input.tolerance_mm)? {
                let (curve, points) = match self.add_primitive(primitive)? {
                    PrimitiveData::Geometry(p) => (p.curves[0].clone(), p.points),
                    PrimitiveData::Circle(p) => (p.curves[0].clone(), p.points),
                    _ => return Err(invalid("Unsupported fit")),
                };
                let dimension = match &self.entities[&curve.id].geometry {
                    SketchGeometry::Line { from, to } => {
                        let a = self.point_position(from)?;
                        let b = self.point_position(to)?;
                        let direction = angle(b, a);
                        joins.push((
                            curve.clone(),
                            points[0].clone(),
                            points[1].clone(),
                            direction,
                            direction,
                            false,
                        ));
                        if input.horizontal_vertical.unwrap_or(true) && !fixed {
                            let eps = (input.tolerance_mm * 0.25).min(dist(a, b) * 0.001);
                            let kind = if (b[1] - a[1]).abs() <= eps {
                                Some(ConstraintKind::Horizontal)
                            } else if (b[0] - a[0]).abs() <= eps {
                                Some(ConstraintKind::Vertical)
                            } else {
                                None
                            };
                            if let Some(kind) = kind {
                                self.add_constraint(
                                    kind,
                                    ConstraintParameters {
                                        points: vec![],
                                        curves: vec![curve.clone()],
                                    },
                                )?;
                            }
                        }
                        Some(DimensionKind::Length)
                    }
                    SketchGeometry::Arc { start, end, .. } => {
                        joins.push((
                            curve.clone(),
                            points[1].clone(),
                            points[2].clone(),
                            start + PI / 2.,
                            end + PI / 2.,
                            true,
                        ));
                        Some(DimensionKind::Radius)
                    }
                    SketchGeometry::Circle { .. } => Some(DimensionKind::Diameter),
                    SketchGeometry::Ellipse { .. } => Some(DimensionKind::MajorRadius),
                    _ => None,
                };
                if let Some(kind) = dimension.filter(|_| input.dimensions.unwrap_or(false)) {
                    let id = self.id("dimension");
                    let is_line = kind == DimensionKind::Length;
                    self.dimensions.insert(
                        id.clone(),
                        SketchDimension {
                            id,
                            kind,
                            parameters: DimensionParameters {
                                line: is_line.then(|| curve.clone()),
                                curve: (!is_line).then(|| curve.clone()),
                                points: vec![],
                                curves: vec![],
                                name: None,
                                mode: DimensionMode::Driven,
                                annotation: None,
                                display_kind: None,
                                angle_branch: None,
                                line_distance_side: None,
                                value: None,
                            },
                            computed: FormulaQuantity {
                                value: 0.,
                                unit: FormulaUnit::Length(LengthUnit::Mm),
                            },
                            dependencies: vec![],
                        },
                    );
                }
                if fixed {
                    self.add_constraint(
                        ConstraintKind::Fix,
                        ConstraintParameters {
                            points: vec![],
                            curves: vec![curve.clone()],
                        },
                    )?;
                }
                result.push((curve, samples));
            }
            if closed && joins.len() > 1 {
                joins.push(joins[0].clone());
            }
            for pair in joins.windows(2) {
                let (left, right) = (&pair[0], &pair[1]);
                self.add_constraint(
                    ConstraintKind::Coincident,
                    ConstraintParameters {
                        points: vec![left.2.clone(), right.1.clone()],
                        curves: vec![],
                    },
                )?;
                if !fixed
                    && input.tangency.unwrap_or(true)
                    && (left.5 || right.5)
                    && (left.4 - right.3).sin().abs() < 1e-4
                {
                    self.add_constraint(
                        ConstraintKind::Tangent,
                        ConstraintParameters {
                            points: vec![],
                            curves: vec![left.0.clone(), right.0.clone()],
                        },
                    )?;
                }
            }
        }
        Ok(result)
    }

    pub(crate) fn fit_deviation(&self, curve: &SketchEntityRef, samples: &[P]) -> Result<f64> {
        let geometry = &self.entities[&curve.id].geometry;
        let mut worst: f64 = 0.;
        for (i, &p) in samples.iter().enumerate() {
            let d = match geometry {
                SketchGeometry::Line { from, to } => {
                    segment(p, self.point_position(from)?, self.point_position(to)?)
                }
                SketchGeometry::Circle { center, radius } => {
                    (dist(self.point_position(center)?, p) - radius).abs()
                }
                SketchGeometry::Arc {
                    center,
                    radius,
                    from,
                    to,
                    start,
                    end,
                } => {
                    let c = self.point_position(center)?;
                    let t = ((angle(p, c) - start) * (end - start).signum()).rem_euclid(TAU);
                    if t <= (end - start).abs() {
                        (dist(c, p) - radius).abs()
                    } else {
                        dist(p, self.point_position(from)?).min(dist(p, self.point_position(to)?))
                    }
                }
                SketchGeometry::Ellipse {
                    center,
                    major,
                    minor,
                    angle,
                } => {
                    let [x, y] = self.point_position(center)?;
                    let (s, c) = angle.sin_cos();
                    let u = (p[0] - x) * c + (p[1] - y) * s;
                    let v = (p[1] - y) * c - (p[0] - x) * s;
                    let t = (v / minor).atan2(u / major);
                    (u - major * t.cos()).hypot(v - minor * t.sin())
                }
                SketchGeometry::Spline { points, .. } => {
                    dist(p, self.point_position(&points[i % points.len()])?)
                }
                _ => return Err(invalid("Cannot measure fit")),
            };
            if !d.is_finite() {
                return Err(invalid("Invalid fitted geometry"));
            }
            worst = worst.max(d);
        }
        Ok(worst)
    }
}
