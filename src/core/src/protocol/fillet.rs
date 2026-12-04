use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FilletEdge {
    #[serde(flatten)]
    pub edge: EdgeRef,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletParameters {
    pub radius: Formula<LengthUnit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FilletInputs {
    pub edges: Vec<FilletEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Fillet {
    pub edges: Vec<FilletEdge>,
    pub parameters: Box<FilletParameters>,
}
