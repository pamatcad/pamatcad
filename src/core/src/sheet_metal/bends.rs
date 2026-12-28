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
        let allowance = angle * (radius + self.rule.k_factor * self.rule.thickness);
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
        for edge in &selected {
            let axis = unit(sub(edge.end, edge.start))?;
            let out = cross(axis, self.frame.normal);
            let corner = |vertex, along, offset| -> Result<(f64, bool, [f64; 4])> {
                let Some(other) = selected.iter().find(|other| {
                    !std::ptr::eq(*other, edge) &&
                    (length(sub(other.start, vertex)) < 1e-6 || length(sub(other.end, vertex)) < 1e-6)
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
                Ok((offset + inset + shoulder, true, [inset, root, tip, g.radius * cot]))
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
                let reach = |end: [f64; 4]| {
                    end[1] + end[3] * ((g.angle / 2.).sin() - g.angle.sin())
                };
                let middle = add(p, scale(out, g.allowance / 2.));
                let bend = self.bends.last_mut().expect("bend_data recorded the bend");
                bend.start = local(self.frame, sub(middle, scale(axis, reach(miter_start))));
                bend.end = local(self.frame, add(add(middle, span), scale(axis, reach(miter_end))));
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
                self.folded = self.folded.sheet_change(None, data)?;
                self.blank = self.blank.sheet_change(None, data)?;
                data.miter_stage = 2.;
            }
        }
        for mut data in changes {
            self.folded = self.folded.sheet_change(None, &data)?;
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

    pub(super) fn fold(&mut self, scene: &Scene, input: &mut Bend) -> Result<()> {
        let g = self.geometry(
            scene,
            &mut input.angle,
            &mut input.radius,
            input.reverse.unwrap_or(false),
        )?;
        let line = &input.line;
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
            let p = sketch.frame.point(*position);
            if dot(sub(p, self.frame.origin), self.frame.normal).abs()
                > self.rule.thickness / 2. + 1e-6
            {
                return Err(invalid("Bend line must lie on the sheet"));
            }
            Ok(self.frame.point(local(self.frame, p)))
        };
        let origin = point(from)?;
        let mut axis = unit(sub(point(to)?, origin))?;
        if input.stationary_right.unwrap_or(false) {
            axis = scale(axis, -1.)
        }
        let out = cross(self.frame.normal, axis);
        let pattern = self.pattern()?;
        // The support frame stays with the fixed side. Keep all previously
        // developed panels on that side, including their end reliefs.
        let band = g.allowance / 2.;
        let station = |p: [f64; 2]| dot(sub(self.frame.point(p), origin), out);
        for b in &self.bends {
            let start = self.frame.point(b.start);
            let dir = unit(sub(self.frame.point(b.end), start))?;
            let outward = cross(dir, self.frame.normal);
            if dot(outward, out) > 1e-8
                || station(b.start).max(station(b.end)) + b.allowance / 2. > -band + 1e-6
            {
                return Err(invalid(
                    "Keep earlier panels on the stationary side and leave room for the bend",
                ));
            }
        }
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
        let mut hits = vec![];
        for edge in &pattern.edges {
            let delta = sub(edge.end, edge.start);
            let d = dot(delta, out);
            if d.abs() < 1e-8 {
                continue;
            }
            let s = dot(sub(origin, edge.start), out) / d;
            if (0.0..=1.0).contains(&s) {
                if dot(unit(delta)?, axis).abs() > 1e-7 {
                    return Err(invalid("Bend ends must meet perpendicular edges"));
                }
                hits.push(add(edge.start, scale(delta, s)));
            }
        }
        if hits.len() != 2 {
            return Err(invalid("Bend must cross the panel once"));
        }
        hits.sort_by(|a, b| dot(*a, axis).total_cmp(&dot(*b, axis)));
        let span = sub(hits[0], hits[1]);
        let p = sub(hits[1], scale(out, g.allowance / 2.));
        let mut data = self.bend_data(p, span, out, &g);
        data.fold = 1.;
        let previous = self.folded.volume()?;
        self.folded = self.folded.sheet_change(None, &data)?;
        let expected = previous
            + length(span)
                * self.rule.thickness
                * (g.angle * (g.radius + self.rule.thickness / 2.) - g.allowance);
        if (self.folded.volume()? - expected).abs() > 1e-6_f64.max(expected * 1e-8) {
            return Err(invalid("The bend strip must contain continuous material"));
        }
        Ok(())
    }
}
