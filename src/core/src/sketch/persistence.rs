//! Complete sketch definitions, excluding transient solver/kernel/display caches.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SavedSketch {
    data: SketchData,
    frame: Frame,
    entities: BTreeMap<String, SketchEntity>,
    constraints: BTreeMap<String, SketchConstraint>,
    dimensions: BTreeMap<String, SketchDimension>,
    fixed: BTreeMap<String, BTreeMap<String, Vec<f64>>>,
    bindings: BTreeMap<String, BTreeMap<String, FormulaValueRef>>,
    status: SketchSolveStatus,
    revision: u64,
    auto_recompute: bool,
    next_id: u64,
    projections: BTreeMap<String, SketchProjection>,
    texts: BTreeMap<String, SketchText>,
    ellipse_axes: BTreeMap<String, [Option<String>; 2]>,
    splines: BTreeMap<String, SketchSpline>,
    offsets: BTreeMap<String, SketchOffset>,
    patterns: BTreeMap<String, SketchPattern>,
    pattern_axes: BTreeMap<String, AxisGeometry>,
    text_placement: BTreeMap<String, ([[f64; 2]; 2], f64)>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    profile_sources: BTreeMap<String, Vec<String>>,
}
impl Sketch {
    pub(crate) fn placed(&self,matrix:crate::protocol::PlacementMatrix,id:&str)->Result<Self> {
        let mut saved=self.saved_definition();
        saved.frame=crate::model::placement::placed_frame(matrix,saved.frame);
        saved.revision+=1;
        if saved.data.id!=id {
            fn rebind(value:&mut serde_json::Value,source:&str,id:&str) {
                match value {
                    serde_json::Value::Object(fields)=>{
                        if fields.get("sketchId").and_then(|v|v.as_str())==Some(source) {
                            fields.insert("sketchId".into(),id.into());
                        }
                        for value in fields.values_mut() {rebind(value,source,id);}
                    }
                    serde_json::Value::Array(items)=>for value in items {rebind(value,source,id);},
                    _=>{}
                }
            }
            let source=std::mem::replace(&mut saved.data.id,id.into());
            let mut value=serde_json::to_value(saved).map_err(|e|CoreError::new(ErrorCode::InvalidState,e.to_string()))?;
            rebind(&mut value,&source,id);
            saved=serde_json::from_value(value).map_err(|e|CoreError::new(ErrorCode::InvalidState,e.to_string()))?;
        }
        saved.restore(self.glyph_cache.clone(),true)
    }

    pub(crate) fn saved_definition(&self) -> SavedSketch {
        let sketch = self.saved.as_deref().unwrap_or(self);
        SavedSketch {
            data: sketch.data.clone(),
            profile_sources: sketch.profile_sources.clone(),
            frame: sketch.frame.clone(),
            entities: sketch.entities.clone(),
            constraints: sketch.constraints.clone(),
            dimensions: sketch.dimensions.clone(),
            fixed: sketch.fixed.clone(),
            bindings: sketch.bindings.clone(),
            status: sketch.status.clone(),
            revision: sketch.revision.clone(),
            auto_recompute: sketch.auto_recompute.clone(),
            next_id: sketch.next_id.clone(),
            projections: sketch.projections.clone(),
            texts: sketch.texts.clone(),
            ellipse_axes: sketch.ellipse_axes.clone(),
            splines: sketch.splines.clone(),
            offsets: sketch.offsets.clone(),
            patterns: sketch.patterns.clone(),
            pattern_axes: sketch.pattern_axes.clone(),
            text_placement: sketch
                .texts
                .iter()
                .map(|(id, t)| (id.clone(), (t.layout, t.angle)))
                .collect(),
        }
    }
}
impl SavedSketch {
    pub(crate) fn restore(self, glyph_cache: Rc<RefCell<GlyphCache>>, evaluate: bool) -> Result<Sketch> {
        let mut sketch = Sketch {
            data: self.data,
            profile_sources: self.profile_sources,
            retained_profiles: BTreeMap::new(),
            frame: self.frame,
            entities: self.entities,
            constraints: self.constraints,
            dimensions: self.dimensions,
            fixed: self.fixed,
            bindings: self.bindings,
            status: self.status,
            revision: self.revision,
            auto_recompute: self.auto_recompute,
            next_id: self.next_id,
            projections: self.projections,
            texts: self.texts,
            ellipse_axes: self.ellipse_axes,
            splines: self.splines,
            offsets: self.offsets,
            patterns: self.patterns,
            pattern_axes: self.pattern_axes,
            regions: vec![],
            saved: None,
            solver_cache: Default::default(),
            region_cache: Default::default(),
            display_digest: Default::default(),
            curve_cache: Default::default(),
            glyph_cache,
        };
        for (id, (layout, angle)) in self.text_placement {
            let text = sketch.texts.get_mut(&id).ok_or_else(|| {
                CoreError::new(ErrorCode::InvalidParameter, "Invalid saved text placement")
            })?;
            text.layout = layout;
            text.angle = angle;
        }
        sketch.validate_geometry()?;
        if evaluate && sketch.data.completed {
            sketch.regions = regions::evaluate(&sketch)?;
            sketch.restore_profiles();
        }
        Ok(sketch)
    }
}
