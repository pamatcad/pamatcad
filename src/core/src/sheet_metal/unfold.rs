use super::*;
use crate::model::placement::{vector, IDENTITY};

#[derive(Clone)]
pub(super) struct Development {
    pub id: String,
    pub pose: PlacementMatrix,
    original: Shape,
    pub cuts: Vec<(SheetChange, Shape)>,
}

impl Sheet {
    pub(super) fn apply_change(&mut self, tool: Option<&Shape>, data: &SheetChange) -> Result<()> {
        self.folded = self.folded.sheet_change(tool, data)?;
        self.steps.push((data.clone(), tool.cloned()));
        Ok(())
    }

    pub(super) fn display_shape(&self) -> Result<Shape> {
        match &self.open {
            Some(d) if d.pose != IDENTITY => self.folded.transformed(&d.pose),
            _ => Ok(self.folded.clone()),
        }
    }

    // Miter preparation cuts are separate steps and do not own a panel.
    fn panels(&self) -> Vec<SheetChange> {
        self.steps
            .iter()
            .filter(|(d, _)| d.angle > 0. && d.miter_stage != 1.)
            .map(|(d, _)| d.clone())
            .collect()
    }

    fn panel_pose(d: &SheetChange) -> PlacementMatrix {
        let mut pose = IDENTITY;
        let (sin, cos) = d.angle.sin_cos();
        let (u, v) = (d.outward, d.normal);
        let center = add(d.origin, scale(v, d.radius + d.thickness / 2.));
        for (i, row) in pose.iter_mut().enumerate() {
            for j in 0..3 {
                row[j] +=
                    (cos - 1.) * (u[i] * u[j] + v[i] * v[j]) + sin * (v[i] * u[j] - u[i] * v[j]);
            }
        }
        let shift = sub(
            center,
            vector(pose, add(center, scale(u, d.allowance)), false),
        );
        for i in 0..3 {
            pose[i][3] = shift[i];
        }
        pose
    }
    // A later bend in a parallel chain can carry an already folded end.
    fn chain_pose(panels: &[SheetChange], index: usize, skip: &[bool]) -> PlacementMatrix {
        let d = &panels[index];
        let mut pose = IDENTITY;
        for (i, parent) in panels.iter().enumerate().skip(index) {
            if skip.get(i) == Some(&true) {
                continue;
            }
            if i == index
                || (parent.fold != 0.
                    && dot(parent.outward, d.outward) > 1. - 1e-8
                    && dot(sub(d.origin, parent.origin), parent.outward) > parent.allowance)
            {
                pose = crate::model::placement::compose(Self::panel_pose(parent), pose);
            }
        }
        pose
    }
    pub(super) fn panel_frames(&self) -> Vec<PlaneFrame> {
        let panels = self.panels();
        std::iter::once(self.frame)
            .chain((0..panels.len()).map(|i| {
                crate::model::placement::placed_frame(Self::chain_pose(&panels, i, &[]), self.frame)
            }))
            .collect()
    }

    pub(super) fn unfold(&mut self, input: &Unfold) -> Result<()> {
        let panels = self.panels();
        let mut selected = vec![input.bends.is_none(); panels.len()];
        for &i in input.bends.iter().flatten() {
            if selected.get(i as usize) != Some(&false) {
                return Err(invalid("Select distinct existing bends"));
            }
            selected[i as usize] = true;
        }
        if !selected.contains(&true) {
            return Err(invalid("Select at least one bend"));
        }
        let mut pose = IDENTITY;
        if let Some(i) = input.stationary_panel.filter(|i| *i > 0) {
            let index = i as usize - 1;
            if index >= panels.len() {
                return Err(invalid("Invalid stationary panel"));
            }
            let original = Self::chain_pose(&panels, index, &[]);
            let developed = Self::chain_pose(&panels, index, &selected);
            pose = crate::model::placement::compose(
                original,
                crate::model::placement::inverse(developed),
            );
        }
        let mut shape = self.blank.clone();
        if selected.contains(&false) {
            shape = self.base.clone();
            let mut active = vec![];
            let mut index = 0;
            for (step, tool) in &self.steps {
                let mut d = step.clone();
                if d.angle > 0. && d.miter_stage != 1. {
                    if selected[index] {
                        d.flat = 1.;
                    } else {
                        active.push(d.clone());
                    }
                    index += 1;
                }
                shape = if d.flat != 0. && tool.is_some() {
                    shape.sheet_cut(tool.as_ref().unwrap(), &d, &active)?
                } else {
                    shape.sheet_change(tool.as_ref(), &d)?
                };
            }
        }
        self.open = Some(Development {
            id: String::new(),
            pose,
            original: std::mem::replace(&mut self.folded, shape),
            cuts: vec![],
        });
        Ok(())
    }

    pub(super) fn refold(&mut self, input: &Refold) -> Result<()> {
        let open = self
            .open
            .take()
            .filter(|o| o.id == input.unfold_id)
            .ok_or_else(|| invalid("Select the active Unfold on this sheet"))?;
        let panels = self.panels();
        self.folded = open.original;
        for (d, tool) in open.cuts {
            self.folded = self.folded.sheet_cut(&tool, &d, &panels)?;
            self.steps.push((d, Some(tool)));
        }
        Ok(())
    }
}
