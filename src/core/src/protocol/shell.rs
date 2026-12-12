use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ShellDirection {
    #[default]
    Inside,
    Outside,
    Both,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ShellCorners {
    #[default]
    Sharp,
    Rounded,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShellWall {
    pub face: FaceRef,
    pub thickness: Formula<LengthUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outside_thickness: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shell {
    pub body: BodyRef,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub hollow: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub direction: ShellDirection,
    pub thickness: Formula<LengthUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outside_thickness: Option<Formula<LengthUnit>>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub corners: ShellCorners,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub internal_fillet: Option<Formula<LengthUnit>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub external_fillet: Option<Formula<LengthUnit>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub walls: Vec<ShellWall>,
}
