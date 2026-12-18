use super::*;
pub(super) fn dot(a: V, b: V) -> f64 {
    (0..3).map(|k| a[k] * b[k]).sum()
}
pub(super) fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub(super) fn unit(v: V) -> Result<V> {
    let n = dot(v, v).sqrt();
    if n < EPS || !n.is_finite() {
        return Err(invalid("Pick nonparallel setup axes"));
    }
    Ok(v.map(|q| q / n))
}
pub(super) fn sub(a: V, b: V) -> V {
    std::array::from_fn(|k| a[k] - b[k])
}
pub(super) fn add(a: V, b: V) -> V {
    std::array::from_fn(|k| a[k] + b[k])
}
pub(crate) fn dist(a: P, b: P) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}
pub(super) fn xy(a: V) -> P {
    [a[0], a[1]]
}
pub(super) fn xyz(a: P, z: f64) -> V {
    [a[0], a[1], z]
}
pub(crate) fn area(p: &[P]) -> f64 {
    p.iter()
        .zip(p.iter().cycle().skip(1))
        .map(|(a, b)| a[0] * b[1] - a[1] * b[0])
        .sum::<f64>()
        * 0.5
}
fn local(f: &CamFrame, v: V) -> V {
    [f.x, f.y, f.z].map(|a| dot(sub(v, f.origin), a))
}
pub(super) fn bounds<'a>(
    f: &CamFrame,
    bodies: impl IntoIterator<Item = &'a crate::model::Body>,
) -> Result<[V; 2]> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for b in bodies {
        for (k, normal) in [f.x, f.y, f.z].into_iter().enumerate() {
            let [lower, upper] = b.shape.axial_bounds(
                None,
                PlaneFrame {
                    origin: f.origin,
                    u: f.x,
                    v: f.y,
                    normal,
                },
            )?;
            lo[k] = lo[k].min(lower);
            hi[k] = hi[k].max(upper);
        }
    }
    Ok([lo, hi])
}
extern "C" {
    fn cam_polygons(
        op: i32,
        delta: f64,
        xy: *const P,
        sizes: *const usize,
        n: usize,
        split: usize,
        out: *mut std::ffi::c_void,
        emit: extern "C" fn(*mut std::ffi::c_void, *const P, usize),
    ) -> i32;
}
extern "C" fn emit(out: *mut std::ffi::c_void, p: *const P, n: usize) {
    // The bridge holds these XY doubles only during the callback.
    unsafe {
        (*out.cast::<Paths>()).push(std::slice::from_raw_parts(p, n).to_vec());
    }
}
pub(crate) fn polygons(op: i32, delta: f64, a: &[Vec<P>], b: &[Vec<P>]) -> Result<Paths> {
    let mut out = vec![];
    let sizes: Vec<_> = a.iter().chain(b).map(Vec::len).collect();
    let points: Vec<_> = a.iter().chain(b).flatten().copied().collect();
    if points.len() > 1_000_000
        || points
            .iter()
            .flatten()
            .any(|p| !p.is_finite() || p.abs() > 1e8)
        || delta.abs() > 1e8
    {
        return Err(invalid("Polygon limits exceeded"));
    }
    if unsafe {
        cam_polygons(
            op,
            delta,
            points.as_ptr(),
            sizes.as_ptr(),
            sizes.len(),
            a.len(),
            (&mut out as *mut Paths).cast(),
            emit,
        )
    } == 0
    {
        return Err(invalid("Cannot offset geometry"));
    }
    Ok(out)
}
pub(super) fn offset(paths: &[Vec<P>], d: f64) -> Result<Paths> {
    polygons(0, d, paths, &[])
}
pub(crate) fn join(mut parts: Paths, tolerance: f64) -> Paths {
    let mut result = vec![];
    while let Some(mut chain) = parts.pop() {
        if chain.len() < 2 {
            continue;
        }
        for _ in 0..2 {
            while dist(chain[0], *chain.last().unwrap()) > tolerance {
                let end = *chain.last().unwrap();
                let Some(k) = parts.iter().position(|p| {
                    p.len() > 1
                        && (dist(end, p[0]) < tolerance
                            || dist(end, *p.last().unwrap()) < tolerance)
                }) else {
                    break;
                };
                let mut p = parts.swap_remove(k);
                if dist(end, p[0]) > tolerance {
                    p.reverse()
                }
                chain.extend(p.into_iter().skip(1));
            }
            chain.reverse();
        }
        if dist(chain[0], *chain.last().unwrap()) <= tolerance {
            *chain.last_mut().unwrap() = chain[0];
        }
        result.push(chain);
    }
    result
}
impl Job<'_> {
    pub(super) fn geometry(&self, op: &CamOperation) -> Result<(Paths, f64)> {
        let mut parts = vec![];
        for g in &op.geometry {
            match g {
                CamGeometry::Edge { edge } => {
                    let b = self
                        .scene
                        .bodies
                        .get(&edge.body_id)
                        .filter(|b| {
                            b.revision.to_string() == edge.revision
                                && edge.scene_id == self.scene.data.id
                                && self.setup.models.contains(&edge.body_id)
                        })
                        .ok_or_else(|| invalid("Reselect changed model edge"))?;
                    parts.extend(b.shape.cam_curves(
                        Some(edge.edge_id),
                        None,
                        self.frame.origin,
                        self.frame.z,
                    )?);
                }
                CamGeometry::Face { face } => {
                    let (body, id) = self.scene.resolve_face(face)?;
                    if !self.setup.models.contains(&body.reference.id) {
                        return Err(invalid("Select a setup model face"));
                    }
                    body.shape
                        .face_frame(id)
                        .map_err(|_| invalid("Select a planar face"))?;
                    parts.extend(body.shape.cam_curves(
                        None,
                        Some(id),
                        self.frame.origin,
                        self.frame.z,
                    )?);
                }
                CamGeometry::Curve { curve } => {
                    let sketch = self
                        .scene
                        .sketches
                        .get(&curve.sketch_id)
                        .filter(|_| curve.scene_id == self.scene.data.id)
                        .ok_or_else(|| invalid("Sketch lost"))?;
                    let line = sketch
                        .proxy(false)?
                        .curves
                        .into_iter()
                        .find(|c| c.entity.id == curve.id && !c.construction)
                        .ok_or_else(|| invalid("Curve lost"))?;
                    parts.push(line.points);
                }
                CamGeometry::Region { region } => {
                    let sketch = self
                        .scene
                        .sketches
                        .get(&region.sketch_id)
                        .ok_or_else(|| invalid("Sketch lost"))?;
                    let r = sketch
                        .proxy(true)?
                        .regions
                        .unwrap_or_default()
                        .into_iter()
                        .find(|r| &r.region == region)
                        .ok_or_else(|| invalid("Region lost"))?;
                    for mut p in std::iter::once(r.boundary).chain(r.holes) {
                        if !p.is_empty() {
                            p.push(p[0]);
                            parts.push(p);
                        }
                    }
                }
            }
        }
        let mut height = None;
        let mut plane = vec![];
        for chain in parts {
            let mut path = vec![];
            for p in chain {
                let a = local(&self.frame, p);
                let h = height.get_or_insert(a[2]);
                if (a[2] - *h).abs() > 0.0001 {
                    return Err(invalid("Pick coplanar geometry parallel to setup XY"));
                }
                if path.last().is_none_or(|&b| dist(b, xy(a)) > EPS) {
                    path.push(xy(a));
                }
            }
            plane.push(path);
        }
        let paths = join(plane, 0.0001);
        if paths.is_empty() {
            return Err(invalid("No machinable boundary"));
        }
        Ok((paths, height.unwrap()))
    }

    // Slice solid stock independently at each pass, preserving through-holes and recesses.
    pub(super) fn stock(&self, z: f64) -> Result<Paths> {
        let f = &self.frame;
        let [x, y, _] = f.min;
        let [u, v, _] = f.max;
        let Some(id) = &self.setup.stock else {
            return Ok(vec![vec![[x, y], [u, y], [u, v], [x, v]]]);
        };
        let z = z.max(f.min[2] + EPS).min(f.max[2] - EPS);
        let point = add(f.origin, f.z.map(|v| v * z));
        let curves = self.scene.bodies[id]
            .shape
            .cam_curves(None, None, point, f.z)?;
        let segments = curves
            .into_iter()
            .map(|line| line.into_iter().map(|p| xy(local(f, p))).collect())
            .collect();
        let loops = join(segments, 0.00001);
        if loops.iter().any(|p| p.first() != p.last()) {
            return Err(invalid("Stock section is open"));
        }
        polygons(1, 0., &loops, &[])
    }
}
