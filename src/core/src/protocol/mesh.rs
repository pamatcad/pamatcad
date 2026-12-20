use super::*;
use crate::model::mesh::MeshAsset;
use std::sync::Arc;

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
pub struct MeshPointsToPlane {
    pub scene_id: String,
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
    pub feature_angle: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance_mm: Option<f64>,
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
