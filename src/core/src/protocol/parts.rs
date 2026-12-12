use super::*;
use std::collections::BTreeMap;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum PartAction {
    Create {
        name: String,
        parent: Option<String>,
        #[serde(default)]
        objects: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        origin: Option<[f64; 3]>,
    },
    Instance {
        part: String,
        parent: Option<String>,
    },
    Place {
        instances: Vec<String>,
        transform: SpatialTransform,
        copy: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        resolved: Option<PlacementMatrix>,
    },
    MoveSketches {
        sketches: Vec<String>,
        transform: SpatialTransform,
        copy: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        resolved: Option<PlacementMatrix>,
    },
    Rename {
        part: String,
        name: String,
    },
    Ground {
        instance: String,
        grounded: bool,
    },
    Transfer {
        objects: Vec<String>,
        destination: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sources: Option<BTreeMap<String, Vec<String>>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "destinationPath"
        )]
        #[ts(optional, rename = "destinationPath")]
        destination_path: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        placements: Option<BTreeMap<String, PlacementMatrix>>,
    },
}

impl PartAction {
    pub(crate) fn references(&self) -> Vec<&str> {
        match self {
            Self::Create {
                parent, objects, ..
            } => objects
                .iter()
                .map(String::as_str)
                .chain(parent.as_deref())
                .collect(),
            Self::Instance { part, parent } => std::iter::once(part.as_str())
                .chain(parent.as_deref())
                .collect(),
            Self::Place { instances, .. } => instances.iter().map(String::as_str).collect(),
            Self::Rename { part, .. } => vec![part],
            Self::Ground { instance, .. } => vec![instance],
            Self::MoveSketches { sketches, .. } => sketches.iter().map(String::as_str).collect(),
            Self::Transfer {
                objects,
                destination,
                sources,
                destination_path,
                ..
            } => objects
                .iter()
                .chain(sources.iter().flat_map(|m| m.values().flatten()))
                .chain(destination_path.iter().flatten())
                .map(String::as_str)
                .chain(destination.as_deref())
                .collect(),
        }
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PartCommand {
    pub scene_id: String,
    pub action: PartAction,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct PartInstance {
    pub placement: PlacementMatrix,
    pub part: String,
    pub parent: Option<String>,
    pub grounded: bool,
}

#[derive(Debug, Default, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Parts {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub removed_occurrences: Vec<String>,
    pub related_features: BTreeMap<String, Vec<String>>,
    pub linked_sketches: BTreeMap<String, String>,
    pub definitions: BTreeMap<String, String>,
    pub instances: BTreeMap<String, PartInstance>,
    pub owners: BTreeMap<String, String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivatePart {
    pub scene_id: String,
    pub part: Option<String>,
}
