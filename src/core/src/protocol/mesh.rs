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
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MembraneSlot {
    pub body: BodyRef,
    pub points: Vec<[f64; 3]>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thickness: Option<Formula<LengthUnit>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separation: Option<SupportSeparation>,
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshAsset>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchedSlot {
    pub body: BodyRef,
    pub points: Vec<[f64; 3]>,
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
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) output: Option<Arc<MeshAsset>>,
}
