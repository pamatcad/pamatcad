use super::{modeling::{ModelingCommand, ProposedChanges}, persistence::{hash, MAX_ARCHIVE}, Engine};
use crate::{error::{CoreError, ErrorCode, Result}, kernel::Shape, model::Scene, protocol::*};
use base64::{engine::general_purpose::STANDARD, Engine as _};

fn invalid(message: impl ToString) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message.to_string())
}

impl Engine {
    pub(super) fn import_solid(&mut self, session: u64, input: ImportSolid) -> Result<Feature> {
        self.require_creation(&input.scene_id)?;
        if input.filename.trim().is_empty() || input.filename.contains(['/', '\\', '\0']) {
            return Err(invalid("Import requires a filename without a path"));
        }
        if input.base64.len() as u64 > MAX_ARCHIVE.div_ceil(3) * 4 {
            return Err(invalid("Import file is too large"));
        }
        let bytes = STANDARD.decode(input.base64).map_err(invalid)?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_ARCHIVE {
            return Err(invalid("Import file is empty or too large"));
        }
        let command = ImportSolidInputs {
            scene_id: input.scene_id,
            filename: input.filename,
            format: input.format,
            asset: hash(&bytes),
            source_unit: input.source_unit,
            source: Some(bytes.into()),
        };
        let result = self.execute_modeling(session, ModelingRequest {command, preview: None, edit_feature: None})?;
        let FeatureResult::Feature(feature) = result else { unreachable!("Import always commits a feature"); };
        Ok(feature)
    }
}

impl ModelingCommand for ImportSolidInputs {
    fn scene_id(&self) -> Result<&str> { Ok(&self.scene_id) }

    fn bind_references(self, _: &Scene) -> Result<Self> { Ok(self) }

    fn operation(self) -> Operation { Operation::ImportSolid {inputs: self} }

    fn evaluate(self, _: &Scene) -> Result<ProposedChanges> {
        let bytes = self.source.as_deref().ok_or_else(||
            invalid(format!("Embedded import source is missing or corrupt: {}", self.filename)))?;
        let step = self.format == ImportSolidFormat::Step;
        if step && self.source_unit.is_some() {
            return Err(invalid("STEP import uses the length unit declared in the file"));
        }
        let scale = FormulaUnit::from(self.source_unit.unwrap_or_default()).scale();
        let created = Shape::import_solids(bytes, step, scale)?;
        Ok(ProposedChanges {
            intersection: None,
            pattern_tools: vec![], operation: self.operation(), created, updated: vec![], removed: vec![],
        })
    }
}
