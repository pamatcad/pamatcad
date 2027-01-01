use super::*;
use std::collections::BTreeMap;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureQuery {
    pub scene_id: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TimelineStatus {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub removed_objects: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub tessellated_sources: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<_>")]
    pub oriented_sources: Vec<String>,
    pub cursor: usize,
    pub head: usize,
    pub can_create: bool,
    pub revision: String,
    pub branch: String,
    pub branches: Vec<BranchInfo>,
    pub pattern_kinds: BTreeMap<String, String>,
    pub metadata: BTreeMap<String, FeatureMetadata>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineSeek {
    pub scene_id: String,
    pub after: usize,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheConfigure {
    pub scene_id: String,
    pub budget_bytes: usize,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DependencyNode {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub feature: Option<String>,
    pub definition_version: String,
    pub outputs: Vec<BodyRef>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, Serialize, TS, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct DependencyEdge {
    pub source: String,
    pub target: String,
    pub role: String,
    pub input_path: String,
    pub reference: String,
}
#[derive(Debug, Clone, Serialize, TS, Default)]
#[serde(rename_all = "camelCase")]
pub struct DependencyGraph {
    pub nodes: Vec<DependencyNode>,
    pub edges: Vec<DependencyEdge>,
    pub inputs: BTreeMap<String, Vec<String>>,
    pub consumers: BTreeMap<String, Vec<String>>,
    pub affected: BTreeMap<String, Vec<String>>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CacheCategory {
    pub name: String,
    pub entries: usize,
    pub bytes: Option<usize>,
    pub accounting: String,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CacheBreakdown {
    pub scope: String,
    pub budget_bytes: usize,
    pub resident_bytes: usize,
    pub pinned_bytes: usize,
    pub evictable_bytes: usize,
    pub resident_shapes: usize,
    pub pinned_shapes: usize,
    pub stored_shapes: usize,
    pub checkpoints: usize,
    #[ts(type = "number")]
    pub hits: u64,
    #[ts(type = "number")]
    pub restores: u64,
    #[ts(type = "number")]
    pub evictions: u64,
    #[ts(type = "number")]
    pub modeling_evaluations: u64,
    pub categories: Vec<CacheCategory>,
    pub notes: Vec<String>,
}

pub(super) fn timeline_declarations() -> Vec<String> {
    vec![
        FeatureQuery::decl(),
        BranchState::decl(),
        FeatureDiagnostic::decl(),
        BranchInfo::decl(),
        FeatureMetadata::decl(),
        FeatureMetadataUpdate::decl(),
        BranchCreate::decl(),
        BranchQuery::decl(),
        DependencyQuery::decl(),
        TimelineRecompute::decl(),
        TimelineReplay::decl(),
        RecomputeReport::decl(),
        TimelineAction::decl(),
        TimelineMutation::decl(),
        BranchImpact::decl(),
        TimelineImpact::decl(),
        RelatedQuery::decl(),
        RelatedFeatures::decl(),
        LogQuery::decl(),
        LogEntry::decl(),
        LogPage::decl(),
        TimelineStatus::decl(),
        TimelineSeek::decl(),
        CacheConfigure::decl(),
        DependencyNode::decl(),
        DependencyEdge::decl(),
        DependencyGraph::decl(),
        CacheCategory::decl(),
        CacheBreakdown::decl(),
    ]
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BranchState {
    UpToDate,
    Stale,
    Failed,
    NeedsRepair,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FeatureDiagnostic {
    pub feature: String,
    pub kind: String,
    pub input_path: Option<String>,
    pub message: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
    pub fork: Option<String>,
    pub state: BranchState,
    pub changed: Vec<String>,
    pub entries: Vec<TimelineEntry>,
    pub diagnostics: Vec<FeatureDiagnostic>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureMetadata {
    pub name: Option<String>,
    pub color: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureMetadataUpdate {
    pub scene_id: String,
    pub id: String,
    pub metadata: FeatureMetadata,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchCreate {
    pub scene_id: String,
    pub after: Option<String>,
    pub name: String,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchQuery {
    pub scene_id: String,
    pub branch: String,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DependencyQuery {
    pub scene_id: String,
    pub branch: Option<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineRecompute {
    pub scene_id: String,
    pub scope: String,
    #[serde(default)]
    pub branches: Vec<String>,
    #[serde(default)]
    #[ts(optional, as = "Option<_>")]
    pub through_head: bool,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineReplay {
    pub scene_id: String,
    pub branch: String,
    pub after: Option<String>,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RecomputeReport {
    pub branch: String,
    pub success: bool,
    pub evaluated: Vec<String>,
    pub reused: Vec<String>,
    pub diagnostics: Vec<FeatureDiagnostic>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum TimelineAction {
    Move { before: Option<String> },
    Delete,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineMutation {
    pub scene_id: String,
    pub id: String,
    pub action: TimelineAction,
    #[serde(default)]
    pub apply: bool,
    pub expected_revision: Option<String>,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BranchImpact {
    pub branch: String,
    pub features: Vec<String>,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TimelineImpact {
    pub allowed: bool,
    pub revision: String,
    pub conflicts: Vec<String>,
    pub branches: Vec<BranchImpact>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelatedQuery {
    pub scene_id: String,
    pub id: String,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RelatedFeatures {
    pub features: Vec<String>,
    pub producers: Vec<String>,
    pub consumers: Vec<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogQuery {
    pub scene_id: String,
    #[serde(default)]
    pub after: u32,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub sequence: u32,
    pub branch: String,
    pub feature: Option<String>,
    pub level: String,
    pub message: String,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    pub entries: Vec<LogEntry>,
    pub next: u32,
    pub truncated: bool,
}
