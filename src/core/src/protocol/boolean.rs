use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BooleanMode {
    #[default]
    Join,
    Cut,
    Intersect,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidBoolean {
    pub main: BodyRef,
    pub tools: Vec<BodyRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub mode: BooleanMode,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub keep_tools: bool,
}
