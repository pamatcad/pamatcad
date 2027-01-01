use super::*;
use std::collections::BTreeMap;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum JointKind {
    Rigid,
    Revolute,
    Slider,
    Cylindrical,
    Planar,
    Ball,
    PinSlot,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum JointPlacement {
    Place,
    AsBuilt,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum AssemblyAxis {
    X,
    Y,
    Z,
    Rx,
    Ry,
    Rz,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum AssemblyConstraintKind {
    Coincident,
    Coaxial,
    Mate,
    Flush,
    Distance,
    Angle,
    Parallel,
    Perpendicular,
    PointOnLine,
    PointOnPlane,
    LineInPlane,
    Insert,
    Orientation,
    Midpoint,
    Symmetry,
    Width,
    ProfileCenter,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CollisionMode {
    Off,
    Detect,
    Stop,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum AssemblyReach {
    Exact,
    StopAtBoundary,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyLimit<U: TS> {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub initial: Option<Formula<U>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min: Option<Formula<U>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max: Option<Formula<U>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub home: Option<Formula<U>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lock: Option<Formula<U>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JointCoordinates {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub x: Option<AssemblyLimit<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub y: Option<AssemblyLimit<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub z: Option<AssemblyLimit<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rx: Option<AssemblyLimit<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ry: Option<AssemblyLimit<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rz: Option<AssemblyLimit<AngleUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum AssemblyReference {
    Geometry(AlignReference),
    Connector(ConnectorReference),
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectorReference {
    pub connector: String,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyConnector {
    pub scene_id: String,
    pub name: String,
    pub origin: AlignReference,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub z: Option<AlignReference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub x: Option<AlignReference>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyJoint {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    pub a: AssemblyReference,
    pub b: AssemblyReference,
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: JointKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub placement: Option<JointPlacement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotation: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub coordinates: Option<JointCoordinates>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_swing: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub collision: Option<AssemblyCollision>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suppressed: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyConstraint {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    pub a: AssemblyReference,
    pub b: AssemblyReference,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub c: Option<AssemblyReference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub d: Option<AssemblyReference>,
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: AssemblyConstraintKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min_distance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_distance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lock_rotation: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suppressed: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyRigidGroup {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    pub paths: Vec<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suppressed: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyMotionLink {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    pub driver: String,
    pub follower: String,
    pub ratio: Formula<ScalarUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phase: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suppressed: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyGuidedChain {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    pub driver: String,
    pub idler: String,
    pub paths: Vec<Vec<String>>,
    pub pitch: Formula<LengthUnit>,
    pub teeth: Formula<ScalarUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phase: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suppressed: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyFlexibility {
    pub scene_id: String,
    pub path: Vec<String>,
    pub flexible: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyPosition {
    pub scene_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub restore: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyCollision {
    pub mode: CollisionMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clearance: Option<Formula<LengthUnit>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyMove {
    pub scene_id: String,
    pub paths: Vec<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pivot: Option<AlignReference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub space: Option<MoveSpace>,
    pub translation: [Formula<LengthUnit>; 3],
    pub rotation: [Formula<AngleUnit>; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub collision: Option<AssemblyCollision>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reach: Option<AssemblyReach>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DriveCoordinates {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub x: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub y: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub z: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rx: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ry: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rz: Option<Formula<AngleUnit>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BallTilt {
    Rx,
    Ry,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyDrive {
    pub scene_id: String,
    pub joint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub axis: Option<AssemblyAxis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub coordinates: Option<DriveCoordinates>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub adjust_tilt: Option<BallTilt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub distance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub home: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub collision: Option<AssemblyCollision>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reach: Option<AssemblyReach>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyInterference {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clearance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paths: Option<Vec<Vec<String>>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyPair {
    pub a: String,
    pub b: String,
    pub body_a: String,
    pub body_b: String,
    pub gap: f64,
    pub volume: f64,
    pub points: [[f64; 3]; 2],
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssemblyResult {
    pub placements: BTreeMap<String, PlacementMatrix>,
    pub coordinates: BTreeMap<String, BTreeMap<String, f64>>,
    pub frames: Vec<PlacementMatrix>,
    pub freedoms: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stop: Option<String>,
    pub contacts: Vec<AssemblyPair>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub warnings: Vec<String>,
}

impl Operation {
    pub(crate) fn assembly_result(&self) -> Option<&AssemblyResult> {
        match self {
            Self::AssemblyConnector { result, .. }
            | Self::AssemblyJoint { result, .. }
            | Self::AssemblyConstraint { result, .. }
            | Self::AssemblyRigidGroup { result, .. }
            | Self::AssemblyMotionLink { result, .. }
            | Self::AssemblyGuidedChain { result, .. }
            | Self::AssemblyFlexibility { result, .. }
            | Self::AssemblyPosition { result, .. }
            | Self::AssemblyMove { result, .. }
            | Self::AssemblyDrive { result, .. } => result.as_deref(),
            Self::Part { assembly, .. } | Self::Align { assembly, .. } => assembly.as_deref(),
            _ => None,
        }
    }
}
