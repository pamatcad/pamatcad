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
