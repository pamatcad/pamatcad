use super::*;
use crate::cam::{invalid, Job};

impl Engine {
    pub(super) fn cam_state(&self, id: &str) -> Result<CamState> {
        self.scene(id)?;
        Ok((*self.timelines[id].cam).clone())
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
    pub(super) fn cam_setup(&mut self, i: CamSaveSetup) -> Result<CamState> {
        let mut state = self.cam_state(&i.scene_id)?;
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
        let op = i.operation;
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
