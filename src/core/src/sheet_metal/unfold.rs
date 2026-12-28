use super::*;
use crate::model::placement::{vector, IDENTITY};

#[derive(Clone)]
pub(super) struct Development {
    pub id: String,
    pub pose: PlacementMatrix,
    original: Shape,
    pub selected: Vec<bool>,
    stationary: Option<u32>,
    pub cuts: Vec<(SheetChange, Shape)>,
}

impl Sheet {
    pub(super) fn apply_change(&mut self, tool: Option<&Shape>, data: &SheetChange) -> Result<()> {
        let placed = Self::place_step(data, &self.panels(), &[]);
        self.folded = self.folded.sheet_change(tool, &placed)?;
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
        let mut panels = vec![];
        for (d, _) in &self.steps {
            if d.angle > 0. && d.miter_stage != 1. {
                Self::insert_panel(&mut panels, d.clone());
            }
        }
        panels
    }

    fn insert_panel(panels: &mut Vec<SheetChange>, d: SheetChange) {
        let next = panels.len() + 1;
        if d.fold != 0. {
            for old in panels.iter_mut() {
                if old.parent == d.parent
                    && dot(sub(old.origin, d.origin), d.outward) > d.allowance
                    && dot(sub(add(old.origin, old.span), d.origin), d.outward) > d.allowance
                {
                    old.parent = next as f64;
                }
            }
        }
        panels.push(d);
    }

    fn place_step(d: &SheetChange, panels: &[SheetChange], skip: &[bool]) -> SheetChange {
        let mut result = d.clone();
        if d.parent != 0. {
            let m = Self::chain_pose(panels, d.parent as usize - 1, skip);
            result.origin = vector(m, d.origin, true);
            result.span = vector(m, d.span, false);
            result.normal = vector(m, d.normal, false);
            result.outward = vector(m, d.outward, false);
        }
        result
    }

    // Split developed tools at the leaves first. Parent IDs in the native array
    // are one based, with zero denoting the base sheet.
    fn ordered(panels: &[SheetChange], skip: &[bool]) -> Vec<SheetChange> {
        let mut ids: Vec<_> = (0..panels.len())
            .filter(|&i| skip.get(i) != Some(&true))
            .collect();
        ids.sort_by_cached_key(|&i| {
            let mut depth = 0;
            let mut j = panels[i].parent as usize;
            while j > 0 {
                depth += 1;
                j = panels[j - 1].parent as usize;
            }
            std::cmp::Reverse(depth)
        });
        ids.iter()
            .map(|&i| {
                let mut d = panels[i].clone();
                let mut j = d.parent as usize;
                while j > 0 && skip.get(j - 1) == Some(&true) {
                    j = panels[j - 1].parent as usize;
                }
                d.parent = ids
                    .iter()
                    .position(|&x| x + 1 == j)
                    .map_or(0., |x| (x + 1) as f64);
                d
            })
            .collect()
    }
    pub(super) fn active_panels(&self) -> Vec<SheetChange> {
        Self::ordered(
            &self.panels(),
            self.open.as_ref().map_or(&[], |o| o.selected.as_slice()),
        )
    }
    pub(super) fn support(&self, frame: PlaneFrame) -> Result<(usize, PlacementMatrix)> {
        let panels = self.panels();
        let skip = self
            .open
            .as_ref()
            .map_or(&[][..], |o| o.selected.as_slice());
        for i in 0..=panels.len() {
            let pose = if i == 0 {
                IDENTITY
            } else {
                Self::chain_pose(&panels, i - 1, skip)
            };
            let pose = self
                .open
                .as_ref()
                .map_or(pose, |o| crate::model::placement::compose(o.pose, pose));
            let inv = crate::model::placement::inverse(pose);
            let f = crate::model::placement::placed_frame(inv, frame);
            if dot(f.normal, self.frame.normal).abs() > 1. - 1e-8
                && dot(sub(f.origin, self.frame.origin), self.frame.normal).abs()
                    <= self.rule.thickness / 2. + 1e-6
            {
                return Ok((i, inv));
            }
        }
        Err(invalid("Select a sketch on a planar sheet panel"))
    }
    pub(super) fn parents(&self) -> Vec<u32> {
        self.panels().iter().map(|d| d.parent as u32).collect()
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
    fn chain_pose(panels: &[SheetChange], index: usize, skip: &[bool]) -> PlacementMatrix {
        let mut pose = IDENTITY;
        let mut j = index + 1;
        while j > 0 {
            let d = &panels[j - 1];
            if skip.get(j - 1) != Some(&true) {
                pose = crate::model::placement::compose(Self::panel_pose(d), pose);
            }
            j = d.parent as usize;
        }
        pose
    }
    pub(super) fn place_handle(&self, frame: PlaneFrame) -> PlaneFrame {
        let panels = self.panels();
        match panels.last().map(|d| d.parent as usize) {
            Some(i) if i > 0 => {
                crate::model::placement::placed_frame(Self::chain_pose(&panels, i - 1, &[]), frame)
            }
            _ => frame,
        }
    }

    pub(super) fn bend_axes(&self) -> Vec<SheetEdge> {
        let panels = self.panels();
        panels
            .iter()
            .enumerate()
            .map(|(i, d)| {
                // The axis is invariant under its own rotation. The developed
                // panel pose also subtracts the allowance, so compensate for it.
                let pose = Self::chain_pose(&panels, i, &[]);
                let center = add(
                    add(d.origin, scale(d.normal, d.radius + d.thickness / 2.)),
                    scale(d.outward, d.allowance),
                );
                SheetEdge {
                    start: vector(pose, center, true),
                    end: vector(pose, add(center, d.span), true),
                }
            })
            .collect()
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
                let mut d = Self::place_step(step, &active, &selected);
                if d.angle > 0. && d.miter_stage != 1. {
                    if selected[index] {
                        d.flat = 1.;
                    }
                    Self::insert_panel(&mut active, step.clone());
                    index += 1;
                }
                shape = if d.flat != 0. && tool.is_some() {
                    shape.sheet_cut(
                        tool.as_ref().unwrap(),
                        &d,
                        &Self::ordered(&active, &selected),
                    )?
                } else {
                    shape.sheet_change(tool.as_ref(), &d)?
                };
            }
        }
        self.open = Some(Development {
            id: String::new(),
            selected,
            stationary: input.stationary_panel,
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
        let mut remaining = open.selected;
        if let Some(bends) = &input.bends {
            if bends.is_empty() {
                return Err(invalid("Select at least one open bend"));
            }
            for &i in bends {
                if remaining.get(i as usize) != Some(&true) {
                    return Err(invalid("Select distinct open bends"));
                }
                remaining[i as usize] = false;
            }
        } else {
            remaining.fill(false)
        }
        let panels = self.active_panels();
        self.folded = open.original;
        for (d, tool) in open.cuts {
            self.folded = self.folded.sheet_cut(&tool, &d, &panels)?;
            self.steps.push((d, Some(tool)));
        }
        if remaining.contains(&true) {
            self.unfold(&Unfold {
                body: input.body.clone(),
                stationary_panel: open.stationary,
                bends: Some(
                    remaining
                        .iter()
                        .enumerate()
                        .filter_map(|(i, b)| b.then_some(i as u32))
                        .collect(),
                ),
            })?;
            self.bind_unfold(&open.id);
        }
        Ok(())
    }
}
