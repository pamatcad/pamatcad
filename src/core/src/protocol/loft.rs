use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LoftSection {
    pub profile: ProfileRef,
    // Cyclic advance from the automatic seam, in connection points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<i32>,
    // Pairs of normalized correspondence and destination boundary parameters.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub points: Vec<[f64; 2]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Loft {
    pub sections: Vec<LoftSection>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub rails: Vec<ConstructionPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<ExtrudeMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct LoftConnection {
    pub position: [f64; 3],
    #[serde(default)]
    pub source: f64,
    #[serde(default)]
    pub parameter: f64,
    #[serde(default)]
    pub editable: bool,
    #[serde(default)]
    pub guided: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub samples: Vec<[f64; 3]>,
}
