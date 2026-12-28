use super::*;
use crate::cam::{invalid, Job};

impl CamTool {
    pub(super) fn lengths_mut(&mut self) -> impl Iterator<Item = &mut Formula<LengthUnit>> {
        [&mut self.diameter, &mut self.cutting_length, &mut self.stickout, &mut self.shank].into_iter()
    }

    fn resolve(&mut self, scene: &Scene) -> Result<()> {
        let unit = if self.inches { LengthUnit::In } else { LengthUnit::Mm };
        for f in [&mut self.cutting_length, &mut self.stickout, &mut self.shank] {
            f.resolve_in_scene(scene, LengthUnit::Mm)?;
        }
        self.diameter.resolve_in_scene(scene, unit)?;
        Ok(())
    }
}

impl CamSetup {
    pub(super) fn lengths_mut(&mut self) -> impl Iterator<Item = &mut Formula<LengthUnit>> {
        self.machine.travel.iter_mut()
            .chain([&mut self.side, &mut self.top, &mut self.bottom])
            .chain(self.fixtures.iter_mut().flat_map(|f| [&mut f.radial, &mut f.axial]))
    }

    fn resolve(&mut self, scene: &Scene) -> Result<()> {
        for f in self.lengths_mut() {
            f.resolve_in_scene(scene, LengthUnit::Mm)?;
        }
        for tool in &mut self.tools {
            tool.resolve(scene)?;
        }
        Ok(())
    }
}

impl CamOperation {
    pub(super) fn lengths_mut(&mut self) -> impl Iterator<Item = &mut Formula<LengthUnit>> {
        [&mut self.radial, &mut self.axial, &mut self.lead_in, &mut self.lead_out,
         &mut self.clearance.offset, &mut self.retract.offset, &mut self.feed_height.offset,
         &mut self.top.offset, &mut self.bottom.offset, &mut self.stepdown, &mut self.stepover]
            .into_iter().chain(self.tabs.iter_mut().flat_map(|t| [&mut t.width, &mut t.height]))
    }

    fn resolve(&mut self, scene: &Scene) -> Result<()> {
        self.tool.resolve(scene)?;
        let diameter = self.tool.diameter_mm()?;
        self.ramp_angle.resolve_in_scene(scene, AngleUnit::Deg)?;
        if matches!(&self.stepover, Formula::Expression(s) if s.is_empty()) {
            self.stepover = Formula::Expression("0.6 * tool.diameter".into());
        }
        for f in self.lengths_mut() {
            // Bind the cutter only for evaluation. Keep the original symbol when the tool changes.
            let source = match f {
                Formula::Expression(s) => Some(s),
                Formula::Evaluated(e) => Some(&mut e.expression),
                Formula::Number(_) => None,
            };
            let original = source.filter(|s| s.contains("tool.diameter")).map(|s| {
                let expanded = s.replace("tool.diameter", &format!("({diameter} mm)"));
                std::mem::replace(s, expanded)
            });
            f.resolve_in_scene(scene, LengthUnit::Mm)?;
            if let (Some(source), Formula::Evaluated(e)) = (original, f) {
                e.expression = source;
            }
        }
        Ok(())
    }
}

impl CamState {
    pub(super) fn resolve(&mut self, scene: &Scene) -> Result<()> {
        for group in &mut self.groups {
            group.setup.resolve(scene)?;
            for step in &mut group.steps {
                step.operation.resolve(scene)?;
            }
        }
        Ok(())
    }
}

impl Engine {
    pub(super) fn cam_state(&self, id: &str) -> Result<CamState> {
        let scene = self.scene(id)?;
        let mut state = (*self.timelines[id].cam).clone();
        state.resolve(scene)?;
        Ok(state)
    }
    fn cam_commit(&mut self, id: &str, state: CamState) -> Result<CamState> {
        self.timelines
            .get_mut(id)
            .ok_or_else(|| invalid("Unknown scene"))?
            .cam = std::rc::Rc::new(state.clone());
        Ok(state)
    }
    fn cam_job<'a>(&'a self, id: &str, setup: &'a CamSetup) -> Result<Job<'a>> {
        let scene = self.scene(id)?;
        for key in setup
            .models
            .iter()
            .chain(setup.stock.iter())
            .chain(setup.fixtures.iter().map(|f| &f.body))
        {
            if !scene.bodies.contains_key(key) {
                return Err(invalid("CAM body is missing"));
            }
        }
        Job::new(scene, setup)
    }
    pub(super) fn cam_setup(&mut self, mut i: CamSaveSetup) -> Result<CamState> {
        let mut state = self.cam_state(&i.scene_id)?;
        i.setup.resolve(self.scene(&i.scene_id)?)?;
        self.cam_job(&i.scene_id, &i.setup)?;
        if let Some(g) = state.groups.iter_mut().find(|g| g.setup.id == i.setup.id) {
            g.setup = i.setup;
        } else {
            state.groups.push(CamGroup {
                setup: i.setup,
                steps: vec![],
            });
        }
        self.cam_commit(&i.scene_id, state)
    }
    pub(super) fn cam_step(&mut self, i: CamSaveStep, kind: CamKind) -> Result<CamState> {
        let mut state = self.cam_state(&i.scene_id)?;
        let g = state
            .groups
            .iter_mut()
            .find(|g| g.setup.id == i.setup)
            .ok_or_else(|| invalid("Unknown setup"))?;
        let mut op = i.operation;
        op.resolve(self.scene(&i.scene_id)?)?;
        if op.id.is_empty()
            || op.name.trim().is_empty()
            || op.geometry.is_empty()
            || !g.setup.tools.iter().any(|t| t.id == op.tool.id)
        {
            return Err(invalid("Select geometry and a setup tool"));
        }
        if let Some(s) = g.steps.iter_mut().find(|s| s.operation.id == op.id) {
            if s.kind != kind {
                return Err(invalid("Cannot change operation type"));
            }
            s.operation = op;
        } else {
            g.steps.push(CamStep {
                operation: op,
                kind,
                suppressed: false,
            })
        }
        self.cam_commit(&i.scene_id, state)
    }
    pub(super) fn cam_edit(&mut self, i: CamEdit) -> Result<CamState> {
        let mut state = self.cam_state(&i.scene_id)?;
        let j = state
            .groups
            .iter()
            .position(|g| g.setup.id == i.setup)
            .ok_or_else(|| invalid("Unknown setup"))?;
        let index = || {
            i.value
                .parse::<usize>()
                .map_err(|_| invalid("Invalid sequence position"))
        };
        if i.action != CamAction::Remove && i.value.trim().is_empty() {
            return Err(invalid("Missing edit value"));
        }
        if let Some(id) = i.step {
            let steps = &mut state.groups[j].steps;
            let k = steps
                .iter()
                .position(|s| s.operation.id == id)
                .ok_or_else(|| invalid("Unknown operation"))?;
            match i.action {
                CamAction::Rename => steps[k].operation.name = i.value,
                CamAction::Remove => {
                    steps.remove(k);
                }
                CamAction::Duplicate => {
                    if steps.iter().any(|s| s.operation.id == i.value) {
                        return Err(invalid("Duplicate step ID"));
                    }
                    let mut s = steps[k].clone();
                    s.operation.id = i.value;
                    s.operation.name += " copy";
                    steps.insert(k + 1, s);
                }
                CamAction::Suppress => {
                    steps[k].suppressed = i
                        .value
                        .parse()
                        .map_err(|_| invalid("Expected true or false"))?
                }
                CamAction::Move => {
                    let s = steps.remove(k);
                    steps.insert(index()?.min(steps.len()), s);
                }
            }
        } else {
            match i.action {
                CamAction::Rename => state.groups[j].setup.name = i.value,
                CamAction::Remove => {
                    state.groups.remove(j);
                }
                CamAction::Move => {
                    let g = state.groups.remove(j);
                    state.groups.insert(index()?.min(state.groups.len()), g);
                }
                CamAction::Duplicate => {
                    if state.groups.iter().any(|s| s.setup.id == i.value) {
                        return Err(invalid("Duplicate setup ID"));
                    }
                    let mut g = state.groups[j].clone();
                    g.setup.id = i.value;
                    g.setup.name += " copy";
                    state.groups.insert(j + 1, g);
                }
                CamAction::Suppress => return Err(invalid("Select a step to suppress")),
            }
        }
        self.cam_commit(&i.scene_id, state)
    }
    pub(super) fn cam_generate(&self, i: CamQuery) -> Result<CamProgram> {
        let state = self.cam_state(&i.scene_id)?;
        let g = state
            .groups
            .iter()
            .find(|g| g.setup.id == i.setup)
            .ok_or_else(|| invalid("Unknown setup"))?;
        self.cam_job(&i.scene_id, &g.setup)?
            .generate(&g.steps, &i.steps)
    }
}
