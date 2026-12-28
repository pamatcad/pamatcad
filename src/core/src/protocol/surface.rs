use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceGrid {
    pub plane: PlaneRef,
    pub width: Formula<LengthUnit>,
    pub height: Formula<LengthUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub u: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub v: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub degree_u: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub degree_v: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceNet {
    pub u: usize,
    pub v: usize,
    pub degree_u: usize,
    pub degree_v: usize,
    pub poles: Vec<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub weights: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub knots_u: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub knots_v: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub periodic_u: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub periodic_v: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum SurfaceFalloff {
    Linear,
    Smooth,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceSoftSelection {
    pub radius: usize,
    pub falloff: SurfaceFalloff,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceSmoothing {
    pub strength: f64,
    pub passes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preserve_boundary: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfacePoleChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub normal: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub soft_selection: Option<SurfaceSoftSelection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smoothing: Option<SurfaceSmoothing>,
    pub u: usize,
    pub v: usize,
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
    pub weight: Option<Formula<ScalarUnit>>,
}

/// Boundary edge indices follow the original, zero-based selection order.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PatchIssue {
    Gap {
        edges: Vec<usize>,
        from: [f64; 3],
        to: [f64; 3],
        #[serde(rename = "distanceMm")]
        #[ts(rename = "distanceMm")]
        distance_mm: f64,
        candidate: bool,
    },
    Branch { edges: Vec<usize>, at: [f64; 3] },
    OpenEnd { edges: Vec<usize>, at: [f64; 3] },
    SeparateLoop { edges: Vec<usize> },
    Support { edges: Vec<usize> },
    Continuity { edges: Vec<usize> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchCondition {
    pub continuity: LoftContinuity,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub support: Option<FaceRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfacePatch {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub boundary: Option<ConstructionPath>,
    // Indexed before loop ordering and reversal.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub conditions: Option<Vec<PatchCondition>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub interior_points: Option<Vec<ConstructionPointInput>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub guides: Option<Vec<ConstructionPath>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grid: Option<SurfaceGrid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub net: Option<SurfaceNet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub continuity: Option<LoftContinuity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub supports: Option<Vec<FaceRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub points: Option<Vec<[f64; 3]>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtrudeNormalSource { Face, Region }

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceExtrude {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub normal_from: Option<ExtrudeNormalSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile: Option<ConstructionPath>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub regions: Vec<RegionRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parameters: Option<ExtrudeParameters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub distance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub direction: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub taper: Option<Formula<AngleUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceRevolve {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile: Option<ConstructionPath>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub regions: Vec<RegionRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    pub axis: RevolveAxis,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parameters: Option<RevolveParameters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle: Option<Formula<AngleUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum SurfaceSweepProfile {
    Curves(ConstructionPath),
    Profile(ProfileRef),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SurfaceSweepStation {
    pub profile: SurfaceSweepProfile,
    pub percentage: Formula<ScalarUnit>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SurfaceSweepSection {
    Constant,
    Scale { #[serde(rename = "endPercent")] #[ts(rename = "endPercent")] end_percent: Formula<ScalarUnit> },
    Sections { sections: Vec<SurfaceSweepStation> },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SurfaceSweepParameters {
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub orientation: SweepOrientation,
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub placement: SweepPlacement,
    #[serde(skip_serializing_if = "Option::is_none")] #[ts(optional)] pub section: Option<SurfaceSweepSection>,
    #[serde(default)] #[ts(optional, as = "Option<_>")] pub transition: SweepTransition,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceSweep {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub draft: Option<bool>,
    pub scene_id: String,
    pub profile: SurfaceSweepProfile,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub additional_profiles: Vec<ProfileRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parameters: Option<SurfaceSweepParameters>,
    pub path: ConstructionPath,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub guide: Option<ConstructionPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fixed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<Formula<ScalarUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum SurfaceLoftSection {
    Point {
        point: ConstructionPointInput,
        // A sheet may have several vertices with exactly the same supporting faces.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        anchor: Option<[f64; 3]>,
    },
    Profile {
        profile: ProfileRef,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        offset: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        continuity: Option<LoftContinuity>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        strength: Option<Formula<ScalarUnit>>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        points: Vec<[f64; 2]>,
    },
    Curves {
        curves: Vec<ConstructionCurve>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        strength: Option<Formula<ScalarUnit>>,
        // Indexed by input curve, before ordering, reversal or connection splits.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        supports: Vec<Option<FaceRef>>,
        // Omitted directions allow automatic matching. Explicit false is a manual choice.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        reverse: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        continuity: Option<LoftContinuity>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        points: Vec<[f64; 2]>,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceLoft {
    pub scene_id: String,
    pub sections: Vec<SurfaceLoftSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smooth: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rails: Option<Vec<ConstructionPath>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceStitch {
    pub scene_id: String,
    pub bodies: Vec<BodyRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance: Option<Formula<LengthUnit>>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceUnstitch {
    pub scene_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub faces: Vec<FaceRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub keep_connected: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub edges: Vec<ConstructionCurve>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceMoveFaces {
    pub scene_id: String,
    pub faces: Vec<FaceRef>,
    #[ts(optional)]
    pub pivot: Option<ConstructionPointInput>,
    pub translation: [Formula<LengthUnit>; 3],
    pub rotation: [Formula<AngleUnit>; 3],
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub copy: bool,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceDeleteFaces {
    pub scene_id: String,
    pub faces: Vec<FaceRef>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceReverseNormals {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<BodyRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub bodies: Vec<BodyRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<SurfaceNormalsMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reference: Option<BodyRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceNormalsMode {
    Reverse,
    Consistent,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum SurfaceTrimCutter {
    Sketch { path: ConstructionPath },
    Surface { body: BodyRef },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceTrimMode {
    Both,
    Keep,
    Remove,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceTrim {
    pub scene_id: String,
    pub body: BodyRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cutters: Option<Vec<SurfaceTrimCutter>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<SurfaceTrimMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub regions: Option<Vec<[f64; 3]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cutter: Option<BodyRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub boundary: Option<ConstructionPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub keep: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub inside: Option<bool>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceCutByPlane {
    pub scene_id: String,
    pub body: BodyRef,
    pub plane: SketchSupport,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum SurfaceExtendMode {
    Natural,
    Straight,
    Tangent,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum SurfaceExtendTarget {
    Plane(PlaneRef),
    Face(FaceRef),
    Body(BodyRef),
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceExtend {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edge: Option<ConstructionCurve>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edges: Option<Vec<ConstructionCurve>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub entire_loop: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub distance: Option<Formula<LengthUnit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub target: Option<SurfaceExtendTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<SurfaceExtendMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub direction: Option<RevolveAxis>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceEditControlPoints {
    pub scene_id: String,
    pub face: FaceRef,
    pub changes: Vec<SurfacePoleChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub insert_u: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub insert_v: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub degree_u: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub degree_v: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layout: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceImport {
    pub scene_id: String,
    pub filename: String,
    pub base64: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceNetQuery {
    pub face: FaceRef,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceNetInfo {
    pub normals: Vec<[f64; 3]>,
    pub net: SurfaceNet,
    pub layout: String,
    pub locked: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub inactive: Vec<usize>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SurfaceProperties {
    pub area_mm2: f64,
    pub free_edges: usize,
    pub faces: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BodyKind {
    Solid,
    Surface,
    Mesh,
}
