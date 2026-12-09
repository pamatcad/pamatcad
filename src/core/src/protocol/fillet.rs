use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FilletEdge {
    #[serde(flatten)]
    pub edge: EdgeRef,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FilletParameters {
    pub radius: Formula<LengthUnit>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub radius_type: FilletRadiusType,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub edge_radii: Vec<Formula<LengthUnit>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_radius: Option<Formula<LengthUnit>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub control_points: Vec<FilletControlPoint>,
    #[serde(default = "fillet_smoothing")]
    #[ts(optional, as = "Option<_>")]
    pub smoothing: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub reverse: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub chaining: FilletChaining,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub connection: FilletConnection,
}

fn fillet_smoothing() -> f64 { 0.5 }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FilletRadiusType { #[default] Constant, PerEdge, StartEnd, Variable }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FilletChaining { EveryEdge, #[default] Chain }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Default, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum FilletConnection {
    #[default]
    Sharp,
    Smooth { #[serde(rename = "transitionSize")] transition_size: Formula<LengthUnit> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletControlPoint { pub position: f64, pub radius: Formula<LengthUnit> }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletChainEdge { pub edge: usize, pub reversed: bool, pub length: f64 }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletChain { pub edges: Vec<FilletChainEdge>, pub closed: bool }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletInputs {
    pub edges: Vec<FilletEdge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub chains: Vec<FilletChain>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Fillet {
    pub edges: Vec<FilletEdge>,
    pub parameters: Box<FilletParameters>,
}
