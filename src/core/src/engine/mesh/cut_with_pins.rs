use super::*;
use crate::{
    engine::modeling::{BodyUpdate, PreviewData},
    kernel::PinCut,
    model::{
        construction::{dot, plane, sub},
        Body,
    },
};

impl ModelingCommand for CutWithPins {
    const REUSE_PREVIEW: bool = true;

    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }

    fn operation(self) -> Operation {
        Operation::CutWithPins {
            inputs: self,
            depth: None,
        }
    }

    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.evaluate_preview(scene, &mut PreviewData::default())
    }

    fn evaluate_preview(
        mut self,
        scene: &Scene,
        data: &mut PreviewData,
    ) -> Result<ProposedChanges> {
        let cache = &mut data.pin_split;
        let (origins, normal) = fit_planes(&[&self.points])?;
        let frame = plane(origins[0], normal, None)?;
        let mut span: f64 = 0.;
        let mut samples = Vec::with_capacity(self.points.len());
        for (i, &p) in self.points.iter().enumerate() {
            for &q in &self.points[..i] {
                let d = sub(p, q);
                span = span.max(dot(d, d).sqrt());
            }
            let d = sub(p, frame.origin);
            samples.push([dot(d, frame.u), dot(d, frame.v), dot(d, normal)]);
        }
        samples.sort_by(|a, b| a[1].atan2(a[0]).total_cmp(&b[1].atan2(b[0])));
        for (a, b) in samples.iter().zip(samples.iter().cycle().skip(1)) {
            if a[0] * b[1] - a[1] * b[0] <= span * span * 1e-12 {
                return Err(invalid("Pick distinct points around the centre of the cut"));
            }
        }
        let length = |field: &mut Option<Formula<LengthUnit>>, default| {
            field
                .as_mut()
                .map(|f| f.resolve_in_scene(scene, scene.data.units.length))
                .unwrap_or(Ok(default))
        };
        let legacy_rectangle = self.pin_style == PinStyle::Rectangle;
        let size = length(&mut self.base_size, if legacy_rectangle { span / 3. } else { span / 2. })?;
        if self.pin_style != PinStyle::Rectangle && self.base_height.is_some() {
            return Err(invalid("Use Base width to size the pin"));
        }
        let (sides, radius, half_height) = match self.pin_style {
            PinStyle::Round => (0, size / 2., size / 2.),
            // An equilateral triangle's inradius is half its circumradius.
            PinStyle::Triangle => (3, size / 4., size / 4.),
            PinStyle::Square => (4, size / 2., size / 2.),
            PinStyle::Rectangle => (4, size / 2., length(&mut self.base_height, size / 2.)? / 2.),
        };
        let depth = length(&mut self.depth, if legacy_rectangle { size } else { span / 3. })?;
        let offset = length(&mut self.offset, size / 10.)?;
        let angle = self
            .taper
            .as_mut()
            .map(|f| f.resolve_in_scene(scene, scene.data.units.angle))
            .unwrap_or(Ok(10.))?;
        if !(size > 1e-5 && half_height > 1e-6 && depth > 1e-5 && offset >= 0. && (0.0..90.).contains(&angle)) {
            return Err(invalid(
                "Use positive pin dimensions, nonnegative clearance and taper below 90°",
            ));
        }
        let mut cut = PinCut {
            axes: [frame.origin, frame.u, frame.v, normal],
            radius,
            half_height,
            sides,
            limit: span * 0.05,
            depth,
            offset,
            slope: angle.to_radians().tan(),
            automatic: self.depth.is_none(),
            reverse: self.reverse,
            smooth: self.surface == CutSurface::Smoothed,
            legacy_rectangle,
        };
        if self.body.scene_id != scene.data.id {
            return Err(invalid("Select one body in this scene"));
        }
        let mut result = if let Some(target) = scene.bodies.get(&self.body.id) {
            *cache = None;
            let old = target.shape.slot_count();
            let guide = tessellate_body(
                &target.shape,
                String::new(),
                Some(&ExportMeshQuality {
                    surface_deviation_mm: span * 0.0002,
                    angular_deviation_degrees: 4.,
                }),
                false,
            )?;
            let mesh = PlacedMesh {
                regions: None,
                source: Arc::new(MeshAsset {
                    bodies: vec![guide],
                }),
                index: 0,
                matrix: IDENTITY,
                revision: String::new(),
            };
            let boundary = cut.trace(&mesh, &samples, true, cache)?;
            let mut pieces = cut.split(&target.shape, &samples, boundary)?;
            for shape in &mut pieces {
                for slot in 0..old {
                    let faces = shape.face_ids(Some(slot..slot + 1))?;
                    shape
                        .inherited_faces
                        .push(((self.body.id.clone(), slot), faces));
                }
                for slot in old..shape.slot_count() {
                    if !shape.face_ids(Some(slot..slot + 1))?.is_empty() {
                        shape.profile_slots.push((slot - old, slot..slot + 1));
                    }
                }
            }
            let mut result = changes(self.operation())?;
            let mut parts = pieces.into_iter();
            result.updated.push(BodyUpdate {
                body: Body {
                    reference: target.reference.clone(),
                    created_at: target.created_at,
                    revision: 0,
                    shape: parts.next().ok_or_else(|| invalid("No cut result"))?,
                },
                material_changed: true,
            });
            result.created = parts.collect();
            result
        } else {
            let mesh = scene
                .mesh_bodies()
                .remove(&self.body.id)
                .ok_or_else(|| invalid("Select a solid or mesh"))?;
            let asset = cut.split_mesh(&mesh, &samples, cache)?;
            self.mesh_asset = Some(Arc::new(asset));
            changes(self.operation())?
        };
        if let Operation::CutWithPins { depth, .. } = &mut result.operation {
            *depth = Some(cut.depth);
        }
        if let Some(split) = cache {
            let [origin, u, v, direction] = cut.axes;
            split.guide = Some(ConstructionGuide {
                origin,
                direction,
                // The first triangular wall is opposite the vertex on +V.
                radial: if sides == 3 { v.map(|x| -x) } else { u },
            });
        }
        Ok(result)
    }
}
