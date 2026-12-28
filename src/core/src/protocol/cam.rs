use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamMachine {
    pub id: String,
    pub name: String,
    pub travel: [Formula<LengthUnit>; 3],
    pub velocity: [f64; 3],
    pub acceleration: [f64; 3],
    pub capacity: u32,
    pub variable: bool,
    pub manual: bool,
    pub min_rpm: f64,
    pub max_rpm: f64,
    pub delay: f64,
    pub post: String,
    pub split: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamPreset {
    pub id: String,
    pub name: String,
    pub rpm: f64,
    pub surface: bool,
    pub feed: f64,
    pub per_tooth: bool,
    pub plunge: f64,
    pub ramp: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamTool {
    pub id: String,
    pub name: String,
    pub revision: String,
    pub diameter: Formula<LengthUnit>,
    pub inches: bool,
    pub flutes: u32,
    pub cutting_length: Formula<LengthUnit>,
    pub stickout: Formula<LengthUnit>,
    pub shank: Formula<LengthUnit>,
    pub centre_cutting: bool,
    pub presets: Vec<CamPreset>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamFixture {
    pub body: String,
    pub radial: Formula<LengthUnit>,
    pub axial: Formula<LengthUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamSetup {
    pub id: String,
    pub name: String,
    pub machine: CamMachine,
    pub tools: Vec<CamTool>,
    pub models: Vec<String>,
    pub fixtures: Vec<CamFixture>,
    #[ts(optional)]
    pub stock: Option<String>,
    pub side: Formula<LengthUnit>,
    pub top: Formula<LengthUnit>,
    pub bottom: Formula<LengthUnit>,
    pub x: [f64; 3],
    pub z: [f64; 3],
    pub anchor: [f64; 3],
    pub work_offset: u8,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamHeight {
    pub reference: CamReference,
    pub offset: Formula<LengthUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamTab {
    pub position: f64,
    pub width: Formula<LengthUnit>,
    pub height: Formula<LengthUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamOperation {
    pub id: String,
    pub name: String,
    pub tool: CamTool,
    pub preset: String,
    pub overrides: CamOverrides,
    pub geometry: Vec<CamGeometry>,
    pub side: CamSide,
    pub reverse: bool,
    pub climb: bool,
    pub remaining: bool,
    pub radial: Formula<LengthUnit>,
    pub axial: Formula<LengthUnit>,
    pub clearance: CamHeight,
    pub retract: CamHeight,
    pub feed_height: CamHeight,
    pub top: CamHeight,
    pub bottom: CamHeight,
    pub stepdown: Formula<LengthUnit>,
    pub stepover: Formula<LengthUnit>,
    pub entry: CamEntry,
    pub ramp_angle: Formula<AngleUnit>,
    pub lead_in: Formula<LengthUnit>,
    pub lead_out: Formula<LengthUnit>,
    pub tabs: Vec<CamTab>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamOverrides {
    #[ts(optional)]
    pub feed: Option<f64>,
    #[ts(optional)]
    pub rpm: Option<f64>,
    #[ts(optional)]
    pub plunge: Option<f64>,
    #[ts(optional)]
    pub ramp: Option<f64>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamStep {
    pub kind: CamKind,
    pub operation: CamOperation,
    pub suppressed: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamGroup {
    pub setup: CamSetup,
    pub steps: Vec<CamStep>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamState {
    pub groups: Vec<CamGroup>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamSaveSetup {
    pub scene_id: String,
    pub setup: CamSetup,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamSaveStep {
    pub scene_id: String,
    pub setup: String,
    pub operation: CamOperation,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamEdit {
    pub scene_id: String,
    pub setup: String,
    #[ts(optional)]
    pub step: Option<String>,
    pub action: CamAction,
    pub value: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamQuery {
    pub scene_id: String,
    pub setup: String,
    pub steps: Vec<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamExport {
    pub scene_id: String,
    pub setup: String,
    pub steps: Vec<String>,
    #[ts(optional)]
    pub source: Option<String>,
    #[ts(optional)]
    pub split: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamFrame {
    pub origin: [f64; 3],
    pub x: [f64; 3],
    pub y: [f64; 3],
    pub z: [f64; 3],
    pub min: [f64; 3],
    pub max: [f64; 3],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamMotion {
    pub purpose: CamPurpose,
    pub to: [f64; 3],
    pub feed: f64,
    pub seconds: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamPath {
    pub spindle: CamSpindle,
    pub tool_change: bool,
    pub id: String,
    pub name: String,
    pub tool: CamTool,
    pub preset: CamPreset,
    pub diameter: f64,
    pub moves: Vec<CamMotion>,
    pub seconds: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamSpindle {
    pub rpm: f64,
    pub manual: bool,
    pub dwell: f64,
    pub stop_after: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CamProgram {
    pub version: u32,
    pub units: String,
    pub setup: String,
    pub frame: CamFrame,
    pub machine: CamMachine,
    pub work_offset: u8,
    pub paths: Vec<CamPath>,
    pub warnings: Vec<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CamFile {
    pub name: String,
    pub content: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamAction {
    Remove,
    Duplicate,
    Move,
    Rename,
    Suppress,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamReference {
    StockTop,
    StockBottom,
    ModelTop,
    ModelBottom,
    Geometry,
    Zero,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamEntry {
    Plunge,
    Ramp,
    Helix,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamSide {
    Left,
    Right,
    Centre,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamKind {
    Contour,
    Pocket,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CamPurpose {
    Rapid,
    Retract,
    Plunge,
    Ramp,
    Cut,
    Lead,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum CamGeometry {
    Face { face: FaceRef },
    Edge { edge: EdgeRef },
    Region { region: RegionRef },
    Curve { curve: LineRef },
}
