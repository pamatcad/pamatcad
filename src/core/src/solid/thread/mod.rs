mod catalog;
mod profile;
use super::helical::{angle, changes, invalid, length, scalar};
use crate::{
    engine::modeling::{BodyUpdate, ModelingCommand, PreviewData, ProposedChanges},
    error::Result,
    model::{Body, Scene},
    protocol::*,
};
pub(crate) fn catalog() -> Vec<ThreadFamily> {
    catalog::families().to_vec()
}

impl ThreadAnnotation {
    pub(crate) fn attach(&mut self, wall: &[f64; 16]) {
        self.radius = wall[0];
        self.slope = wall[3];
        self.frame = PlaneFrame {
            origin: std::array::from_fn(|i| wall[4 + i]),
            u: std::array::from_fn(|i| wall[7 + i]),
            v: std::array::from_fn(|i| wall[10 + i]),
            normal: std::array::from_fn(|i| wall[13 + i]),
        };
    }
}

impl ModelingCommand for Thread {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(self.face.scene_id())
    }
    fn operation(self) -> Operation {
        Operation::Thread {
            inputs: Box::new(self),
            section: None,
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.evaluate_preview(scene, &mut PreviewData::default())
    }

    fn evaluate_preview(self, scene: &Scene, data: &mut PreviewData) -> Result<ProposedChanges> {
        let mut t = scene.bind_faces(self)?;
        let (body, slot) = scene.resolve_face(&t.face)?;
        if !body.shape.is_solid() { return Err(invalid("Select a face of a solid")); }
        let wall = body.shape.thread_face(slot)?;
        let [mut radius, total, bore, mut slope, ..] = wall;
        let internal = bore != 0.;
        let reverse = t.reverse.unwrap_or(false);
        if reverse {
            radius += slope * total;
            slope = -slope
        }
        let start = length(&mut t.start_offset, scene, 0.)?;
        let len = length(&mut t.length, scene, total - start)?;
        let pitch = t.pitch.resolve_in_scene(scene, scene.data.units.length)?;
        let mut d = t
            .diameter
            .resolve_in_scene(scene, scene.data.units.length)?;
        let starts = scalar(&mut t.starts, scene, 1.)?;
        if pitch <= 1e-5
            || d <= 1e-5
            || starts.fract() != 0.
            || !(1. ..=32.).contains(&starts)
            || start < 0.
            || len <= 1e-6
            || start + len > total + 1e-6
            || len / pitch > 400.
        {
            return Err(invalid(
                "Check thread dimensions, span, starts (1–32) and length (at most 400 pitches)",
            ));
        }
        radius += slope * start;
        let family = catalog::families()
            .iter()
            .find(|f| f.id == t.family)
            .ok_or_else(|| invalid("Unknown thread family"))?;
        if matches!(t.family.as_str(), "npt" | "nptf" | "bspt") && slope.abs() < 1e-8 {
            slope = if internal { -1. / 32. } else { 1. / 32. };
            if !internal {
                d -= len / 16.
            }
        }
        let (mut section, outline) =
            profile::generate(&mut t, scene, &family.form, d, pitch, radius, internal)?;
        let first = angle(&mut t.start_angle, scene, 0.)?;
        let end = |kind: Option<ThreadEnd>,
                   depth: &mut Option<Formula<LengthUnit>>,
                   a: &mut Option<Formula<AngleUnit>>|
         -> Result<[f64; 3]> {
            let code = match kind.unwrap_or(ThreadEnd::Straight) {
                ThreadEnd::Straight => 0.,
                ThreadEnd::Auto => 1.,
                ThreadEnd::Chamfer => 2.,
                ThreadEnd::Rounded => 3.,
                ThreadEnd::Runout => 4.,
                ThreadEnd::Relief => 5.,
            };
            let h = length(depth, scene, pitch * 0.65)?;
            let ang = angle(a, scene, 45.)?;
            if code != 0.
                && (h <= 0. || h >= len || ang <= 0. || ang >= std::f64::consts::FRAC_PI_2)
            {
                return Err(invalid("Invalid thread termination depth or angle"));
            }
            Ok([code, h, ang])
        };
        let a = end(t.start_end, &mut t.start_depth, &mut t.start_chamfer_angle)?;
        let b = end(
            t.finish_end,
            &mut t.finish_depth,
            &mut t.finish_chamfer_angle,
        )?;
        if a[0] > 0. && b[0] > 0. && a[1] + b[1] >= len {
            return Err(invalid("Thread end treatments overlap"));
        }
        let lo = section.minor / 2.;
        let hi = section.major / 2.;
        if lo + slope.min(0.) * len <= 1e-5 {
            return Err(invalid("Thread runs into the axis"));
        }
        let config = [
            start,
            len,
            pitch,
            starts,
            first,
            if t.handedness == Some(Handedness::Left) {
                -1.
            } else {
                1.
            },
            reverse as u8 as f64,
            slope,
            lo,
            hi,
            a[0],
            a[1],
            a[2],
            b[0],
            b[1],
            b[2],
            if matches!(family.form.as_str(), "gothic" | "ball") {
                1.
            } else {
                0.
            },
            0.,
        ];
        let cosmetic = t.cosmetic.unwrap_or(false);
        let mut annotation = ThreadAnnotation {
            body_id: body.reference.id.clone(),
            frame: PlaneFrame {
                origin: [0.; 3],
                normal: [0.; 3],
                u: [0.; 3],
                v: [0.; 3],
            },
            radius: 0.,
            slope: 0.,
            start: if reverse { total - start } else { start },
            length: if reverse { -len } else { len },
            phase: if reverse { -first } else { first },
            starts: starts as u32,
            lead: pitch * starts * config[5],
        };
        annotation.attach(&wall);
        let mut frame = annotation.frame;
        for i in 0..3 {
            frame.origin[i] += frame.normal[i] * annotation.start;
        }
        if reverse {
            frame.normal = frame.normal.map(|x| -x);
            frame.v = frame.v.map(|x| -x);
        }
        let point = |z: f64| {
            let (sin, cos) = (first + std::f64::consts::TAU * z / annotation.lead).sin_cos();
            std::array::from_fn(|i| {
                frame.origin[i] + z * frame.normal[i]
                    + (hi + slope * z) * (cos * frame.u[i] + sin * frame.v[i])
            })
        };
        data.helical_guide = Some(HelicalGuide {
            frame,
            start: point(0.),
            end: point(len),
            section: None,
        });
        if cosmetic {
            section.annotation = Some(annotation);
        }
        let mut result = changes(Operation::Thread {
            inputs: Box::new(t),
            section: Some(section),
        });
        if !cosmetic {
            let mut shape = body.shape.thread(slot, &config, &outline)?;
            for index in 0..body.shape.slot_count() {
                shape.inherited_faces.push((
                    (body.reference.id.clone(), index),
                    shape.face_ids(Some(index..index + 1))?,
                ));
            }
            result.updated.push(BodyUpdate {
                body: Body {
                    reference: body.reference.clone(),
                    created_at: body.created_at,
                    revision: 0,
                    shape,
                },
                material_changed: true,
            });
        }
        Ok(result)
    }
}
