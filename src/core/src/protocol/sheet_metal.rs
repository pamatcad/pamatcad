use super::*;
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetRule {
    pub id: String,
    pub name: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub material_id: Option<String>,
    pub thickness: f64,
    pub radius: f64,
    pub k_factor: f64,
    pub gap: f64,
    pub relief_width: f64,
    pub relief_depth: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub corner_extension_factor: Option<f64>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleOverrides {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub thickness: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub k_factor: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gap: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief_width: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief_depth: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BaseFlange {
    pub profile: RegionRef,
    pub rule: SheetRule,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub overrides: Option<RuleOverrides>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub direction: Option<SheetDirection>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EdgeFlange {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub calculation: Option<BendCalculation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub k_factor: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edge_k_factors: Option<Vec<Option<Formula<ScalarUnit>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub placement: Option<FlangePlacement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reference: Option<FlangeReference>,
    pub body: BodyRef,
    pub edges: Vec<SheetEdge>,
    pub length: Formula<LengthUnit>,
    pub angle: Formula<AngleUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reverse: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auto_miter: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub corner_extension: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gap: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief: Option<SheetRelief>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_offset: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetEdge {
    pub start: [f64; 3],
    pub end: [f64; 3],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BendPosition {
    Start,
    Center,
    End,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BendRelief {
    None,
    Rectangular,
    Round,
    Tear,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BendExtent {
    Full,
    Segment,
    Offsets,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BendOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub calculation: Option<BendCalculation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub k_factor: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reverse: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stationary_right: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bend {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub move_panels: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub calculation: Option<BendCalculation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub k_factor: Option<Formula<ScalarUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub additional_lines: Option<Vec<LineRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub manual_order: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub overrides: Option<Vec<BendOverride>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extent: Option<BendExtent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_offset: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_offset: Option<Formula<LengthUnit>>,
    pub body: BodyRef,
    pub line: LineRef,
    pub angle: Formula<AngleUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reverse: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub radius: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stationary_right: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub position: Option<BendPosition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief: Option<BendRelief>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief_width: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub relief_depth: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Unfold {
    pub body: BodyRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bends: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stationary_panel: Option<u32>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Refold {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bends: Option<Vec<u32>>,
    pub body: BodyRef,
    pub unfold_id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cutout {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<CutMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    pub body: BodyRef,
    pub profiles: Vec<RegionRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConvertToSolid {
    pub body: BodyRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetInfo {
    pub open_bends: Vec<u32>,
    pub parents: Vec<u32>,
    pub cut_count: u32,
    pub rule: SheetRule,
    pub panels: Vec<PlaneFrame>,
    pub axes: Vec<SheetEdge>,
    pub bends: Vec<FlatBend>,
    pub thickness: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unfold_id: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatPattern {
    pub panels: Vec<PlaneFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unfold_id: Option<String>,

    pub normal: [f64; 3],
    pub circular_outline: bool,
    pub edges: Vec<SheetEdge>,
    pub circles: Vec<[f64; 3]>,
    pub contours: Vec<Vec<[f64; 2]>>,
    pub bends: Vec<FlatBend>,
    pub thickness: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatBend {
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub angle: f64,
    pub radius: f64,
    pub allowance: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetExport {
    pub body: BodyRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bend_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub inches: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SheetDirection {
    Positive,
    Negative,
    Symmetric,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SheetRelief {
    None,
    Rectangular,
    Round,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FlangePlacement {
    Inside,
    Outside,
    Tangent,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FlangeReference {
    Outside,
    Inside,
    Tangent,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum CutMode {
    Through,
    Normal,
    AcrossBends,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BendCalculation {
    Allowance(Formula<LengthUnit>),
    Deduction(Formula<LengthUnit>),
    Table(BendTableRow),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BendTableRow {
    pub material: String,
    pub thickness: f64,
    pub radius: f64,
    pub angle: f64,
    pub tooling: String,
    pub allowance: f64,
    pub minimum_radius: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum PunchShape {
    Circle,
    Rectangle,
    RoundedRectangle,
    Obround,
    Hexagon,
    Keyhole,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetHole {
    pub body: BodyRef,
    pub center: [f64; 2],
    pub diameter: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetSlot {
    pub body: BodyRef,
    pub center: [f64; 2],
    pub length: f64,
    pub width: f64,
    pub angle: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Punch {
    pub body: BodyRef,
    pub center: [f64; 2],
    pub shape: PunchShape,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub angle: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetRectangularPattern {
    pub body: BodyRef,
    pub seed: u32,
    pub columns: u32,
    pub rows: u32,
    pub pitch: [f64; 2],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetCircularPattern {
    pub body: BodyRef,
    pub seed: u32,
    pub center: [f64; 2],
    pub count: u32,
    pub step: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetMirror {
    pub body: BodyRef,
    pub seed: u32,
    pub point: [f64; 2],
    pub angle: f64,
}
