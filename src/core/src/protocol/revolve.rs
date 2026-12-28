use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum RevolveProfiles {
    Sketch(SketchRef),
    Region(RegionRef),
    Regions(Vec<RegionRef>),
    Face(FaceRef),
    Faces(Vec<FaceRef>),
}
impl RevolveProfiles {
    pub(crate) fn scene_id(&self) -> Option<&str> {
        match self {
            Self::Face(f) => Some(f.scene_id()),
            Self::Faces(fs) => fs.first().map(FaceRef::scene_id),
            Self::Sketch(s) => Some(&s.scene_id),
            Self::Region(r) => Some(&r.scene_id),
            Self::Regions(rs) => rs.first().map(|r| r.scene_id.as_str()),
        }
    }
    pub(crate) fn sketch_id(&self) -> Option<&str> {
        match self {
            Self::Face(_) | Self::Faces(_) => None,
            Self::Sketch(s) => Some(&s.id),
            Self::Region(r) => Some(&r.sketch_id),
            Self::Regions(rs) => rs.first().map(|r| r.sketch_id.as_str()),
        }
    }
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum GlobalAxis {
    X,
    Y,
    Z,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum RevolveAxis {
    Construction {
        axis: AxisRef,
    },
    Global {
        axis: GlobalAxis,
    },
    SketchLine {
        line: LineRef,
    },
    Edge {
        edge: EdgeRef,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<_>")]
        faces: Vec<FaceRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        direction: Option<[f64; 3]>,
    },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum RevolveLimit {
    Body(BodyRef),
    Face(FaceRef),
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum RevolveExtent {
    #[default]
    FullCircle,
    ToObject {
        object: RevolveLimit,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        direction: Option<ExtrudeDirection>,
    },
    Partial {
        #[serde(default)]
        #[ts(optional, as = "Option<_>")]
        sides: ExtrudeType,
        angle1: Formula<AngleUnit>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        angle2: Option<Formula<AngleUnit>>,
        #[serde(rename = "symmetricAngle", skip_serializing_if = "Option::is_none")]
        #[ts(optional, rename = "symmetricAngle")]
        symmetric_angle: Option<SymmetricLength>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        direction: Option<ExtrudeDirection>,
    },
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RevolveParameters {
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub extent: RevolveExtent,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<ExtrudeMode>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RevolveInputs {
    pub profile: RevolveProfiles,
    pub axis: RevolveAxis,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Revolve {
    pub profile: RevolveProfiles,
    pub axis: RevolveAxis,
    pub parameters: Box<RevolveParameters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<BodyRef>>,
}

pub(super) fn revolve_declarations() -> Vec<String> {
    vec![
        RevolveProfiles::decl(),
        GlobalAxis::decl(),
        RevolveAxis::decl(),
        RevolveLimit::decl(),
        RevolveExtent::decl(),
        RevolveParameters::decl(),
        RevolveInputs::decl(),
        Revolve::decl(),
    ]
}
