use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PointRef {
    pub scene_id: String,
    pub id: String,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaneDisplay {
    pub min_u: f64,
    pub max_u: f64,
    pub min_v: f64,
    pub max_v: f64,
}
impl PlaneDisplay {
    pub(crate) fn builtin() -> Self {
        Self {
            min_u: 2.,
            max_u: 18.,
            min_v: 2.,
            max_v: 18.,
        }
    }
}
impl Default for PlaneDisplay {
    fn default() -> Self {
        Self {
            min_u: -10.,
            max_u: 10.,
            min_v: -10.,
            max_v: 10.,
        }
    }
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ConstructionPlane {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub contours: Vec<Vec<[f64; 2]>>,
    pub reference: PlaneRef,
    pub name: String,
    pub frame: PlaneFrame,
    pub display: PlaneDisplay,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ConstructionPoint {
    pub reference: PointRef,
    pub name: String,
    pub position: [f64; 3],
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConstructionCurve {
    Helix { helix: HelixRef },
    Sketch {
        curve: LineRef,
    },
    Edge {
        edge: EdgeRef,
        #[serde(default)]
        #[ts(optional, as = "Option<_>")]
        faces: Vec<FaceRef>,
    },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConstructionPointInput {
    Sketch {
        point: SketchEntityRef,
    },
    Vertex {
        vertex: VertexRef,
        #[serde(default)]
        #[ts(optional, as = "Option<_>")]
        faces: Vec<FaceRef>,
    },
    Construction {
        point: PointRef,
    },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConstructionPath {
    pub curves: Vec<ConstructionCurve>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub reverse: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConstructionCircle {
    Curve { curve: ConstructionCurve },
    Cylinder { face: FaceRef },
    Face { face: FaceRef },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConstructionDefinition {
    OffsetPlane {
        support: SketchSupport,
        offset: Formula<LengthUnit>,
    },
    AnglePlane {
        line: RevolveAxis,
        #[serde(rename = "referencePlane")]
        #[ts(rename = "referencePlane")]
        #[ts(optional = nullable)]
        reference_plane: Option<SketchSupport>,
        angle: Formula<AngleUnit>,
    },
    TangentPlane {
        face: FaceRef,
        angle: Formula<AngleUnit>,
    },
    Midplane {
        line: ConstructionCurve,
    },
    ThreePointPlane {
        points: [ConstructionPointInput; 3],
    },
    PathPlane {
        path: ConstructionPath,
        percentage: Formula<ScalarUnit>,
    },
    CircleAxis {
        source: ConstructionCircle,
    },
    TwoPointAxis {
        points: [ConstructionPointInput; 2],
    },
    NormalAxis {
        point: ConstructionPointInput,
        support: SketchSupport,
    },
    Midpoint {
        line: ConstructionCurve,
    },
    PathPoint {
        path: ConstructionPath,
        percentage: Formula<ScalarUnit>,
    },
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ConstructionKind {
    Plane,
    Axis,
    Point,
}
impl ConstructionDefinition {
    pub(crate) fn kind(&self) -> ConstructionKind {
        match self {
            Self::CircleAxis { .. } | Self::TwoPointAxis { .. } | Self::NormalAxis { .. } => {
                ConstructionKind::Axis
            }
            Self::Midpoint { .. } | Self::PathPoint { .. } => ConstructionKind::Point,
            _ => ConstructionKind::Plane,
        }
    }
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Self::OffsetPlane { .. } => "Offset plane",
            Self::AnglePlane { .. } => "Plane at angle",
            Self::TangentPlane { .. } => "Tangent plane",
            Self::Midplane { .. } => "Midplane",
            Self::ThreePointPlane { .. } => "Plane through three points",
            Self::PathPlane { .. } => "Plane at path",
            Self::CircleAxis { .. } => "Axis through circle / cylinder",
            Self::TwoPointAxis { .. } => "Axis through two points",
            Self::NormalAxis { .. } => "Axis perpendicular to plane",
            Self::Midpoint { .. } => "Midpoint",
            Self::PathPoint { .. } => "Point at path",
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConstructionGeometry {
    Plane { frame: PlaneFrame },
    Axis { geometry: AxisGeometry },
    Point { position: [f64; 3] },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ConstructionGuide {
    pub origin: [f64; 3],
    pub direction: [f64; 3],
    pub radial: [f64; 3],
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateConstruction {
    pub scene_id: String,
    pub definition: ConstructionDefinition,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ResizePlane {
    pub plane: PlaneRef,
    pub display: PlaneDisplay,
}

pub(super) fn construction_declarations() -> Vec<String> {
    vec![
        PointRef::decl(),
        PlaneDisplay::decl(),
        ConstructionPlane::decl(),
        ConstructionPoint::decl(),
        ConstructionCurve::decl(),
        ConstructionPointInput::decl(),
        ConstructionPath::decl(),
        ConstructionCircle::decl(),
        ConstructionKind::decl(),
        ConstructionDefinition::decl(),
        ConstructionGeometry::decl(),
        ConstructionGuide::decl(),
        CreateConstruction::decl(),
        ResizePlane::decl(),
    ]
}
