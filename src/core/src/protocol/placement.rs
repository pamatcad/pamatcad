use super::*;

pub type PlacementMatrix = [[f64; 4]; 3];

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
