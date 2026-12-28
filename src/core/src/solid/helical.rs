use super::{apply_boolean, sweep::resolve_profile, targets};
use crate::{
    engine::modeling::{ModelingCommand, PreviewData, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape, SweepOptions},
    model::{
        construction::{cross, dot, plane, sub, unit},
        Scene,
    },
    protocol::*,
};

pub(super) fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
pub(super) fn length(
    v: &mut Option<Formula<LengthUnit>>,
    scene: &Scene,
    default: f64,
) -> Result<f64> {
    v.as_mut()
        .map(|f| f.resolve_in_scene(scene, scene.data.units.length))
        .unwrap_or(Ok(default))
}
pub(super) fn angle(
    v: &mut Option<Formula<AngleUnit>>,
    scene: &Scene,
    default: f64,
) -> Result<f64> {
    v.as_mut()
        .map(|f| f.resolve_in_scene(scene, scene.data.units.angle))
        .unwrap_or(Ok(default))
        .map(f64::to_radians)
}
pub(super) fn scalar(
    v: &mut Option<Formula<ScalarUnit>>,
    scene: &Scene,
    default: f64,
) -> Result<f64> {
    v.as_mut()
        .map(|f| f.resolve_in_scene(scene, ScalarUnit::Scalar))
        .unwrap_or(Ok(default))
}
pub(super) fn changes(operation: Operation) -> ProposedChanges {
    ProposedChanges {
        operation,
        intersection: None,
        pattern_tools: vec![],
        created: vec![],
        updated: vec![],
        removed: vec![],
    }
}
type HelixCurve = (Shape, PlaneFrame, Vec<[f64; 3]>, Option<(f64, f64)>);
impl Scene {
    pub(crate) fn helix_curve(&self, r: &HelixRef) -> Result<HelixCurve> {
        if r.scene_id != self.data.id {
            return Err(invalid("Helix belongs to another scene"));
        }
        let Some(Operation::Helix { inputs, .. }) =
            self.features.get(&r.id).map(|v| &v.data.operation)
        else {
            return Err(invalid("Missing Helix"));
        };
        inputs.definition.clone().build(self, false)
    }
}
impl HelixDefinition {
    fn build(&mut self, scene: &Scene, display: bool) -> Result<HelixCurve> {
        let units = scene.data.units.length;
        let mut contour = None;
        let (mut frame, r) = match &mut self.shape {
            HelixShape::Circular { axis, diameter }
            | HelixShape::Conical { axis, diameter, .. } => {
                let a = axis.resolve(scene)?;
                (
                    plane(a.origin, a.direction, None)?,
                    diameter.resolve_in_scene(scene, units)? / 2.,
                )
            }
            HelixShape::Round { source, diameter } => {
                let (mut f, r) = match source {
                    ConstructionCircle::Curve { curve } => scene
                        .construction_curve(curve)?
                        .construction_circle(None, false)?,
                    ConstructionCircle::Cylinder { face } | ConstructionCircle::Face { face } => {
                        let (b, i) = scene.resolve_face(face)?;
                        let (mut f, r) = b.shape.construction_circle(Some(i), true)?;
                        let bounds = b.shape.axial_bounds(Some(i), f)?;
                        let base = bounds[self.reverse.unwrap_or(false) as usize];
                        for j in 0..3 {
                            f.origin[j] += base * f.normal[j];
                        }
                        (f, r)
                    }
                };
                f.normal = unit(f.normal)?;
                (f, length(diameter, scene, 2. * r)? / 2.)
            }
            HelixShape::Profile { profile } => {
                let (s, i, f) = resolve_profile(scene, profile)?;
                contour = Some((s, i));
                (f, 1.)
            }
        };
        if self.reverse.unwrap_or(false) {
            frame.normal = frame.normal.map(|x| -x);
            frame.v = frame.v.map(|x| -x);
        }
        if let Some(p) = &mut self.start_point {
            let v = sub(scene.construction_point(p)?, frame.origin);
            let z = dot(v, frame.normal);
            frame.u = unit(std::array::from_fn(|i| v[i] - frame.normal[i] * z))?;
            frame.v = cross(frame.normal, frame.u);
            for i in 0..3 {
                frame.origin[i] += frame.normal[i] * z;
            }
        }
        let offset = length(&mut self.start_offset, scene, 0.)?;
        for i in 0..3 {
            frame.origin[i] += frame.normal[i] * offset;
        }
        let mut stations = vec![];
        let (pitch, turns) = match &mut self.extent {
            HelixExtent::PitchTurns { pitch, turns } => (
                pitch.resolve_in_scene(scene, units)?,
                turns.resolve_in_scene(scene, ScalarUnit::Scalar)?,
            ),
            HelixExtent::PitchHeight { pitch, height } => {
                let p = pitch.resolve_in_scene(scene, units)?;
                (p, height.resolve_in_scene(scene, units)? / p)
            }
            HelixExtent::HeightTurns { height, turns } => {
                let t = turns.resolve_in_scene(scene, ScalarUnit::Scalar)?;
                (height.resolve_in_scene(scene, units)? / t, t)
            }
            HelixExtent::ToPlane { pitch, plane } => {
                let target = scene.support_frame(plane)?;
                if dot(target.normal, frame.normal).abs() < 1. - 1e-9 {
                    return Err(invalid("Select a plane perpendicular to the axis"));
                }
                let p = pitch.resolve_in_scene(scene, units)?;
                (p, dot(sub(target.origin, frame.origin), frame.normal) / p)
            }
            HelixExtent::Variable { stations: items } => {
                if items.len() < 2 || items.len() > 512 {
                    return Err(invalid("Supply 2 to 512 pitch stations"));
                }
                let (mut prev, mut last, mut height) = (0., 0., 0.);
                for s in items {
                    let t = s.turn.resolve_in_scene(scene, ScalarUnit::Scalar)?;
                    let p = s.pitch.resolve_in_scene(scene, units)?;
                    if p <= 1e-6
                        || if stations.is_empty() {
                            t != 0.
                        } else {
                            t <= prev
                        }
                    {
                        return Err(invalid(
                            "Use positive pitch and increasing turns starting at zero",
                        ));
                    }
                    height += (t - prev) * (last + p) / 2.;
                    stations.push([t, p, height]);
                    prev = t;
                    last = p;
                }
                (last, prev)
            }
        };
        if !(pitch > 1e-6 && turns.is_finite() && turns > 1e-7 && turns <= 400.) {
            return Err(invalid(
                "Use positive pitch, height and turns (at most 400)",
            ));
        }
        if stations.is_empty() {
            stations = vec![[0., pitch, 0.], [turns, pitch, pitch * turns]];
        }
        let height = stations.last().unwrap()[2];
        let end = if let HelixShape::Conical {
            end_diameter,
            taper,
            ..
        } = &mut self.shape
        {
            if end_diameter.is_some() == taper.is_some() || self.end_scale.is_some() {
                return Err(invalid("Choose either an end diameter or a taper angle"));
            }
            if let Some(d) = end_diameter {
                d.resolve_in_scene(scene, units)? / 2.
            } else {
                let a = angle(taper, scene, 0.)?;
                if a.abs() >= std::f64::consts::FRAC_PI_2 {
                    return Err(invalid("Taper must be below 90 degrees"));
                }
                r + height * a.tan()
            }
        } else {
            r * scalar(&mut self.end_scale, scene, 100.)? / 100.
        };
        if r <= 1e-6 || end <= 1e-6 || height <= 1e-6 || !end.is_finite() {
            return Err(invalid("Helix radius and height must stay positive"));
        }
        let mut data = [0.; 17];
        for (index, v) in [frame.origin, frame.u, frame.v, frame.normal]
            .iter()
            .enumerate()
        {
            data[3 * index..3 * index + 3].copy_from_slice(v)
        }
        data[12] = r;
        data[13] = end;
        data[14] = if self.handedness == Some(Handedness::Left) {
            -1.
        } else {
            1.
        };
        data[16] = self.start_point.is_some() as u8 as f64;
        data[15] = angle(&mut self.start_angle, scene, 0.)?;
        let mut points = vec![
            [0.; 3];
            if display {
                (turns * 80.).ceil() as usize + 2
            } else {
                0
            }
        ];
        let shape = Shape::helix(
            &data,
            &stations,
            contour.as_ref().map(|(s, i)| (s, *i)),
            &mut points,
        )?;
        let cylindrical = contour.is_none()
            && (end - r).abs() < 1e-9
            && turns >= 1.
            && stations.iter().all(|s| (s[1] - pitch).abs() < 1e-9);
        Ok((shape, frame, points, cylindrical.then_some((r, pitch))))
    }
}
impl ModelingCommand for Helix {
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::Helix {
            inputs: Box::new(self),
            points: vec![],
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let mut input = scene.bind_faces(self)?;
        let (_, _, points, _) = input.definition.build(scene, true)?;
        Ok(changes(Operation::Helix {
            inputs: Box::new(input),
            points,
        }))
    }
}

// A sufficient separation test for the ideal circular path only. Native
// validation must independently check the full fitted boundary.
fn separated_turns(radius: f64, pitch: f64, section_radius: f64) -> bool {
    let bound = section_radius + 1e-5;
    if !(bound < radius) {
        return false;
    }
    // At a fixed point, the normal-plane equation is strictly monotone
    // within each angular window (also for radial, axial sections).
    // Between windows the angle grows by at least 2π - 2 asin(bound/R).
    let half_window = (bound / radius).asin();
    2. * bound < pitch * (1. - half_window / std::f64::consts::PI)
}

impl ModelingCommand for Coil {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::Coil {
            inputs: Box::new(self),
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.evaluate_preview(scene, &mut PreviewData::default())
    }

    fn evaluate_preview(self, scene: &Scene, data: &mut PreviewData) -> Result<ProposedChanges> {
        let mut input = scene.bind_faces(self)?;
        let (path, frame, _, spacing) = match &mut input.trajectory {
            CoilPath::Helix { helix } => scene.helix_curve(helix)?,
            CoilPath::Inline { definition } => definition.build(scene, false)?,
        };
        let value = |v: &mut Formula<LengthUnit>| -> Result<f64> {
            let d = v.resolve_in_scene(scene, scene.data.units.length)?;
            if d <= 1e-6 {
                return Err(invalid("Coil dimensions must be positive"));
            }
            Ok(d)
        };
        let mut custom = None;
        let (w, h, top) = match &mut input.section {
            CoilSection::Circle { diameter } => (value(diameter)?, 0., 0.),
            CoilSection::Square { size } => {
                let s = value(size)?;
                (s, s, s)
            }
            CoilSection::Rectangle { width, height } => {
                let w = value(width)?;
                (w, value(height)?, w)
            }
            CoilSection::Triangle { width, height } => (value(width)?, value(height)?, 0.),
            CoilSection::Trapezoid {
                width,
                height,
                top_width,
            } => (value(width)?, value(height)?, value(top_width)?),
            CoilSection::Profile { profile } => {
                let (s, i, _) = resolve_profile(scene, profile)?;
                custom = Some((s, i));
                (0., 0., 0.)
            }
        };
        let axial = input.orientation == Some(CoilOrientation::Axial);
        let mut cfg = [0.; 12];
        cfg[..3].copy_from_slice(&frame.origin);
        cfg[3..6].copy_from_slice(&frame.normal);
        cfg[6] = axial as u8 as f64;
        cfg[7] = angle(&mut input.rotation, scene, 0.)?;
        cfg[8] = w;
        cfg[9] = h;
        cfg[10] = top;
        cfg[11] = match input.placement {
            Some(CoilPlacement::Inside) => -1.,
            Some(CoilPlacement::Outside) => 1.,
            _ => 0.,
        };
        let mut guide = [[0.; 3]; 6];
        let section = path.coil_section(&cfg, custom.as_ref().map(|(s, i)| (s, *i)), &mut guide)?;
        let [start, end, origin, u, v, normal] = guide;
        data.helical_guide = Some(HelicalGuide {
            frame,
            start,
            end,
            section: Some(PlaneFrame { origin, u, v, normal }),
        });
        let end_scale = scalar(&mut input.end_scale, scene, 100.)? / 100.;
        if end_scale <= 0. {
            return Err(invalid("Coil end scale must be positive"));
        }
        #[cfg(all(feature = "sweep-benchmark", not(target_arch = "wasm32")))]
        let started = std::time::Instant::now();
        let clearance = match spacing {
            Some((radius, pitch)) if custom.is_none() && cfg[11] == 0. && end_scale == 1. => {
                // Include every rotated corner, including a wider trapezoid top.
                Some(separated_turns(radius, pitch, w.max(top).hypot(h) / 2.))
            }
            _ => None,
        };
        #[cfg(all(feature = "sweep-benchmark", not(target_arch = "wasm32")))]
        if std::env::var_os("PAMATCAD_SWEEP_PROFILE").is_some() {
            let decision = match clearance {
                Some(true) => "separated",
                Some(false) => "uncertain",
                None => "unsupported",
            };
            let nanos = started.elapsed().as_nanos();
            eprintln!("PAMATCAD_COIL_BOUND {decision} {nanos}");
        }
        // Sweep can unite overlapping volumes. A coil must retain a gap
        // between adjacent turns even when that union would be valid.
        if let Some((radius, pitch)) = spacing {
            let axial_span = if h == 0. {
                w
            } else if cfg[7].abs() < 1e-10 {
                h
            } else {
                0.
            };
            let available = if axial {
                pitch
            } else {
                pitch / (pitch / (std::f64::consts::TAU * radius)).hypot(1.)
            };
            if axial_span * end_scale.min(1.) >= available - 1e-7 {
                return Err(invalid("Coil section overlaps adjacent turns"));
            }
        }
        let mut options = SweepOptions {
            orientation: if axial { 3 } else { 0 },
            transition: 1,
            correction: (!axial) as i32,
            contact: 0,
            correspondence: 1,
            reverse: 0,
            guide_reverse: 0,
            frame: [0.; 12],
            rotation: 0.,
            end_scale,
            // A rectangle's diagonal can exceed the gap even when its fitted
            // walls clear each other. Let the full-length check decide.
            separated_coil: match clearance {
                Some(true) => 1,
                Some(false) if matches!(input.section, CoilSection::Rectangle { .. }) => 2,
                _ => 0,
            },
        };
        options.frame[9..].copy_from_slice(&frame.normal);
        let mut shape = Shape::sweep(
            &[(&section, None)],
            &[0.],
            &[path],
            &["coil".into()],
            &[],
            &[],
            &options,
            false,
            0,
        )?;
        let mode = input.mode.unwrap_or(ExtrudeMode::NewBody);
        if mode == ExtrudeMode::NewBody && input.targets.is_some() {
            return Err(invalid("New Coil does not take targets"));
        }
        let bodies = if mode == ExtrudeMode::NewBody {
            vec![]
        } else {
            targets(scene, input.targets.as_deref())?
        };
        let mut result = changes(input.operation());
        shape.record_profile(0);
        result.pattern_tools.push(shape.clone());
        if !bodies.is_empty() {
            let refs = bodies.iter().map(|b| &b.shape).collect::<Vec<_>>();
            let tools = [shape.clone()];
            let mut partition = CellPartition::new(&refs, &tools, mode)?;
            if mode != ExtrudeMode::Auto || partition.mode != ExtrudeMode::NewBody {
                apply_boolean(&bodies, &tools, &[], &mut partition, &mut result)?;
                return Ok(result);
            }
        } else if !matches!(mode, ExtrudeMode::NewBody | ExtrudeMode::Auto) {
            return Err(invalid("Select a Coil target"));
        }
        result.created.push(shape);
        Ok(result)
    }
}
