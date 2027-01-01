use crate::protocol::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchEntityRef {
    pub scene_id: String,
    pub sketch_id: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SketchGeometry {
    Point {
        position: [f64; 2],
    },
    Line {
        from: String,
        to: String,
    },
    Circle {
        center: String,
        radius: f64,
    },
    Arc {
        center: String,
        from: String,
        to: String,
        radius: f64,
        start: f64,
        end: f64,
    },
    Ellipse {
        center: String,
        major: f64,
        minor: f64,
        angle: f64,
    },
    Spline {
        points: Vec<String>,
        degree: usize,
        knots: Vec<f64>,
        weights: Vec<f64>,
        closed: bool,
        fit: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchEntity {
    pub reference: SketchEntityRef,
    pub geometry: SketchGeometry,
    pub construction: bool,
    pub projected: bool,
    // Typographic frame edges may collapse for empty text, including after conversion.
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) allow_collapse: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ConstraintKind {
    Coincident,
    PointOnCurve,
    Fix,
    Equal,
    Concentric,
    Midpoint,
    Parallel,
    Perpendicular,
    Tangent,
    Horizontal,
    Vertical,
    Symmetric,
    Collinear,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConstraintParameters {
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub points: Vec<SketchEntityRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub curves: Vec<SketchEntityRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SketchConstraint {
    pub id: String,
    pub kind: ConstraintKind,
    pub parameters: ConstraintParameters,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum DimensionKind {
    Length,
    Distance,
    HorizontalDistance,
    VerticalDistance,
    Radius,
    Diameter,
    MajorRadius,
    MinorRadius,
    Angle,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum DimensionMode {
    Driving,
    Driven,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CircularDimensionKind {
    Radius,
    Diameter,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DimensionAnnotation {
    pub position: [f64; 2],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AngleBranch {
    Direct,
    Reversed,
    Supplementary,
    ReversedSupplementary,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LineDistanceSide {
    Positive,
    Negative,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DimensionParameters {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display_kind: Option<CircularDimensionKind>,
    #[ts(optional)]
    pub annotation: Option<DimensionAnnotation>,
    #[ts(optional)]
    pub angle_branch: Option<AngleBranch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_distance_side: Option<LineDistanceSide>,
    #[ts(optional)]
    pub line: Option<SketchEntityRef>,
    #[ts(optional)]
    pub curve: Option<SketchEntityRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub points: Vec<SketchEntityRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub curves: Vec<SketchEntityRef>,
    #[ts(optional)]
    pub name: Option<String>,
    #[ts(optional)]
    pub value: Option<Formula<FormulaUnit>>,
    pub mode: DimensionMode,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchDimension {
    pub id: String,
    pub kind: DimensionKind,
    pub parameters: DimensionParameters,
    pub computed: FormulaQuantity<FormulaUnit>,
    pub dependencies: Vec<FormulaValueRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SketchSolveState {
    Constrained,
    Underconstrained,
    Stale,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchEntityFreedom {
    pub entity: SketchEntityRef,
    pub degrees_of_freedom: usize,
    pub unconstrained_degrees_of_freedom: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchSolveStatus {
    pub state: SketchSolveState,
    pub degrees_of_freedom: usize,
    pub movable_entities: Vec<SketchEntityRef>,
    pub entities: Vec<SketchEntityFreedom>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchState {
    pub sketch: SketchData,
    pub frame: PlaneFrame,
    pub entities: Vec<SketchEntity>,
    pub constraints: Vec<SketchConstraint>,
    pub dimensions: Vec<SketchDimension>,
    pub status: SketchSolveStatus,
    pub revision: u64,
    pub auto_recompute: bool,
    pub projections: Vec<SketchProjection>,
    pub texts: Vec<SketchText>,
    pub splines: Vec<SketchSpline>,
    pub offsets: Vec<SketchOffset>,
    pub patterns: Vec<SketchPattern>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PatternDistanceMode { Spacing, Total }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PatternSideMode { OneSided, TwoSided }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PatternCircularMode { Full, Partial }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PatternOrientation { Keep, Tangent }
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PatternSide {
    pub count: Formula<FormulaUnit>,
    pub length: Formula<LengthUnit>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PatternDirection {
    #[ts(optional)]
    pub line: Option<SketchEntityRef>,
    #[ts(optional)]
    pub axis: Option<AxisRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub reverse: bool,
    pub mode: PatternSideMode,
    pub positive: PatternSide,
    #[ts(optional)]
    pub negative: Option<PatternSide>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum SketchPatternParameters {
    Grid {
        sources: Vec<SketchEntityRef>,
        mode: PatternDistanceMode,
        directions: Vec<PatternDirection>,
    },
    Circular {
        sources: Vec<SketchEntityRef>,
        center: SketchEntityRef,
        mode: PatternCircularMode,
        count: Formula<FormulaUnit>,
        #[ts(optional)]
        start_angle: Option<Formula<AngleUnit>>,
        #[ts(optional)]
        end_angle: Option<Formula<AngleUnit>>,
    },
    AlongLine {
        sources: Vec<SketchEntityRef>,
        path: Vec<SketchEntityRef>,
        #[serde(default)]
        #[ts(optional, as = "Option<_>")]
        reverse: bool,
        mode: PatternDistanceMode,
        count: Formula<FormulaUnit>,
        distance: Formula<LengthUnit>,
        orientation: PatternOrientation,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PatternInstance {
    pub key: String,
    // Source entity ID to generated reference, including defining points/helpers.
    pub entities: std::collections::BTreeMap<String, SketchEntityRef>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub construction_overrides: std::collections::BTreeMap<String, bool>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchPattern {
    pub id: String,
    pub parameters: SketchPatternParameters,
    pub instances: Vec<PatternInstance>,
    pub generated_count: usize,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AddSketchPattern {
    pub sketch: SketchRef,
    pub parameters: SketchPatternParameters,
    #[ts(optional)]
    pub preview: Option<bool>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateSketchPattern {
    pub sketch: SketchRef,
    pub id: String,
    pub parameters: SketchPatternParameters,
    #[ts(optional)]
    pub preview: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SketchOffsetMode {
    OneSided,
    Symmetric,
    Independent,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchOffset {
    pub id: String,
    pub sources: Vec<SketchEntityRef>,
    pub sides: Vec<Vec<SketchEntityRef>>,
    pub mode: SketchOffsetMode,
    pub distance1: Formula<LengthUnit>,
    pub distance2: Option<Formula<LengthUnit>>,
    pub annotations: [Option<DimensionAnnotation>; 2],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SplineHandleMode {
    Aligned,
    Independent,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SplineFitPoint {
    pub point: SketchEntityRef,
    pub incoming: Option<SketchEntityRef>,
    pub outgoing: Option<SketchEntityRef>,
    pub mode: SplineHandleMode,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchSpline {
    pub curve: SketchEntityRef,
    pub fit_points: Vec<SplineFitPoint>,
    pub envelope: Vec<SketchEntityRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct JoinSplines {
    pub sketch: SketchRef,
    pub from: SketchEntityRef,
    pub to: SketchEntityRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SetSplineHandleMode {
    pub sketch: SketchRef,
    pub point: SketchEntityRef,
    pub mode: SplineHandleMode,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VertexRef {
    pub scene_id: String,
    pub body_id: String,
    pub vertex_id: usize,
    pub revision: String,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", content = "reference", rename_all = "camelCase")]
pub enum ProjectionSource {
    Face(FaceRef),
    Edge(EdgeRef),
    Vertex(VertexRef),
    SketchCurve(LineRef),
    Axis(AxisRef),
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchProjection {
    pub id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    pub source: ProjectionSource,
    pub entities: Vec<SketchEntityRef>,
    pub warning: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProjectGeometry {
    pub sketch: SketchRef,
    pub source: ProjectionSource,
    #[ts(optional)]
    pub id: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateSketchSupport {
    pub sketch: SketchRef,
    pub plane: SketchSupport,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TransformSketchGeometry {
    #[ts(optional)]
    pub preview: Option<bool>,
    pub sketch: SketchRef,
    pub entities: Vec<SketchEntityRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub pivot: [f64; 2],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub translation: [f64; 2],
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
    #[ts(optional)]
    pub scale: Option<Formula<FormulaUnit>>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SetConstruction {
    pub sketch: SketchRef,
    pub entities: Vec<SketchEntityRef>,
    pub construction: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SketchCurveEdit {
    Split {
        #[ts(optional)]
        position: Option<[f64; 2]>,
        #[ts(optional)]
        tolerance: Option<f64>,
    },
    Remove {
        position: [f64; 2],
    },
    Offset {
        distance1: Formula<LengthUnit>,
        #[ts(optional)]
        distance2: Option<Formula<LengthUnit>>,
        #[ts(optional)]
        id: Option<String>,
        #[ts(optional)]
        mode: Option<SketchOffsetMode>,
        #[ts(optional)]
        annotations: Option<[Option<DimensionAnnotation>; 2]>,
    },
    OffsetAnnotation {
        id: String,
        side: usize,
        position: [f64; 2],
    },
    Rounding {
        radius: Formula<LengthUnit>,
    },
    Fillet {
        radius: Formula<LengthUnit>,
        #[ts(optional)]
        dimension: Option<String>,
    },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ModifySketchCurves {
    #[ts(optional)]
    pub preview: Option<bool>,
    pub sketch: SketchRef,
    pub curves: Vec<SketchEntityRef>,
    pub operation: SketchCurveEdit,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchEditResult {
    pub created: Vec<SketchEntityRef>,
    pub removed: Vec<SketchEntityRef>,
    pub removed_constraints: Vec<String>,
    pub removed_dimensions: Vec<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchFind {
    pub scene_id: String,
    #[ts(optional)]
    pub id: Option<String>,
    #[ts(optional)]
    pub name: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchSettings {
    pub sketch: SketchRef,
    #[ts(optional)]
    pub name: Option<String>,
    #[ts(optional)]
    pub auto_recompute: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AddConstraint {
    pub sketch: SketchRef,
    pub kind: ConstraintKind,
    pub parameters: ConstraintParameters,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AddDimension {
    pub sketch: SketchRef,
    pub kind: DimensionKind,
    pub parameters: DimensionParameters,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateDimension {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display_kind: Option<CircularDimensionKind>,
    #[ts(optional)]
    pub annotation: Option<DimensionAnnotation>,
    pub sketch: SketchRef,
    pub id: String,
    #[ts(optional)]
    pub value: Option<Formula<FormulaUnit>>,
    #[ts(optional)]
    pub mode: Option<DimensionMode>,
    #[ts(optional)]
    pub name: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveSketchItems {
    pub sketch: SketchRef,
    pub ids: Vec<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DragSketchPoint {
    pub sketch: SketchRef,
    pub point: SketchEntityRef,
    pub position: [f64; 2],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DragSketchPointTarget {
    pub point: SketchEntityRef,
    pub position: [f64; 2],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum DragSketchGeometry {
    Point(DragSketchPoint),
    Spline {
        sketch: SketchRef,
        spline: SketchEntityRef,
        points: Vec<DragSketchPointTarget>,
    },
    Curve {
        sketch: SketchRef,
        curve: SketchEntityRef,
        position: [f64; 2],
    },
    Circle {
        sketch: SketchRef,
        circle: SketchEntityRef,
        position: [f64; 2],
    },
    Line {
        sketch: SketchRef,
        line: SketchEntityRef,
        from: [f64; 2],
        to: [f64; 2],
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PointParameters {
    pub position: [f64; 2],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LineParameters {
    pub from: [f64; 2],
    pub to: [f64; 2],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub orientation: Option<LineOrientation>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LineOrientation {
    Horizontal,
    Vertical,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArcParameters {
    pub center: [f64; 2],
    pub radius: f64,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EllipseParameters {
    pub center: [f64; 2],
    pub major: f64,
    pub minor: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub angle: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SlotParameters {
    pub from: [f64; 2],
    pub to: [f64; 2],
    pub radius: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SplineParameters {
    pub points: Vec<[f64; 2]>,
    #[ts(optional)]
    pub degree: Option<usize>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub fit: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub closed: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TextHorizontalAlign {
    #[default]
    Left,
    Center,
    Right,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TextVerticalAlign {
    #[default]
    Baseline,
    Bottom,
    Middle,
    Top,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextParameters {
    pub text: String,
    pub origin: [f64; 2],
    pub size: Formula<LengthUnit>,
    #[ts(optional)]
    pub font_base64: Option<String>,
    #[ts(optional)]
    pub font_index: Option<u32>,
    #[ts(optional)]
    pub font_family: Option<String>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub italic: bool,
    #[ts(optional)]
    pub weight: Option<f32>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub horizontal: TextHorizontalAlign,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub vertical: TextVerticalAlign,
    #[ts(optional)]
    pub guide: Option<SketchEntityRef>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchText {
    pub id: String,
    pub parameters: TextParameters,
    pub geometry: GeometryData,
    pub frame: Option<SketchTextFrame>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) layout: [[f64; 2]; 2],
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) angle: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchTextFrame {
    pub bottom_left: SketchEntityRef,
    pub bottom_right: SketchEntityRef,
    pub top_right: SketchEntityRef,
    pub top_left: SketchEntityRef,
    pub center: SketchEntityRef,
    pub bottom: SketchEntityRef,
    pub right: SketchEntityRef,
    pub top: SketchEntityRef,
    pub left: SketchEntityRef,
    pub diagonal1: SketchEntityRef,
    pub diagonal2: SketchEntityRef,
}

// Missing fields preserve the current value; null explicitly clears an optional font/guide field.
fn text_update_value<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(deserializer).map(Some)
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextUpdateParameters {
    #[ts(optional)]
    pub text: Option<String>,
    #[ts(optional)]
    pub origin: Option<[f64; 2]>,
    #[ts(optional)]
    pub size: Option<Formula<LengthUnit>>,
    #[serde(
        default,
        deserialize_with = "text_update_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub font_base64: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "text_update_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub font_index: Option<Option<u32>>,
    #[serde(
        default,
        deserialize_with = "text_update_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub font_family: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "text_update_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub weight: Option<Option<f32>>,
    #[ts(optional)]
    pub italic: Option<bool>,
    #[ts(optional)]
    pub horizontal: Option<TextHorizontalAlign>,
    #[ts(optional)]
    pub vertical: Option<TextVerticalAlign>,
    #[serde(
        default,
        deserialize_with = "text_update_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub guide: Option<Option<SketchEntityRef>>,
    #[ts(optional)]
    pub construction: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateSketchText {
    pub sketch: SketchRef,
    pub id: String,
    pub parameters: TextUpdateParameters,
    #[ts(optional)]
    pub preview: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExplodeSketchText {
    pub sketch: SketchRef,
    pub id: String,
}

pub fn declarations() -> Vec<String> {
    vec![
        SketchEntityRef::decl(),
        SketchGeometry::decl(),
        SketchEntity::decl(),
        ConstraintKind::decl(),
        ConstraintParameters::decl(),
        SketchConstraint::decl(),
        DimensionKind::decl(),
        DimensionMode::decl(),
        CircularDimensionKind::decl(),
        DimensionAnnotation::decl(),
        AngleBranch::decl(),
        LineDistanceSide::decl(),
        DimensionParameters::decl(),
        SketchDimension::decl(),
        SketchSolveState::decl(),
        SketchSolveStatus::decl(),
        SketchEntityFreedom::decl(),
        SketchState::decl(),
        SketchOffset::decl(),
        SketchOffsetMode::decl(),
        PatternDistanceMode::decl(),
        PatternSideMode::decl(),
        PatternCircularMode::decl(),
        PatternOrientation::decl(),
        PatternSide::decl(),
        PatternDirection::decl(),
        SketchPatternParameters::decl(),
        PatternInstance::decl(),
        SketchPattern::decl(),
        AddSketchPattern::decl(), FitMode::decl(), FitSelection::decl(), FitGeometry::decl(), FitGeometryResult::decl(),
        UpdateSketchPattern::decl(),
        SplineHandleMode::decl(),
        SplineFitPoint::decl(),
        SketchSpline::decl(),
        JoinSplines::decl(),
        SetSplineHandleMode::decl(),
        SketchFind::decl(),
        SketchSettings::decl(),
        AddConstraint::decl(),
        AddDimension::decl(),
        UpdateDimension::decl(),
        RemoveSketchItems::decl(),
        DragSketchPoint::decl(),
        DragSketchPointTarget::decl(),
        DragSketchGeometry::decl(),
        PointParameters::decl(),
        LineOrientation::decl(),
        LineParameters::decl(),
        ArcParameters::decl(),
        EllipseParameters::decl(),
        SlotParameters::decl(),
        SplineParameters::decl(),
        VertexRef::decl(),
        ProjectionSource::decl(),
        SketchProjection::decl(),
        ProjectGeometry::decl(),
        UpdateSketchSupport::decl(),
        TransformSketchGeometry::decl(),
        SetConstruction::decl(),
        TextHorizontalAlign::decl(),
        TextVerticalAlign::decl(),
        TextParameters::decl(),
        SketchText::decl(),
        SketchTextFrame::decl(),
        TextUpdateParameters::decl(),
        UpdateSketchText::decl(),
        ExplodeSketchText::decl(),
        SketchCurveEdit::decl(),
        ModifySketchCurves::decl(),
        SketchEditResult::decl(),
    ]
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FitMode {
    Auto,
    Line,
    Arc,
    Circle,
    Ellipse,
    Spline,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FitSelection {
    All,
    Contour(usize),
    Interval {
        contour: usize,
        from: usize,
        to: usize,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FitGeometry {
    pub sketch: SketchRef,
    pub section: PlaneRef,
    pub selection: FitSelection,
    pub mode: FitMode,
    pub tolerance_mm: f64,
    #[ts(optional)]
    pub tangency: Option<bool>,
    #[ts(optional)]
    pub horizontal_vertical: Option<bool>,
    #[ts(optional)]
    pub fixed: Option<bool>,
    #[ts(optional)]
    pub dimensions: Option<bool>,
    #[ts(optional)]
    pub preview: Option<bool>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FitGeometryResult {
    pub curves: Vec<SketchEntityRef>,
    pub max_deviation_mm: f64,
}
