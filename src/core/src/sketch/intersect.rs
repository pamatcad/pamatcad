use crate::{
    engine::modeling::{ModelingCommand, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{self, Shape},
    model::Scene,
    protocol::*,
};
use std::{collections::BTreeSet, rc::Rc};

type Edges = Vec<(Shape, Vec<[f64; 3]>)>;

// Only source references are serialized. The kernel edges stay on the engine
// thread and are shared by all checkpoints after the intersection.
#[derive(Clone)]
pub(crate) struct IntersectionGeometry(Rc<Edges>);

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

impl IntersectionSource {
    fn resolve(&self, scene: &Scene) -> Result<(Vec<Shape>, PlaneFrame)> {
        let sketch = scene
            .sketches
            .get(&self.sketch.id)
            .filter(|s| self.sketch.scene_id == scene.data.id && s.data.completed)
            .ok_or_else(|| invalid("Select a completed planar sketch in this scene"))?;
        let ids = if let Some(curves) = &self.curves {
            let mut ids = BTreeSet::new();
            for curve in curves {
                sketch.check_reference(curve)?;
                if !ids.insert(&curve.id) {
                    return Err(invalid("Select each curve once"));
                }
            }
            ids
        } else {
            sketch
                .entities
                .iter()
                .filter(|(_, e)| {
                    !e.construction && !matches!(e.geometry, SketchGeometry::Point { .. })
                })
                .map(|(id, _)| id)
                .collect()
        };
        if ids.is_empty() {
            return Err(invalid("Select at least one sketch curve"));
        }
        let edges = ids
            .into_iter()
            .map(|id| kernel::sketch::construction_curve(sketch, id))
            .collect::<Result<_>>()?;
        Ok((edges, sketch.frame))
    }
}

impl IntersectionGeometry {
    pub(crate) fn build(inputs: &IntersectSketch, scene: &Scene) -> Result<Self> {
        let (first, a) = inputs.first.resolve(scene)?;
        let (second, b) = inputs.second.resolve(scene)?;
        let edges = Shape::intersect_sketch(&first, &second, &a.normal, &b.normal)?;
        Ok(Self(Rc::new(edges)))
    }

    pub(crate) fn edge(&self, id: &str) -> Result<Shape> {
        id.strip_prefix("curve-")
            .and_then(|s| s.parse::<usize>().ok())
            .and_then(|i| self.0.get(i))
            .map(|(shape, _)| shape.clone())
            .ok_or_else(|| invalid("The selected 3D sketch curve is unavailable"))
    }

    pub(crate) fn proxy(&self, sketch: SketchRef, regions: bool) -> SketchProxy {
        let curves = self
            .0
            .iter()
            .enumerate()
            .map(|(i, (_, points))| SketchCurveProxy {
                entity: SketchEntityRef {
                    scene_id: sketch.scene_id.clone(),
                    sketch_id: sketch.id.clone(),
                    id: format!("curve-{i}"),
                },
                points: points.clone(),
                construction: false,
                projected: false,
            })
            .collect();
        SketchProxy {
            sketch,
            spatial: Some(true),
            frame: PlaneFrame::builtin(Plane::Xy),
            regions: regions.then(Vec::new),
            retained_regions: None,
            curves,
            points: vec![],
        }
    }
}

impl Scene {
    pub(crate) fn intersection(&self, id: &str) -> Option<&IntersectionGeometry> {
        let geometry = self.features.get(id)?.intersection.as_ref()?;
        (!self.removed_objects().any(|removed| removed == id)).then_some(geometry)
    }
}

impl ModelingCommand for IntersectSketch {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.first.sketch.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::IntersectSketch {
            inputs: Box::new(self),
        }
    }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        let geometry = IntersectionGeometry::build(&self, scene)?;
        Ok(ProposedChanges {
            operation: Operation::IntersectSketch {
                inputs: Box::new(self),
            },
            intersection: Some(geometry),
            pattern_tools: vec![],
            created: vec![],
            updated: vec![],
            removed: vec![],
        })
    }
}
