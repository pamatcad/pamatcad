use super::*;
use crate::model::mesh::MeshAsset;
use std::sync::Arc;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GuideDraftRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub base_revision: Option<String>,
    #[serde(default)]
    pub validate: bool,
}

#[derive(Clone, Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuidePanel {
    pub id: u32,
    // Row-major square grid. Omitted on a cache hit against the requested base.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as="Option<_>")]
    pub positions: Vec<[f32; 3]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as="Option<_>")]
    pub normals: Vec<[f32; 3]>,
}

#[derive(Clone, Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuideSpan {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<usize>,
    pub segment: usize,
    pub positions: Vec<[f64; 3]>,
}

#[derive(Clone, Debug, Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GuideDraft {
    pub validated: bool,
    pub panels: Vec<GuidePanel>,
    pub rebuilt: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as="Option<_>")]
    pub adjusted_spans: Vec<GuideSpan>,
}

/// Display geometry in part coordinates. Triangle lists contain three positions per triangle.
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Default, Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FitDiagnostics {
    pub rejected_triangles: Vec<[f64; 3]>,
    pub tight_bend_triangles: Vec<[f64; 3]>,
    pub collapse_points: Vec<[f64; 3]>,
    pub intersections: Vec<Vec<[f64; 3]>>,
    pub reversed_triangles: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum MeshFormat {
    Stl,
    Obj,
    #[serde(rename = "3mf")]
    #[ts(rename = "3mf")]
    ThreeMf,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshBoundaryEdge {
    pub curve: ConstructionCurve,
    #[serde(default)]
    #[ts(optional, as = "Option<bool>")]
    pub reversed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub continuity: Option<LoftContinuity>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshBoundaryPoint {
    pub position: [f64; 3],
    #[serde(default)]
    #[ts(optional, as = "Option<bool>")]
    pub sharp: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edge_to_next: Option<MeshBoundaryEdge>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshFitFlatSurface {
    pub scene_id: String,
    pub boundary: Vec<MeshBoundaryPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parallel_to: Option<SketchSupport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshSurfaceGuide {
    pub normal: [f64; 3],
    // Accept curvature tensors from older timelines. Only the normal guides the fit.
    #[serde(default, skip_serializing)]
    #[ts(skip)]
    pub curvature: Option<[f64; 6]>,
    pub confidence: f64,
}

// Both archive generations use one timeline operation. Only an edit of
// an existing point-only fit may use the legacy inputs in a live request.
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum CurvedSurfaceInputs {
    Guides(MeshFitCurvedSurface),
    #[cfg_attr(feature = "api-schema", schemars(skip))]
    Legacy(LegacyCurvedSurface),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LegacyCurvedSurface {
    pub scene_id: String,
    pub boundary: Vec<MeshBoundaryPoint>,
    pub points: Vec<[f64; 3]>,
    // Optional local measurements in boundary order followed by interior point order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<Option<MeshSurfaceGuide>>>")]
    pub guides: Vec<Option<MeshSurfaceGuide>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[serde(alias = "followMeshCurvature")]
    pub follow_mesh_tangency: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[serde(alias = "curvatureInfluence")]
    pub tangency_influence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum MeshGuideNode {
    Boundary {
        #[serde(rename = "boundaryIndex", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "boundaryIndex")]
        boundary_index: Option<usize>,
        segment: usize,
        parameter: f64,
    },
    Point {
        position: [f64; 3],
        #[serde(default)]
        #[ts(optional, as = "Option<bool>")]
        sharp: bool,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeshFitMethod {
    PointFitting,
    CurveNetwork,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeshFitOffsetMode {
    Normal,
    Radial,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshFitCurvedSurface {
    pub scene_id: String,
    // Execution only. Removed before binding references or recording the operation.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub draft: Option<GuideDraftRequest>,
    pub boundary: Vec<MeshBoundaryPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub additional_boundaries: Option<Vec<Vec<MeshBoundaryPoint>>>,
    pub nodes: Vec<MeshGuideNode>,
    pub lines: Vec<Vec<usize>>,
    // Selected line and percent. The editor bakes the resulting positions on acceptance.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub straighten: Option<(usize, f64)>,
    // Source picks for exact re-trimming of crossing splines (line, local pick, original position).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub slide_origins: Option<Vec<(usize, usize, [f64; 3])>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<MeshFitMethod>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub continuity: Option<LoftContinuity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smoothing: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preserve_points: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset_mode: Option<MeshFitOffsetMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshPointsToPlane {
    pub scene_id: String,
    pub points: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshPointsToPerpendicularPlane {
    pub scene_id: String,
    pub references: Vec<PlaneRef>,
    pub points: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshPointsToParallelPlane {
    pub scene_id: String,
    pub reference: PlaneRef,
    pub points: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshPlaneSamples {
    pub key: u32,
    pub points: Vec<[f64; 3]>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshParallelPlanes {
    pub scene_id: String,
    pub planes: Vec<MeshPlaneSamples>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FittedPlane {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub contours: Vec<Vec<[f64; 2]>>,
    pub key: u32,
    pub frame: PlaneFrame,
    pub display: PlaneDisplay,
}

pub(crate) fn parallel_plane_id(feature: &str, key: u32) -> String {
    format!("{feature}:plane:{key}")
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshImport {
    pub scene_id: String,
    pub filename: String,
    pub format: MeshFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source_unit: Option<LengthUnit>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub center: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub translation: Option<[Formula<LengthUnit>; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotation: Option<[Formula<AngleUnit>; 3]>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) source: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshScale {
    pub body: BodyRef,
    pub multiplier: MeshScaleMultiplier,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub coordinate_system: Option<MeshScaleCoordinates>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum MeshScaleMultiplier {
    Independent { x: Formula<ScalarUnit>, y: Formula<ScalarUnit>, z: Formula<ScalarUnit> },
    Proportional(Formula<ScalarUnit>),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum MeshScaleCoordinates {
    World,
    Mesh,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeshScaleGuide {
    pub center: [f64; 3],
    pub axes: [[f64; 3]; 3],
    pub half_size: [f64; 3],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshDistance {
    pub start: [f64; 3],
    pub end: [f64; 3],
    pub length: Formula<LengthUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshCalibrate {
    pub body: BodyRef,
    pub distances: Vec<MeshDistance>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshOrient {
    pub body: BodyRef,
    pub xy: PlaneRef,
    pub xz: PlaneRef,
    pub yz: PlaneRef,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub move_to_origin: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy_construction: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub flip_x: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub flip_z: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshMove {
    pub scene_id: String,
    pub bodies: Vec<BodyRef>,
    #[ts(optional)]
    pub pivot: Option<ConstructionPointInput>,
    pub translation: [Formula<LengthUnit>; 3],
    pub rotation: [Formula<AngleUnit>; 3],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum MeshSimplifyMode {
    Adaptive,
    Uniform,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeshDiagnostics {
    pub open_edges: u32,
    pub non_manifold_edges: u32,
    pub components: u32,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshSimplify {
    pub body: BodyRef,
    pub target_polygons: usize,
    pub mode: MeshSimplifyMode,
    pub preserve_boundaries: bool,
    pub preserve_sharp_edges: bool,
    pub feature_angle: Formula<AngleUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance_mm: Option<Formula<LengthUnit>>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub optimize_positions: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub remove_fragments: bool,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshTessellate {
    pub bodies: Vec<BodyRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mesh: Option<ExportMeshQuality>,
    #[serde(default = "keep_original")]
    #[ts(optional, as = "Option<_>")]
    pub keep_original_body: bool,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshAsset>>,
}

fn keep_original() -> bool {
    true
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SupportSeparation {
    ThinPlane {
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        thickness: Option<Formula<LengthUnit>>,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        connection_width: Option<Formula<LengthUnit>>,
    },
    Tabs {
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<Formula<LengthUnit>>,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        spacing: Option<Formula<LengthUnit>>,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        connection_width: Option<Formula<LengthUnit>>,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum SupportSurfaces {
    Faces { faces: Vec<FaceRef> },
    Triangles { triangles: Vec<usize> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum SupportOutput {
    Solid,
    #[default]
    Mesh,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum SupportCutoffPlane {
    Plane { plane: PlaneRef },
    Face { face: FaceRef },
    Triangle { body: BodyRef, triangle: usize },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MembraneSlot {
    pub body: BodyRef,
    pub points: Vec<[f64; 3]>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutoff_plane: Option<SupportCutoffPlane>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thickness: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separation: Option<SupportSeparation>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub output: SupportOutput,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) mesh_asset: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchedSlot {
    pub body: BodyRef,
    pub points: Vec<[f64; 3]>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutoff_plane: Option<SupportCutoffPlane>,
    pub surfaces: SupportSurfaces,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_spacing: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thickness: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separation: Option<SupportSeparation>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub output: SupportOutput,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) mesh_asset: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BranchDirection {
    #[default]
    Perpendicular,
    Parallel,
}

fn solid_output() -> SupportOutput { SupportOutput::Solid }

macro_rules! path_support {
    ($name:ident, $($field:ident: $ty:ty),+) => {
        #[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
        #[derive(Clone, Debug, Serialize, Deserialize, TS)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name {
            pub body: BodyRef,
            pub points: Vec<[f64; 3]>,
            pub surfaces: SupportSurfaces,
            #[ts(optional)]
            #[serde(skip_serializing_if = "Option::is_none")]
            pub base_plane: Option<SupportCutoffPlane>,
            #[ts(optional)]
            #[serde(skip_serializing_if = "Option::is_none")]
            pub thickness: Option<Formula<LengthUnit>>,
            #[ts(optional)]
            #[serde(skip_serializing_if = "Option::is_none")]
            pub separation: Option<SupportSeparation>,
            $(
                #[ts(optional)]
                #[serde(skip_serializing_if = "Option::is_none")]
                pub $field: Option<$ty>,
            )+
            #[serde(default = "solid_output")]
            #[ts(optional, as = "Option<SupportOutput>")]
            pub output: SupportOutput,
            #[serde(skip)]
            #[ts(skip)]
            pub(crate) mesh_asset: Option<Arc<MeshAsset>>,
        }
    };
}

path_support!(MembraneBottom, bottom_extension: Formula<LengthUnit>);
path_support!(BranchedBottom, bottom_extension: Formula<LengthUnit>,
    branch_direction: BranchDirection, branch_count: u32, branch_spacing: Formula<LengthUnit>);
path_support!(MembraneSide, base_extension: Formula<LengthUnit>, end_width: Formula<LengthUnit>, flip: bool);
path_support!(BranchedSide, base_extension: Formula<LengthUnit>, end_width: Formula<LengthUnit>, flip: bool,
    branch_direction: BranchDirection, branch_count: u32, branch_spacing: Formula<LengthUnit>);

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum PinStyle {
    #[default]
    Round,
    Triangle,
    Square,
    // Preserve the original rectangular connector when replaying old files.
    #[ts(skip)]
    #[cfg_attr(feature = "api-schema", schemars(skip))]
    Rectangle,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum CutSurface {
    #[default]
    Exact,
    Smoothed,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CutWithPins {
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub pin_style: PinStyle,
    #[ts(skip)]
    #[cfg_attr(feature = "api-schema", schemars(skip))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_height: Option<Formula<LengthUnit>>,
    pub body: BodyRef,
    pub points: Vec<[f64; 3]>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_size: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub depth: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub taper: Option<Formula<AngleUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<Formula<LengthUnit>>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub surface: CutSurface,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub reverse: bool,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) mesh_asset: Option<Arc<MeshAsset>>,
}

/// Half-open runs of original triangles and world-space corners of new facets.
#[derive(Clone, Debug, Serialize, TS)]
pub struct PinMeshPreview {
    pub runs: Vec<u32>,
    pub shift: [f64; 3],
    // Base64-encoded little-endian float32 XYZ triples in triangle order.
    pub corners: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RegionAction {
    Generate,
    Combine,
    Split,
    Create,
    Reassign,
    Assign,
    Refit,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RegionMethod {
    Geometric,
    Angular,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MeshRecognition {
    Conservative,
    Aggressive,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RegionSurface {
    Plane,
    Cylinder,
    Cone,
    Unknown,
}

// A command only accepts the inputs that make sense for its selection.
macro_rules! region_input {
    ($name:ident, { $($required:ident: $ty:ty),* }, { $($option:ident: $value:ty),* }) => {
        #[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
        #[derive(Clone, Debug, Serialize, Deserialize, TS)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name {
            pub body: BodyRef,
            $(pub $required: $ty,)*
            $(
                #[serde(skip_serializing_if = "Option::is_none")]
                #[ts(optional)]
                pub $option: Option<$value>,
            )*
            #[serde(skip_serializing_if = "Option::is_none")]
            #[ts(optional)]
            pub tolerance_mm: Option<Formula<LengthUnit>>,
            #[serde(skip_serializing_if = "Option::is_none")]
            #[ts(optional)]
            pub input_key: Option<String>,
            #[serde(skip)]
            #[ts(skip)]
            pub(crate) output: Option<Arc<MeshRegionData>>,
        }
    };
}

macro_rules! generation_input {
    ($name:ident, $selection:tt) => {
        region_input!($name, $selection, {
            method: RegionMethod, recognition: MeshRecognition, detect_curved_surfaces: bool,
            smoothness_angle_degrees: Formula<AngleUnit>, curvature_tolerance_percent: f64,
            merge_sensitivity: f64, angle_degrees: Formula<AngleUnit>, min_triangles: usize
        });
    };
}

generation_input!(MeshGenerateRegions, {});
generation_input!(MeshRegenerateRegions, {regions: Vec<u32>});
region_input!(MeshCombineRegions, {regions: Vec<u32>}, {});
region_input!(MeshSplitRegion, {regions: Vec<u32>, triangles: Vec<usize>}, {});
region_input!(MeshCreateRegion, {triangles: Vec<usize>}, {});
region_input!(MeshReassignTriangles, {regions: Vec<u32>, triangles: Vec<usize>}, {});
region_input!(MeshAssignSurface, {regions: Vec<u32>, surface: RegionSurface}, {});
region_input!(MeshRefitRegions, {regions: Vec<u32>}, {});

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshRemoveRegions {
    pub body: BodyRef,
}

// Combined region operation used by earlier timelines.
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshRegions {
    pub body: BodyRef,
    pub action: RegionAction,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<u32>>")]
    pub regions: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<usize>>")]
    pub triangles: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<RegionMethod>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recognition: Option<MeshRecognition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detect_curved_surfaces: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smoothness_angle_degrees: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub curvature_tolerance_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub merge_sensitivity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle_degrees: Option<Formula<AngleUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance_mm: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min_triangles: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub surface: Option<RegionSurface>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub input_key: Option<String>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshRegionData>>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MeshSurfaceKind {
    Plane,
    Cylinder,
    Cone,
    Sphere,
    Torus,
    Smooth,
    Bezier,
    BSpline,
    Revolution,
    Extrusion,
    Offset,
    Other,
    Unknown,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RegionOrigin {
    Inherited,
    Generated,
    Manual,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RegionCircle {
    pub center: [f64; 3],
    pub axis: [f64; 3],
    pub radius: f64,
    pub sweep_degrees: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeshRegion {
    pub id: u32,
    pub origin: RegionOrigin,
    pub surface: MeshSurfaceKind,
    pub count: usize,
    pub area_mm2: f64,
    pub center: [f64; 3],
    pub axis: Option<[f64; 3]>,
    pub radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minor_radius: Option<f64>,
    pub half_angle_degrees: Option<f64>,
    pub max_error_mm: Option<f64>,
    pub rms_error_mm: Option<f64>,
    pub confidence: f64,
    pub adjacent: Vec<u32>,
    pub circles: Vec<RegionCircle>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MeshRegionData {
    pub triangle_regions: Vec<u32>,
    pub items: Vec<MeshRegion>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SectionMode {
    Single,
    Parallel,
    Radial,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshCrossSections {
    pub body: BodyRef,
    pub plane: SketchSupport,
    pub mode: SectionMode,
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    pub spacing: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    pub count: Option<u32>,
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
    #[ts(optional)]
    pub axis: Option<AxisRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_angle: Option<Formula<AngleUnit>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub symmetric: Option<bool>,
    // Two points in the offset support frame, in millimetres.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub axis_points: Option<[[f64; 2]; 2]>,
}
