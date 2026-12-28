use super::*;

struct BendGeometry {
    angle: f64,
    radius: f64,
    allowance: f64,
    up: Point,
}

impl Sheet {
    fn geometry(
        &self,
        scene: &Scene,
        angle: &mut Formula<AngleUnit>,
        radius: &mut Option<Formula<LengthUnit>>,
        k: &mut Option<Formula<ScalarUnit>>,
        calculation: &mut Option<BendCalculation>,
        reverse: bool,
    ) -> Result<BendGeometry> {
        let angle = resolved(angle, scene, scene.data.units.angle)?.to_radians();
        let radius = if let Some(r) = radius {
            resolved(r, scene, scene.data.units.length)?
        } else {
            self.rule.radius
        };
        if !(1e-5..std::f64::consts::PI - 1e-5).contains(&angle)
            || !radius.is_finite()
            || radius <= 1e-6
        {
            return Err(invalid(
                "Bends require a positive inside radius and an angle between 0 and 180 degrees",
            ));
        }
        let k = match k {
            Some(f) => f.resolve_in_scene(scene, ScalarUnit::Scalar)?,
            None => self.rule.k_factor,
        };
        if !(0.0..=1.0).contains(&k) {
            return Err(invalid("K-factor must be between 0 and 1"));
        }
        let allowance = match calculation {
            None => angle * (radius + k * self.rule.thickness),
            Some(BendCalculation::Allowance(f)) => resolved(f, scene, scene.data.units.length)?,
            Some(BendCalculation::Deduction(f)) => {
                2. * (radius + self.rule.thickness) * (angle / 2.).tan()
                    - resolved(f, scene, scene.data.units.length)?
            }
            Some(BendCalculation::Table(row)) => {
                if row.material != self.rule.material_id.as_deref().unwrap_or("")
                    || (row.thickness - self.rule.thickness).abs() > 1e-6
                    || (row.radius - radius).abs() > 1e-6
                    || (row.angle - angle.to_degrees()).abs() > 1e-6
                    || row.tooling.trim().is_empty()
                {
                    return Err(invalid(
                        "No bend table match for material, thickness, radius, angle and tooling",
                    ));
                }
                row.allowance
            }
        };
        if !allowance.is_finite() || allowance <= 1e-6 {
            return Err(invalid("Bend allowance must be positive"));
        }
        Ok(BendGeometry {
            angle,
            radius,
            allowance,
            up: scale(self.frame.normal, if reverse { -1. } else { 1. }),
        })
    }

    fn bend_data(&mut self, p: Point, span: Point, out: Point, g: &BendGeometry) -> SheetChange {
        let middle = add(p, scale(out, g.allowance / 2.));
        self.bends.push(FlatBend {
            start: local(self.frame, middle),
            end: local(self.frame, add(middle, span)),
            angle: g.angle.to_degrees() * dot(g.up, self.frame.normal),
            radius: g.radius,
            allowance: g.allowance,
        });
        let mut data = SheetChange::default();
        data.origin = p;
        data.span = span;
        data.outward = out;
        data.normal = g.up;
        data.thickness = self.rule.thickness;
        data.radius = g.radius;
        data.angle = g.angle;
        data.allowance = g.allowance;
        data
    }

    pub(super) fn extend(&mut self, scene: &Scene, input: &mut EdgeFlange) -> Result<()> {
        if input.edges.is_empty() {
            return Err(invalid("Select sheet edges"));
        }
        let g = self.geometry(
            scene,
            &mut input.angle,
            &mut input.radius,
            &mut input.k_factor,
            &mut input.calculation,
            input.reverse.unwrap_or(false),
        )?;
        let t = self.rule.thickness;
        let height = resolved(&mut input.length, scene, scene.data.units.length)?;
        let tangent = (g.angle / 2.).tan();
        let outside = (g.radius + t) * tangent;
        let inside = g.radius * tangent;
        let setback = match input.placement {
            Some(FlangePlacement::Outside) => inside,
            Some(FlangePlacement::Tangent) => 0.,
            _ => outside,
        };
        let leg = height
            - match input.reference {
                Some(FlangeReference::Inside) => inside,
                Some(FlangeReference::Tangent) => 0.,
                _ => outside,
            };
        let resolve = |field: &mut Option<Formula<LengthUnit>>, fallback: f64| -> Result<f64> {
            match field {
                Some(f) => resolved(f, scene, scene.data.units.length),
                None => Ok(fallback),
            }
        };
        let gap = resolve(&mut input.gap, self.rule.gap)?;
        let start = resolve(&mut input.start_offset, 0.)?;
        let end = resolve(&mut input.end_offset, 0.)?;
        if leg <= 1e-6 || [start, end, gap].iter().any(|v| *v < 0.) {
            return Err(invalid("Check flange length, offsets and gap"));
        }
        let pattern = self.pattern()?;
        let edges = self.free_edges(&pattern);
        if input.edges.len() > edges.len() {
            return Err(invalid("Too many edges selected"));
        }
        let mut selected = vec![];
        for pick in &input.edges {
            // Persist edge positions in the support plane. Changing a rule can move the midplane.
            let close = |p: Point, q: Point| {
                let [x, y] = local(self.frame, p);
                let [u, v] = local(self.frame, q);
                (x - u).hypot(y - v) < 1e-5
            };
            let mut candidates = edges.iter().filter(|e| {
                (close(e.start, pick.start) && close(e.end, pick.end))
                    || (close(e.start, pick.end) && close(e.end, pick.start))
            });
            let edge = candidates
                .next()
                .ok_or_else(|| invalid("Select a free straight edge of the base panel"))?;
            if candidates.next().is_some()
                || selected
                    .iter()
                    .any(|x: &SheetEdge| close(x.start, edge.start) && close(x.end, edge.end))
            {
                return Err(invalid("Select distinct, unambiguous edges"));
            }
            selected.push(edge.clone());
        }
        let auto = input.auto_miter.unwrap_or(true);
        let extension = match &mut input.corner_extension {
            Some(value) => resolved(value, scene, scene.data.units.length)?,
            None => self.rule.corner_extension_factor.unwrap_or(0.5) * t,
        };
        if !extension.is_finite() || extension < 0. {
            return Err(invalid("Corner extension must be nonnegative"));
        }
        let adjacent = selected
            .iter()
            .any(|a| selected.iter().any(|b| length(sub(a.end, b.start)) < 1e-6));
        let miter = auto && adjacent;
        let mut changes = Vec::new();
        if !auto && adjacent && start + end < 2. * setback {
            return Err(invalid(
                "Adjacent flanges need automatic corner trimming or larger offsets",
            ));
        }
        if input
            .edge_k_factors
            .as_ref()
            .is_some_and(|ks| ks.len() != selected.len())
        {
            return Err(invalid("Supply one K-factor entry per selected edge"));
        }
        for (index, edge) in selected.iter().enumerate() {
            let mut g = BendGeometry { ..g };
            if let Some(Some(f)) = input.edge_k_factors.as_mut().map(|ks| &mut ks[index]) {
                if input.calculation.is_some() {
                    return Err(invalid("Individual K-factors require the K-factor method"));
                }
                let k = f.resolve_in_scene(scene, ScalarUnit::Scalar)?;
                if !(0.0..=1.0).contains(&k) {
                    return Err(invalid("K-factor must be between 0 and 1"));
                }
                g.allowance = g.angle * (g.radius + k * t);
            }
            let axis = unit(sub(edge.end, edge.start))?;
            let out = cross(axis, self.frame.normal);
            let corner = |vertex, along, offset| -> Result<(f64, bool, [f64; 4])> {
                let Some(other) = selected.iter().find(|other| {
                    !std::ptr::eq(*other, edge)
                        && (length(sub(other.start, vertex)) < 1e-6
                            || length(sub(other.end, vertex)) < 1e-6)
                }) else {
                    return Ok((offset, false, [0.; 4]));
                };
                if !auto {
                    return Ok((offset, false, [0.; 4]));
                }
                let neighbor = unit(if length(sub(other.start, vertex)) < 1e-6 {
                    sub(other.end, vertex)
                } else {
                    sub(other.start, vertex)
                })?;
                let cosine = dot(along, neighbor).clamp(-1., 1.);
                if dot(neighbor, out) >= -1e-6 {
                    return Err(invalid("Automatic miter needs a convex corner"));
                }
                // Distance from the bisector is s*sin(h) + outward*cos(h),
                // where h is half the included angle and s runs along this edge.
                let half = cosine.acos() / 2.;
                let cot = 1. / half.tan();
                let inset = setback * cot;
                let clearance = gap / (2. * half.sin());
                let shoulder = extension.max(clearance);
                let root = shoulder - clearance + g.radius * g.angle.sin() * cot;
                let tip = root + leg * g.angle.cos() * cot;
                Ok((
                    offset + inset + shoulder,
                    true,
                    [inset, root, tip, g.radius * cot],
                ))
            };
            let (left, shared_start, miter_start) = corner(edge.start, axis, start)?;
            let (right, shared_end, miter_end) = corner(edge.end, scale(axis, -1.), end)?;
            let width = length(sub(edge.end, edge.start)) - left - right;
            if width <= 1e-6 || width + miter_start[2] + miter_end[2] <= 1e-6 {
                return Err(invalid("No flange width remains after corner trimming"));
            }
            let p = add(add(edge.start, scale(axis, left)), scale(out, -setback));
            let span = scale(axis, width);
            let mut data = self.bend_data(p, span, out, &g);
            if miter {
                // At the bend centerline the relief transition has reached the bisector.
                let reach =
                    |end: [f64; 4]| end[1] + end[3] * ((g.angle / 2.).sin() - g.angle.sin());
                let middle = add(p, scale(out, g.allowance / 2.));
                let bend = self.bends.last_mut().expect("bend_data recorded the bend");
                bend.start = local(self.frame, sub(middle, scale(axis, reach(miter_start))));
                bend.end = local(
                    self.frame,
                    add(add(middle, span), scale(axis, reach(miter_end))),
                );
            }
            data.leg = leg;
            data.trim = setback;
            data.left = left;
            data.right = right;
            data.trim_start = if shared_start { 1. } else { 0. };
            data.trim_end = if shared_end { 1. } else { 0. };
            data.miter_start = miter_start;
            data.miter_end = miter_end;
            data.corner_extension = extension;
            if !matches!(input.relief, Some(SheetRelief::None)) {
                if (start > 0. && start < self.rule.relief_width && !shared_start)
                    || (end > 0. && end < self.rule.relief_width && !shared_end)
                {
                    return Err(invalid("Provide enough room for the bend relief"));
                }
                data.relief_width = self.rule.relief_width;
                data.relief_depth = self.rule.relief_depth;
                data.round = if matches!(input.relief, Some(SheetRelief::Round)) {
                    1.
                } else {
                    0.
                };
            }
            changes.push(data);
        }
        // Cut the base before adding walls so the next cut cannot nick a neighbor.
        if miter {
            for data in &mut changes {
                data.miter_stage = 1.;
                self.apply_change(None, data)?;
                self.blank = self.blank.sheet_change(None, data)?;
                data.miter_stage = 2.;
            }
        }
        for mut data in changes {
            self.apply_change(None, &data)?;
            data.flat = 1.;
            self.blank = self.blank.sheet_change(None, &data)?;
        }
        Ok(())
    }

    pub(super) fn free_edges(&self, pattern: &FlatPattern) -> Vec<SheetEdge> {
        let Some(points) = pattern.contours.first() else {
            return vec![];
        };
        let pairs = || points.iter().zip(points.iter().cycle().skip(1));
        let area: f64 = pairs().map(|(a, b)| a[0] * b[1] - a[1] * b[0]).sum();
        if pattern.circular_outline {
            return vec![];
        }
        pattern
            .edges
            .iter()
            .filter_map(|edge| {
                let (start, end) = if area > 0. {
                    (edge.start, edge.end)
                } else {
                    (edge.end, edge.start)
                };
                if length(sub(end, start)) < 1e-6 {
                    return None;
                }
                let mid = scale(add(start, end), 0.5);
                for bend in &self.bends {
                    let p = self.frame.point(bend.start);
                    let span = sub(self.frame.point(bend.end), p);
                    let outward = cross(unit(span).ok()?, self.frame.normal);
                    let offset = sub(mid, p);
                    if dot(offset, outward) > -bend.allowance / 2. - 1e-6
                        && dot(offset, span) >= -1e-6
                        && dot(offset, span) <= dot(span, span) + 1e-6
                    {
                        return None;
                    }
                }
                Some(SheetEdge { start, end })
            })
            .collect()
    }

    fn line_segment(&self, scene: &Scene, line: &LineRef) -> Result<(Point, Point)> {
        let sketch = scene
            .sketches
            .get(&line.sketch_id)
            .filter(|s| s.data.completed && line.scene_id == scene.data.id)
            .ok_or_else(|| invalid("Select a completed bend sketch"))?;
        let Some(SketchGeometry::Line { from, to }) =
            sketch.entities.get(&line.id).map(|e| &e.geometry)
        else {
            return Err(invalid("Select a sketch line"));
        };
        let point = |id: &String| -> Result<Point> {
            let Some(SketchGeometry::Point { position }) =
                sketch.entities.get(id).map(|e| &e.geometry)
            else {
                return Err(invalid("Missing bend endpoint"));
            };
            let (_, inv) = self.support(sketch.frame)?;
            let p = crate::model::placement::vector(inv, sketch.frame.point(*position), true);
            if dot(sub(p, self.frame.origin), self.frame.normal).abs()
                > self.rule.thickness / 2. + 1e-6
            {
                return Err(invalid("Bend line must lie on the sheet"));
            }
            Ok(self.frame.point(local(self.frame, p)))
        };
        let origin = point(from)?;
        let segment = sub(point(to)?, origin);
        Ok((origin, segment))
    }

    fn fold(&mut self, scene: &Scene, input: &mut Bend, first: usize) -> Result<()> {
        let g = self.geometry(
            scene,
            &mut input.angle,
            &mut input.radius,
            &mut input.k_factor,
            &mut input.calculation,
            input.reverse.unwrap_or(false),
        )?;
        let (origin, segment) = self.line_segment(scene, &input.line)?;
        let (parent, _) = self.support(scene.sketches[&input.line.sketch_id].frame)?;
        let direction = unit(segment)?;
        let normal = cross(self.frame.normal, direction);
        let band = g.allowance / 2.;
        let shift = match input.position {
            Some(BendPosition::Start) => band,
            Some(BendPosition::End) => -band,
            _ => 0.,
        };
        let mut width = self.rule.relief_width;
        let mut depth = self.rule.relief_depth;
        for (formula, value) in [
            (&mut input.relief_width, &mut width),
            (&mut input.relief_depth, &mut depth),
        ] {
            if let Some(f) = formula {
                *value = resolved(f, scene, scene.data.units.length)?;
                if !value.is_finite() || !(1e-6..=1e8).contains(value) {
                    return Err(invalid("Relief width and depth must be positive"));
                }
            }
        }
        // Preserve the original directed-line convention for explicit selections.
        // Auto keeps the original default when either side is usable.
        let mut allowed = [true, true];
        for (index, b) in self.bends.iter().enumerate() {
            let start = self.frame.point(b.start);
            let end = self.frame.point(b.end);
            let outward = cross(unit(sub(end, start))?, self.frame.normal);
            for (valid, out) in allowed.iter_mut().zip([normal, scale(normal, -1.)]) {
                let distance = |p| dot(sub(p, origin), out);
                let projection = dot(outward, out);
                // Existing features stay fixed unless explicitly carried with the moving panel.
                if ((index >= first && projection > 1. - 1e-8)
                    || (input.move_panels.unwrap_or(false)
                        && index + 1 != parent
                        && projection >= -1e-8))
                    && distance(start).min(distance(end)) - b.allowance / 2. > shift + band + 1e-6
                {
                    continue;
                }
                *valid &= (projection <= 1e-8 || index + 1 == parent)
                    && distance(start).max(distance(end)) + projection.abs() * b.allowance / 2.
                        <= shift - band + 1e-6;
            }
        }
        let pattern = self.pattern()?;
        // At a step, keep the wider stock fixed regardless of sketch direction.
        let right = input.stationary_right.unwrap_or_else(|| {
            if !allowed[0] || !allowed[1] {
                return !allowed[0];
            }
            if shift == 0.
                && pattern.edges.iter().any(|e| {
                    dot(sub(e.start, origin), normal).abs() < band
                        && dot(sub(e.end, e.start), normal).abs() < 1e-8
                })
            {
                let width_at = |offset: f64| {
                    let mut bounds = (f64::INFINITY, f64::NEG_INFINITY);
                    for edge in &pattern.edges {
                        let delta = sub(edge.end, edge.start);
                        let d = dot(delta, normal);
                        if d.abs() < 1e-8 {
                            continue;
                        }
                        let s = (offset - dot(sub(edge.start, origin), normal)) / d;
                        if (0.0..=1.0).contains(&s) {
                            let x = dot(add(edge.start, scale(delta, s)), direction);
                            bounds = (bounds.0.min(x), bounds.1.max(x));
                        }
                    }
                    bounds.1 - bounds.0
                };
                return width_at(band) > width_at(-band) + 1e-6;
            }
            false
        });
        if !allowed[right as usize] {
            return Err(invalid(if allowed[!right as usize] {
                "Use Auto or switch the stationary side to keep existing flanges fixed"
            } else {
                "Move the bend line away from existing bends and their allowance strips"
            }));
        }
        let axis = if right {
            scale(direction, -1.)
        } else {
            direction
        };
        let out = cross(self.frame.normal, axis);
        let origin = add(origin, scale(out, shift));
        let station = |p: [f64; 2]| dot(sub(self.frame.point(p), origin), out);
        // A through opening in the allowance strip would otherwise be filled
        // when the moving and fixed solids are joined to the circular section.
        for &[x, y, r] in &pattern.circles {
            if station([x, y]).abs() <= band + r + 1e-6 {
                return Err(invalid("A circular opening crosses the bend strip"));
            }
        }
        for points in pattern.contours.iter().skip(1) {
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            for &point in points {
                let v = station(point);
                low = low.min(v);
                high = high.max(v);
            }
            if low <= band + 1e-6 && high >= -band - 1e-6 {
                return Err(invalid("An opening crosses the bend strip"));
            }
        }
        // Locate both ends on the moving tangent. At a square shoulder the
        // narrow tab edge stops inside the allowance and needs a relief.
        let mut hits = vec![];
        for edge in &pattern.edges {
            let delta = sub(edge.end, edge.start);
            let d = dot(delta, out);
            if d.abs() < 1e-8 {
                continue;
            }
            let distance = dot(sub(origin, edge.start), out);
            let s = (distance + band) / d;
            if (0.0..=1.0).contains(&s) {
                let axial = band * dot(delta, axis) / d;
                let near = if d > 0. { edge.start } else { edge.end };
                let shoulder = dot(sub(near, origin), out) > -band + 1e-6;
                hits.push((
                    add(edge.start, scale(delta, distance / d)),
                    axial,
                    shoulder.then_some(near),
                ));
            }
        }
        if hits.len() != 2 {
            return Err(invalid(
                "Bend must cross the panel once between two straight edges",
            ));
        }
        hits.sort_by(|a, b| dot(a.0, axis).total_cmp(&dot(b.0, axis)));
        let mut partial = [0.; 2];
        if matches!(
            input.extent,
            Some(BendExtent::Segment | BendExtent::Offsets)
        ) {
            let mut trims = [0.; 2];
            if matches!(input.extent, Some(BendExtent::Segment)) {
                let start = if right { -length(segment) } else { 0. };
                trims = [
                    start - dot(sub(hits[0].0, origin), axis),
                    dot(sub(hits[1].0, origin), axis) - start - length(segment),
                ];
            } else {
                for (i, f) in [&mut input.start_offset, &mut input.end_offset]
                    .into_iter()
                    .enumerate()
                {
                    if let Some(f) = f {
                        trims[i] = resolved(f, scene, scene.data.units.length)?;
                    }
                }
                if right {
                    trims.reverse();
                }
            }
            let full = length(sub(hits[1].0, hits[0].0));
            if trims.iter().any(|d| !d.is_finite() || *d < -1e-6)
                || trims[0] + trims[1] >= full - 1e-6
            {
                return Err(invalid("Partial bend must lie within the sheet"));
            }
            for (i, d) in trims.into_iter().enumerate() {
                if d <= 1e-6 {
                    continue;
                }
                if matches!(input.relief, Some(BendRelief::None)) {
                    return Err(invalid("A partial bend needs separation cuts"));
                }
                if matches!(input.relief, Some(BendRelief::Tear)) {
                    width = 1e-4;
                    depth = 0.;
                }
                if d < width + hits[i].1.abs() + 1e-6 {
                    return Err(invalid("Leave room beside the tab for relief"));
                }
                hits[i] = (
                    add(hits[i].0, scale(axis, if i == 0 { d } else { -d })),
                    0.,
                    None,
                );
                partial[1 - i] = 1.;
            }
        }
        let mut shoulders = Vec::new();
        for (i, &(_, axial, corner)) in hits.iter().enumerate() {
            let Some(corner) = corner else { continue };
            if matches!(input.relief, Some(BendRelief::None)) {
                return Err(invalid(
                    "A bend at a shoulder needs relief or a different line position",
                ));
            }
            let side = scale(axis, if i == 0 { -1. } else { 1. });
            let far = pattern.edges.iter().find_map(|e| {
                let end = if length(sub(e.start, corner)) < 1e-6 {
                    e.end
                } else if length(sub(e.end, corner)) < 1e-6 {
                    e.start
                } else {
                    return None;
                };
                let along = sub(end, corner);
                (dot(along, out).abs() < 1e-6 && dot(along, side) > 1e-6).then_some(end)
            });
            let Some(far) = far.filter(|_| axial.abs() < 1e-7) else {
                return Err(invalid(
                    "Keep the wider panel fixed and leave a square shoulder for relief",
                ));
            };
            if !matches!(input.relief, Some(BendRelief::Tear))
                && length(sub(far, corner)) <= width + 1e-6
            {
                return Err(invalid("Relief width exceeds the available shoulder"));
            }
            shoulders.extend([corner, far]);
        }
        if pattern.contours.first().is_some_and(|points| {
            points.iter().any(|&p| {
                station(p).abs() < band - 1e-6
                    && !shoulders
                        .iter()
                        .any(|&q| length(sub(self.frame.point(p), q)) < 1e-6)
            })
        }) {
            return Err(invalid(
                "Bend allowance reaches a corner or curved boundary",
            ));
        }
        let span = sub(hits[0].0, hits[1].0);
        if length(span) <= (hits[1].1 - hits[0].1).abs() + 1e-6 {
            return Err(invalid("Bend allowance leaves no material at a tangent"));
        }
        let p = sub(hits[1].0, scale(out, band));
        let mut data = self.bend_data(p, span, out, &g);
        data.fold_shift = [hits[1].1, -hits[0].1];
        data.fold = 1.;
        data.parent = parent as f64;
        data.partial = partial;
        if !shoulders.is_empty() || partial != [0.; 2] {
            let reach = |corner: Option<Point>| corner.map_or(0., |c| dot(sub(c, p), out));
            data.trim_start = reach(hits[1].2);
            data.trim_end = reach(hits[0].2);
            if partial[0] != 0. {
                data.trim_start = g.allowance;
            }
            if partial[1] != 0. {
                data.trim_end = g.allowance;
            }
            if partial != [0.; 2] || !matches!(input.relief, Some(BendRelief::Tear)) {
                data.round = f64::from(matches!(input.relief, Some(BendRelief::Round)));
                if data.round != 0. && depth < width / 2. {
                    return Err(invalid(
                        "Round relief depth must be at least half the width",
                    ));
                }
                data.relief_width = width;
                data.relief_depth = depth;
                data.flat = 1.;
                self.blank = self.blank.sheet_change(None, &data)?;
                data.flat = 0.;
            }
        }
        self.apply_change(None, &data)?;
        Ok(())
    }
}

impl Sheet {
    pub(super) fn fold_lines(&mut self, scene: &Scene, input: &mut Bend) -> Result<()> {
        let lines: Vec<_> = std::iter::once(&input.line)
            .chain(input.additional_lines.iter().flatten())
            .cloned()
            .collect();
        if input
            .overrides
            .as_ref()
            .is_some_and(|o| o.len() != lines.len())
        {
            return Err(invalid("Supply one override entry per bend line"));
        }
        let first = self.bends.len();
        if lines.len() == 1 && input.overrides.is_none() {
            return self.fold(scene, input, first);
        }
        // Work from the outside toward the common stationary panel. Keep the
        // original indices attached to their own overrides when sorting.
        let mut order = vec![];
        let mut center = [0.; 3];
        for (i, line) in lines.iter().enumerate() {
            let (start, delta) = self.line_segment(scene, line)?;
            let midpoint = add(start, scale(delta, 0.5));
            center = add(center, scale(midpoint, 1. / lines.len() as f64));
            order.push((i, midpoint, cross(self.frame.normal, unit(delta)?)));
        }
        let offset = |(_, mid, n): &(usize, Point, Point)| dot(sub(*mid, center), *n);
        if !input.manual_order.unwrap_or(false) {
            order.sort_by(|a, b| offset(b).abs().total_cmp(&offset(a).abs()));
        }
        for entry in order {
            let i = entry.0;
            let line = lines[i].clone();
            let mut item = input.clone();
            item.line = line;
            if let Some(o) = input.overrides.as_ref().map(|v| &v[i]) {
                if let Some(a) = &o.angle {
                    item.angle = a.clone();
                }
                if o.radius.is_some() {
                    item.radius = o.radius.clone();
                }
                if o.k_factor.is_some() {
                    item.k_factor = o.k_factor.clone();
                }
                item.calculation = if o.k_factor.is_some() {
                    None
                } else {
                    o.calculation.clone().or(input.calculation.clone())
                };
                item.reverse = o.reverse.or(input.reverse);
                item.stationary_right = o.stationary_right.or(input.stationary_right);
            }
            if item.stationary_right.is_none() && lines.len() > 1 && offset(&entry).abs() > 1e-6 {
                item.stationary_right = Some(offset(&entry) < 0.);
            }
            self.fold(scene, &mut item, first).map_err(|e| {
                if e.message.contains("allowance strips") {
                    invalid("Bend zones overlap or cross a previously folded panel")
                } else {
                    e
                }
            })?;
            if let Some(o) = input.overrides.as_mut().map(|v| &mut v[i]) {
                if o.angle.is_some() {
                    o.angle = Some(item.angle);
                } else {
                    input.angle = item.angle;
                }
                if o.radius.is_some() {
                    o.radius = item.radius;
                } else {
                    input.radius = item.radius;
                }
                if o.calculation.is_some() {
                    o.calculation = item.calculation;
                } else if o.k_factor.is_none() {
                    input.calculation = item.calculation;
                }
                if o.k_factor.is_some() {
                    o.k_factor = item.k_factor;
                } else {
                    input.k_factor = item.k_factor;
                }
            }
        }
        Ok(())
    }
}
