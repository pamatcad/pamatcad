use super::*;

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HelicalGuide {
    pub frame: PlaneFrame,
    pub start: [f64; 3],
    pub end: [f64; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub section: Option<PlaneFrame>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelixRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConstructionHelix {
    pub reference: HelixRef,
    pub name: String,
    pub points: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PitchStation {
    pub turn: Formula<ScalarUnit>,
    pub pitch: Formula<LengthUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all_fields = "camelCase",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum HelixShape {
    Circular {
        axis: RevolveAxis,
        diameter: Formula<LengthUnit>,
    },
    Conical {
        axis: RevolveAxis,
        diameter: Formula<LengthUnit>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        end_diameter: Option<Formula<LengthUnit>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        taper: Option<Formula<AngleUnit>>,
    },
    Round {
        source: ConstructionCircle,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        diameter: Option<Formula<LengthUnit>>,
    },
    Profile {
        profile: ProfileRef,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all_fields = "camelCase",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum HelixExtent {
    PitchHeight {
        pitch: Formula<LengthUnit>,
        height: Formula<LengthUnit>,
    },
    PitchTurns {
        pitch: Formula<LengthUnit>,
        turns: Formula<ScalarUnit>,
    },
    HeightTurns {
        height: Formula<LengthUnit>,
        turns: Formula<ScalarUnit>,
    },
    ToPlane {
        pitch: Formula<LengthUnit>,
        plane: SketchSupport,
    },
    Variable {
        stations: Vec<PitchStation>,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Handedness {
    Right,
    Left,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelixDefinition {
    pub shape: HelixShape,
    pub extent: HelixExtent,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub handedness: Option<Handedness>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reverse: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_point: Option<ConstructionPointInput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_scale: Option<Formula<ScalarUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Helix {
    pub scene_id: String,
    pub definition: HelixDefinition,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all_fields = "camelCase",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum CoilPath {
    Helix { helix: HelixRef },
    Inline { definition: HelixDefinition },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all_fields = "camelCase",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum CoilSection {
    Circle {
        diameter: Formula<LengthUnit>,
    },
    Square {
        size: Formula<LengthUnit>,
    },
    Rectangle {
        width: Formula<LengthUnit>,
        height: Formula<LengthUnit>,
    },
    Triangle {
        width: Formula<LengthUnit>,
        height: Formula<LengthUnit>,
    },
    Trapezoid {
        width: Formula<LengthUnit>,
        height: Formula<LengthUnit>,
        top_width: Formula<LengthUnit>,
    },
    Profile {
        profile: ProfileRef,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CoilOrientation {
    Normal,
    Axial,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CoilPlacement {
    Center,
    Inside,
    Outside,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Coil {
    pub scene_id: String,
    pub trajectory: CoilPath,
    pub section: CoilSection,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub orientation: Option<CoilOrientation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub placement: Option<CoilPlacement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotation: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_scale: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<ExtrudeMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum ThreadFit {
    Match,
    Preserve,
    Reject,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum ThreadEnd {
    Straight,
    Auto,
    Chamfer,
    Rounded,
    Runout,
    Relief,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadSize {
    pub name: String,
    pub diameter: f64,
    pub pitch: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadFamily {
    pub id: String,
    pub name: String,
    pub form: String,
    pub sizes: Vec<ThreadSize>,
    pub source: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Thread {
    pub face: FaceRef,
    pub family: String,
    pub diameter: Formula<LengthUnit>,
    pub pitch: Formula<LengthUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub handedness: Option<Handedness>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub starts: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reverse: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub length: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fit: Option<ThreadFit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cosmetic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clearance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub radial_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub left_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub right_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crest_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub root_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minimum_crest: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crest_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub root_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub left_crest_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub right_crest_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub left_root_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub right_root_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_end: Option<ThreadEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub finish_end: Option<ThreadEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_depth: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub finish_depth: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_chamfer_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub finish_chamfer_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ball_diameter: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub groove_radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub contact_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ball_center_diameter: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadAnnotation {
    pub body_id: String,
    pub frame: PlaneFrame,
    pub radius: f64,
    pub slope: f64,
    pub start: f64,
    pub length: f64,
    pub lead: f64,
    pub starts: u32,
    pub phase: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadSection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub annotation: Option<ThreadAnnotation>,
    pub internal: bool,
    pub points: Vec<[f64; 2]>,
    pub nominal: Vec<[f64; 2]>,
    pub mate: Vec<[f64; 2]>,
    pub major: f64,
    pub minor: f64,
    pub pitch_diameter: f64,
    pub maximum_clearance: f64,
    pub pointed: bool,
}
pub(super) fn helical_declarations() -> Vec<String> {
    vec![
        HelixRef::decl(),
        HelicalGuide::decl(),
        ConstructionHelix::decl(),
        PitchStation::decl(),
        HelixShape::decl(),
        HelixExtent::decl(),
        Handedness::decl(),
        HelixDefinition::decl(),
        Helix::decl(),
        CoilPath::decl(),
        CoilSection::decl(),
        CoilOrientation::decl(),
        CoilPlacement::decl(),
        Coil::decl(),
        ThreadFit::decl(),
        ThreadEnd::decl(),
        ThreadSize::decl(),
        ThreadFamily::decl(),
        Thread::decl(),
        ThreadAnnotation::decl(),
        ThreadSection::decl(),
    ]
}
