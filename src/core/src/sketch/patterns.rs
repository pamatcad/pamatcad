use super::*;
use std::collections::BTreeSet;

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}
const MAX_INSTANCES: usize = 10_000;
const MAX_ENTITIES: usize = 100_000;

impl SketchPatternParameters {
    pub fn sources(&self) -> &[SketchEntityRef] {
        match self {
            Self::Grid { sources, .. }
            | Self::Circular { sources, .. }
            | Self::AlongLine { sources, .. } => sources,
        }
    }
    pub fn inputs(&self) -> Vec<SketchEntityRef> {
        let mut refs = self.sources().to_vec();
        match self {
            Self::Grid { directions, .. } => refs.extend(directions.iter().filter_map(|d| d.line.clone())),
            Self::Circular { center, .. } => refs.push(center.clone()),
            Self::AlongLine { path, .. } => refs.extend(path.clone()),
        }
        refs
    }
    pub(crate) fn counts_mut(&mut self) -> Vec<&mut Formula<FormulaUnit>> {
        match self {
            Self::Grid { directions, .. } => directions
                .iter_mut()
                .flat_map(|d| std::iter::once(&mut d.positive).chain(d.negative.iter_mut()))
                .map(|s| &mut s.count)
                .collect(),
            Self::Circular { count, .. } | Self::AlongLine { count, .. } => vec![count],
        }
    }
    pub(crate) fn lengths_mut(&mut self) -> Vec<&mut Formula<LengthUnit>> {
        match self {
            Self::Grid { directions, .. } => directions
                .iter_mut()
                .flat_map(|d| std::iter::once(&mut d.positive).chain(d.negative.iter_mut()))
                .map(|s| &mut s.length)
                .collect(),
            Self::AlongLine { distance, .. } => vec![distance],
            _ => vec![],
        }
    }
    pub(crate) fn angles_mut(&mut self) -> Vec<&mut Formula<AngleUnit>> {
        match self {
            Self::Circular {
                start_angle,
                end_angle,
                ..
            } => start_angle.iter_mut().chain(end_angle.iter_mut()).collect(),
            _ => vec![],
        }
    }
    pub fn dependencies(&self) -> Vec<FormulaValueRef> {
        fn refs<U>(f: &Formula<U>) -> Vec<FormulaValueRef> {
            match f {
                Formula::Evaluated(e) => e
                    .references
                    .iter()
                    .map(FormulaReference::reference)
                    .collect(),
                _ => vec![],
            }
        }
        let mut p = self.clone();
        let mut result = vec![];
        for f in p.counts_mut() {
            result.extend(refs(f));
        }
        for f in p.lengths_mut() {
            result.extend(refs(f));
        }
        for f in p.angles_mut() {
            result.extend(refs(f));
        }
        result
    }
    fn retain_bindings(&mut self, previous: &Self) {
        fn retain<U: Clone>(next: &mut Formula<U>, old: &Formula<U>) {
            if let (Formula::Expression(s), Formula::Evaluated(e)) = (&*next, old) {
                if s == &e.expression {
                    *next = old.clone();
                }
            }
        }
        match (self, previous) {
            (
                Self::Grid {
                    directions: next, ..
                },
                Self::Grid {
                    directions: old, ..
                },
            ) => {
                for (next, old) in next.iter_mut().zip(old) {
                    retain(&mut next.positive.count, &old.positive.count);
                    retain(&mut next.positive.length, &old.positive.length);
                    if let (Some(next), Some(old)) = (&mut next.negative, &old.negative) {
                        retain(&mut next.count, &old.count);
                        retain(&mut next.length, &old.length);
                    }
                }
            }
            (
                Self::Circular {
                    count: n,
                    start_angle: a,
                    end_angle: b,
                    ..
                },
                Self::Circular {
                    count: o,
                    start_angle: c,
                    end_angle: d,
                    ..
                },
            ) => {
                retain(n, o);
                if let (Some(n), Some(o)) = (a, c) {
                    retain(n, o);
                }
                if let (Some(n), Some(o)) = (b, d) {
                    retain(n, o);
                }
            }
            (
                Self::AlongLine {
                    count: n,
                    distance: d,
                    ..
                },
                Self::AlongLine {
                    count: o,
                    distance: e,
                    ..
                },
            ) => {
                retain(n, o);
                retain(d, e);
            }
            _ => (),
        }
    }
}

fn value<U: Copy + Into<FormulaUnit>>(f: &Formula<U>) -> f64 {
    match f {
        Formula::Evaluated(e) => e.computed.value * e.computed.unit.into().scale(),
        _ => unreachable!("pattern formulas are bound before generation"),
    }
}
fn count(f: &Formula<FormulaUnit>) -> Result<usize> {
    let n = value(f);
    if n.fract() != 0. || !(0.0..=MAX_INSTANCES as f64).contains(&n) {
        return Err(invalid(
            "Pattern count must be an integer within 0–10000",
        ));
    }
    Ok(n as usize)
}
fn distance(f: &Formula<LengthUnit>) -> Result<f64> {
    let n = value(f);
    if n <= LINEAR_TOLERANCE {
        return Err(invalid("Pattern distance must be positive"));
    }
    Ok(n)
}
// key, pivot, translation, rotation in radians
type Placement = (String, [f64; 2], [f64; 2], f64);

impl Sketch {
    pub fn pattern_owner(&self, id: &str) -> Option<&SketchPattern> {
        self.patterns.values().find(|p| {
            p.id == id
                || format!("{}-fixed", p.id) == id
                || p.instances
                    .iter()
                    .any(|i| i.entities.values().any(|r| r.id == id))
        })
    }
    pub(super) fn derived_owner(&self, id: &str) -> Option<&str> {
        self.pattern_owner(id)
            .map(|p| p.id.as_str())
            .or_else(|| self.offset_owner(id).map(|o| o.id.as_str()))
    }
    pub fn ensure_pattern_editable(&self, id: &str) -> Result<()> {
        if self.pattern_owner(id).is_some() {
            return Err(invalid(
                "Pattern geometry is read-only; edit its pattern or source",
            ));
        }
        Ok(())
    }
    pub fn pattern_dependencies(&self) -> impl Iterator<Item = FormulaValueRef> + '_ {
        self.patterns
            .values()
            .flat_map(|p| p.parameters.dependencies())
    }
    pub fn ensure_pattern_inputs_survive(&self, removed: &BTreeSet<String>) -> Result<()> {
        if self.patterns.values().any(|p| {
            p.parameters
                .inputs()
                .iter()
                .any(|r| removed.contains(&r.id))
        }) {
            return Err(invalid(
                "Remove dependent patterns before deleting or replacing their inputs",
            ));
        }
        Ok(())
    }
    pub fn set_pattern(
        &mut self,
        id: Option<String>,
        mut parameters: SketchPatternParameters,
        units: SceneUnits,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
    ) -> Result<String> {
        let previous = id
            .as_ref()
            .map(|id| {
                self.patterns
                    .get(id)
                    .cloned()
                    .ok_or_else(|| invalid("Pattern does not exist"))
            })
            .transpose()?;
        if let Some(old) = &previous {
            if std::mem::discriminant(&old.parameters) != std::mem::discriminant(&parameters) {
                return Err(invalid("Pattern edits must retain their type"));
            }
            parameters.retain_bindings(&old.parameters);
        }
        if parameters.sources().is_empty() {
            return Err(invalid("Select geometry to pattern"));
        }
        for r in parameters.inputs() {
            self.check_reference(&r)?;
            self.ensure_text_outline_editable(&r.id)?;
            self.ensure_text_frame_editable(&r.id)?;
        }
        let id = id.unwrap_or_else(|| self.id("pattern"));
        self.patterns.insert(
            id.clone(),
            SketchPattern {
                id: id.clone(),
                parameters,
                instances: previous.map(|p| p.instances).unwrap_or_default(),
                generated_count: 0,
            },
        );
        self.refresh_derived(units, external, self.auto_recompute)?;
        Ok(id)
    }
    fn input_dependencies(&self, references: &[SketchEntityRef]) -> Result<BTreeSet<String>> {
        let mut deps = BTreeSet::new();
        let mut inputs = self.selected_entities(references)?;
        // Stop at fixed references so independent followers of the same copy
        // or origin do not become dependencies of each other.
        let movable = |id: &String| !self.fixed.values().any(|values| values.contains_key(id));
        loop {
            let before = inputs.len();
            for c in self
                .constraints
                .values()
                .filter(|c| c.kind != ConstraintKind::Fix)
            {
                let refs = c
                    .parameters
                    .points
                    .iter()
                    .chain(&c.parameters.curves)
                    .cloned()
                    .collect::<Vec<_>>();
                let ids = self.selected_entities(&refs)?;
                if ids.iter().any(|id| inputs.contains(id) && movable(id)) {
                    inputs.extend(ids);
                }
            }
            for d in self
                .dimensions
                .values()
                .filter(|d| d.parameters.mode == DimensionMode::Driving)
            {
                let refs = d
                    .parameters
                    .points
                    .iter()
                    .chain(&d.parameters.curves)
                    .chain(d.parameters.line.iter())
                    .chain(d.parameters.curve.iter())
                    .cloned()
                    .collect::<Vec<_>>();
                let ids = self.selected_entities(&refs)?;
                if ids.iter().any(|id| inputs.contains(id) && movable(id)) {
                    inputs.extend(ids);
                    self.derived_dimension_dependencies(&d.id, &mut deps);
                }
            }
            if inputs.len() == before {
                break;
            }
        }
        for pattern in self.patterns.values() {
            if pattern.instances.iter().any(|i| i.entities.values().any(|r| inputs.contains(&r.id))) {
                deps.insert(pattern.id.clone());
            }
        }
        for offset in self.offsets.values() {
            if offset.sides.iter().flatten().any(|r| inputs.contains(&r.id)) {
                deps.insert(offset.id.clone());
            }
        }
        Ok(deps)
    }
    pub(super) fn bind_pattern(
        &self,
        p: &mut SketchPatternParameters,
        units: SceneUnits,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
    ) -> Result<BTreeSet<String>> {
        let mut deps = self.input_dependencies(&p.inputs())?;
        for f in p.counts_mut() {
            self.bind_derived_formula(
                f,
                FormulaUnit::Scalar(ScalarUnit::Scalar),
                external,
                &mut deps,
            )?;
        }
        for f in p.lengths_mut() {
            self.bind_derived_formula(f, units.length, external, &mut deps)?;
        }
        for f in p.angles_mut() {
            self.bind_derived_formula(f, units.angle, external, &mut deps)?;
        }
        Ok(deps)
    }
    pub(super) fn refresh_derived(
        &mut self,
        units: SceneUnits,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
        recompute: bool,
    ) -> Result<()> {
        let mut pending = self
            .offsets
            .keys()
            .chain(self.patterns.keys())
            .cloned()
            .collect::<BTreeSet<_>>();
        while !pending.is_empty() {
            let mut progressed = false;
            for id in pending.clone() {
                if let Some(mut p) = self.patterns.get(&id).cloned() {
                    let deps = self.bind_pattern(&mut p.parameters, units, external)?;
                    if deps.iter().any(|d| pending.contains(d)) {
                        continue;
                    }
                    let inputs = p.parameters.inputs();
                    let before = solver::fixed_values(self, &inputs)?;
                    self.regenerate_pattern(p)?;
                    if recompute {
                        solver::solve(self, units, external, &[])?;
                        let after = solver::fixed_values(self, &inputs)?;
                        if before.iter().any(|(id, values)| {
                            values
                                .iter()
                                .zip(&after[id])
                                .any(|(a, b)| (a - b).abs() > LINEAR_TOLERANCE)
                        }) {
                            return Err(invalid(
                                "Pattern output measurements cannot change its inputs",
                            ));
                        }
                    }
                } else {
                    let mut o = self.offsets[&id].clone();
                    let mut deps = o
                        .sources
                        .iter()
                        .filter_map(|r| self.derived_owner(&r.id).map(str::to_owned))
                        .collect::<BTreeSet<_>>();
                    // Offset feedback has its own validation. Only add the
                    // patterns that can move these sources through constraints.
                    if !self.patterns.is_empty() {
                        deps.extend(self.input_dependencies(&o.sources)?.into_iter()
                            .filter(|dependency| self.patterns.contains_key(dependency)));
                    }
                    self.bind_derived_formula(&mut o.distance1, units.length, external, &mut deps)?;
                    if let Some(f) = &mut o.distance2 {
                        self.bind_derived_formula(f, units.length, external, &mut deps)?;
                    }
                    if deps.iter().any(|d| pending.contains(d)) {
                        continue;
                    }
                    self.offsets.insert(id.clone(), o);
                    self.refresh_offsets_subset(units, external, recompute, &id)?;
                }
                pending.remove(&id);
                progressed = true;
            }
            if !progressed {
                return Err(invalid("Pattern/offset dependency cycle"));
            }
        }
        Ok(())
    }
    fn pattern_placements(&self, p: &SketchPatternParameters) -> Result<Vec<Placement>> {
        let mut placements = vec![];
        match p {
            SketchPatternParameters::Grid {
                mode, directions, ..
            } => {
                if !(1..=2).contains(&directions.len()) {
                    return Err(invalid("Grid requires one or two directions"));
                }
                let mut axes = vec![];
                let mut positions = vec![];
                for d in directions {
                    let delta = match (&d.line, &d.axis) {
                        (Some(line), None) => {
                            let SketchGeometry::Line { from, to } = &self.entities[&line.id].geometry else {
                                return Err(invalid("Grid direction must be a line"));
                            };
                            let a = self.point_position(from)?;
                            let b = self.point_position(to)?;
                            [b[0] - a[0], b[1] - a[1]]
                        }
                        (None, Some(axis)) => {
                            if axis.scene_id != self.data.scene_id {
                                return Err(invalid("Grid axis belongs to another scene"));
                            }
                            let axis = self.pattern_axes.get(&axis.id).ok_or_else(|| invalid("Grid construction axis does not exist"))?;
                            let dot = |basis: [f64; 3]| basis.iter().zip(axis.direction).map(|(a, b)| a * b).sum::<f64>();
                            [dot(self.frame.u), dot(self.frame.v)]
                        }
                        _ => return Err(invalid("Grid direction requires exactly one line or construction axis")),
                    };
                    let length = delta[0].hypot(delta[1]);
                    if length <= LINEAR_TOLERANCE {
                        return Err(invalid("Grid direction must have nonzero length in the sketch plane"));
                    }
                    let sign = if d.reverse { -1. } else { 1. };
                    let axis = [sign * delta[0] / length, sign * delta[1] / length];
                    if let Some(u) = axes.first() {
                        let u: &[f64; 2] = u;
                        if (u[0] * axis[1] - u[1] * axis[0]).abs() <= 1e-10 {
                            return Err(invalid("Grid directions must not be parallel"));
                        }
                    }
                    axes.push(axis);
                    let mut side_positions = vec![(0i32, 0.)];
                    if (d.mode == PatternSideMode::TwoSided) != d.negative.is_some() {
                        return Err(invalid("Two-sided grid requires a negative side; one-sided grid does not accept it"));
                    }
                    for (side, sign) in
                        std::iter::once((&d.positive, 1)).chain(d.negative.iter().map(|s| (s, -1)))
                    {
                        let n = count(&side.count)?;
                        if n == 0 {
                            continue;
                        }
                        let size = distance(&side.length)?;
                        let step = if *mode == PatternDistanceMode::Total {
                            size / n as f64
                        } else {
                            size
                        };
                        for i in 1..=n {
                            side_positions.push((sign * i as i32, sign as f64 * i as f64 * step));
                        }
                    }
                    positions.push(side_positions);
                }
                if positions.len() == 1 {
                    positions.push(vec![(0, 0.)]);
                    axes.push([0., 0.]);
                }
                if positions[0]
                    .len()
                    .checked_mul(positions[1].len())
                    .is_none_or(|n| n > MAX_INSTANCES + 1)
                {
                    return Err(invalid("Pattern exceeds 10000 instances"));
                }
                for &(i, x) in &positions[0] {
                    for &(j, y) in &positions[1] {
                        if i != 0 || j != 0 {
                            placements.push((
                                format!("{i},{j}"),
                                [0., 0.],
                                [
                                    x * axes[0][0] + y * axes[1][0],
                                    x * axes[0][1] + y * axes[1][1],
                                ],
                                0.,
                            ));
                        }
                    }
                }
            }
            SketchPatternParameters::Circular {
                center,
                mode,
                count: n,
                start_angle,
                end_angle,
                ..
            } => {
                let center = self.point_position(&center.id)?;
                let n = count(n)?;
                let (start, end) = if *mode == PatternCircularMode::Partial {
                    let start = value(start_angle.as_ref().ok_or_else(|| {
                        invalid("Partial circular pattern requires a start angle")
                    })?);
                    let end = if n <= 1 {
                        start
                    } else {
                        value(end_angle.as_ref().ok_or_else(|| {
                            invalid("Partial circular pattern requires an end angle")
                        })?)
                    };
                    if (end - start).abs() > 360. + 1e-9 {
                        return Err(invalid("Partial circular span exceeds one turn"));
                    }
                    (start, end)
                } else {
                    if start_angle.is_some() || end_angle.is_some() {
                        return Err(invalid(
                            "Full circular pattern does not accept partial angles",
                        ));
                    }
                    (0., 360.)
                };
                let mut angles: Vec<f64> = vec![];
                for i in 1..=n {
                    let degrees = if *mode == PatternCircularMode::Full {
                        360. * i as f64 / (n + 1) as f64
                    } else if n == 1 {
                        start
                    } else {
                        start + (end - start) * (i - 1) as f64 / (n - 1) as f64
                    };
                    let normalized = degrees.rem_euclid(360.);
                    if normalized.min(360. - normalized) < 1e-9
                        || angles.iter().any(|a| (a - normalized).abs() < 1e-9)
                    {
                        continue;
                    }
                    angles.push(normalized);
                    placements.push((i.to_string(), center, [0., 0.], degrees.to_radians()));
                }
            }
            SketchPatternParameters::AlongLine {
                path,
                reverse,
                mode,
                count: n,
                distance: d,
                orientation,
                ..
            } => {
                let n = count(n)?;
                let distance = distance(d)?;
                let ids = path.iter().map(|r| r.id.clone()).collect::<Vec<_>>();
                if ids.is_empty() || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
                    return Err(invalid("Select distinct connected path curves"));
                }
                let step = if *mode == PatternDistanceMode::Total {
                    distance / n.max(1) as f64
                } else {
                    distance
                };
                let distances = (0..=n).map(|i| i as f64 * step).collect::<Vec<_>>();
                let (poses, length, closed) = crate::kernel::sketch::path_poses(
                    self,
                    &ids,
                    *reverse,
                    *orientation == PatternOrientation::Tangent,
                    &distances,
                )?;
                let origin = [poses[0][0], poses[0][1]];
                for i in 1..=n {
                    if closed && (distances[i] - length).abs() <= LINEAR_TOLERANCE {
                        continue;
                    }
                    placements.push((
                        i.to_string(),
                        origin,
                        [poses[i][0] - origin[0], poses[i][1] - origin[1]],
                        poses[i][2] - poses[0][2],
                    ));
                }
            }
        }
        Ok(placements)
    }
    fn regenerate_pattern(&mut self, mut p: SketchPattern) -> Result<()> {
        let placements = self.pattern_placements(&p.parameters)?;
        let mut sources = p.parameters.sources().to_vec();
        for r in p.parameters.sources() {
            if let Some(axes) = self.ellipse_axes.get(&r.id) {
                sources.extend(axes.iter().flatten().map(|id| self.entity_ref(id)));
            }
        }
        let sources = self.selected_entities(&sources)?;
        if sources
            .len()
            .checked_mul(placements.len())
            .is_none_or(|n| n > MAX_ENTITIES)
        {
            return Err(invalid("Pattern exceeds 100000 generated entities"));
        }
        let old = p
            .instances
            .iter()
            .flat_map(|i| i.entities.values().map(|r| r.id.clone()))
            .collect::<BTreeSet<_>>();
        let mut instances = vec![];
        for (key, pivot, translation, angle) in placements {
            let previous = p.instances.iter().find(|i| i.key == key);
            let mut remap = BTreeMap::new();
            for id in &sources {
                let generated = previous
                    .and_then(|i| i.entities.get(id))
                    .map(|r| r.id.clone())
                    .unwrap_or_else(|| self.id("geometry"));
                if let Some(entity) = self.entities.get(&generated) {
                    if std::mem::discriminant(&entity.geometry)
                        != std::mem::discriminant(&self.entities[id].geometry)
                    {
                        return Err(invalid("Pattern source topology changed"));
                    }
                }
                remap.insert(id.clone(), generated);
            }
            for entity in self.transformed_entities(&remap, pivot, translation, angle, 1., true) {
                self.entities.insert(entity.reference.id.clone(), entity);
            }
            let mut construction_overrides = previous
                .map(|i| i.construction_overrides.clone())
                .unwrap_or_default();
            construction_overrides.retain(|source, construction| {
                let Some(output) = remap.get(source) else { return false };
                self.entities.get_mut(output).unwrap().construction = *construction;
                true
            });
            self.copy_geometry_helpers(&remap);
            instances.push(PatternInstance {
                key,
                construction_overrides,
                entities: remap
                    .into_iter()
                    .map(|(s, g)| (s, self.entity_ref(&g)))
                    .collect(),
            });
        }
        let refs = instances
            .iter()
            .flat_map(|i| i.entities.values().cloned())
            .collect::<Vec<_>>();
        let keep = refs.iter().map(|r| r.id.clone()).collect::<BTreeSet<_>>();
        let removed = old.difference(&keep).cloned().collect::<BTreeSet<_>>();
        self.ensure_pattern_outputs_unreferenced(&p.id, &removed)?;
        for id in removed {
            self.entities.remove(&id);
            self.splines.remove(&id);
            self.ellipse_axes.remove(&id);
        }
        let fixed = format!("{}-fixed", p.id);
        self.fixed
            .insert(fixed.clone(), solver::fixed_values(self, &refs)?);
        self.constraints.insert(
            fixed.clone(),
            SketchConstraint {
                id: fixed,
                kind: ConstraintKind::Fix,
                parameters: ConstraintParameters {
                    points: refs
                        .iter()
                        .filter(|r| {
                            matches!(self.entities[&r.id].geometry, SketchGeometry::Point { .. })
                        })
                        .cloned()
                        .collect(),
                    curves: refs
                        .iter()
                        .filter(|r| {
                            !matches!(self.entities[&r.id].geometry, SketchGeometry::Point { .. })
                        })
                        .cloned()
                        .collect(),
                },
            },
        );
        p.generated_count = instances.len();
        p.instances = instances;
        self.patterns.insert(p.id.clone(), p);
        self.validate_magnitudes()?;
        Ok(())
    }
    fn ensure_pattern_outputs_unreferenced(
        &self,
        owner: &str,
        removed: &BTreeSet<String>,
    ) -> Result<()> {
        let used = |r: &SketchEntityRef| removed.contains(&r.id);
        if self
            .patterns
            .values()
            .any(|p| p.id != owner && p.parameters.inputs().iter().any(used))
            || self.offsets.values().any(|o| o.sources.iter().any(used))
            || self.dimensions.values().any(|d| {
                d.parameters
                    .points
                    .iter()
                    .chain(&d.parameters.curves)
                    .chain(d.parameters.line.iter())
                    .chain(d.parameters.curve.iter())
                    .any(used)
            })
            || self.constraints.values().any(|c| {
                c.id != format!("{owner}-fixed")
                    && c.parameters
                        .points
                        .iter()
                        .chain(&c.parameters.curves)
                        .any(used)
            })
        {
            return Err(invalid("Cannot remove referenced pattern outputs"));
        }
        Ok(())
    }
    pub fn remove_pattern(&mut self, id: &str) -> Result<()> {
        let p = self
            .patterns
            .get(id)
            .ok_or_else(|| invalid("Pattern does not exist"))?;
        let ids = p
            .instances
            .iter()
            .flat_map(|i| i.entities.values().map(|r| r.id.clone()))
            .collect::<BTreeSet<_>>();
        self.ensure_pattern_outputs_unreferenced(id, &ids)?;
        self.patterns.remove(id);
        let fixed = format!("{id}-fixed");
        self.constraints.remove(&fixed);
        self.fixed.remove(&fixed);
        for id in ids {
            self.entities.remove(&id);
            self.splines.remove(&id);
            self.ellipse_axes.remove(&id);
        }
        Ok(())
    }
    fn derived_dimension_dependencies(&self, id: &str, dependencies: &mut BTreeSet<String>) {
        let mut dimensions = vec![id.to_owned()];
        let mut visited = BTreeSet::new();
        while let Some(id) = dimensions.pop() {
            if !visited.insert(id.clone()) {
                continue;
            }
            let d = &self.dimensions[&id];
            for r in d
                .parameters
                .points
                .iter()
                .chain(&d.parameters.curves)
                .chain(d.parameters.line.iter())
                .chain(d.parameters.curve.iter())
            {
                if let Some(owner) = self.derived_owner(&r.id) {
                    dependencies.insert(owner.to_owned());
                }
            }
            dimensions.extend(
                d.dependencies
                    .iter()
                    .filter_map(FormulaValueRef::dimension)
                    .filter(|r| r.sketch_id == self.data.id)
                    .map(|r| r.id.clone()),
            );
        }
    }
    pub(super) fn bind_derived_formula<U: Copy + Into<FormulaUnit>>(
        &self,
        formula: &mut Formula<U>,
        unit: U,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
        dependencies: &mut BTreeSet<String>,
    ) -> Result<()> {
        let saved = match formula {
            Formula::Evaluated(e) => e.references.clone(),
            _ => vec![],
        };
        let mut references = vec![];
        let mut evaluated = crate::formula::FormulaEvaluator::evaluate_with(
            formula,
            unit,
            &mut |symbol| {
                let bound = saved
                    .iter()
                    .find(|r| r.symbol() == symbol)
                    .map(|r| r.reference());
                let local = if let Some(r) = &bound {
                    r.dimension()
                        .filter(|r| r.scene_id == self.data.scene_id && r.sketch_id == self.data.id)
                        .and_then(|r| self.dimensions.get(&r.id))
                } else {
                    self.formula_dimension(symbol)
                };
                if bound.is_none()
                    && local.is_some()
                    && external
                        .get(symbol)
                        .is_some_and(|v| matches!(v.0, FormulaValueRef::Parameter(_)))
                {
                    return Err(invalid("Ambiguous name: both a parameter and a local dimension; use an explicit dimension reference or rename the parameter"));
                }
                let (reference, computed) = if let Some(d) = local {
                    self.derived_dimension_dependencies(&d.id, dependencies);
                    (self.entity_ref(&d.id).into(), d.computed.clone())
                } else {
                    if let Some(r) = &bound {
                        external.values().find(|(id, _)| id == r)
                    } else {
                        external.get(symbol)
                    }
                    .cloned()
                    .ok_or_else(|| {
                        invalid("Pattern or offset formula references an unknown dimension")
                    })?
                };
                references.push(FormulaReference::new(symbol.to_owned(), reference));
                Ok(crate::formula::Quantity::from_base(
                    crate::formula::Expression::number(computed.value * computed.unit.scale()),
                    computed.unit,
                ))
            },
        )?;
        evaluated.references = references;
        *formula = Formula::Evaluated(evaluated);
        Ok(())
    }
}
