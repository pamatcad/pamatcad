use super::*;

pub type PlacementMatrix = [[f64; 4]; 3];

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidMove {
    pub scene_id: String,
    pub bodies: Vec<BodyRef>,
    #[ts(optional)]
    pub pivot: Option<ConstructionPointInput>,
    pub translation: [Formula<LengthUnit>; 3],
    pub rotation: [Formula<AngleUnit>; 3],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidMirror {
    pub scene_id: String,
    pub source: SolidPatternSources,
    pub plane: SketchSupport,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SpatialTransform {
    Move {
        #[ts(optional)]
        pivot: Option<ConstructionPointInput>,
        translation: [Formula<LengthUnit>; 3],
        rotation: [Formula<AngleUnit>; 3],
    },
    Mirror {
        plane: SketchSupport,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum AlignObjects {
    Bodies { bodies: Vec<BodyRef> },
    Instances { instances: Vec<String> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AlignMode {
    #[default]
    Auto,
    PointToPoint,
    PointAndDirection,
    AxisToAxis,
    PlaneToPlane,
    FrameToFrame,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AlignSnap {
    Start,
    End,
    Midpoint,
    Center,
    Line,
    Percentage(f64),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum AlignGeometry {
    Point { point: ConstructionPointInput },
    Curve { curve: ConstructionCurve, at: AlignSnap },
    FaceCenter { face: FaceRef },
    Plane { plane: SketchSupport },
    Cylinder { face: FaceRef },
    Axis { axis: AxisRef },
    Datum { datum: PartDatum },
    Origin,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AlignReference {
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub path: Vec<String>,
    pub geometry: AlignGeometry,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidAlign {
    pub scene_id: String,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub context: Vec<String>,
    pub objects: AlignObjects,
    pub from: AlignReference,
    pub to: AlignReference,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub mode: AlignMode,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub flip: bool,
    #[ts(optional)]
    pub rotation: Option<Formula<AngleUnit>>,
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    pub source_direction: Option<AlignReference>,
    #[ts(optional)]
    pub target_direction: Option<AlignReference>,
    #[ts(optional)]
    pub rotation_axis: Option<AlignReference>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AlignGuide {
    pub from: [f64; 3],
    pub to: [f64; 3],
    pub pivot: [f64; 3],
    pub axis: Option<[f64; 3]>,
    pub radial: Option<[f64; 3]>,
    pub mode: AlignMode,
}
