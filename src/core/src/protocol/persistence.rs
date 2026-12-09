use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveScene {
    pub scene_id: String,
    // Opaque editor presentation JSON; never used for modeling.
    #[ts(optional)]
    pub presentation: Option<String>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenScene {
    pub base64: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SavedArchive {
    pub file: EncodedFile,
    pub thumbnail: EncodedFile,
    pub name: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OpenedArchive {
    pub thumbnail: EncodedFile,
    pub scene: SceneData,
    pub presentation: Option<String>,
    pub rebuilt: bool,
}

pub(super) fn persistence_declarations() -> Vec<String> {
    vec![
        SaveScene::decl(),
        OpenScene::decl(),
        SavedArchive::decl(),
        OpenedArchive::decl(),
    ]
}
