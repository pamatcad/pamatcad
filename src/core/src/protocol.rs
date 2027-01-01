mod assembly;
pub use assembly::*;
mod material;
pub use material::*;
mod cam;
pub use cam::*;
mod mesh;
pub use mesh::*;
mod placement;
pub use placement::*;
mod parts;
pub use parts::*;
mod construction;
pub use construction::*;
mod timeline;
mod pattern;
pub use pattern::*;
mod fillet;
pub use fillet::*;
mod chamfer;
pub use chamfer::*;
mod measure;
pub use measure::*;
mod shell;
pub use shell::*;
mod boolean;
pub use boolean::*;
mod sheet_metal;
pub use sheet_metal::*;
mod surface;
pub use surface::*;
mod split_body;
pub use split_body::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OffsetFace {
    pub faces: Vec<FaceRef>,
    pub distance: Formula<LengthUnit>,
}

mod helical;
pub use helical::*;
mod sweep;
pub use sweep::*;
mod loft;
pub use loft::*;
mod revolve;
pub use revolve::*;
mod parameters;
mod persistence;
pub use persistence::*;
pub use parameters::*;
pub use timeline::*;
use crate::error::{CoreError, ErrorCode};
pub use crate::sketch::types::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Plane {
    Xy,
    Xz,
    Yz,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaneRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AxisRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct AxisGeometry {
    pub origin: [f64; 3],
    pub direction: [f64; 3],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ConstructionAxis {
    pub reference: AxisRef,
    pub name: String,
    pub geometry: AxisGeometry,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Axes {
    pub x: AxisRef,
    pub y: AxisRef,
    pub z: AxisRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LineRef {
    pub scene_id: String,
    pub sketch_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegionRef {
    pub scene_id: String,
    pub sketch_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
pub struct PlaneFrame {
    pub origin: [f64; 3],
    pub u: [f64; 3],
    pub v: [f64; 3],
    pub normal: [f64; 3],
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct SketchRegionProxy {
    pub region: RegionRef,
    pub boundary: Vec<[f64; 3]>,
    pub holes: Vec<Vec<[f64; 3]>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct IntersectionSource {
    pub sketch: SketchRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub curves: Option<Vec<SketchEntityRef>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct IntersectSketch {
    pub first: IntersectionSource,
    pub second: IntersectionSource,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct SketchProxy {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub spatial: Option<bool>,
    pub sketch: SketchRef,
    pub frame: PlaneFrame,
    pub regions: Option<Vec<SketchRegionProxy>>,
    #[serde(rename = "retainedRegions", skip_serializing_if = "Option::is_none")]
    #[ts(rename = "retainedRegions", optional)]
    pub retained_regions: Option<Vec<SketchRegionProxy>>,
    pub curves: Vec<SketchCurveProxy>,
    pub points: Vec<SketchPointProxy>,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct SketchCurveProxy {
    pub entity: SketchEntityRef,
    pub points: Vec<[f64; 3]>,
    pub construction: bool,
    pub projected: bool,
}
#[derive(Debug, Clone, Serialize, TS)]
pub struct SketchPointProxy {
    pub entity: SketchEntityRef,
    pub position: [f64; 3],
    pub construction: bool,
    pub projected: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BodyRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FaceRole {
    EndCap1,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FaceOrigin {
    pub feature: String,
    pub role: FaceRole,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum FaceRef {
    Named {
        scene_id: String,
        body_id: String,
        face_key: String,
    },
    Origin {
        scene_id: String,
        body_id: String,
        origin: FaceOrigin,
    },
    Selected {
        scene_id: String,
        body_id: String,
        face_id: usize,
    },
}

impl FaceRef {
    pub(crate) fn scene_id(&self) -> &str {
        match self {
            Self::Named { scene_id, .. } | Self::Origin { scene_id, .. } | Self::Selected { scene_id, .. } => scene_id,
        }
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum SketchSupport {
    Plane(PlaneRef),
    Face(FaceRef),
}

impl SketchSupport {
    pub fn scene_id(&self) -> &str {
        match self {
            Self::Plane(p) => &p.scene_id,
            Self::Face(face) => face.scene_id(),
        }
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Planes {
    pub xy: PlaneRef,
    pub xz: PlaneRef,
    pub yz: PlaneRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct BuiltinConstruction {
    pub planes: Planes,
    pub axes: Axes,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Construction {
    pub builtin: BuiltinConstruction,
    pub axes: Vec<ConstructionAxis>,
    pub planes: Vec<ConstructionPlane>,
    pub points: Vec<ConstructionPoint>,
    #[serde(default)] pub helices: Vec<ConstructionHelix>,
    #[serde(default,rename="threadAnnotations")]
    #[ts(rename="threadAnnotations")]
    pub thread_annotations: Vec<ThreadAnnotation>,
    #[serde(rename="planeDisplays", default)]
    #[ts(rename="planeDisplays")]
    pub plane_displays: std::collections::BTreeMap<String, PlaneDisplay>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SceneData {
    pub id: String,
    pub name: Option<String>,
    #[serde(default)]
    pub units: SceneUnits,
    pub construction: Construction,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum FormulaDimension {
    Length,
    Angle,
    Scalar,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ScalarUnit {
    Scalar,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum LengthUnit {
    #[default]
    Mm,
    Cm,
    M,
    In,
    Ft,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum AngleUnit {
    #[default]
    Deg,
    Rad,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum WeightUnit {
    #[default]
    G,
    Kg,
    Lb,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum FormulaUnit {
    Length(LengthUnit),
    Angle(AngleUnit),
    Scalar(ScalarUnit),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(default, deny_unknown_fields)]
pub struct SceneUnits {
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub currency: Option<Currency>,
    pub length: LengthUnit,
    pub angle: AngleUnit,
    #[ts(optional, as = "Option<_>")]
    pub weight: WeightUnit,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FormulaQuantity<U> {
    pub value: f64,
    pub unit: U,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvaluatedFormula<U> {
    pub expression: String,
    pub dimension: FormulaDimension,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub implicit_unit: Option<U>,
    pub computed: FormulaQuantity<U>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub references: Vec<FormulaReference>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum Formula<U> {
    Number(f64),
    Expression(String),
    Evaluated(EvaluatedFormula<U>),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvaluateFormula {
    pub scene_id: String,
    pub expression: Formula<FormulaUnit>,
    pub expected_dimension: FormulaDimension,
    #[ts(optional)]
    pub unit: Option<FormulaUnit>,
    #[ts(optional)]
    pub sketch: Option<SketchRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SketchData {
    #[serde(default, skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub owner_part: Option<String>,
    pub id: String,
    pub scene_id: String,
    pub plane: SketchSupport,
    pub completed: bool,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct RectangleData {
    pub id: String,
    pub lines: Vec<LineRef>,
    pub points: Vec<SketchEntityRef>,
    pub curves: Vec<SketchEntityRef>,
    pub constraints: Vec<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RectangleParameters {
    pub from: [f64; 2],
    pub to: [f64; 2],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub centered: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub angle: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CircleParameters {
    pub center: [f64; 2],
    pub diameter: f64,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub construction: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct CircleData {
    pub id: String,
    pub points: Vec<SketchEntityRef>,
    pub curves: Vec<SketchEntityRef>,
    pub constraints: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum PrimitiveData {
    Rectangle(RectangleData),
    Circle(CircleData),
    Geometry(GeometryData),
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct GeometryData {
    pub id: String,
    pub points: Vec<SketchEntityRef>,
    pub curves: Vec<SketchEntityRef>,
    pub constraints: Vec<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    content = "parameters",
    rename_all = "lowercase",
    deny_unknown_fields
)]
pub enum Primitive {
    Rectangle(RectangleParameters),
    Circle(CircleParameters),
    Point(PointParameters),
    Line(LineParameters),
    Arc(ArcParameters),
    Ellipse(EllipseParameters),
    Slot(SlotParameters),
    Spline(SplineParameters),
    Text(TextParameters),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtrudeMode {
    NewBody,
    Cut,
    Join,
    Intersect,
    Auto,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtrudeType {
    #[default]
    OneSide,
    TwoSides,
    Symmetric,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ObjectExtent {
    Closest,
    Touch,
    Intersect,
    Farthest,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExtrudeStart {
    ProfilePlane,
    Offset { offset: Formula<LengthUnit> },
    Object { face: FaceRef },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExtrudeExtent {
    Length,
    ThroughAll,
    ToObject {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        body: Option<BodyRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        face: Option<FaceRef>,
        extent: ObjectExtent,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymmetricLength {
    Total,
    Half,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtrudeDirection {
    Positive,
    Negative,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtrudeParameters {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub length1: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub length2: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub r#type: Option<ExtrudeType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start: Option<ExtrudeStart>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extent1: Option<ExtrudeExtent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extent2: Option<ExtrudeExtent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub direction: Option<ExtrudeDirection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub orient_to_object: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub symmetric_length: Option<SymmetricLength>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub taper_angle1: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub taper_angle2: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<ExtrudeMode>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum Profiles {
    Single(RegionRef),
    Multiple(Vec<RegionRef>),
    Face(FaceRef),
    Faces(Vec<FaceRef>),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum ProfileRef {
    Region(RegionRef),
    Face(FaceRef),
}

impl ProfileRef {
    pub(crate) fn scene_id(&self) -> &str {
        match self {
            Self::Region(r) => &r.scene_id,
            Self::Face(f) => f.scene_id(),
        }
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "role", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExtrudeFaceSelector {
    StartCap,
    EndCap1,
    EndCap2,
    SideFaces1 {
        #[ts(optional)]
        edge: Option<LineRef>,
    },
    SideFaces2 {
        #[ts(optional)]
        edge: Option<LineRef>,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExtrudeFaceQuery {
    pub feature: String,
    pub profile: ProfileRef,
    pub selector: ExtrudeFaceSelector,
}

impl Profiles {
    pub fn regions(&self) -> &[RegionRef] {
        match self {
            Self::Single(region) => std::slice::from_ref(region),
            Self::Multiple(regions) => regions,
            Self::Face(_) | Self::Faces(_) => &[],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExtrudeInputs {
    pub profile: Profiles,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Operation {
    Helix { inputs: Box<Helix>, #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")] points: Vec<[f64;3]> },
    Coil { inputs: Box<Coil> },
    Thread { inputs: Box<Thread>, #[serde(skip_serializing_if="Option::is_none")] #[ts(optional)] section:Option<ThreadSection> },
    #[serde(rename = "intersectSketch")]
    IntersectSketch {
        inputs: Box<IntersectSketch>,
    },
    Remove { target: RemoveTarget, objects: Vec<String> },
    #[serde(rename="assemblyConnector")]
    AssemblyConnector { inputs: Box<AssemblyConnector>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyJoint")]
    AssemblyJoint { inputs: Box<AssemblyJoint>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyConstraint")]
    AssemblyConstraint { inputs: Box<AssemblyConstraint>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyRigidGroup")]
    AssemblyRigidGroup { inputs: Box<AssemblyRigidGroup>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyMotionLink")]
    AssemblyMotionLink { inputs: Box<AssemblyMotionLink>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyGuidedChain")]
    AssemblyGuidedChain { inputs: Box<AssemblyGuidedChain>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyFlexibility")]
    AssemblyFlexibility { inputs: Box<AssemblyFlexibility>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyPosition")]
    AssemblyPosition { inputs: Box<AssemblyPosition>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyMove")]
    AssemblyMove { inputs: Box<AssemblyMove>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    #[serde(rename="assemblyDrive")]
    AssemblyDrive { inputs: Box<AssemblyDrive>, #[serde(default, skip_serializing_if="Option::is_none")] #[ts(optional)] result: Option<Box<AssemblyResult>> },
    Part { inputs: PartCommand, #[serde(default,skip_serializing_if="Option::is_none")] #[ts(optional)] assembly:Option<Box<AssemblyResult>> },
    #[serde(rename = "importSolid")]
    ImportSolid { inputs: ImportSolidInputs },
    #[serde(rename="meshImport")]
    MeshImport { inputs: MeshImport, resolved: Option<PlacementMatrix> },
    #[serde(rename="meshMove")]
    MeshMove { inputs: MeshMove, resolved: Option<PlacementMatrix> },
    #[serde(rename="cutWithPins")]
    CutWithPins { inputs: CutWithPins, depth: Option<f64> },
    #[serde(rename="membraneSlot")]
    MembraneSlot {
        inputs: MembraneSlot,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        warning: Option<String>,
    },
    #[serde(rename="branchedSlot")]
    BranchedSlot {
        inputs: BranchedSlot,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        warning: Option<String>,
    },
    #[serde(rename="membraneBottom")]
    MembraneBottom {
        inputs: MembraneBottom,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<Vec<ConstructionGuide>>,
    },
    #[serde(rename="branchedBottom")]
    BranchedBottom {
        inputs: BranchedBottom,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<Vec<ConstructionGuide>>,
    },
    #[serde(rename="membraneSide")]
    MembraneSide {
        inputs: MembraneSide,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<Vec<ConstructionGuide>>,
    },
    #[serde(rename="branchedSide")]
    BranchedSide {
        inputs: BranchedSide,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<Vec<ConstructionGuide>>,
    },
    #[serde(rename="meshTessellate")]
    MeshTessellate { inputs: MeshTessellate },
    #[serde(rename="meshPointsToPlane")]
    MeshPointsToPlane { inputs: MeshPointsToPlane, resolved: Option<PlaneFrame>, display: Option<PlaneDisplay> },
    #[serde(rename="meshPointsToPerpendicularPlane")]
    MeshPointsToPerpendicularPlane { inputs: MeshPointsToPerpendicularPlane, resolved: Option<PlaneFrame>, display: Option<PlaneDisplay> },
    #[serde(rename="meshPointsToParallelPlane")]
    MeshPointsToParallelPlane { inputs: MeshPointsToParallelPlane, resolved: Option<PlaneFrame>, display: Option<PlaneDisplay> },
    #[serde(rename="meshCrossSections")]
    MeshCrossSections { inputs: MeshCrossSections, resolved: Vec<FittedPlane> },
    #[serde(rename="meshParallelPlanes")]
    MeshParallelPlanes { inputs: MeshParallelPlanes, resolved: Vec<FittedPlane> },
    #[serde(rename="meshGenerateRegions")]
    MeshGenerateRegions { inputs: MeshGenerateRegions },
    #[serde(rename="meshRegenerateRegions")]
    MeshRegenerateRegions { inputs: MeshRegenerateRegions },
    #[serde(rename="meshCombineRegions")]
    MeshCombineRegions { inputs: MeshCombineRegions },
    #[serde(rename="meshSplitRegion")]
    MeshSplitRegion { inputs: MeshSplitRegion },
    #[serde(rename="meshCreateRegion")]
    MeshCreateRegion { inputs: MeshCreateRegion },
    #[serde(rename="meshReassignTriangles")]
    MeshReassignTriangles { inputs: MeshReassignTriangles },
    #[serde(rename="meshAssignSurface")]
    MeshAssignSurface { inputs: MeshAssignSurface },
    #[serde(rename="meshRefitRegions")]
    MeshRefitRegions { inputs: MeshRefitRegions },
    #[serde(rename="meshRemoveRegions")]
    MeshRemoveRegions { inputs: MeshRemoveRegions },
    #[serde(rename="meshRegions")]
    MeshRegions { inputs: MeshRegions },
    #[serde(rename="meshScale")]
    MeshScale {
        inputs: MeshScale,
        resolved: Option<PlacementMatrix>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<MeshScaleGuide>,
    },
    #[serde(rename="meshCalibrate")]
    MeshCalibrate { inputs: MeshCalibrate, resolved: Option<PlacementMatrix> },
    #[serde(rename="meshOrient")]
    MeshOrient { inputs: MeshOrient, resolved: Option<PlacementMatrix>, planes: Vec<FittedPlane> },
    #[serde(rename="meshSimplify")]
    MeshSimplify { inputs: MeshSimplify, diagnostics: Option<[MeshDiagnostics; 2]> },
    Align {
        inputs: Box<SolidAlign>,
        #[serde(default,skip_serializing_if="Option::is_none")] #[ts(optional)] assembly:Option<Box<AssemblyResult>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        resolved: Option<PlacementMatrix>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        guide: Option<AlignGuide>,
        #[serde(default, rename = "outputKeys")] #[ts(rename = "outputKeys")] output_keys: Vec<String>,
        #[serde(default, rename = "faceOrigins")] #[ts(rename = "faceOrigins")] face_origins: Vec<String>,
    },
    Move {
        inputs: SolidMove,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        resolved: Option<PlacementMatrix>,
        #[serde(default, rename = "outputKeys")] #[ts(rename = "outputKeys")] output_keys: Vec<String>,
        #[serde(default, rename = "faceOrigins")] #[ts(rename = "faceOrigins")] face_origins: Vec<String>,
    },
    Mirror {
        inputs: SolidMirror,
        #[serde(default, rename = "outputKeys")] #[ts(rename = "outputKeys")] output_keys: Vec<String>,
        #[serde(default, rename = "faceOrigins")] #[ts(rename = "faceOrigins")] face_origins: Vec<String>,
    },
    Pattern { parameters: Box<SolidPattern>,
        #[serde(default, rename = "outputKeys")] #[ts(rename = "outputKeys")] output_keys: Vec<String>,
        #[serde(default, rename = "faceOrigins")] #[ts(rename = "faceOrigins")] face_origins: Vec<String> },
    Loft { inputs: Box<Loft>, connections: Vec<Vec<LoftConnection>>,
        #[serde(rename = "resolvedMode", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedMode")] resolved_mode: Option<ExtrudeMode> },
    Sweep { inputs: SweepInputs, parameters: Box<SweepParameters>,
        #[serde(rename = "resolvedMode", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedMode")] resolved_mode: Option<ExtrudeMode> },
    Fillet { inputs: FilletInputs, parameters: Box<FilletParameters> },
    Shell { inputs: Box<Shell> },
    #[serde(rename = "offsetFace")]
    OffsetFace { inputs: Box<OffsetFace> },
    #[serde(rename="meshFitFlatSurface")]
    MeshFitFlatSurface { inputs: Box<MeshFitFlatSurface> },
    #[serde(rename="meshFitCurvedSurface")]
    MeshFitCurvedSurface { inputs: Box<CurvedSurfaceInputs> },
    #[serde(rename="baseFlange")]
    BaseFlange { inputs: Box<BaseFlange> },
    #[serde(rename="edgeFlange")]
    EdgeFlange { inputs: Box<EdgeFlange> },
    #[serde(rename="bend")]
    Bend { inputs: Box<Bend> },
    #[serde(rename="convertToSolid")]
    ConvertToSolid { inputs: Box<ConvertToSolid> },
    #[serde(rename="cutout")]
    Cutout { inputs: Box<Cutout> },
    #[serde(rename="sheetHole")]
    SheetHole { inputs: Box<SheetHole> },
    #[serde(rename="sheetSlot")]
    SheetSlot { inputs: Box<SheetSlot> },
    #[serde(rename="punch")]
    Punch { inputs: Box<Punch> },
    #[serde(rename="sheetRectangularPattern")]
    SheetRectangularPattern { inputs: Box<SheetRectangularPattern> },
    #[serde(rename="sheetCircularPattern")]
    SheetCircularPattern { inputs: Box<SheetCircularPattern> },
    #[serde(rename="sheetMirror")]
    SheetMirror { inputs: Box<SheetMirror> },
    #[serde(rename="unfold")]
    Unfold { inputs: Box<Unfold> },
    #[serde(rename="refold")]
    Refold { inputs: Box<Refold> },
    #[serde(rename="surfacePatch")]
    SurfacePatch { inputs: Box<SurfacePatch> },
    #[serde(rename="surfaceExtrude")]
    SurfaceExtrude { inputs: Box<SurfaceExtrude> },
    #[serde(rename="surfaceSweep")]
    SurfaceSweep { inputs: Box<SurfaceSweep> },
    #[serde(rename="surfaceRevolve")]
    SurfaceRevolve {
        inputs: Box<SurfaceRevolve>,
        #[serde(rename = "resolvedAngle", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedAngle")]
        resolved_angle: Option<f64>,
        #[serde(rename = "resolvedAxis", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedAxis")]
        resolved_axis: Option<AxisGeometry>,
    },
    #[serde(rename="surfaceLoft")]
    SurfaceLoft {
        inputs: Box<SurfaceLoft>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        connections: Vec<Vec<LoftConnection>>,
    },
    #[serde(rename="surfaceTrim")]
    SurfaceTrim { inputs: Box<SurfaceTrim> },
    #[serde(rename="surfaceStitch")]
    SurfaceStitch { inputs: Box<SurfaceStitch> },
    #[serde(rename="surfaceUnstitch")]
    SurfaceUnstitch { inputs: Box<SurfaceUnstitch> },
    #[serde(rename="surfaceMoveFaces")]
    SurfaceMoveFaces { inputs: Box<SurfaceMoveFaces> },
    #[serde(rename="surfaceDeleteFaces")]
    SurfaceDeleteFaces { inputs: Box<SurfaceDeleteFaces> },
    #[serde(rename="surfaceReverseNormals")]
    SurfaceReverseNormals { inputs: Box<SurfaceReverseNormals> },
    #[serde(rename="surfaceExtend")]
    SurfaceExtend { inputs: Box<SurfaceExtend> },
    #[serde(rename="surfaceCutByPlane")]
    SurfaceCutByPlane { inputs: Box<SurfaceCutByPlane> },
    #[serde(rename="surfaceEditControlPoints")]
    SurfaceEditControlPoints { inputs: Box<SurfaceEditControlPoints> },
    #[serde(rename="surfaceImport")]
    SurfaceImport { inputs: Box<SurfaceImport> },
    #[serde(rename = "splitBody")]
    SplitBody { inputs: Box<SplitBody> },
    Boolean { inputs: Box<SolidBoolean> },
    Chamfer { inputs: ChamferInputs, parameters: Box<ChamferParameters> },
    Construction { definition: Box<ConstructionDefinition>, resolved: Option<ConstructionGeometry>, guide: Option<ConstructionGuide> },
    Revolve {
        inputs: RevolveInputs,
        parameters: Box<RevolveParameters>,
        #[serde(rename = "resolvedMode", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedMode")]
        resolved_mode: Option<ExtrudeMode>,
        #[serde(rename = "resolvedAngle", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedAngle")]
        resolved_angle: Option<f64>,
        #[serde(rename = "resolvedAxis", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedAxis")]
        resolved_axis: Option<AxisGeometry>,
    },
    Extrude {
        inputs: ExtrudeInputs,
        parameters: Box<ExtrudeParameters>,
        #[serde(rename = "resolvedMode", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "resolvedMode")]
        resolved_mode: Option<ExtrudeMode>,
    },
}

impl Operation {
    pub(crate) fn copy_keys(&self) -> Option<&[String]> {
        match self {
            Self::Pattern { output_keys, .. } | Self::Align { output_keys, .. } | Self::Move { output_keys, .. } | Self::Mirror { output_keys, .. } => Some(output_keys),
            _ => None,
        }
    }

    pub(crate) fn copy_keys_mut(&mut self) -> Option<&mut Vec<String>> {
        match self {
            Self::Pattern { output_keys, .. } | Self::Align { output_keys, .. } | Self::Move { output_keys, .. } | Self::Mirror { output_keys, .. } => Some(output_keys),
            _ => None,
        }
    }

    pub(crate) fn can_edit_as(&self, replacement: &Self) -> bool {
        if let (Self::MeshFitCurvedSurface { inputs: a }, Self::MeshFitCurvedSurface { inputs: b }) = (self, replacement) {
            return std::mem::discriminant(a.as_ref()) == std::mem::discriminant(b.as_ref());
        }
        // An older combined entry can be edited with its corresponding dedicated tool.
        if let Self::MeshRegions { inputs } = self {
            return match replacement {
                Self::MeshRegions { .. } => true,
                Self::MeshGenerateRegions { .. } => inputs.action == RegionAction::Generate && inputs.regions.is_empty(),
                Self::MeshRegenerateRegions { .. } => inputs.action == RegionAction::Generate && !inputs.regions.is_empty(),
                Self::MeshCombineRegions { .. } => inputs.action == RegionAction::Combine,
                Self::MeshSplitRegion { .. } => inputs.action == RegionAction::Split,
                Self::MeshCreateRegion { .. } => inputs.action == RegionAction::Create,
                Self::MeshReassignTriangles { .. } => inputs.action == RegionAction::Reassign,
                Self::MeshAssignSurface { .. } => inputs.action == RegionAction::Assign,
                Self::MeshRefitRegions { .. } => inputs.action == RegionAction::Refit,
                _ => false,
            };
        }
        if let Self::Pattern { parameters, .. } = self {
            if let SolidPatternLayout::Transform { transform, .. } = &parameters.layout {
                return matches!((transform, replacement),
                    (SpatialTransform::Move { .. }, Self::Move { .. }) |
                    (SpatialTransform::Mirror { .. }, Self::Mirror { .. }));
            }
        }
        std::mem::discriminant(self) == std::mem::discriminant(replacement)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    #[serde(default, skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub owner_part: Option<String>,
    pub id: String,
    pub operation: Operation,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub new_meshes: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub affected_meshes: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub new_surfaces: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub affected_surfaces: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub removed_surfaces: Vec<BodyRef>,
    pub new_solids: Vec<BodyRef>,
    pub affected_solids: Vec<BodyRef>,
    #[serde(default)]
    pub removed_solids: Vec<BodyRef>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FeaturePreview {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fit_draft: Option<GuideDraft>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_point_error_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fit_diagnostics: Option<FitDiagnostics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub control_net: Option<SurfaceNetInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bend_handle: Option<PlaneFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extend_handle: Option<AxisGeometry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extend_edges: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub helical_guide: Option<HelicalGuide>,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub pin_seam: Option<Vec<[f64;3]>>,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub pin_guide: Option<ConstructionGuide>,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub pin_mesh: Option<Vec<PinMeshPreview>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sketch: Option<SketchProxy>,
    pub operation: Operation,
    pub revision: String,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub new_meshes: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub affected_meshes: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub new_surfaces: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub affected_surfaces: Vec<BodyRef>,
    #[serde(default,skip_serializing_if="Vec::is_empty")] #[ts(optional,as="Option<_>")]
    pub removed_surfaces: Vec<BodyRef>,
    pub new_solids: Vec<BodyRef>,
    pub new_solid_properties: Vec<BodyProperties>,
    pub affected_solids: Vec<BodyRef>,
    pub removed_solids: Vec<BodyRef>,
}

#[derive(Debug, Serialize, TS)]
#[serde(untagged)]
pub enum FeatureResult {
    Feature(Feature),
    Preview(FeaturePreview),
}

// Existing Rust and SDK clients can keep their operation-specific type names.
pub type ExtrudeFeature = Feature;
pub type ExtrudePreview = FeaturePreview;
pub type ExtrudeResult = FeatureResult;
pub type LoftResult = FeatureResult;
pub type SweepResult = FeatureResult;
pub type RevolveResult = FeatureResult;
pub type FilletResult = FeatureResult;
pub type ShellResult = FeatureResult;
pub type OffsetFaceResult = FeatureResult;
pub type ChamferResult = FeatureResult;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ImportSolidFormat {
    Step,
    Brep,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportSolid {
    pub scene_id: String,
    pub filename: String,
    pub format: ImportSolidFormat,
    pub base64: String,
    #[ts(optional)]
    pub source_unit: Option<LengthUnit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportSolidInputs {
    pub scene_id: String,
    pub filename: String,
    pub format: ImportSolidFormat,
    pub asset: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source_unit: Option<LengthUnit>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) source: Option<std::sync::Arc<[u8]>>,
}

impl ImportSolidInputs {
    pub(crate) fn archive_path(&self) -> String {
        let extension = match self.format {
            ImportSolidFormat::Step => "step",
            ImportSolidFormat::Brep => "brep",
        };
        format!("imports/{}.{}", self.asset, extension)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TimelineEntry {
    Helix { id:String }, Coil { id:String }, Thread { id:String },
    #[serde(rename = "intersectSketch")]
    IntersectSketch { id: String },
    Remove { id: String, target: RemoveTarget },
    Align { id: String },
    Move { id: String },
    Mirror { id: String },
    #[serde(rename="assemblyConnector")]
    AssemblyConnector { id: String },
    #[serde(rename="assemblyJoint")]
    AssemblyJoint { id: String },
    #[serde(rename="assemblyConstraint")]
    AssemblyConstraint { id: String },
    #[serde(rename="assemblyRigidGroup")]
    AssemblyRigidGroup { id: String },
    #[serde(rename="assemblyMotionLink")]
    AssemblyMotionLink { id: String },
    #[serde(rename="assemblyGuidedChain")]
    AssemblyGuidedChain { id: String },
    #[serde(rename="assemblyFlexibility")]
    AssemblyFlexibility { id: String },
    #[serde(rename="assemblyPosition")]
    AssemblyPosition { id: String },
    #[serde(rename="assemblyMove")]
    AssemblyMove { id: String },
    #[serde(rename="assemblyDrive")]
    AssemblyDrive { id: String },
    Part { id: String },
    #[serde(rename = "importSolid")]
    ImportSolid { id: String },
    #[serde(rename="meshImport")] MeshImport {id:String},
    #[serde(rename="meshMove")] MeshMove {id:String},
    #[serde(rename="meshPointsToPlane")] MeshPointsToPlane {id:String},
    #[serde(rename="meshPointsToPerpendicularPlane")] MeshPointsToPerpendicularPlane {id:String},
    #[serde(rename="meshPointsToParallelPlane")] MeshPointsToParallelPlane {id:String},
    #[serde(rename="meshCrossSections")] MeshCrossSections {id:String},
    #[serde(rename="meshParallelPlanes")] MeshParallelPlanes {id:String},
    #[serde(rename="meshGenerateRegions")] MeshGenerateRegions {id:String},
    #[serde(rename="meshRegenerateRegions")] MeshRegenerateRegions {id:String},
    #[serde(rename="meshCombineRegions")] MeshCombineRegions {id:String},
    #[serde(rename="meshSplitRegion")] MeshSplitRegion {id:String},
    #[serde(rename="meshCreateRegion")] MeshCreateRegion {id:String},
    #[serde(rename="meshReassignTriangles")] MeshReassignTriangles {id:String},
    #[serde(rename="meshAssignSurface")] MeshAssignSurface {id:String},
    #[serde(rename="meshRefitRegions")] MeshRefitRegions {id:String},
    #[serde(rename="meshRemoveRegions")] MeshRemoveRegions {id:String},
    #[serde(rename="meshRegions")] MeshRegions {id:String},
    #[serde(rename="meshSimplify")] MeshSimplify {id:String},
    #[serde(rename="meshOrient")] MeshOrient {id:String},
    #[serde(rename="meshCalibrate")] MeshCalibrate {id:String},
    #[serde(rename="meshScale")] MeshScale {id:String},
    #[serde(rename="cutWithPins")] CutWithPins {id:String},
    #[serde(rename="membraneSlot")] MembraneSlot {id:String},
    #[serde(rename="branchedSlot")] BranchedSlot {id:String},
    #[serde(rename="membraneBottom")] MembraneBottom {id:String},
    #[serde(rename="branchedBottom")] BranchedBottom {id:String},
    #[serde(rename="membraneSide")] MembraneSide {id:String},
    #[serde(rename="branchedSide")] BranchedSide {id:String},
    #[serde(rename="meshTessellate")] MeshTessellate {id:String},
    Pattern { id: String },
    Sketch { id: String },
    Extrude { id: String },
    Loft { id: String },
    Sweep { id: String },
    Revolve { id: String },
    Fillet { id: String },
    Chamfer { id: String },
    Shell { id: String },
    #[serde(rename = "offsetFace")]
    OffsetFace { id: String },
    #[serde(rename="meshFitFlatSurface")]
    MeshFitFlatSurface { id: String },
    #[serde(rename="meshFitCurvedSurface")]
    MeshFitCurvedSurface { id: String },
    #[serde(rename="baseFlange")]
    BaseFlange { id: String },
    #[serde(rename="edgeFlange")]
    EdgeFlange { id: String },
    #[serde(rename="bend")]
    Bend { id: String },
    #[serde(rename="convertToSolid")]
    ConvertToSolid { id: String },
    #[serde(rename="cutout")]
    Cutout { id: String },
    #[serde(rename="sheetHole")]
    SheetHole { id: String },
    #[serde(rename="sheetSlot")]
    SheetSlot { id: String },
    #[serde(rename="punch")]
    Punch { id: String },
    #[serde(rename="sheetRectangularPattern")]
    SheetRectangularPattern { id: String },
    #[serde(rename="sheetCircularPattern")]
    SheetCircularPattern { id: String },
    #[serde(rename="sheetMirror")]
    SheetMirror { id: String },
    #[serde(rename="unfold")]
    Unfold { id: String },
    #[serde(rename="refold")]
    Refold { id: String },
    #[serde(rename="surfacePatch")]
    SurfacePatch { id: String },
    #[serde(rename="surfaceExtrude")]
    SurfaceExtrude { id: String },
    #[serde(rename="surfaceSweep")]
    SurfaceSweep { id: String },
    #[serde(rename="surfaceRevolve")]
    SurfaceRevolve { id: String },
    #[serde(rename="surfaceLoft")]
    SurfaceLoft { id: String },
    #[serde(rename="surfaceTrim")]
    SurfaceTrim { id: String },
    #[serde(rename="surfaceStitch")]
    SurfaceStitch { id: String },
    #[serde(rename="surfaceUnstitch")]
    SurfaceUnstitch { id: String },
    #[serde(rename="surfaceMoveFaces")]
    SurfaceMoveFaces { id: String },
    #[serde(rename="surfaceDeleteFaces")]
    SurfaceDeleteFaces { id: String },
    #[serde(rename="surfaceReverseNormals")]
    SurfaceReverseNormals { id: String },
    #[serde(rename="surfaceExtend")]
    SurfaceExtend { id: String },
    #[serde(rename="surfaceCutByPlane")]
    SurfaceCutByPlane { id: String },
    #[serde(rename="surfaceEditControlPoints")]
    SurfaceEditControlPoints { id: String },
    #[serde(rename="surfaceImport")]
    SurfaceImport { id: String },
    #[serde(rename = "splitBody")]
    SplitBody { id: String },
    Boolean { id: String },
    Branch { id: String },
    Construction { id: String, kind: ConstructionKind },
}

impl TimelineEntry {
    pub(crate) fn id(&self) -> &str {
        match self { Self::IntersectSketch {id} | Self::Remove {id,..} | Self::AssemblyConnector {id} | Self::AssemblyJoint {id} | Self::AssemblyConstraint {id} | Self::AssemblyRigidGroup {id} | Self::AssemblyMotionLink {id} | Self::AssemblyGuidedChain {id} | Self::AssemblyFlexibility {id} | Self::AssemblyPosition {id} | Self::AssemblyMove {id} | Self::AssemblyDrive {id} | Self::Part {id} | Self::MeshImport {id} | Self::MeshMove {id} | Self::MeshPointsToPlane {id} | Self::MeshPointsToPerpendicularPlane {id} | Self::MeshPointsToParallelPlane {id} | Self::MeshCrossSections {id} | Self::MeshParallelPlanes {id} | Self::MeshRegions {id}
            | Self::MeshGenerateRegions {id}
            | Self::MeshRegenerateRegions {id}
            | Self::MeshCombineRegions {id}
            | Self::MeshSplitRegion {id}
            | Self::MeshCreateRegion {id}
            | Self::MeshReassignTriangles {id}
            | Self::MeshAssignSurface {id}
            | Self::MeshRefitRegions {id}
            | Self::MeshRemoveRegions {id} | Self::MeshScale {id} | Self::MeshCalibrate {id} | Self::MeshOrient {id} | Self::MeshSimplify {id} | Self::CutWithPins {id} | Self::MembraneSlot {id} | Self::BranchedSlot {id} | Self::MembraneBottom {id} | Self::BranchedBottom {id} | Self::MembraneSide {id} | Self::BranchedSide {id} | Self::MeshTessellate {id} | Self::ImportSolid {id} | Self::Pattern {id} | Self::Align {id} | Self::Move {id} | Self::Mirror {id} | Self::Sketch {id} | Self::Extrude {id} | Self::Loft {id} | Self::Helix {id} | Self::Coil {id} | Self::Thread {id} | Self::Sweep {id} | Self::Revolve {id} | Self::Fillet {id} | Self::Shell {id} | Self::OffsetFace {id} | Self::MeshFitFlatSurface {id} | Self::MeshFitCurvedSurface {id} | Self::BaseFlange {id} | Self::EdgeFlange {id} | Self::Bend {id} | Self::Cutout {id} | Self::SheetHole {id} | Self::SheetSlot {id} | Self::Punch {id} | Self::SheetRectangularPattern {id} | Self::SheetCircularPattern {id} | Self::SheetMirror {id} | Self::Unfold {id} | Self::Refold {id} | Self::ConvertToSolid {id} | Self::SurfacePatch {id} | Self::SurfaceExtrude {id} | Self::SurfaceSweep {id} | Self::SurfaceRevolve {id} | Self::SurfaceLoft {id} | Self::SurfaceTrim {id} | Self::SurfaceStitch {id} | Self::SurfaceUnstitch {id} | Self::SurfaceMoveFaces {id} | Self::SurfaceDeleteFaces {id} | Self::SurfaceReverseNormals {id} | Self::SurfaceExtend {id} | Self::SurfaceCutByPlane {id} | Self::SurfaceEditControlPoints {id} | Self::SurfaceImport {id} | Self::SplitBody {id} | Self::Boolean {id} | Self::Chamfer {id} | Self::Branch {id} | Self::Construction {id,..} => id }
    }
}

impl Feature {
    pub(crate) fn timeline_entry(&self) -> TimelineEntry {
        match self.operation {
            Operation::Remove {ref target,..} => TimelineEntry::Remove {id:self.id.clone(), target:target.clone()},
            Operation::MeshImport { .. } => TimelineEntry::MeshImport { id:self.id.clone() },
            Operation::MeshMove { .. } => TimelineEntry::MeshMove { id:self.id.clone() },
            Operation::MeshPointsToPlane { .. } => TimelineEntry::MeshPointsToPlane { id:self.id.clone() },
            Operation::MeshPointsToPerpendicularPlane { .. } => TimelineEntry::MeshPointsToPerpendicularPlane { id:self.id.clone() },
            Operation::MeshPointsToParallelPlane { .. } => TimelineEntry::MeshPointsToParallelPlane { id:self.id.clone() },
            Operation::MeshCrossSections { .. } => TimelineEntry::MeshCrossSections { id:self.id.clone() },
            Operation::MeshParallelPlanes { .. } => TimelineEntry::MeshParallelPlanes { id:self.id.clone() },
            Operation::MeshGenerateRegions { .. } => TimelineEntry::MeshGenerateRegions { id:self.id.clone() },
            Operation::MeshRegenerateRegions { .. } => TimelineEntry::MeshRegenerateRegions { id:self.id.clone() },
            Operation::MeshCombineRegions { .. } => TimelineEntry::MeshCombineRegions { id:self.id.clone() },
            Operation::MeshSplitRegion { .. } => TimelineEntry::MeshSplitRegion { id:self.id.clone() },
            Operation::MeshCreateRegion { .. } => TimelineEntry::MeshCreateRegion { id:self.id.clone() },
            Operation::MeshReassignTriangles { .. } => TimelineEntry::MeshReassignTriangles { id:self.id.clone() },
            Operation::MeshAssignSurface { .. } => TimelineEntry::MeshAssignSurface { id:self.id.clone() },
            Operation::MeshRefitRegions { .. } => TimelineEntry::MeshRefitRegions { id:self.id.clone() },
            Operation::MeshRemoveRegions { .. } => TimelineEntry::MeshRemoveRegions { id:self.id.clone() },
            Operation::MeshRegions { .. } => TimelineEntry::MeshRegions { id:self.id.clone() },
            Operation::MeshSimplify { .. } => TimelineEntry::MeshSimplify { id:self.id.clone() },
            Operation::MeshOrient { .. } => TimelineEntry::MeshOrient { id:self.id.clone() },
            Operation::MeshCalibrate { .. } => TimelineEntry::MeshCalibrate { id:self.id.clone() },
            Operation::MeshScale { .. } => TimelineEntry::MeshScale { id:self.id.clone() },
            Operation::CutWithPins { .. } => TimelineEntry::CutWithPins { id:self.id.clone() },
            Operation::MembraneSlot { .. } => TimelineEntry::MembraneSlot { id:self.id.clone() },
            Operation::BranchedSlot { .. } => TimelineEntry::BranchedSlot { id:self.id.clone() },
            Operation::MembraneBottom { .. } => TimelineEntry::MembraneBottom { id:self.id.clone() },
            Operation::BranchedBottom { .. } => TimelineEntry::BranchedBottom { id:self.id.clone() },
            Operation::MembraneSide { .. } => TimelineEntry::MembraneSide { id:self.id.clone() },
            Operation::BranchedSide { .. } => TimelineEntry::BranchedSide { id:self.id.clone() },
            Operation::MeshTessellate { .. } => TimelineEntry::MeshTessellate { id:self.id.clone() },
            Operation::ImportSolid { .. } => TimelineEntry::ImportSolid { id: self.id.clone() },
            Operation::Align { .. } => TimelineEntry::Align { id: self.id.clone() },
            Operation::Move { .. } => TimelineEntry::Move { id: self.id.clone() },
            Operation::Mirror { .. } => TimelineEntry::Mirror { id: self.id.clone() },
            Operation::Pattern { .. } => TimelineEntry::Pattern { id: self.id.clone() },
            Operation::Fillet { .. } => TimelineEntry::Fillet { id: self.id.clone() },
            Operation::Shell { .. } => TimelineEntry::Shell { id: self.id.clone() },
            Operation::OffsetFace { .. } => TimelineEntry::OffsetFace { id: self.id.clone() },
            Operation::AssemblyConnector { .. } => TimelineEntry::AssemblyConnector { id: self.id.clone() },
            Operation::AssemblyJoint { .. } => TimelineEntry::AssemblyJoint { id: self.id.clone() },
            Operation::AssemblyConstraint { .. } => TimelineEntry::AssemblyConstraint { id: self.id.clone() },
            Operation::AssemblyRigidGroup { .. } => TimelineEntry::AssemblyRigidGroup { id: self.id.clone() },
            Operation::AssemblyMotionLink { .. } => TimelineEntry::AssemblyMotionLink { id: self.id.clone() },
            Operation::AssemblyGuidedChain { .. } => TimelineEntry::AssemblyGuidedChain { id: self.id.clone() },
            Operation::AssemblyFlexibility { .. } => TimelineEntry::AssemblyFlexibility { id: self.id.clone() },
            Operation::AssemblyPosition { .. } => TimelineEntry::AssemblyPosition { id: self.id.clone() },
            Operation::AssemblyMove { .. } => TimelineEntry::AssemblyMove { id: self.id.clone() },
            Operation::AssemblyDrive { .. } => TimelineEntry::AssemblyDrive { id: self.id.clone() },
            Operation::Part { .. } => TimelineEntry::Part { id: self.id.clone() },
            Operation::IntersectSketch { .. } => TimelineEntry::IntersectSketch { id: self.id.clone() },
            Operation::Boolean { .. } => TimelineEntry::Boolean { id: self.id.clone() },
            Operation::MeshFitFlatSurface {..} => TimelineEntry::MeshFitFlatSurface { id: self.id.clone() },
            Operation::MeshFitCurvedSurface {..} => TimelineEntry::MeshFitCurvedSurface { id: self.id.clone() },
            Operation::BaseFlange {..} => TimelineEntry::BaseFlange { id: self.id.clone() },
            Operation::EdgeFlange {..} => TimelineEntry::EdgeFlange { id: self.id.clone() },
            Operation::Bend {..} => TimelineEntry::Bend { id: self.id.clone() },
            Operation::ConvertToSolid {..} => TimelineEntry::ConvertToSolid { id: self.id.clone() },
            Operation::Cutout {..} => TimelineEntry::Cutout { id: self.id.clone() },
            Operation::SheetHole {..} => TimelineEntry::SheetHole { id: self.id.clone() },
            Operation::SheetSlot {..} => TimelineEntry::SheetSlot { id: self.id.clone() },
            Operation::Punch {..} => TimelineEntry::Punch { id: self.id.clone() },
            Operation::SheetRectangularPattern {..} => TimelineEntry::SheetRectangularPattern { id: self.id.clone() },
            Operation::SheetCircularPattern {..} => TimelineEntry::SheetCircularPattern { id: self.id.clone() },
            Operation::SheetMirror {..} => TimelineEntry::SheetMirror { id: self.id.clone() },
            Operation::Unfold {..} => TimelineEntry::Unfold { id: self.id.clone() },
            Operation::Refold {..} => TimelineEntry::Refold { id: self.id.clone() },
            Operation::SurfacePatch {..} => TimelineEntry::SurfacePatch { id: self.id.clone() },
            Operation::SurfaceExtrude {..} => TimelineEntry::SurfaceExtrude { id: self.id.clone() },
            Operation::SurfaceSweep {..} => TimelineEntry::SurfaceSweep { id: self.id.clone() },
            Operation::SurfaceRevolve {..} => TimelineEntry::SurfaceRevolve { id: self.id.clone() },
            Operation::SurfaceLoft {..} => TimelineEntry::SurfaceLoft { id: self.id.clone() },
            Operation::SurfaceTrim {..} => TimelineEntry::SurfaceTrim { id: self.id.clone() },
            Operation::SurfaceStitch {..} => TimelineEntry::SurfaceStitch { id: self.id.clone() },
            Operation::SurfaceUnstitch {..} => TimelineEntry::SurfaceUnstitch { id: self.id.clone() },
            Operation::SurfaceMoveFaces {..} => TimelineEntry::SurfaceMoveFaces { id: self.id.clone() },
            Operation::SurfaceDeleteFaces {..} => TimelineEntry::SurfaceDeleteFaces { id: self.id.clone() },
            Operation::SurfaceReverseNormals {..} => TimelineEntry::SurfaceReverseNormals { id: self.id.clone() },
            Operation::SurfaceExtend {..} => TimelineEntry::SurfaceExtend { id: self.id.clone() },
            Operation::SurfaceCutByPlane {..} => TimelineEntry::SurfaceCutByPlane { id: self.id.clone() },
            Operation::SurfaceEditControlPoints {..} => TimelineEntry::SurfaceEditControlPoints { id: self.id.clone() },
            Operation::SurfaceImport {..} => TimelineEntry::SurfaceImport { id: self.id.clone() },
            Operation::SplitBody { .. } => TimelineEntry::SplitBody { id: self.id.clone() },
            Operation::Chamfer { .. } => TimelineEntry::Chamfer { id: self.id.clone() },
            Operation::Construction { ref definition, .. } => TimelineEntry::Construction { id: self.id.clone(), kind: definition.kind() },
            Operation::Loft { .. } => TimelineEntry::Loft { id: self.id.clone() },
            Operation::Helix { .. } => TimelineEntry::Helix { id: self.id.clone() },
            Operation::Coil { .. } => TimelineEntry::Coil { id: self.id.clone() },
            Operation::Thread { .. } => TimelineEntry::Thread { id: self.id.clone() },
            Operation::Sweep { .. } => TimelineEntry::Sweep { id: self.id.clone() },
            Operation::Revolve { .. } => TimelineEntry::Revolve { id: self.id.clone() },
            Operation::Extrude { .. } => TimelineEntry::Extrude {
                id: self.id.clone(),
            },
        }
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SceneQuery {
    pub scene_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub enum VolumeUnit {
    #[serde(rename = "mm3")]
    CubicMillimetres,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Volume {
    pub value: f64,
    pub unit: VolumeUnit,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct TriangleMesh {
    // World-space vertices in millimetres, grouped into oriented triangles.
    pub triangles: Vec<[[f64; 3]; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct BodyProperties {
    pub volume: Volume,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FaceProperties {
    pub area_mm2: f64,
    pub centroid: [f64; 3],
    pub surface: SurfaceType,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub frame: Option<PlaneFrame>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SurfaceType {
    Plane,
    Cylinder,
    Cone,
    Other,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CreateScene {
    pub name: Option<String>,
    #[ts(optional)]
    pub units: Option<SceneUnits>,
    #[ts(optional)]
    pub default_material: Option<SolidMaterial>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateSketch {
    pub plane: SketchSupport,
    #[ts(optional)]
    pub name: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AddPrimitive {
    pub sketch: SketchRef,
    pub primitive: Primitive,
    #[ts(optional)]
    pub preview: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SketchViewQuery {
    pub sketch: SketchRef,
    #[ts(optional)]
    pub preview: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SketchProxyQuery {
    pub sketch: SketchRef,
    #[ts(optional)]
    pub preview: Option<bool>,
    #[ts(optional)]
    pub regions: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SketchQuery {
    pub sketch: SketchRef,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ActionHistoryStatus {
    pub undo: Option<String>,
    pub redo: Option<String>,
    pub active_sketch: Option<SketchData>,
    pub document_changed: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
pub struct ModelingRequest<T> {
    #[ts(optional)]
    pub preview: Option<bool>,
    #[serde(rename = "editFeature")]
    #[ts(optional, rename = "editFeature")]
    pub edit_feature: Option<String>,
    #[serde(flatten)]
    pub command: T,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EdgeRef {
    pub scene_id: String,
    pub body_id: String,
    #[serde(default,skip_serializing_if="Option::is_none")] #[ts(optional)]
    pub boundary: Option<String>,
    pub edge_id: usize,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProxyFace {
    pub face: FaceRef,
    #[serde(default)]
    pub face_keys: Vec<String>,
    pub first_triangle: usize,
    pub triangle_count: usize,
    pub edge_ids: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProxyEdge {
    pub edge: EdgeRef,
    pub first_point: usize,
    pub point_count: usize,
    pub closed: bool,
}

#[derive(Debug, Serialize, TS)]
pub struct BodyRevision {
    pub kind: BodyKind,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub material: Option<SolidMaterial>,
    pub body: BodyRef,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct BodyVertex {
    pub vertex: VertexRef,
    pub position: [f64; 3],
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BodyProxy {
    pub kind: BodyKind,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub body_number: Option<usize>,
    #[serde(skip_serializing_if="Option::is_none")]
    #[ts(optional)]
    pub surface_number: Option<usize>,
    #[serde(skip_serializing_if="Option::is_none")] #[ts(optional)]
    pub mesh_name: Option<String>,
    #[serde(skip_serializing_if="Option::is_none")] #[ts(optional)]
    pub regions: Option<MeshRegionData>,
    pub body: BodyRef,
    pub revision: String,
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub triangles: Vec<u32>,
    pub faces: Vec<ProxyFace>,
    pub edge_points: Vec<f32>,
    pub edges: Vec<ProxyEdge>,
    pub vertices: Vec<BodyVertex>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProxyQuery {
    pub body: BodyRef,
    #[ts(optional)]
    pub preview: Option<bool>,
    #[ts(optional)]
    pub revision: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Extrude {
    pub profile: Profiles,
    pub parameters: Box<ExtrudeParameters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BodyQuery {
    pub body: BodyRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum FaceQuery {
    Origin { body: BodyRef, origin: FaceOrigin },
    Normal { body: BodyRef, normal: [f64; 3] },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ShapeFormat {
    Step,
    Brep,
    Stl,
    Obj,
    #[serde(rename = "3mf")]
    #[ts(rename = "3mf")]
    ThreeMf,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ExportEncoding {
    Text,
    Binary,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum StepSchema {
    Ap214,
    Ap242,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExportTarget {
    Body { id: String, #[ts(optional)] occurrence: Option<String> },
    Part { occurrence: String },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExportScope {
    All,
    Selected { targets: Vec<ExportTarget> },
    Visible { hidden: Vec<String> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportMeshQuality {
    pub surface_deviation_mm: Formula<LengthUnit>,
    pub angular_deviation_degrees: Formula<AngleUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Jpeg,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Projection {
    Orthographic,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum CameraFit {
    Bounds,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Default, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CameraOptions {
    #[ts(optional)]
    pub projection: Option<Projection>,
    #[ts(optional)]
    pub from_direction: Option<[f64; 3]>,
    #[ts(optional)]
    pub target: Option<[f64; 3]>,
    #[ts(optional)]
    pub up: Option<[f64; 3]>,
    #[ts(optional)]
    pub fit: Option<CameraFit>,
    #[ts(optional)]
    pub padding_px: Option<u32>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportScene {
    pub scene_id: String,
    pub format: ShapeFormat,
    #[ts(optional)]
    pub bodies: Option<Vec<BodyRef>>,
    #[ts(optional)]
    pub scope: Option<ExportScope>,
    #[ts(optional)]
    pub step_schema: Option<StepSchema>,
    #[ts(optional)]
    pub encoding: Option<ExportEncoding>,
    #[ts(optional)]
    pub mesh: Option<ExportMeshQuality>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptureScene {
    pub scene_id: String,
    pub format: ImageFormat,
    #[ts(optional)]
    pub bodies: Option<Vec<BodyRef>>,
    #[ts(optional)]
    pub width: Option<u32>,
    #[ts(optional)]
    pub height: Option<u32>,
    #[ts(optional)]
    pub camera: Option<CameraOptions>,
    #[ts(optional)]
    pub show_axes: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EncodedFile {
    pub media_type: String,
    pub base64: String,
}

// Each entry defines the request and response types for the same method.
macro_rules! api {
    ($($variant:ident($input:ty) -> $output:ty = $method:literal $( [supports_patterns($op:ident)] )?),+ $(,)?) => {
        #[derive(Debug, Deserialize, TS)]
        #[serde(tag = "method", content = "params", deny_unknown_fields)]
        pub enum Request { $(#[serde(rename = $method)] $variant($input)),+ }

        #[derive(Debug, Serialize, TS)]
        #[serde(tag = "method", content = "value")]
        pub enum Response { $(#[serde(rename = $method)] $variant($output)),+ }

        pub const METHODS: &[&str] = &[$($method),+];
        pub const COMMAND_CAPABILITIES: &[(&str, Option<&str>)] = &[$(($method, api!(@source $($op)?))),+];

        #[cfg(feature = "api-schema")]
        pub fn method_schemas() -> impl Iterator<Item = (&'static str, serde_json::Value)> {
            let schemas: &[(&str, fn() -> serde_json::Value)] = &[
                $(($method, input_schema::<$input>)),+
            ];
            schemas.iter().map(|(method, schema)| (*method, schema()))
        }

        impl Operation {
            pub(crate) fn supports_patterns(&self) -> bool {
                match self { $($(Self::$op { .. } => true,)?) + _ => false }
            }
        }
    };
    (@source $op:ident) => { Some(stringify!($op)) };
    (@source) => { None };
}

#[cfg(feature = "api-schema")]
fn input_schema<T: schemars::JsonSchema>() -> serde_json::Value {
    let mut schema = serde_json::to_value(schemars::schema_for!(T))
        .expect("API input schemas are serializable");
    // API method parameters are JSON objects, including untagged object unions.
    schema["type"] = serde_json::json!("object");
    schema
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, PartialOrd, Ord)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum RemoveTarget {
    Body { id: String },
    Sketch { id: String },
    Construction { id: String },
    Part { occurrence: String },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveObjects {
    pub scene_id: String,
    pub targets: Vec<RemoveTarget>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PerformanceRequest {
    #[ts(optional)]
    pub settings: Option<ThreadSettings>,
    #[serde(rename = "cacheMiB")]
    #[ts(optional)]
    pub cache_mib: Option<u32>,
    #[serde(rename = "collectCache")]
    #[ts(optional)]
    pub collect_cache: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadSettings {
    pub multithreading: bool,
    pub spare_threads: u32,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadStatus {
    #[serde(rename = "cacheMiB")]
    pub cache_mib: u32,
    pub settings: ThreadSettings,
    pub logical_cpus: u32,
    pub ceiling: u32,
    pub threads: u32,
}

api! {
    Performance(PerformanceRequest) -> ThreadStatus = "core.performance",
    CamState(SceneQuery) -> CamState = "cam.state",
    CamSetup(CamSaveSetup) -> CamState = "cam.setup",
    CamContour(CamSaveStep) -> CamState = "cam.contour",
    CamPocket(CamSaveStep) -> CamState = "cam.pocket",
    CamEdit(CamEdit) -> CamState = "cam.edit",
    CamGenerate(CamQuery) -> CamProgram = "cam.generate",
    CamGenerateGcode(CamExport) -> Vec<CamFile> = "cam.generateGcode",
    SceneRemove(RemoveObjects) -> Vec<Feature> = "scene.remove",
    PartActivate(ActivatePart) -> () = "scene.parts.activate",
    PartsList(SceneQuery) -> Parts = "scene.parts.list",
    AssemblyConnector(ModelingRequest<AssemblyConnector>) -> FeatureResult = "assembly.connector",
    AssemblyJoint(ModelingRequest<AssemblyJoint>) -> FeatureResult = "assembly.joint",
    AssemblyConstraint(ModelingRequest<AssemblyConstraint>) -> FeatureResult = "assembly.constraint",
    AssemblyRigidGroup(ModelingRequest<AssemblyRigidGroup>) -> FeatureResult = "assembly.rigidGroup",
    AssemblyMotionLink(ModelingRequest<AssemblyMotionLink>) -> FeatureResult = "assembly.motionLink",
    AssemblyGuidedChain(ModelingRequest<AssemblyGuidedChain>) -> FeatureResult = "assembly.guidedChain",
    AssemblyFlexibility(ModelingRequest<AssemblyFlexibility>) -> FeatureResult = "assembly.flexibility",
    AssemblyPosition(ModelingRequest<AssemblyPosition>) -> FeatureResult = "assembly.position",
    AssemblyMove(ModelingRequest<AssemblyMove>) -> FeatureResult = "assembly.move",
    AssemblyDrive(ModelingRequest<AssemblyDrive>) -> FeatureResult = "assembly.drive",
    AssemblyInspect(SceneQuery) -> AssemblyResult = "assembly.inspect",
    AssemblyInterference(AssemblyInterference) -> Vec<AssemblyPair> = "assembly.interference",
    PartApply(ModelingRequest<PartCommand>) -> FeatureResult = "scene.parts.apply",
    ConstructionList(SceneQuery) -> Construction = "scene.construction.list",
    ConstructionCreate(ModelingRequest<CreateConstruction>) -> FeatureResult = "scene.construction.create",
    ConstructionResize(ResizePlane) -> ConstructionPlane = "scene.construction.resizePlane",
    SceneSave(SaveScene) -> SavedArchive = "scene.save",
    SceneOpen(OpenScene) -> OpenedArchive = "scene.open",
    SceneCreate(CreateScene) -> SceneData = "scene.create",
    SceneClose(SceneQuery) -> () = "scene.close",
    SceneHistoryStatus(SceneQuery) -> ActionHistoryStatus = "scene.history.status",
    SceneUndo(SceneQuery) -> ActionHistoryStatus = "scene.history.undo",
    SceneRedo(SceneQuery) -> ActionHistoryStatus = "scene.history.redo",
    SketchGestureBegin(SketchQuery) -> () = "sketch.gesture.begin",
    SketchGestureFinish(SketchQuery) -> () = "sketch.gesture.finish",
    SketchGestureCancel(SketchQuery) -> () = "sketch.gesture.cancel",
    ParametersList(SceneQuery) -> ParameterTable = "scene.parameters.list",
    ParametersChange(ParameterChanges) -> ParameterTable = "scene.parameters.change",
    SceneEvaluateFormula(EvaluateFormula) -> EvaluatedFormula<FormulaUnit> = "scene.evaluateFormula",
    SheetRules(SceneQuery) -> Vec<SheetRule> = "sheetMetal.rules.list",
    SheetInfo(BodyRef) -> SheetInfo = "sheetMetal.info",
    SheetFlatPattern(BodyRef) -> FlatPattern = "sheetMetal.flatPattern",
    SheetExportDxf(SheetExport) -> EncodedFile = "sheetMetal.exportDxf",
    SceneExport(ExportScene) -> EncodedFile = "scene.export",
    SceneMeasure(MeasureScene) -> Measurement = "scene.measure",
    SceneCapture(CaptureScene) -> EncodedFile = "scene.capture",
    SketchIntersect(ModelingRequest<IntersectSketch>) -> FeatureResult = "sketch.intersect",
    SketchCreate(CreateSketch) -> SketchData = "sketch.create",
    PrimitiveAdd(AddPrimitive) -> PrimitiveData = "sketch.primitives.add",
    SketchTextUpdate(UpdateSketchText) -> SketchText = "sketch.texts.update",
    SketchTextExplode(ExplodeSketchText) -> GeometryData = "sketch.texts.explode",
    SketchFitGeometry(FitGeometry) -> FitGeometryResult = "sketch.fitGeometry",
    SketchPatternAdd(AddSketchPattern) -> SketchPattern = "sketch.patterns.add",
    SketchPatternUpdate(UpdateSketchPattern) -> SketchPattern = "sketch.patterns.update",
    SketchComplete(SketchQuery) -> SketchData = "sketch.complete",
    SketchFind(SketchFind) -> SketchData = "sketch.find",
    SketchState(SketchViewQuery) -> SketchState = "sketch.state",
    SketchEdit(SketchQuery) -> SketchData = "sketch.edit",
    SketchCancel(SketchQuery) -> () = "sketch.cancel",
    SketchSettings(SketchSettings) -> SketchState = "sketch.settings",
    SketchRecompute(SketchQuery) -> SketchSolveStatus = "sketch.recompute",
    SketchConstraintAdd(AddConstraint) -> SketchConstraint = "sketch.constraints.add",
    SketchDimensionAdd(AddDimension) -> SketchDimension = "sketch.dimensions.add",
    SketchDimensionUpdate(UpdateDimension) -> SketchDimension = "sketch.dimensions.update",
    SketchRemove(RemoveSketchItems) -> SketchState = "sketch.remove",
    SketchDrag(DragSketchGeometry) -> SketchState = "sketch.drag",
    SketchProject(ProjectGeometry) -> SketchProjection = "sketch.project",
    SketchSupportUpdate(UpdateSketchSupport) -> SketchState = "sketch.support.update",
    SketchTransform(TransformSketchGeometry) -> Vec<SketchEntityRef> = "sketch.transform",
    SketchConstruction(SetConstruction) -> SketchState = "sketch.construction",
    SketchSplineJoin(JoinSplines) -> SketchState = "sketch.splines.join",
    SketchSplineHandleMode(SetSplineHandleMode) -> SketchState = "sketch.splines.setHandleMode",
    SketchModifyCurves(ModifySketchCurves) -> SketchEditResult = "sketch.curves.modify",
    RegionOnly(SketchQuery) -> RegionRef = "sketch.regions.only",
    RegionsAll(SketchQuery) -> Vec<RegionRef> = "sketch.regions.all",
    SketchGetProxy(SketchProxyQuery) -> SketchProxy = "sketch.getProxy",
    TimelineStatus(SceneQuery) -> TimelineStatus = "scene.timeline.status",
    FeatureGet(FeatureQuery) -> Feature = "scene.features.get",
    FeatureFaces(FeatureQuery) -> Vec<FaceRef> = "scene.features.faces",
    TimelineSeek(TimelineSeek) -> TimelineStatus = "scene.timeline.seek",
    DependencyGraph(DependencyQuery) -> DependencyGraph = "scene.dependencies",
    CacheBreakdown(SceneQuery) -> CacheBreakdown = "scene.cache.breakdown",
    CacheConfigure(CacheConfigure) -> CacheBreakdown = "scene.cache.configure",
    BranchCreate(BranchCreate) -> BranchInfo = "scene.timeline.branches.create",
    BranchActivate(BranchQuery) -> TimelineStatus = "scene.timeline.branches.activate",
    TimelineRecompute(TimelineRecompute) -> Vec<RecomputeReport> = "scene.timeline.recompute",
    TimelineReplay(TimelineReplay) -> RecomputeReport = "scene.timeline.replay",
    TimelineMutation(TimelineMutation) -> TimelineImpact = "scene.timeline.mutate",
    FeatureMetadataUpdate(FeatureMetadataUpdate) -> FeatureMetadata = "scene.features.metadata",
    RelatedFeatures(RelatedQuery) -> RelatedFeatures = "scene.features.related",
    SceneLog(LogQuery) -> LogPage = "scene.log.read",
    TimelineList(SceneQuery) -> Vec<TimelineEntry> = "scene.timeline.list",
    SolidAlign(ModelingRequest<SolidAlign>) -> FeatureResult = "solid.align",
    SolidMove(ModelingRequest<SolidMove>) -> FeatureResult = "solid.move",
    SolidMirror(ModelingRequest<SolidMirror>) -> FeatureResult = "solid.mirror",
    SolidPattern(ModelingRequest<SolidPattern>) -> FeatureResult = "solid.pattern",
    SolidFillet(ModelingRequest<Fillet>) -> FilletResult = "solid.fillet",
    SolidShell(ModelingRequest<Shell>) -> ShellResult = "solid.shell",
    SolidOffsetFace(ModelingRequest<OffsetFace>) -> OffsetFaceResult = "solid.offsetFace",
    SolidBoolean(ModelingRequest<SolidBoolean>) -> FeatureResult = "solid.boolean",
    MeshFitFlatSurface(ModelingRequest<MeshFitFlatSurface>) -> FeatureResult = "mesh.fitFlatSurface",
    MeshFitCurvedSurface(ModelingRequest<CurvedSurfaceInputs>) -> FeatureResult = "mesh.fitCurvedSurface",
    BaseFlange(ModelingRequest<BaseFlange>) -> FeatureResult = "sheetMetal.baseFlange",
    EdgeFlange(ModelingRequest<EdgeFlange>) -> FeatureResult = "sheetMetal.edgeFlange",
    Bend(ModelingRequest<Bend>) -> FeatureResult = "sheetMetal.bend",
    ConvertToSolid(ModelingRequest<ConvertToSolid>) -> FeatureResult = "sheetMetal.convertToSolid",
    Cutout(ModelingRequest<Cutout>) -> FeatureResult = "sheetMetal.cutout",
    SheetHole(ModelingRequest<SheetHole>) -> FeatureResult = "sheetMetal.sheetHole",
    SheetSlot(ModelingRequest<SheetSlot>) -> FeatureResult = "sheetMetal.sheetSlot",
    Punch(ModelingRequest<Punch>) -> FeatureResult = "sheetMetal.punch",
    SheetRectangularPattern(ModelingRequest<SheetRectangularPattern>) -> FeatureResult = "sheetMetal.sheetRectangularPattern",
    SheetCircularPattern(ModelingRequest<SheetCircularPattern>) -> FeatureResult = "sheetMetal.sheetCircularPattern",
    SheetMirror(ModelingRequest<SheetMirror>) -> FeatureResult = "sheetMetal.sheetMirror",
    Unfold(ModelingRequest<Unfold>) -> FeatureResult = "sheetMetal.unfold",
    Refold(ModelingRequest<Refold>) -> FeatureResult = "sheetMetal.refold",
    SurfacePatch(ModelingRequest<SurfacePatch>) -> FeatureResult = "surface.patch",
    SurfaceExtrude(ModelingRequest<SurfaceExtrude>) -> FeatureResult = "surface.extrude",
    SurfaceSweep(ModelingRequest<SurfaceSweep>) -> FeatureResult = "surface.sweep",
    SurfaceRevolve(ModelingRequest<SurfaceRevolve>) -> FeatureResult = "surface.revolve",
    SurfaceLoft(ModelingRequest<SurfaceLoft>) -> FeatureResult = "surface.loft",
    SurfaceTrim(ModelingRequest<SurfaceTrim>) -> FeatureResult = "surface.trim",
    SurfaceStitch(ModelingRequest<SurfaceStitch>) -> FeatureResult = "surface.stitch",
    SurfaceUnstitch(ModelingRequest<SurfaceUnstitch>) -> FeatureResult = "surface.unstitch",
    SurfaceMoveFaces(ModelingRequest<SurfaceMoveFaces>) -> FeatureResult = "surface.moveFaces",
    SurfaceDeleteFaces(ModelingRequest<SurfaceDeleteFaces>) -> FeatureResult = "surface.deleteFaces",
    SurfaceReverseNormals(ModelingRequest<SurfaceReverseNormals>) -> FeatureResult = "surface.reverseNormals",
    SurfaceExtend(ModelingRequest<SurfaceExtend>) -> FeatureResult = "surface.extend",
    SurfaceCutByPlane(ModelingRequest<SurfaceCutByPlane>) -> FeatureResult = "surface.cutByPlane",
    SurfaceEditControlPoints(ModelingRequest<SurfaceEditControlPoints>) -> FeatureResult = "surface.editControlPoints",
    SurfaceImport(ModelingRequest<SurfaceImport>) -> FeatureResult = "surface.import",
    SurfaceNetQuery(SurfaceNetQuery) -> SurfaceNetInfo = "surface.controlNet",
    SurfaceProperties(BodyQuery) -> SurfaceProperties = "surface.properties",
    SolidSplitBody(ModelingRequest<SplitBody>) -> FeatureResult = "solid.splitBody",
    SolidChamfer(ModelingRequest<Chamfer>) -> ChamferResult = "solid.chamfer",
    MeshImport(ModelingRequest<MeshImport>) -> FeatureResult = "mesh.import",
    MeshMove(ModelingRequest<MeshMove>) -> FeatureResult = "mesh.move",
    MeshPointsToPlane(ModelingRequest<MeshPointsToPlane>) -> FeatureResult = "mesh.pointsToPlane",
    MeshPointsToPerpendicularPlane(ModelingRequest<MeshPointsToPerpendicularPlane>) -> FeatureResult = "mesh.pointsToPerpendicularPlane",
    MeshPointsToParallelPlane(ModelingRequest<MeshPointsToParallelPlane>) -> FeatureResult = "mesh.pointsToParallelPlane",
    MeshCrossSections(ModelingRequest<MeshCrossSections>) -> FeatureResult = "mesh.crossSections",
    MeshParallelPlanes(ModelingRequest<MeshParallelPlanes>) -> FeatureResult = "mesh.parallelPlanes",
    MeshGenerateRegions(ModelingRequest<MeshGenerateRegions>) -> FeatureResult = "mesh.generateRegions",
    MeshRegenerateRegions(ModelingRequest<MeshRegenerateRegions>) -> FeatureResult = "mesh.regenerateRegions",
    MeshCombineRegions(ModelingRequest<MeshCombineRegions>) -> FeatureResult = "mesh.combineRegions",
    MeshSplitRegion(ModelingRequest<MeshSplitRegion>) -> FeatureResult = "mesh.splitRegion",
    MeshCreateRegion(ModelingRequest<MeshCreateRegion>) -> FeatureResult = "mesh.createRegion",
    MeshReassignTriangles(ModelingRequest<MeshReassignTriangles>) -> FeatureResult = "mesh.reassignTriangles",
    MeshAssignSurface(ModelingRequest<MeshAssignSurface>) -> FeatureResult = "mesh.assignSurface",
    MeshRefitRegions(ModelingRequest<MeshRefitRegions>) -> FeatureResult = "mesh.refitRegions",
    MeshRemoveRegions(ModelingRequest<MeshRemoveRegions>) -> FeatureResult = "mesh.removeRegions",
    MeshRegions(ModelingRequest<MeshRegions>) -> FeatureResult = "mesh.regions",
    MeshSimplify(ModelingRequest<MeshSimplify>) -> FeatureResult = "mesh.simplify",
    MeshOrient(ModelingRequest<MeshOrient>) -> FeatureResult = "mesh.orient",
    MeshCalibrate(ModelingRequest<MeshCalibrate>) -> FeatureResult = "mesh.calibrate",
    MeshScale(ModelingRequest<MeshScale>) -> FeatureResult = "mesh.scale",
    CutWithPins(ModelingRequest<CutWithPins>) -> FeatureResult = "body.cutWithPins",
    MembraneSlot(ModelingRequest<MembraneSlot>) -> FeatureResult = "support.membraneSlot",
    BranchedSlot(ModelingRequest<BranchedSlot>) -> FeatureResult = "support.branchedSlot",
    MembraneBottom(ModelingRequest<MembraneBottom>) -> FeatureResult = "support.membraneBottom",
    BranchedBottom(ModelingRequest<BranchedBottom>) -> FeatureResult = "support.branchedBottom",
    MembraneSide(ModelingRequest<MembraneSide>) -> FeatureResult = "support.membraneSide",
    BranchedSide(ModelingRequest<BranchedSide>) -> FeatureResult = "support.branchedSide",
    MeshTessellate(ModelingRequest<MeshTessellate>) -> FeatureResult = "mesh.tessellate",
    SolidImport(ImportSolid) -> Feature = "solid.import",
    SolidLoft(ModelingRequest<Loft>) -> LoftResult = "solid.loft" [supports_patterns(Loft)],
    ConstructionHelix(ModelingRequest<Helix>) -> FeatureResult = "scene.construction.helix",
    SolidCoil(ModelingRequest<Coil>) -> FeatureResult = "solid.coil",
    SolidThread(ModelingRequest<Thread>) -> FeatureResult = "solid.thread",
    ThreadCatalog(MaterialQuery) -> Vec<ThreadFamily> = "solid.thread.catalog",
    SolidSweep(ModelingRequest<Sweep>) -> SweepResult = "solid.sweep" [supports_patterns(Sweep)],
    SweepFacesAll(ExtrudeFaceQuery) -> Vec<FaceRef> = "solid.sweep.faces.all",
    SweepFaceOnly(ExtrudeFaceQuery) -> FaceRef = "solid.sweep.faces.only",
    SolidRevolve(ModelingRequest<Revolve>) -> RevolveResult = "solid.revolve" [supports_patterns(Revolve)],
    RevolveFacesAll(ExtrudeFaceQuery) -> Vec<FaceRef> = "solid.revolve.faces.all",
    RevolveFaceOnly(ExtrudeFaceQuery) -> FaceRef = "solid.revolve.faces.only",
    SolidExtrude(ModelingRequest<Extrude>) -> ExtrudeResult = "solid.extrude" [supports_patterns(Extrude)],
    ExtrudeFacesAll(ExtrudeFaceQuery) -> Vec<FaceRef> = "solid.extrude.faces.all",
    ExtrudeFaceOnly(ExtrudeFaceQuery) -> FaceRef = "solid.extrude.faces.only",
    BodiesAll(SceneQuery) -> Vec<BodyRef> = "scene.bodies.all",
    BodyGet(BodyQuery) -> BodyRef = "body.get",
    FaceOnly(FaceQuery) -> FaceRef = "body.faces.only",
    FaceProperties(FaceRef) -> FaceProperties = "face.properties",
    FacesAll(BodyQuery) -> Vec<FaceRef> = "body.faces.all",
    BodyRevisions(SceneQuery) -> Vec<BodyRevision> = "scene.bodies.revisions",
    SceneGetProxyFor(ProxyQuery) -> BodyProxy = "scene.getProxyFor",
    SceneDiscardPreview(SceneQuery) -> () = "scene.discardPreview",
    BodyVertices(BodyQuery) -> Vec<BodyVertex> = "body.vertices.all",
    BodyMesh(BodyQuery) -> TriangleMesh = "body.mesh",
    MaterialsCollections(MaterialQuery) -> MaterialLibrary = "materials.collections",
    MaterialsEdit(MaterialEdits) -> MaterialLibrary = "materials.edit",
    MaterialsList(SceneQuery) -> Vec<SolidMaterial> = "scene.materials.list",
    BodySetMaterial(MaterialAssignment) -> SolidMaterial = "body.setMaterial",
    BodyPhysicalProperties(PhysicalQuery) -> PhysicalProperties = "body.physicalProperties",
    BodyProperties(BodyQuery) -> BodyProperties = "body.properties",
}

pub fn typescript() -> String {
    let declarations = [
        construction::construction_declarations().join("\nexport "),
        Plane::decl(),
        PlaneRef::decl(),
        AxisRef::decl(),
        AxisGeometry::decl(),
        ConstructionAxis::decl(),
        Axes::decl(),
        SketchRef::decl(),
        IntersectionSource::decl(),
        IntersectSketch::decl(),
        LineRef::decl(),
        RegionRef::decl(),
        PlaneFrame::decl(),
        SketchRegionProxy::decl(),
        SketchProxy::decl(),
        SketchCurveProxy::decl(),
        SketchPointProxy::decl(),
        BodyRef::decl(),
        FaceRole::decl(),
        FaceOrigin::decl(),
        FaceRef::decl(),
        FaceQuery::decl(),
        SketchSupport::decl(),
        Planes::decl(),
        BuiltinConstruction::decl(),
        Construction::decl(),
        FormulaDimension::decl(),
        ScalarUnit::decl(),
        LengthUnit::decl(),
        AngleUnit::decl(),
        WeightUnit::decl(),
        FormulaUnit::decl(),
        Currency::decl(),
        MaterialAppearance::decl(),
        SolidMaterial::decl(),
        MaterialCollection::decl(),
        MaterialSection::decl(),
        ThreadSettings::decl(),
        PerformanceRequest::decl(),
        ThreadStatus::decl(),
        MaterialQuery::decl(),
        MaterialLibrary::decl(),
        MaterialChange::decl(),
        MaterialEdits::decl(),
        MaterialAssignment::decl(),
        PhysicalQuery::decl(),
        PhysicalProperties::decl(),
        SceneUnits::decl(),
        FormulaQuantity::<FormulaUnit>::decl(),
        EvaluatedFormula::<FormulaUnit>::decl(),
        FormulaReference::decl(),
        Formula::<FormulaUnit>::decl(),
        EvaluateFormula::decl(),
        SceneData::decl(),
        ActionHistoryStatus::decl(),
        persistence::persistence_declarations().join("\nexport "),
        SketchData::decl(),
        RectangleData::decl(),
        RectangleParameters::decl(),
        CircleParameters::decl(),
        CircleData::decl(),
        PrimitiveData::decl(),
        GeometryData::decl(),
        Primitive::decl(),
        [FilletEdge::decl(), FilletRadiusType::decl(), FilletChaining::decl(), FilletConnection::decl(), FilletControlPoint::decl(),
            FilletChainEdge::decl(), FilletChain::decl(), FilletInputs::decl(), FilletParameters::decl(), Fillet::decl()].join("\nexport "),
        ShellDirection::decl(),
        ShellCorners::decl(),
        ShellWall::decl(),
        Shell::decl(),
        OffsetFace::decl(),
        JointKind::decl(),
        JointPlacement::decl(),
        AssemblyAxis::decl(),
        BallTilt::decl(),
        AssemblyConstraintKind::decl(),
        CollisionMode::decl(),
        AssemblyReach::decl(),
        AssemblyLimit::<LengthUnit>::decl(),
        JointCoordinates::decl(),
        AssemblyReference::decl(),
        ConnectorReference::decl(),
        AssemblyConnector::decl(),
        AssemblyJoint::decl(),
        AssemblyConstraint::decl(),
        AssemblyRigidGroup::decl(),
        AssemblyMotionLink::decl(),
        AssemblyGuidedChain::decl(),
        AssemblyFlexibility::decl(),
        AssemblyPosition::decl(),
        AssemblyCollision::decl(),
        AssemblyMove::decl(),
        DriveCoordinates::decl(),
        AssemblyDrive::decl(),
        AssemblyInterference::decl(),
        AssemblyPair::decl(),
        AssemblyResult::decl(),
        RemoveTarget::decl(), RemoveObjects::decl(), SolidAlign::decl(), AlignObjects::decl(), AlignMode::decl(), AlignGeometry::decl(), AlignReference::decl(), AlignSnap::decl(), AlignGuide::decl(), SolidMove::decl(), SolidMirror::decl(), SpatialTransform::decl(), ActivatePart::decl(), PartDatum::decl(), PartOrigin::decl(), MoveSpace::decl(), PartAction::decl(), PartCommand::decl(), PartInstance::decl(), Parts::decl(),
        BooleanMode::decl(),
        SolidBoolean::decl(),
        BodyKind::decl(),
        SurfaceGrid::decl(),
        SurfaceNet::decl(),
        SurfaceFalloff::decl(),
        SurfaceSoftSelection::decl(),
        SurfaceSmoothing::decl(),
        SurfacePoleChange::decl(),
        MeshBoundaryEdge::decl(),
        MeshBoundaryPoint::decl(),
        MeshSurfaceGuide::decl(),
        MeshFitFlatSurface::decl(),
        MeshFitCurvedSurface::decl(),
        MeshGuideNode::decl(),
        MeshFitMethod::decl(),
        MeshFitOffsetMode::decl(),
        GuideDraftRequest::decl(),
        GuidePanel::decl(),
        GuideSpan::decl(),
        GuideDraft::decl(),
        LegacyCurvedSurface::decl(),
        CurvedSurfaceInputs::decl(),
        BaseFlange::decl(),
        EdgeFlange::decl(),
        BendPosition::decl(), BendRelief::decl(), Bend::decl(),
        ConvertToSolid::decl(),
        BendOverride::decl(),
        BendExtent::decl(),
        Cutout::decl(),
        CutMode::decl(),
        BendCalculation::decl(),
        BendTableRow::decl(),
        PunchShape::decl(),

        SheetHole::decl(),
        SheetSlot::decl(),
        Punch::decl(),
        SheetRectangularPattern::decl(),
        SheetCircularPattern::decl(),
        SheetMirror::decl(),
        Unfold::decl(),
        Refold::decl(),
        FlangePlacement::decl(), FlangeReference::decl(), SheetRule::decl(), RuleOverrides::decl(), SheetEdge::decl(), SheetInfo::decl(), FlatPattern::decl(), FlatBend::decl(), SheetExport::decl(), SheetDirection::decl(), SheetRelief::decl(),
        PatchIssue::decl(),
        PatchCondition::decl(),
        SurfacePatch::decl(),
        ExtrudeNormalSource::decl(), SurfaceExtrude::decl(),
        SurfaceRevolve::decl(),
        SurfaceSweepProfile::decl(), SurfaceSweepStation::decl(),
        SurfaceSweepSection::decl(), SurfaceSweepParameters::decl(),
        SurfaceSweep::decl(),
        SurfaceLoftSection::decl(),
        SurfaceLoft::decl(),
        SurfaceStitch::decl(),
        SurfaceUnstitch::decl(),
        SurfaceMoveFaces::decl(),
        SurfaceDeleteFaces::decl(),
        SurfaceNormalsMode::decl(),
        SurfaceReverseNormals::decl(),
        SurfaceTrimCutter::decl(),
        SurfaceTrimMode::decl(),
        SurfaceTrim::decl(),
        SurfaceCutByPlane::decl(),
        SurfaceExtendMode::decl(),
        SurfaceExtendTarget::decl(),
        SurfaceExtend::decl(),
        SurfaceEditControlPoints::decl(),
        SurfaceImport::decl(),
        SurfaceNetQuery::decl(),
        SurfaceNetInfo::decl(),
        SurfaceProperties::decl(),
        SplitBodyTool::decl(),
        SplitBody::decl(),
        [ChamferEdge::decl(), ChamferEdgeScope::decl(), ChamferInputs::decl(), ChamferParameters::decl(), Chamfer::decl()].join("\nexport "),
        [MeshImport::decl(), MeshMove::decl(), MeshSimplifyMode::decl(), MeshRegions::decl(),
         MeshGenerateRegions::decl(), MeshRegenerateRegions::decl(), MeshCombineRegions::decl(), MeshSplitRegion::decl(), MeshCreateRegion::decl(), MeshReassignTriangles::decl(), MeshAssignSurface::decl(), MeshRefitRegions::decl(), MeshRemoveRegions::decl(),
         RegionAction::decl(), RegionMethod::decl(), MeshRecognition::decl(), RegionSurface::decl(), MeshRegionData::decl(), MeshRegion::decl(), RegionCircle::decl(), MeshSurfaceKind::decl(), RegionOrigin::decl(), MeshDiagnostics::decl(), MeshPointsToPlane::decl(), MeshPointsToPerpendicularPlane::decl(), MeshPointsToParallelPlane::decl(), MeshPlaneSamples::decl(), MeshParallelPlanes::decl(), MeshCrossSections::decl(), SectionMode::decl(), FittedPlane::decl(), MeshScaleMultiplier::decl(), MeshScaleCoordinates::decl(), MeshScaleGuide::decl(), MeshScale::decl(), MeshDistance::decl(), MeshCalibrate::decl(), MeshOrient::decl(), MeshSimplify::decl(), SupportOutput::decl(), SupportSeparation::decl(), SupportSurfaces::decl(), SupportCutoffPlane::decl(), CutSurface::decl(), PinStyle::decl(), PinMeshPreview::decl(), CutWithPins::decl(), MembraneSlot::decl(), BranchedSlot::decl(), BranchDirection::decl(), MembraneBottom::decl(), BranchedBottom::decl(), MembraneSide::decl(), BranchedSide::decl(), MeshTessellate::decl(), MeshFormat::decl(), ImportSolidFormat::decl(), ImportSolidInputs::decl(), ImportSolid::decl()].join("\nexport "),
        SolidPatternSources::decl(), SolidPatternDirection::decl(), SolidPatternLayout::decl(), SolidPattern::decl(),
        Loft::decl(), LoftEnd::decl(), LoftContinuity::decl(), LoftSection::decl(), LoftConnection::decl(),
        helical::helical_declarations().join("\nexport "),
        sweep::sweep_declarations().join("\nexport "),
        revolve::revolve_declarations().join("\nexport "),
        ExtrudeMode::decl(),
        ExtrudeType::decl(),
        ObjectExtent::decl(),
        ExtrudeStart::decl(),
        ExtrudeExtent::decl(),
        SymmetricLength::decl(),
        ExtrudeDirection::decl(),
        ExtrudeParameters::decl(),
        Profiles::decl(),
        ProfileRef::decl(),
        ExtrudeFaceSelector::decl(),
        ExtrudeFaceQuery::decl(),
        ExtrudeInputs::decl(),
        Operation::decl(),
        Feature::decl(),
        FitDiagnostics::decl(),
        FeaturePreview::decl(),
        FeatureResult::decl(),
        TimelineEntry::decl(),
        timeline::timeline_declarations().join("\nexport "),
        parameters::parameter_declarations().join("\nexport "),
        SceneQuery::decl(),
        VolumeUnit::decl(),
        Volume::decl(),
        TriangleMesh::decl(),
        BodyProperties::decl(),
        SurfaceType::decl(),
        FaceProperties::decl(),
        MeasureScene::decl(),
        MeasurePick::decl(),
        MeasureGeometry::decl(),
        MeasuredItem::decl(),
        MeasureDistance::decl(),
        MeasurePair::decl(),
        MeasureAngle::decl(),
        Measurement::decl(),
        ShapeFormat::decl(),
        ExportEncoding::decl(),
        StepSchema::decl(),
        ExportTarget::decl(),
        ExportScope::decl(),
        ExportMeshQuality::decl(),
        ImageFormat::decl(),
        Projection::decl(),
        CameraFit::decl(),
        CameraOptions::decl(),
        ExportScene::decl(),
        CaptureScene::decl(),
        EncodedFile::decl(),
        CreateScene::decl(),
        CreateSketch::decl(),
        AddPrimitive::decl(),
        SketchQuery::decl(),
        SketchViewQuery::decl(),
        SketchProxyQuery::decl(),
        Extrude::decl(),
        ModelingRequest::<Extrude>::decl(),
        EdgeRef::decl(),
        ProxyFace::decl(),
        ProxyEdge::decl(),
        BodyProxy::decl(),
        BodyVertex::decl(),
        BodyRevision::decl(),
        ProxyQuery::decl(),
        BodyQuery::decl(),
        CamMachine::decl(),
        CamPreset::decl(),
        CamTool::decl(),
        CamFixture::decl(),
        CamSetup::decl(),
        CamHeight::decl(),
        CamTab::decl(),
        CamOperation::decl(),
        CamOverrides::decl(),
        CamStep::decl(),
        CamGroup::decl(),
        CamState::decl(),
        CamSaveSetup::decl(),
        CamSaveStep::decl(),
        CamEdit::decl(),
        CamQuery::decl(),
        CamExport::decl(),
        CamFrame::decl(),
        CamMotion::decl(),
        CamPath::decl(),
        CamSpindle::decl(),
        CamProgram::decl(),
        CamFile::decl(),
        CamAction::decl(),
        CamReference::decl(),
        CamEntry::decl(),
        CamSide::decl(),
        CamKind::decl(),
        CamPurpose::decl(),
        CamGeometry::decl(),
        Request::decl(),
        Response::decl(),
        ErrorCode::decl(),
        CoreError::decl(),
    ];
    let mut output = String::from("// Generated by pamatcad bindings. Do not edit.\n\n");
    for declaration in declarations
        .into_iter()
        .chain(crate::sketch::types::declarations())
    {
        output.push_str("export ");
        output.push_str(&declaration);
        output.push('\n');
    }
    output.push_str(concat!(
        "export type ExtrudeFeature = Feature & { operation: Extract<Operation, { type: \"extrude\" }> };\n",
        "export type ExtrudePreview = FeaturePreview & { operation: ExtrudeFeature[\"operation\"] };\n",
        "export type ExtrudeResult = ExtrudeFeature | ExtrudePreview;\n",
        "export type FilletFeature = Feature & { operation: Extract<Operation, { type: \"fillet\" }> };\n",
        "export type FilletPreview = FeaturePreview & { operation: FilletFeature[\"operation\"] };\n",
        "export type FilletResult = FilletFeature | FilletPreview;\n",
        "export type ShellFeature = Feature & { operation: Extract<Operation, { type: \"shell\" }> };\n",
        "export type OffsetFaceFeature = Feature & { operation: Extract<Operation, { type: \"offsetFace\" }> };\n",
        "export type ShellPreview = FeaturePreview & { operation: ShellFeature[\"operation\"] };\n",
        "export type OffsetFacePreview = FeaturePreview & { operation: OffsetFaceFeature[\"operation\"] };\n",
        "export type ShellResult = ShellFeature | ShellPreview;\n",
        "export type OffsetFaceResult = OffsetFaceFeature | OffsetFacePreview;\n",
        "export type ChamferFeature = Feature & { operation: Extract<Operation, { type: \"chamfer\" }> };\n",
        "export type ChamferPreview = FeaturePreview & { operation: ChamferFeature[\"operation\"] };\n",
        "export type ChamferResult = ChamferFeature | ChamferPreview;\n",
        "export type LoftFeature = Feature & { operation: Extract<Operation, { type: \"loft\" }> };\n",
        "export type LoftPreview = FeaturePreview & { operation: LoftFeature[\"operation\"] };\n",
        "export type LoftResult = LoftFeature | LoftPreview;\n",
        "export type SweepFeature = Feature & { operation: Extract<Operation, { type: \"sweep\" }> };\n",
        "export type SweepPreview = FeaturePreview & { operation: SweepFeature[\"operation\"] };\n",
        "export type SweepResult = SweepFeature | SweepPreview;\n",
        "export type RevolveFeature = Feature & { operation: Extract<Operation, { type: \"revolve\" }> };\n",
        "export type RevolvePreview = FeaturePreview & { operation: RevolveFeature[\"operation\"] };\n",
        "export type RevolveResult = RevolveFeature | RevolvePreview;\n",
    ));
    output.push_str("export const commandCapabilities = {\n");
    for (method, source) in COMMAND_CAPABILITIES {
        let capability = match source {
            Some(operation) => format!("supportsPatterns: true, operation: \"{}\"", operation.to_lowercase()),
            None => "supportsPatterns: false".to_owned(),
        };
        output.push_str(&format!("  \"{method}\": {{ {capability} }},\n"));
    }
    output.push_str("} as const;\n");
    output
}
