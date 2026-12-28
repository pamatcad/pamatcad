use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SweepOrientation {
    #[default]
    CorrectedFrenet,
    Frenet,
    FixedFrame { #[serde(default, skip_serializing_if = "Option::is_none")] #[ts(optional)] frame: Option<SketchSupport> },
    FixedBinormal { axis: RevolveAxis },
    SupportSurface { faces: Vec<FaceRef> },
    Guide { path: ConstructionPath, #[serde(default)] #[ts(optional, as = "Option<_>")] contact: SweepContact,
        #[serde(default)] #[ts(optional, as = "Option<_>")] correspondence: SweepCorrespondence },
    Discrete,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SweepContact { #[default] None, Contact, Border }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SweepCorrespondence { #[default] Length, NormalPlane }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SweepAlignment { #[default] NormalToPath, Preserve }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SweepTransition { #[default] Transformed, Miter, Round }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SweepPlacement {
    #[serde(default)] #[ts(optional, as = "Option<_>")]
    pub alignment: SweepAlignment,
    #[serde(default = "zero_rotation")] #[ts(optional, as = "Option<_>")]
    pub rotation: Formula<AngleUnit>,
}
fn zero_rotation() -> Formula<AngleUnit> { Formula::Number(0.) }
impl Default for SweepPlacement { fn default() -> Self { Self { alignment: SweepAlignment::NormalToPath, rotation: zero_rotation() } } }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SweepStation { pub profile: ProfileRef, pub percentage: Formula<ScalarUnit> }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SweepSection {
    #[default] Constant,
    Scale { #[serde(rename = "endPercent")] #[ts(rename = "endPercent")] end_percent: Formula<ScalarUnit> },
    Sections { sections: Vec<SweepStation> },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SweepParameters {
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub orientation: SweepOrientation,
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub placement: SweepPlacement,
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub section: SweepSection,
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub transition: SweepTransition,
    #[serde(skip_serializing_if = "Option::is_none")] #[ts(optional)] pub mode: Option<ExtrudeMode>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SweepInputs {
    pub profile: Profiles,
    pub path: ConstructionPath,
    #[serde(skip_serializing_if = "Option::is_none")] #[ts(optional)] pub targets: Option<Vec<BodyRef>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Sweep {
    #[serde(skip_serializing_if = "Option::is_none")] #[ts(optional)] pub draft: Option<bool>,
    pub profile: Profiles,
    pub path: ConstructionPath,
    pub parameters: Box<SweepParameters>,
    #[serde(skip_serializing_if = "Option::is_none")] #[ts(optional)] pub targets: Option<Vec<BodyRef>>,
}
pub(super) fn sweep_declarations() -> Vec<String> {
    vec![SweepOrientation::decl(), SweepContact::decl(), SweepCorrespondence::decl(), SweepAlignment::decl(),
        SweepTransition::decl(), SweepPlacement::decl(), SweepStation::decl(), SweepSection::decl(),
        SweepParameters::decl(), SweepInputs::decl(), Sweep::decl()]
}
