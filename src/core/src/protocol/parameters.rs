use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParameterRef {
    pub scene_id: String,
    pub parameter_id: String,
}

// Existing dimension dependencies keep their original wire shape.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum FormulaValueRef {
    Dimension(SketchEntityRef),
    Parameter(ParameterRef),
}
impl FormulaValueRef {
    pub fn dimension(&self) -> Option<&SketchEntityRef> {
        match self {
            Self::Dimension(r) => Some(r),
            _ => None,
        }
    }
    pub fn dimension_mut(&mut self) -> Option<&mut SketchEntityRef> {
        match self {
            Self::Dimension(r) => Some(r),
            _ => None,
        }
    }
    pub fn node_id(&self) -> String {
        match self {
            Self::Dimension(r) => format!("{}:{}", r.sketch_id, r.id),
            Self::Parameter(r) => r.parameter_id.clone(),
        }
    }
}
impl From<SketchEntityRef> for FormulaValueRef {
    fn from(r: SketchEntityRef) -> Self {
        Self::Dimension(r)
    }
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum FormulaReference {
    Dimension {
        symbol: String,
        dimension: SketchEntityRef,
    },
    Parameter {
        symbol: String,
        parameter: ParameterRef,
    },
}
impl FormulaReference {
    pub fn symbol(&self) -> &str {
        match self {
            Self::Dimension { symbol, .. } | Self::Parameter { symbol, .. } => symbol,
        }
    }
    pub fn reference(&self) -> FormulaValueRef {
        match self {
            Self::Dimension { dimension, .. } => dimension.clone().into(),
            Self::Parameter { parameter, .. } => FormulaValueRef::Parameter(parameter.clone()),
        }
    }
    pub fn new(symbol: String, reference: FormulaValueRef) -> Self {
        match reference {
            FormulaValueRef::Dimension(dimension) => Self::Dimension { symbol, dimension },
            FormulaValueRef::Parameter(parameter) => Self::Parameter { symbol, parameter },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentParameter {
    pub id: String,
    pub name: String,
    pub unit: FormulaUnit,
    pub formula: Formula<FormulaUnit>,
    pub computed: FormulaQuantity<FormulaUnit>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParameterDraft {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub unit: FormulaUnit,
    pub formula: Formula<FormulaUnit>,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ParameterTable {
    pub revision: String,
    pub parameters: Vec<DocumentParameter>,
    pub removals: Vec<ParameterUsage>,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ParameterUsage {
    pub id: String,
    pub name: String,
    pub computed: FormulaQuantity<FormulaUnit>,
    pub parameters: Vec<String>,
    pub branches: Vec<BranchImpact>,
    pub working_sketch: Option<String>,
    pub cam: Vec<String>,
}
#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParameterChanges {
    pub scene_id: String,
    pub expected_revision: String,
    #[serde(default)]
    pub parameters: Vec<ParameterDraft>,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub replace_used: bool,
    #[serde(default)]
    pub preview: bool,
}

pub(super) fn parameter_declarations() -> Vec<String> {
    vec![
        ParameterRef::decl(),
        FormulaValueRef::decl(),
        DocumentParameter::decl(),
        ParameterDraft::decl(),
        ParameterTable::decl(),
        ParameterUsage::decl(),
        ParameterChanges::decl(),
    ]
}
