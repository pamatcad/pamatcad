use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum LoftContinuity {
    G0,
    G1,
    G2,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum LoftSection {
    Point {
        point: ConstructionPointInput,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        anchor: Option<[f64; 3]>,
    },
    Profile {
        profile: ProfileRef,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        continuity: Option<LoftContinuity>,
        // Cyclic advance from the automatic seam, in connection points.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        offset: Option<i32>,
        // Pairs of normalized correspondence and destination boundary parameters.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        points: Vec<[f64; 2]>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        strength: Option<Formula<ScalarUnit>>,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum LoftEnd {
    Free,
    Normal,
    Tangent { faces: Vec<FaceRef> },
    Curvature { faces: Vec<FaceRef> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Loft {
    pub sections: Vec<LoftSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smooth: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start: Option<LoftEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end: Option<LoftEnd>,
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
    // Mid-span origin and inward tangent for each adjacent smooth band.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub tangents: Vec<[[f64; 3]; 2]>,
}
