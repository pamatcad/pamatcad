use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SolidPatternSources {
    Bodies { bodies: Vec<BodyRef> },
    Features { features: Vec<String> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SolidPatternDirection {
    pub axis: RevolveAxis,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub reverse: bool,
    pub positive: PatternSide,
    #[ts(optional)]
    pub negative: Option<PatternSide>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SolidPatternLayout {
    // Retained for saved timelines from before the Move and Mirror commands.
    #[cfg_attr(feature = "api-schema", schemars(skip))]
    Transform { transform: SpatialTransform, copy: bool },
    Rectangular {
        directions: Vec<SolidPatternDirection>,
        mode: PatternDistanceMode,
    },
    Circular {
        axis: RevolveAxis,
        mode: PatternCircularMode,
        count: Formula<ScalarUnit>,
        #[ts(optional)]
        start_angle: Option<Formula<AngleUnit>>,
        #[ts(optional)]
        end_angle: Option<Formula<AngleUnit>>,
    },
    Line {
        path: ConstructionPath,
        mode: PatternDistanceMode,
        count: Formula<ScalarUnit>,
        distance: Formula<LengthUnit>,
        orientation: PatternOrientation,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidPattern {
    pub scene_id: String,
    pub source: SolidPatternSources,
    pub layout: SolidPatternLayout,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<_>")]
    pub auto_join: bool,
}
