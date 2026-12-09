use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChamferEdge {
    pub edge: EdgeRef,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reference_face: Option<FaceRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum ChamferParameters {
    EqualDistance { distance: Formula<LengthUnit> },
    TwoDistances { distance1: Formula<LengthUnit>, distance2: Formula<LengthUnit> },
    DistanceAngle { distance: Formula<LengthUnit>, angle: Formula<AngleUnit> },
    ConstantThroat { throat: Formula<LengthUnit> },
    ThroatWithPenetration { offset: Formula<LengthUnit>, throat: Formula<LengthUnit> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ChamferEdgeScope {
    SelectedEdges,
    TangentChain,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChamferInputs {
    pub edges: Vec<ChamferEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edge_scope: Option<ChamferEdgeScope>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Chamfer {
    pub edges: Vec<ChamferEdge>,
    pub parameters: Box<ChamferParameters>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edge_scope: Option<ChamferEdgeScope>,
}
