use super::*;
use crate::formula::{self, Expression as E, Instruction, Quantity};
use std::{ffi::c_char, ops::Range};
mod components;
pub(super) use components::Cache;

#[repr(C)]
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SolveProfile {
    prepare_ms: f64,
    diagnose_ms: f64,
    solve_ms: f64,
    jacobian_ms: f64,
    freedom_ms: f64,
    attempts: usize,
}

#[repr(C)]
#[derive(Clone, PartialEq)]
struct Equation {
    start: usize,
    count: usize,
    tag: i32,
}
#[repr(C)]
#[derive(Clone, PartialEq)]
struct VariableGroup {
    start: usize,
    count: usize,
}
#[repr(C)]
struct DragTarget {
    x: usize,
    y: usize,
    position: [f64; 2],
}
extern "C" {
    fn pamat_sketch_solve(
        values: *mut f64,
        count: usize,
        geometry_count: usize,
        fixed: *const u8,
        preferred: *const u8,
        code: *const Instruction,
        equations: *const Equation,
        equation_count: usize,
        permanent_count: usize,
        drag: *const DragTarget,
        drag_count: usize,
        dragging: bool,
        dof: *mut i32,
        movable: *mut u8,
        group_indices: *const usize,
        groups: *const VariableGroup,
        group_count: usize,
        group_dof: *mut i32,
        diagnostics: *mut i32,
        diagnostic_count: *mut usize,
        error: *mut c_char,
        error_size: usize,
        profile: *mut SolveProfile,
    ) -> i32;
}

fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
fn constant(value: f64) -> E {
    E::number(value)
}
fn sub(a: [E; 2], b: [E; 2]) -> [E; 2] {
    [
        a[0].clone().sub(b[0].clone()),
        a[1].clone().sub(b[1].clone()),
    ]
}
fn dot(a: [E; 2], b: [E; 2]) -> E {
    a[0].clone()
        .mul(b[0].clone())
        .add(a[1].clone().mul(b[1].clone()))
}
fn cross(a: [E; 2], b: [E; 2]) -> E {
    a[0].clone()
        .mul(b[1].clone())
        .sub(a[1].clone().mul(b[0].clone()))
}
fn length(v: [E; 2]) -> E {
    dot(v.clone(), v).sqrt()
}

struct System<'a> {
    sketch: &'a Sketch,
    ranges: BTreeMap<String, Range<usize>>,
    values: Vec<f64>,
}
impl<'a> System<'a> {
    fn new(sketch: &'a Sketch) -> Self {
        let mut system = Self {
            sketch,
            ranges: BTreeMap::new(),
            values: vec![],
        };
        for (id, entity) in &sketch.entities {
            let start = system.values.len();
            match &entity.geometry {
                SketchGeometry::Point { position } => system.values.extend(position),
                SketchGeometry::Circle { radius, .. } => system.values.push(*radius),
                SketchGeometry::Arc {
                    radius, start, end, ..
                } => system.values.extend([*radius, *start, *end]),
                SketchGeometry::Ellipse {
                    major,
                    minor,
                    angle,
                    ..
                } => system.values.extend([*major, *minor, *angle]),
                _ => (),
            }
            system.ranges.insert(id.clone(), start..system.values.len());
        }
        system
    }
    fn variables(&self, id: &str) -> Result<Vec<E>> {
        Ok(self
            .ranges
            .get(id)
            .ok_or_else(|| invalid("Sketch entity does not exist"))?
            .clone()
            .map(E::variable)
            .collect())
    }
    fn geometry(&self, id: &str) -> Result<&SketchGeometry> {
        self.sketch
            .entities
            .get(id)
            .map(|e| &e.geometry)
            .ok_or_else(|| invalid("Sketch entity does not exist"))
    }
    fn point(&self, id: &str) -> Result<[E; 2]> {
        if !matches!(self.geometry(id)?, SketchGeometry::Point { .. }) {
            return Err(invalid("Select a sketch point"));
        }
        let p = self.variables(id)?;
        Ok([p[0].clone(), p[1].clone()])
    }
    fn line(&self, id: &str) -> Result<([E; 2], [E; 2])> {
        if let SketchGeometry::Line { from, to } = self.geometry(id)? {
            Ok((self.point(from)?, self.point(to)?))
        } else {
            Err(invalid("Select a sketch line"))
        }
    }
    fn center(&self, id: &str) -> Result<[E; 2]> {
        match self.geometry(id)? {
            SketchGeometry::Circle { center, .. }
            | SketchGeometry::Arc { center, .. }
            | SketchGeometry::Ellipse { center, .. } => self.point(center),
            _ => Err(invalid("Select a curve with a center")),
        }
    }
    fn radius(&self, id: &str) -> Result<E> {
        if !matches!(
            self.geometry(id)?,
            SketchGeometry::Circle { .. } | SketchGeometry::Arc { .. }
        ) {
            return Err(invalid("Select a circle or arc"));
        }
        Ok(self.variables(id)?[0].clone())
    }
    fn distance(&self, a: &str, b: &str) -> Result<E> {
        Ok(length(sub(self.point(a)?, self.point(b)?)))
    }
    fn line_length(&self, id: &str) -> Result<E> {
        let (a, b) = self.line(id)?;
        Ok(length(sub(b, a)))
    }
    fn line_pair_offset(&self, parameters: &DimensionParameters) -> Result<E> {
        let (a, _) = self.line(&parameters.curves[1].id)?;
        let (b, c) = self.line(&parameters.curves[0].id)?;
        let direction = sub(c, b.clone());
        Ok(cross(sub(a, b), direction.clone()).div(length(direction)))
    }
    fn point_on_curve(&self, point: &str, curve: &str) -> Result<E> {
        let p = self.point(point)?;
        match self.geometry(curve)? {
            SketchGeometry::Line { .. } => {
                let (a, b) = self.line(curve)?;
                let direction = sub(b, a.clone());
                Ok(cross(sub(p, a), direction.clone()).div(length(direction)))
            }
            SketchGeometry::Circle { .. } | SketchGeometry::Arc { .. } => {
                Ok(length(sub(p, self.center(curve)?)).sub(self.radius(curve)?))
            }
            SketchGeometry::Ellipse { .. } => {
                let delta = sub(p, self.center(curve)?);
                let vars = self.variables(curve)?;
                let c = vars[2].clone().cos();
                let s = vars[2].clone().sin();
                let x = delta[0]
                    .clone()
                    .mul(c.clone())
                    .add(delta[1].clone().mul(s.clone()));
                let y = delta[1].clone().mul(c).sub(delta[0].clone().mul(s));
                Ok(x.div(vars[0].clone())
                    .square()
                    .add(y.div(vars[1].clone()).square())
                    .sub(constant(1.)))
            }
            _ => Err(invalid("Point-on-curve requires a line or conic")),
        }
    }
    fn measurement(&self, dim: &SketchDimension) -> Result<E> {
        let p = &dim.parameters;
        let curve = p
            .line
            .as_ref()
            .or(p.curve.as_ref())
            .or(p.curves.first())
            .map(|r| r.id.as_str());
        let points = || -> Result<(&str, &str)> {
            if p.points.len() != 2 {
                Err(invalid("Dimension requires two points"))
            } else {
                Ok((&p.points[0].id, &p.points[1].id))
            }
        };
        match dim.kind {
            DimensionKind::Length => {
                self.line_length(curve.ok_or_else(|| invalid("Length requires a line"))?)
            }
            DimensionKind::Distance => {
                if p.points.len() == 1 && p.line.is_some() {
                    self.line(&p.line.as_ref().unwrap().id)?;
                    return Ok(self
                        .point_on_curve(&p.points[0].id, &p.line.as_ref().unwrap().id)?
                        .abs());
                }
                if p.curves.len() == 2 && p.points.is_empty() {
                    return Ok(self.line_pair_offset(p)?.abs());
                }
                let (a, b) = points()?;
                self.distance(a, b)
            }
            DimensionKind::HorizontalDistance | DimensionKind::VerticalDistance => {
                let (a, b) = points()?;
                let index = usize::from(dim.kind == DimensionKind::VerticalDistance);
                Ok(self.point(b)?[index]
                    .clone()
                    .sub(self.point(a)?[index].clone()))
            }
            DimensionKind::Radius | DimensionKind::Diameter => Ok(self
                .radius(curve.ok_or_else(|| invalid("Radius requires a curve"))?)?
                .scale(if dim.kind == DimensionKind::Diameter {
                    2.
                } else {
                    1.
                })),
            DimensionKind::MajorRadius | DimensionKind::MinorRadius => {
                let id = curve.ok_or_else(|| invalid("Ellipse dimension requires a curve"))?;
                if !matches!(self.geometry(id)?, SketchGeometry::Ellipse { .. }) {
                    return Err(invalid("Select an ellipse"));
                }
                Ok(
                    self.variables(id)?[usize::from(dim.kind == DimensionKind::MinorRadius)]
                        .clone(),
                )
            }
            DimensionKind::Angle => {
                if let Some(id) = curve.filter(|_| p.curves.len() < 2) {
                    let radians = match self.geometry(id)? {
                        SketchGeometry::Arc { .. } => {
                            let v = self.variables(id)?;
                            v[2].clone().sub(v[1].clone())
                        }
                        SketchGeometry::Ellipse { .. } => self.variables(id)?[2].clone(),
                        SketchGeometry::Line { .. } => {
                            let (a, b) = self.line(id)?;
                            let v = sub(b, a);
                            v[1].clone().atan2(v[0].clone())
                        }
                        _ => {
                            return Err(invalid("Angle requires a line, arc, ellipse or two lines"))
                        }
                    };
                    return Ok(radians.scale(180. / std::f64::consts::PI));
                }
                if p.curves.len() != 2 {
                    return Err(invalid("Angle requires two lines"));
                }
                let (a, b) = self.line(&p.curves[0].id)?;
                let (c, d) = self.line(&p.curves[1].id)?;
                let u = sub(b, a);
                let v = sub(d, c);
                let angle = cross(u.clone(), v.clone())
                    .atan2(dot(u, v))
                    .scale(180. / std::f64::consts::PI);
                Ok(match p.angle_branch {
                    Some(AngleBranch::Reversed) => angle.scale(-1.),
                    Some(AngleBranch::Supplementary) => constant(180.).sub(angle),
                    Some(AngleBranch::ReversedSupplementary) => constant(180.).add(angle),
                    _ => angle,
                })
            }
        }
    }
    fn constraint(&self, c: &SketchConstraint, preferred: &mut Option<E>) -> Result<Vec<E>> {
        let p = &c.parameters;
        let points = |n| {
            if p.points.len() == n {
                Ok(())
            } else {
                Err(invalid(format!("Constraint requires {n} points")))
            }
        };
        let curves = |n| {
            if p.curves.len() == n {
                Ok(())
            } else {
                Err(invalid(format!("Constraint requires {n} curves")))
            }
        };
        use ConstraintKind::*;
        Ok(match c.kind {
            Coincident => {
                points(2)?;
                sub(self.point(&p.points[0].id)?, self.point(&p.points[1].id)?).to_vec()
            }
            PointOnCurve => {
                points(1)?;
                curves(1)?;
                vec![self.point_on_curve(&p.points[0].id, &p.curves[0].id)?]
            }
            Fix => {
                let fixed = self
                    .sketch
                    .fixed
                    .get(&c.id)
                    .ok_or_else(|| invalid("Missing fixed geometry"))?;
                let mut equations = vec![];
                for (id, values) in fixed {
                    for (e, v) in self.variables(id)?.into_iter().zip(values) {
                        equations.push(e.sub(constant(*v)));
                    }
                }
                equations
            }
            Horizontal | Vertical => {
                let coordinate = usize::from(c.kind == Horizontal);
                if p.points.is_empty() && !p.curves.is_empty() {
                    p.curves.iter().map(|curve| {
                        let (a, b) = self.line(&curve.id)?;
                        Ok(sub(b, a)[coordinate].clone())
                    }).collect::<Result<Vec<_>>>()?
                } else {
                    curves(0)?;
                    if p.points.len() < 2 {
                        return Err(invalid("Alignment requires at least two points"));
                    }
                    let first = self.point(&p.points[0].id)?[coordinate].clone();
                    p.points[1..].iter().map(|point| {
                        Ok(self.point(&point.id)?[coordinate].clone().sub(first.clone()))
                    }).collect::<Result<Vec<_>>>()?
                }
            }
            Parallel | Collinear | Concentric if p.curves.len() < 2 => {
                return Err(invalid("Constraint requires at least two curves"));
            }
            Parallel | Perpendicular | Collinear => {
                if c.kind == Perpendicular {
                    curves(2)?;
                } else {
                    points(0)?;
                }
                let (a, b) = self.line(&p.curves[0].id)?;
                let u = sub(b, a.clone());
                let first_length = length(u.clone());
                let mut equations = vec![];
                for curve in &p.curves[1..] {
                    let (c0, d) = self.line(&curve.id)?;
                    let v = sub(d, c0.clone());
                    let normalizer = first_length.clone().mul(length(v.clone()));
                    equations.push(if c.kind == Perpendicular {
                        dot(u.clone(), v).div(normalizer)
                    } else {
                        cross(u.clone(), v).div(normalizer)
                    });
                    if c.kind == Collinear {
                        equations.push(cross(sub(c0, a.clone()), u.clone()).div(first_length.clone()));
                    }
                }
                equations
            }
            Concentric => {
                points(0)?;
                let first = self.center(&p.curves[0].id)?;
                let mut equations = vec![];
                for curve in &p.curves[1..] {
                    equations.extend(sub(first.clone(), self.center(&curve.id)?));
                }
                equations
            }
            Equal => {
                points(0)?;
                if p.curves.len() < 2 {
                    return Err(invalid("Equal requires at least two curves"));
                }
                let a = &p.curves[0].id;
                if matches!(self.geometry(a)?, SketchGeometry::Line { .. }) {
                    let length = self.line_length(a)?;
                    p.curves[1..]
                        .iter()
                        .map(|b| Ok(length.clone().sub(self.line_length(&b.id)?)))
                        .collect::<Result<Vec<_>>>()?
                } else {
                    let radius = self.radius(a)?;
                    p.curves[1..]
                        .iter()
                        .map(|b| Ok(radius.clone().sub(self.radius(&b.id)?)))
                        .collect::<Result<Vec<_>>>()?
                }
            }
            Midpoint => {
                points(1)?;
                curves(1)?;
                let (a, b) = self.line(&p.curves[0].id)?;
                let p = self.point(&p.points[0].id)?;
                (0..2)
                    .map(|i| p[i].clone().sub(a[i].clone().add(b[i].clone()).scale(0.5)))
                    .collect()
            }
            Symmetric => {
                points(2)?;
                curves(1)?;
                let a = self.point(&p.points[0].id)?;
                let b = self.point(&p.points[1].id)?;
                let (c, d) = self.line(&p.curves[0].id)?;
                let u = sub(d, c.clone());
                let middle = [
                    a[0].clone().add(b[0].clone()).scale(0.5),
                    a[1].clone().add(b[1].clone()).scale(0.5),
                ];
                vec![
                    cross(sub(middle, c), u.clone()).div(length(u.clone())),
                    dot(sub(b, a), u.clone()).div(length(u)),
                ]
            }
            Tangent => {
                curves(2)?;
                let mut a = &p.curves[0].id;
                let mut b = &p.curves[1].id;
                if matches!(self.geometry(b)?, SketchGeometry::Spline { .. }) {
                    std::mem::swap(&mut a, &mut b);
                }
                if let (
                    SketchGeometry::Spline {
                        points, fit: false, ..
                    },
                    SketchGeometry::Arc {
                        center, from, to, ..
                    },
                ) = (self.geometry(a)?, self.geometry(b)?)
                {
                    let same = |left: &String, right: &String| {
                        left == right
                            || self.sketch.constraints.values().any(|c| {
                                c.kind == ConstraintKind::Coincident
                                    && [left, right]
                                        .iter()
                                        .all(|id| c.parameters.points.iter().any(|r| &r.id == *id))
                            })
                    };
                    for (end, next) in [(0, 1), (points.len() - 1, points.len() - 2)] {
                        if let Some(point) = [from, to].into_iter().find(|p| same(&points[end], p))
                        {
                            let direction =
                                sub(self.point(&points[next])?, self.point(&points[end])?);
                            let radius = sub(self.point(point)?, self.point(center)?);
                            return Ok(vec![dot(direction.clone(), radius.clone())
                                .div(length(direction).mul(length(radius)))]);
                        }
                    }
                    return Err(invalid("Spline tangency requires a shared arc endpoint"));
                }
                if matches!(self.geometry(b)?, SketchGeometry::Line { .. }) {
                    std::mem::swap(&mut a, &mut b);
                }
                if let SketchGeometry::Line { .. } = self.geometry(a)? {
                    // At a shared arc endpoint, distance-to-circle tangency is
                    // singular: coincidence already supplies its first derivative.
                    // The radius/line perpendicular equation retains the tangent DOF.
                    if let (
                        SketchGeometry::Line { from: lf, to: lt },
                        SketchGeometry::Arc {
                            center,
                            from: af,
                            to: at,
                            ..
                        },
                    ) = (self.geometry(a)?, self.geometry(b)?)
                    {
                        let shared = [af, at].into_iter().find(|point| {
                            [lf, lt].into_iter().any(|end| {
                                *point == end
                                    || self.sketch.constraints.values().any(|relation| {
                                        relation.kind == ConstraintKind::Coincident
                                            && relation
                                                .parameters
                                                .points
                                                .iter()
                                                .any(|r| &r.id == *point)
                                            && relation
                                                .parameters
                                                .points
                                                .iter()
                                                .any(|r| &r.id == end)
                                    })
                            })
                        });
                        if let Some(point) = shared {
                            let direction = sub(self.point(lt)?, self.point(lf)?);
                            let radius = sub(self.point(point)?, self.point(center)?);
                            // Follow the line's rotation from the nearest tangent at the
                            // current endpoint. Using the angle variable directly keeps
                            // a distant solve from adding half or whole turns.
                            let angle = self.variables(b)?[if point == af { 1 } else { 2 }].clone();
                            let initial = angle.evaluate(&self.values)?;
                            let (sin, cos) = initial.sin_cos();
                            let tangent = [constant(-sin), constant(cos)];
                            let along = dot(tangent.clone(), direction.clone());
                            let sign = if along.evaluate(&self.values)? < 0. { -1. } else { 1. };
                            let rotation = cross(tangent, direction.clone()).scale(sign)
                                .atan2(along.scale(sign));
                            *preferred = Some(angle.sub(constant(initial)).sub(rotation));
                            return Ok(vec![dot(direction.clone(), radius.clone())
                                .div(length(direction).mul(length(radius)))]);
                        }
                    }
                    let (from, to) = self.line(a)?;
                    let direction = sub(to, from.clone());
                    let offset =
                        cross(sub(self.center(b)?, from), direction.clone()).div(length(direction));
                    let sign = if offset.evaluate(&self.values)? < 0. {
                        -1.
                    } else {
                        1.
                    };
                    vec![offset.sub(self.radius(b)?.scale(sign))]
                } else {
                    let distance = length(sub(self.center(a)?, self.center(b)?));
                    let r1 = self.radius(a)?;
                    let r2 = self.radius(b)?;
                    let d = distance.evaluate(&self.values)?;
                    let ra = r1.evaluate(&self.values)?;
                    let rb = r2.evaluate(&self.values)?;
                    let radius = if (d - (ra - rb).abs()).abs() < (d - ra - rb).abs() {
                        r1.sub(r2).scale(if ra >= rb { 1. } else { -1. })
                    } else {
                        r1.add(r2)
                    };
                    vec![distance.sub(radius)]
                }
            }
        })
    }
}

pub(crate) fn capture_line_distance_sides(sketch: &mut Sketch) -> Result<()> {
    let pending = sketch
        .dimensions
        .values()
        .filter(|d| {
            d.kind == DimensionKind::Distance
                && d.parameters.mode == DimensionMode::Driving
                && d.parameters.points.is_empty()
                && d.parameters.curves.len() == 2
                && d.parameters.line_distance_side.is_none()
        })
        .collect::<Vec<_>>();
    if pending.is_empty() {
        return Ok(());
    }
    let system = System::new(sketch);
    let sides = pending
        .into_iter()
        .map(|d| {
            let offset = system.line_pair_offset(&d.parameters)?.evaluate(&system.values)?;
            let side = if offset < -LINEAR_TOLERANCE {
                LineDistanceSide::Negative
            } else {
                LineDistanceSide::Positive
            };
            Ok((d.id.clone(), side))
        })
        .collect::<Result<Vec<_>>>()?;
    for (id, side) in sides {
        sketch.dimensions.get_mut(&id).unwrap().parameters.line_distance_side = Some(side);
    }
    Ok(())
}

// Keep discontinuous tests outside each numerical solve. A candidate is
// usable only when its own measurements select the same equations.
fn solve_branches<T>(
    values: &mut [f64],
    residuals: &[(i32, E)],
    conditional: &[usize],
    instructions: &[Instruction],
    equations: &[Equation],
    mut run: impl FnMut(&mut [f64], &[Instruction], &[Equation]) -> Result<T>,
) -> Result<T> {
    let initial = values.to_vec();
    let mut code = instructions.to_vec();
    let mut active = equations.to_vec();
    let mut seen = std::collections::BTreeSet::new();
    let mut choices = Vec::new();
    let error = loop {
        choices.clear();
        code.truncate(instructions.len());
        for &index in conditional {
            let expression = residuals[index].1.resolve_branches(values, &mut choices)?;
            let equation = &mut active[index];
            equation.start = code.len();
            expression.instructions(&mut code);
            equation.count = code.len() - equation.start;
        }
        let selection: Vec<bool> = choices.iter().map(|(_, selected)| *selected).collect();
        if !seen.insert(selection) {
            break invalid("Sketch formula conditions oscillate between branches");
        }
        if seen.len() > 32 {
            break invalid("Sketch formula conditions did not stabilize after 32 iterations");
        }
        let result = match run(values, &code, &active) {
            Ok(result) => result,
            Err(error) => break error,
        };
        // Stop at the first changed predicate. Later ones may belong to a
        // branch which is now inactive and contains guarded arithmetic.
        let mut stable = true;
        for &(condition, selected) in &choices {
            if (condition.evaluate(values)? != 0.) != selected {
                stable = false;
                break;
            }
        }
        if stable {
            return Ok(result);
        }
    };

    // A frozen branch may be infeasible even when another branch works.
    // Preserve the original live solve as a fallback from the original seed.
    values.copy_from_slice(&initial);
    run(values, instructions, equations).map_err(|_| error)
}

pub(super) fn solve(
    sketch: &mut Sketch,
    units: SceneUnits,
    external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
    drag: &[DragGoal],
) -> Result<()> {
    let started = std::env::var_os("PAMATCAD_SKETCH_PROFILE").map(|_| std::time::Instant::now());
    sketch.validate_magnitudes()?;
    capture_line_distance_sides(sketch)?;
    let mut system = System::new(sketch);
    let mut targets = BTreeMap::new();
    let geometry_count = system.values.len();
    let mut preferred = vec![0u8; geometry_count];
    let mut temporary = vec![];
    for goal in drag {
        let (id, position) = match goal {
            DragGoal::Point(id, p) | DragGoal::CircularEdge(id, p) => (id, p),
        };
        for &value in position {
            FormulaDimension::Length.validate_magnitude(value, "Drag coordinate")?;
        }
        if let DragGoal::CircularEdge(_, _) = goal {
            let (center, radius) = match system.geometry(id)? {
                SketchGeometry::Circle { center, radius } => (center, radius),
                SketchGeometry::Arc { center, radius, .. } => {
                    let range = &system.ranges[id];
                    preferred[range.start + 1] = 1;
                    preferred[range.start + 2] = 1;
                    (center, radius)
                }
                _ => return Err(invalid("Select a circle or arc to drag")),
            };
            let center_index = system.ranges[center].start;
            let c = sketch.point_position(center)?;
            let d = [position[0] - c[0], position[1] - c[1]];
            let norm = d[0].hypot(d[1]);
            let direction = if norm > LINEAR_TOLERANCE {
                [d[0] / norm, d[1] / norm]
            } else {
                [1., 0.]
            };
            let x = system.values.len();
            system
                .values
                .extend([c[0] + radius * direction[0], c[1] + radius * direction[1]]);
            preferred.extend([0, 0]);
            preferred[center_index] = 1;
            preferred[center_index + 1] = 1;
            let cursor = [E::variable(x), E::variable(x + 1)];
            temporary.push(length(sub(cursor, system.center(id)?)).sub(system.radius(id)?));
            targets.insert(x, *position);
            continue;
        }
        // A corner may have multiple coincident endpoints. Use the same target variables
        // regardless of which endpoint the picker or API caller supplies.
        let mut coincident = std::collections::BTreeSet::from([id.to_owned()]);
        loop {
            let before = coincident.len();
            for constraint in sketch
                .constraints
                .values()
                .filter(|c| c.kind == ConstraintKind::Coincident)
            {
                if constraint
                    .parameters
                    .points
                    .iter()
                    .any(|p| coincident.contains(&p.id))
                {
                    coincident.extend(constraint.parameters.points.iter().map(|p| p.id.clone()));
                }
            }
            if before == coincident.len() {
                break;
            }
        }
        let x = system.ranges[coincident.first().unwrap()].start;
        // Center dragging prefers a rigid arc translation; these are temporary
        // preferences, so connected or dimensioned geometry can still limit it.
        for (arc_id, entity) in &sketch.entities {
            if let SketchGeometry::Arc { center, .. } = &entity.geometry {
                if coincident.contains(center) {
                    for index in system.ranges[arc_id].clone() {
                        preferred[index] = 1;
                    }
                }
            }
        }
        if let Some(previous) = targets.insert(x, *position) {
            if previous != *position {
                return Err(invalid("Coincident drag targets must agree"));
            }
        }
    }
    let drag: Vec<_> = targets
        .into_iter()
        .map(|(x, position)| DragTarget {
            x,
            y: x + 1,
            position,
        })
        .collect();
    let mut fixed = vec![0u8; system.values.len()];
    for values in sketch
        .fixed
        .iter()
        .filter(|(id, _)| sketch.constraints.contains_key(*id))
        .map(|(_, v)| v)
    {
        for (id, values) in values {
            if let Some(range) = system.ranges.get(id) {
                for (index, value) in range.clone().zip(values) {
                    system.values[index] = *value;
                    fixed[index] = 1;
                }
            }
        }
    }
    let mut residuals: Vec<(i32, E)> = vec![];
    for text in sketch.texts.values() {
        let Some(frame) = &text.frame else { continue };
        let [[x0, y0], [x1, y1]] = text.layout;
        let height = y1 - y0;
        let b = system.point(&frame.bottom_left.id)?;
        let t = system.point(&frame.top_left.id)?;
        let v = sub(t, b.clone());
        let u = [
            v[1].clone().scale((x1 - x0) / height),
            v[0].clone().scale(-(x1 - x0) / height),
        ];
        residuals.push((1, length(v.clone()).sub(constant(height))));
        for (point, vertical, horizontal) in [
            (&frame.bottom_right, 0., 1.),
            (&frame.top_right, 1., 1.),
            (&frame.center, 0.5, 0.5),
        ] {
            let p = system.point(&point.id)?;
            for axis in 0..2 {
                residuals.push((
                    1,
                    p[axis].clone().sub(
                        b[axis]
                            .clone()
                            .add(v[axis].clone().scale(vertical))
                            .add(u[axis].clone().scale(horizontal)),
                    ),
                ));
            }
        }
    }
    for (point, (mode, handles)) in sketch.spline_handles() {
        if mode == SplineHandleMode::Aligned && handles.len() == 2 {
            let center = system.point(&point)?;
            let a = sub(system.point(&handles[0].id)?, center.clone());
            let b = sub(system.point(&handles[1].id)?, center);
            residuals.push((1, cross(a, b)));
        }
    }
    for (id, entity) in &sketch.entities {
        if let Some(axes) = sketch.ellipse_axes.get(id) {
            let center = system.center(id)?;
            let vars = system.variables(id)?;
            let c = vars[2].clone().cos();
            let s = vars[2].clone().sin();
            for (index, axis) in axes.iter().enumerate() {
                let Some(axis) = axis else { continue };
                let (from, to) = system.line(axis)?;
                let direction = if index == 0 {
                    [c.clone(), s.clone()]
                } else {
                    [s.clone().scale(-1.), c.clone()]
                };
                for (point, sign) in [(from, -1.), (to, 1.)] {
                    for i in 0..2 {
                        residuals.push((
                            1,
                            point[i].clone().sub(
                                center[i]
                                    .clone()
                                    .add(direction[i].clone().mul(vars[index].clone()).scale(sign)),
                            ),
                        ));
                    }
                }
            }
        }
        if let SketchGeometry::Arc {
            center, from, to, ..
        } = &entity.geometry
        {
            let c = system.point(center)?;
            let vars = system.variables(id)?;
            for (point, angle) in [(from, vars[1].clone()), (to, vars[2].clone())] {
                let p = system.point(point)?;
                residuals.push((
                    1,
                    p[0].clone()
                        .sub(c[0].clone().add(vars[0].clone().mul(angle.clone().cos()))),
                ));
                residuals.push((
                    1,
                    p[1].clone()
                        .sub(c[1].clone().add(vars[0].clone().mul(angle.sin()))),
                ));
            }
        }
    }
    // Index explicit pairs only. Equal coordinates do not imply coincidence.
    let mut coincident = std::collections::BTreeSet::new();
    for constraint in sketch.constraints.values() {
        if constraint.kind == ConstraintKind::Coincident {
            if let [a, b] = constraint.parameters.points.as_slice() {
                coincident.insert((&a.id, &b.id));
                coincident.insert((&b.id, &a.id));
            }
        }
    }
    let mut validation_only = Vec::new();
    let mut fallback = Vec::new();
    // A driving line distance already enforces parallelism. During a drag,
    // keep an independent set of directions so redundant rows cannot stall
    // the cursor solve. A grouped Parallel contributes one edge per member.
    let mut line_indices = BTreeMap::new();
    let mut directions = Vec::new();
    let mut link_parallel = |a: &SketchEntityRef, b: &SketchEntityRef| {
        let [first, other] = [a, b].map(|curve| {
            let index = *line_indices.entry(curve.id.clone()).or_insert_with(|| {
                let i = directions.len();
                directions.push(i);
                i
            });
            components::root(&mut directions, index)
        });
        directions[other] = first;
        first != other
    };
    if !drag.is_empty() {
        for dim in sketch.dimensions.values() {
            if dim.kind == DimensionKind::Distance && dim.parameters.mode == DimensionMode::Driving {
                if let [a, b] = dim.parameters.curves.as_slice() {
                    link_parallel(a, b);
                }
            }
        }
    }
    for (index, constraint) in sketch.constraints.values().enumerate() {
        if constraint.kind == ConstraintKind::Fix {
            continue;
        }
        let mut branch = None;
        let mut equations = system.constraint(constraint, &mut branch)?;
        if constraint.kind == ConstraintKind::Parallel && !drag.is_empty() {
            let curves = &constraint.parameters.curves;
            for (curve, equation) in curves[1..].iter().zip(equations) {
                if link_parallel(&curves[0], curve) {
                    residuals.push((index as i32 + 1, equation));
                } else {
                    validation_only.push((&constraint.id, equation));
                }
            }
            continue;
        }
        if drag.is_empty() {
            if let Some(equation) = branch {
                fallback.push((residuals.len(), std::mem::replace(&mut equations[0], equation)));
            }
        }
        if constraint.kind == ConstraintKind::PointOnCurve {
            let p = &constraint.parameters;
            if let SketchGeometry::Arc { from, to, .. } = system.geometry(&p.curves[0].id)? {
                // The arc equations already place each endpoint on its circle.
                let point = &p.points[0].id;
                if [from, to].iter().any(|&end| point == end || coincident.contains(&(point, end))) {
                    validation_only.extend(equations.into_iter().map(|e| (&constraint.id, e)));
                    continue;
                }
            }
        }
        residuals.extend(
            equations
                .into_iter()
                .map(|e| (index as i32 + 1, e)),
        );
    }
    let tangent_count = fallback.len();
    let mut bound = sketch.bindings.clone();
    let mut dependencies = BTreeMap::new();
    for (index, dim) in sketch.dimensions.values().enumerate() {
        let dimension = if dim.kind == DimensionKind::Angle {
            FormulaDimension::Angle
        } else {
            FormulaDimension::Length
        };
        let mut refs = vec![];
        if dim.parameters.mode == DimensionMode::Driving {
            let value = dim
                .parameters
                .value
                .as_ref()
                .ok_or_else(|| invalid("Driving dimension requires a formula"))?;
            let bindings = bound.entry(dim.id.clone()).or_default();
            if let Formula::Evaluated(saved) = value {
                bindings.extend(saved.references.iter().map(|r| (r.symbol().to_owned(), r.reference())));
            }
            let (_, expression, _) = formula::FormulaEvaluator::expression_with(value, units.unit(dimension), &mut |token| {
                let local = sketch.formula_dimension(token);
                if !bindings.contains_key(token) && local.is_some()
                    && external.get(token).is_some_and(|v| matches!(v.0, FormulaValueRef::Parameter(_))) {
                    return Err(invalid(format!("Ambiguous name {token}: both a parameter and a local dimension; use an explicit dimension reference or rename the parameter")));
                }
                let reference = bindings.get(token).cloned()
                    .or_else(|| local.map(|d| FormulaValueRef::from(sketch.entity_ref(&d.id))))
                    .or_else(|| external.get(token).map(|v| v.0.clone()))
                    .ok_or_else(|| invalid(format!("Unknown dimension {token}")))?;
                bindings.insert(token.to_owned(), reference.clone());
                refs.push(reference.clone());
                if let Some(reference) = reference.dimension().filter(|r| r.sketch_id == sketch.data.id && r.scene_id == sketch.data.scene_id) {
                    let referenced = sketch.dimensions.get(&reference.id)
                        .ok_or_else(|| invalid("Referenced dimension was removed"))?;
                    Ok(Quantity::from_base(system.measurement(referenced)?, units.unit(
                        if referenced.kind == DimensionKind::Angle { FormulaDimension::Angle } else { FormulaDimension::Length }
                    )))
                } else {
                    let (_, quantity) = external.values().find(|(r, _)| r == &reference)
                        .ok_or_else(|| invalid("Referenced sketch dimension is unavailable"))?;
                    Ok(Quantity::from_base(constant(quantity.value * quantity.unit.scale()), quantity.unit))
                }
            })?;
            dimension.validate_magnitude(expression.evaluate(&system.values)?, "Dimension value")?;
            let residual = if let Some(side) = dim.parameters.line_distance_side {
                if expression.evaluate(&system.values)? < 0. {
                    return Err(invalid("Distance between lines must be nonnegative"));
                }
                let sign = match side {
                    LineDistanceSide::Positive => 1.,
                    LineDistanceSide::Negative => -1.,
                };
                system.line_pair_offset(&dim.parameters)?.scale(sign).sub(expression)
            } else if drag.is_empty() && dim.kind == DimensionKind::Distance
                && dim.parameters.points.len() == 1 && dim.parameters.line.is_some()
            {
                let p = &dim.parameters;
                let line = &p.line.as_ref().unwrap().id;
                system.line(line)?;
                let offset = system.point_on_curve(&p.points[0].id, line)?;
                let sign = if offset.evaluate(&system.values)? < -LINEAR_TOLERANCE { -1. } else { 1. };
                fallback.push((residuals.len(), offset.clone().abs().sub(expression.clone())));
                offset.scale(sign).sub(expression)
            } else {
                system.measurement(dim)?.sub(expression)
            };
            residuals.push(((sketch.constraints.len() + index + 1) as i32, residual));
            if dim.kind == DimensionKind::Distance && dim.parameters.curves.len() == 2 {
                let (a, b) = system.line(&dim.parameters.curves[0].id)?;
                let (c, d) = system.line(&dim.parameters.curves[1].id)?;
                let (u, v) = (sub(b, a), sub(d, c));
                residuals.push((
                    (sketch.constraints.len() + index + 1) as i32,
                    cross(u.clone(), v.clone()).div(length(u).mul(length(v))),
                ));
            }
        }
        dependencies.insert(dim.id.clone(), refs);
    }
    let permanent_count = residuals.len();
    for (index, equation) in temporary.into_iter().enumerate() {
        residuals.push((
            (sketch.constraints.len() + sketch.dimensions.len() + index + 1) as i32,
            equation,
        ));
    }
    let mut instructions = vec![];
    let mut equations = vec![];
    let mut conditional = vec![];
    for (tag, e) in &residuals {
        let start = instructions.len();
        if e.instructions(&mut instructions) {
            conditional.push(equations.len());
        }
        equations.push(Equation {
            start,
            count: instructions.len() - start,
            tag: *tag,
        });
    }
    let mut values = system.values.clone();
    let mut group_indices = vec![];
    let mut groups = vec![];
    let mut freedom = vec![];
    for entity in sketch.entities.values() {
        let ids = sketch.selected_entities(std::slice::from_ref(&entity.reference))?;
        let start = group_indices.len();
        for id in ids {
            group_indices.extend(system.ranges[&id].clone());
        }
        groups.push(VariableGroup {
            start,
            count: group_indices.len() - start,
        });
        let maximum = match &entity.geometry {
            SketchGeometry::Point { .. } => 2,
            SketchGeometry::Line { .. } => 4,
            SketchGeometry::Circle { .. } => 3,
            SketchGeometry::Arc { .. } | SketchGeometry::Ellipse { .. } => 5,
            SketchGeometry::Spline { points, .. } => {
                let mut variables = points
                    .iter()
                    .cloned()
                    .collect::<std::collections::BTreeSet<_>>();
                if let Some(spline) = sketch.splines.get(&entity.reference.id) {
                    variables.extend(
                        spline
                            .fit_points
                            .iter()
                            .flat_map(|p| p.incoming.iter().chain(&p.outgoing))
                            .map(|r| r.id.clone()),
                    );
                }
                let aligned = sketch
                    .spline_handles()
                    .values()
                    .filter(|(mode, handles)| {
                        *mode == SplineHandleMode::Aligned
                            && handles.len() == 2
                            && handles.iter().all(|r| variables.contains(&r.id))
                    })
                    .count();
                variables.len() * 2 - aligned
            }
        };
        freedom.push(SketchEntityFreedom {
            entity: entity.reference.clone(),
            degrees_of_freedom: 0,
            unconstrained_degrees_of_freedom: maximum,
        });
    }
    let mut group_dof = vec![0i32; groups.len()];
    let mut profile = SolveProfile::default();
    let variable_ids: Vec<_> = system
        .ranges
        .iter()
        .flat_map(|(id, range)| (0..range.len()).map(move |axis| (id.clone(), axis)))
        .collect();
    let build_ms = started.map(|s| s.elapsed().as_secs_f64() * 1000.);
    let mut seed_equations: Option<Vec<Equation>> = None;
    let (dof, solver_cache, statistics) = loop {
        let active = seed_equations.as_ref().unwrap_or(&equations);
        let mut run = |values: &mut [f64], code: &[Instruction], relations: &[Equation]| {
            group_dof.fill(0);
            components::solve(
                values,
                geometry_count,
                &fixed,
                &preferred,
                code,
                relations,
                permanent_count.min(relations.len()),
                &drag,
                &group_indices,
                &groups,
                &mut group_dof,
                &variable_ids,
                &sketch.solver_cache,
                started.map(|_| &mut profile),
            )
        };
        let result = if conditional.is_empty() || seed_equations.is_some() {
            run(&mut values, &instructions, active)
        } else {
            solve_branches(&mut values, &residuals, &conditional, &instructions, active, run)
        };
        if seed_equations.take().is_some() {
            // Only use the seed as a starting point for the full system.
            if result.is_err() {
                values.clone_from(&system.values);
            }
            continue;
        }
        // Check the original equations too. In particular a signed offset
        // must never satisfy a negative distance formula by changing sides.
        if fallback.is_empty() || (result.is_ok() && fallback.iter().all(|(_, equation)| {
            equation.evaluate(&values).is_ok_and(|v| v.abs() <= LINEAR_TOLERANCE)
        })) {
            break result?;
        }
        // Starting on the old side can trap abs(offset) at zero when a signed
        // constraint forces a crossing. Let the remaining equations seed the
        // retry, then require every original equation before accepting it.
        values.clone_from(&system.values);
        if fallback.len() > tangent_count {
            let mut seed = equations.clone();
            for &(index, _) in fallback[tangent_count..].iter().rev() {
                seed.remove(index);
            }
            seed_equations = Some(seed);
        }
        for (index, residual) in fallback.drain(..) {
            let equation = &mut equations[index];
            equation.start = instructions.len();
            residual.instructions(&mut instructions);
            equation.count = instructions.len() - equation.start;
            residuals[index].1 = residual;
        }
    };
    for index in conditional {
        if residuals[index].1.evaluate(&values)?.abs() > LINEAR_TOLERANCE {
            return Err(invalid("Sketch formula does not match the solved geometry"));
        }
    }
    for (id, equation) in validation_only {
        if equation.evaluate(&values)?.abs() > LINEAR_TOLERANCE {
            return Err(invalid(format!("Constraint {id} is not satisfied after solving")));
        }
    }
    if let Some(started) = started {
        eprintln!(
            "{}",
            serde_json::json!({
                "event": "sketch.solve", "drag": !drag.is_empty(), "components": statistics.count,
                "largestComponent": statistics.largest, "partitionMs": statistics.partition_ms,
                "reusedComponents": statistics.reused,
                "variables": values.len(), "equations": equations.len(),
                "buildMs": build_ms, "native": profile, "totalMs": started.elapsed().as_secs_f64() * 1000.,
            })
        );
    }
    let computed = sketch
        .dimensions
        .values()
        .map(|d| {
            let value = system.measurement(d)?.evaluate(&values)?;
            let dimension = if d.kind == DimensionKind::Angle { FormulaDimension::Angle } else { FormulaDimension::Length };
            dimension.validate_magnitude(value, "Measured dimension")?;
            Ok((d.id.clone(), value))
        })
        .collect::<Result<Vec<_>>>()?;
    let ranges = system.ranges;
    let mut movable_entities = vec![];
    for (item, dof) in freedom.iter_mut().zip(group_dof) {
        item.degrees_of_freedom = dof.max(0) as usize;
        if dof > 0 {
            movable_entities.push(item.entity.clone());
        }
    }
    for (id, entity) in &mut sketch.entities {
        let range = ranges[id].clone();
        let v = &values[range.clone()];
        match &mut entity.geometry {
            SketchGeometry::Point { position } => *position = [v[0], v[1]],
            SketchGeometry::Circle { radius, .. } => *radius = v[0],
            SketchGeometry::Arc {
                radius, start, end, ..
            } => {
                *radius = v[0];
                *start = v[1];
                *end = v[2];
            }
            SketchGeometry::Ellipse {
                major,
                minor,
                angle,
                ..
            } => {
                *major = v[0];
                *minor = v[1];
                *angle = v[2];
            }
            _ => (),
        }
    }
    for (id, value) in computed {
        let dim = sketch.dimensions.get_mut(&id).unwrap();
        let unit = units.unit(if dim.kind == DimensionKind::Angle {
            FormulaDimension::Angle
        } else {
            FormulaDimension::Length
        });
        dim.computed = FormulaQuantity {
            value: value / unit.scale(),
            unit,
        };
        dim.dependencies = dependencies.remove(&id).unwrap_or_default();
    }
    sketch.bindings = bound;
    sketch.status = SketchSolveStatus {
        state: if dof == 0 {
            SketchSolveState::Constrained
        } else {
            SketchSolveState::Underconstrained
        },
        degrees_of_freedom: dof.max(0) as usize,
        movable_entities,
        entities: freedom,
        warnings: sketch.status.warnings.clone(),
    };
    sketch.sync_text_frames()?;
    sketch.validate_geometry()?;
    sketch.solver_cache = solver_cache;
    Ok(())
}

pub(super) fn fixed_values(
    sketch: &Sketch,
    refs: &[SketchEntityRef],
) -> Result<BTreeMap<String, Vec<f64>>> {
    let system = System::new(sketch);
    let mut ids = std::collections::BTreeSet::new();
    for r in refs {
        sketch.check_reference(r)?;
        ids.insert(r.id.clone());
        match system.geometry(&r.id)? {
            SketchGeometry::Line { from, to } => {
                ids.insert(from.clone());
                ids.insert(to.clone());
            }
            SketchGeometry::Circle { center, .. }
            | SketchGeometry::Arc { center, .. }
            | SketchGeometry::Ellipse { center, .. } => {
                ids.insert(center.clone());
            }
            SketchGeometry::Spline { points, .. } => {
                ids.extend(points.iter().cloned());
                if let Some(spline) = sketch.splines.get(&r.id) {
                    ids.extend(
                        spline
                            .fit_points
                            .iter()
                            .flat_map(|p| p.incoming.iter().chain(&p.outgoing))
                            .map(|r| r.id.clone()),
                    );
                }
            }
            _ => (),
        }
    }
    Ok(ids
        .into_iter()
        .map(|id| {
            let values = system.values[system.ranges[&id].clone()].to_vec();
            (id, values)
        })
        .collect())
}
