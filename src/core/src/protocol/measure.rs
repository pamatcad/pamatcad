use super::{EdgeRef, FaceRef, PointRef, SketchEntityRef, SurfaceType, VertexRef};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Measure committed geometry at the displayed timeline position.
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeasureScene {
    pub scene_id: String,
    pub items: Vec<MeasurePick>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MeasurePick {
    pub geometry: MeasureGeometry,
    #[ts(optional)]
    pub hit: Option<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(tag = "type", content = "reference", rename_all = "camelCase")]
pub enum MeasureGeometry {
    Point(PointRef),
    SketchPoint(SketchEntityRef),
    Vertex(VertexRef),
    Edge(EdgeRef),
    Face(FaceRef),
}

#[derive(Debug, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MeasuredItem {
    Point {
        position: [f64; 3],
    },
    Edge {
        length_mm: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        radius_mm: Option<f64>,
    },
    Face {
        area_mm2: f64,
        surface: SurfaceType,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        radius_mm: Option<f64>,
    },
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeasureDistance {
    pub distance_mm: f64,
    pub endpoints: [[f64; 3]; 2],
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeasurePair {
    pub items: [usize; 2],
    pub components_mm: [f64; 3],
    pub shortest: MeasureDistance,
    pub longest: Option<MeasureDistance>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeasureAngle {
    pub points: [[f64; 3]; 3],
    pub degrees: Option<f64>,
    pub xy_degrees: Option<f64>,
    pub xz_degrees: Option<f64>,
    pub yz_degrees: Option<f64>,
}

#[derive(Debug, Serialize, TS)]
pub struct Measurement {
    pub items: Vec<MeasuredItem>,
    pub pairs: Vec<MeasurePair>,
    pub angle: Option<MeasureAngle>,
}
