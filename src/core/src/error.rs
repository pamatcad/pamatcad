use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    NotFound,
    PreviewUnavailable,
    InvalidParameter,
    InvalidState,
    AmbiguousRegion,
    AmbiguousFace,
    UnsupportedProfile,
    KernelFailure,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct CoreError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub highlight: Option<Vec<[f64; 3]>>,
    #[serde(rename = "extendEdges", skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "extendEdges")]
    pub extend_edges: Option<Vec<usize>>,
    #[serde(rename = "patchIssues", skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "patchIssues")]
    pub patch_issues: Option<Vec<crate::protocol::PatchIssue>>,
    #[serde(rename = "sweepFaces", skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "sweepFaces")]
    pub sweep_faces: Option<Vec<[usize; 2]>>,
    #[serde(rename = "fitDiagnostics", skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "fitDiagnostics")]
    pub fit_diagnostics: Option<Box<crate::protocol::FitDiagnostics>>,
}

impl CoreError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            highlight: None,
            fit_diagnostics: None,
            sweep_faces: None,
            patch_issues: None,
            extend_edges: None,
        }
    }
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for CoreError {}
pub type Result<T> = std::result::Result<T, CoreError>;
