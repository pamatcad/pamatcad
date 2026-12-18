//! Slot supports sweep wall attachments around a fitted planar membrane.
use super::*;
use crate::{
    cam::geometry::{area, dist, join, polygons},
    model::{
        construction::{cross, dot, plane, sub},
        mesh::IndexedBody,
    },
};
type P = [f64; 2];
type Paths = Vec<Vec<P>>;
type Length = Option<Formula<LengthUnit>>;
const EPS: f64 = 0.00005;

impl ModelingCommand for MembraneSlot {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::MembraneSlot { inputs: self }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let dims = Dimensions::resolve(scene, &mut self.thickness, &mut self.separation, None)?;
        self.output = Some(generate(scene, &self.body, &self.points, None, dims)?);
        changes(self.operation())
    }
}
impl ModelingCommand for BranchedSlot {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::BranchedSlot { inputs: self }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let dims = Dimensions::resolve(
            scene,
            &mut self.thickness,
            &mut self.separation,
            Some(&mut self.branch_spacing),
        )?;
        self.output = Some(generate(
            scene,
            &self.body,
            &self.points,
            Some(&self.surfaces),
            dims,
        )?);
        changes(self.operation())
    }
}

struct Dimensions {
    height: f64,
    reach: f64,
    thin: Option<f64>,
    tabs: Option<(f64, f64)>,
    pitch: Option<f64>,
}
impl Dimensions {
    fn resolve(
        scene: &Scene,
        height: &mut Length,
        separation: &mut Option<SupportSeparation>,
        pitch: Option<&mut Length>,
    ) -> Result<Self> {
        let length = |value: &mut Length, default| {
            let mm = value
                .get_or_insert(Formula::Number(default))
                .resolve_in_scene(scene, scene.data.units.length)?;
            if mm <= EPS || mm > 1e8 {
                return Err(invalid("Enter positive support dimensions"));
            }
            Ok(mm)
        };
        let height = length(height, if pitch.is_some() { 1.2 } else { 2. })?;
        let pitch = pitch.map(|v| length(v, 3.)).transpose()?;
        if pitch.is_some_and(|p| p <= height) {
            return Err(invalid("Branch spacing must exceed thickness"));
        }
        let (reach, thin, tabs) = match separation.get_or_insert(SupportSeparation::ThinPlane {
            thickness: None,
            connection_width: None,
        }) {
            SupportSeparation::ThinPlane {
                thickness,
                connection_width,
            } => {
                let t = length(thickness, 0.4)?;
                if t >= height {
                    return Err(invalid("The thin plane must be thinner than the support"));
                }
                (length(connection_width, 2.)?, Some(t), None)
            }
            SupportSeparation::Tabs {
                width,
                spacing,
                connection_width,
            } => {
                let w = length(width, 1.)?;
                let s = length(spacing, 5.)?;
                if w >= s {
                    return Err(invalid("Tab spacing must exceed tab width"));
                }
                (length(connection_width, 2.)?, None, Some((w, s)))
            }
        };
        Ok(Self {
            height,
            reach,
            thin,
            tabs,
            pitch,
        })
    }
}

#[derive(Default)]
struct WallSections {
    // At the fitted plane, keep the motion of each wall in local XY per
    // millimetre of height. Adjacent walls determine a shared moving corner.
    slopes: Vec<([P; 2], P)>,
    // Selected spans at the centre and the two edges of each branch tip.
    cuts: BTreeMap<(i32, i32), Paths>,
}

fn tip_height(dims: &Dimensions, level: i32, side: i32) -> f64 {
    let half = dims.thin.unwrap_or(dims.height) * 0.5;
    level as f64 * dims.pitch.unwrap_or(0.) + side as f64 * (half - 1e-7)
}

fn section(
    scene: &Scene,
    body: &BodyRef,
    frame: PlaneFrame,
    surfaces: Option<&SupportSurfaces>,
    dims: &Dimensions,
) -> Result<(Paths, WallSections)> {
    if body.scene_id != scene.data.id {
        return Err(invalid("Select one body in this scene"));
    }
    let mut selected = BTreeSet::new();
    let proxy = if let Some(solid) = scene.bodies.get(&body.id) {
        let proxy = solid
            .shape
            .proxy(body.clone(), String::new(), &mut Default::default(), 0)?;
        if let Some(surfaces) = surfaces {
            let SupportSurfaces::Faces { faces } = surfaces else {
                return Err(invalid("Select solid faces"));
            };
            for face in faces {
                let (owner, slot) = scene.resolve_face(face)?;
                if owner.reference.id != body.id {
                    return Err(invalid("Select walls on the sampled body"));
                }
                if let Some(range) = proxy
                    .faces
                    .iter()
                    .find(|f| matches!(f.face, FaceRef::Selected{face_id,..} if face_id == slot))
                {
                    selected
                        .extend(range.first_triangle..range.first_triangle + range.triangle_count);
                }
            }
        }
        proxy
    } else {
        let meshes = scene.mesh_bodies();
        let mesh = meshes
            .get(&body.id)
            .ok_or_else(|| invalid("Select a solid or mesh body"))?;
        if let Some(surfaces) = surfaces {
            let SupportSurfaces::Triangles { triangles } = surfaces else {
                return Err(invalid("Paint mesh triangles"));
            };
            if triangles
                .iter()
                .any(|&i| i >= mesh.geometry().triangles.len())
            {
                return Err(invalid("Repaint the changed mesh"));
            }
            selected.extend(triangles);
        }
        mesh.proxy(body.clone(), String::new())
    };
    // At a rim, count vertices exactly on the plane on the outside
    // of the body, even when the samples lie on its uppermost face.
    let upper = !proxy.positions.chunks_exact(3).any(|p| {
        dot(
            sub([p[0] as f64, p[1] as f64, p[2] as f64], frame.origin),
            frame.normal,
        ) > 1e-7
    });
    let mut segments = vec![];
    let mut walls = WallSections::default();
    let sign = if upper { -1. } else { 1. };
    for (index, tri) in proxy.triangles.chunks_exact(3).enumerate() {
        let local: [[f64; 3]; 3] = std::array::from_fn(|i| {
            let d = sub(
                std::array::from_fn(|k| proxy.positions[tri[i] as usize * 3 + k] as f64),
                frame.origin,
            );
            let z = dot(d, frame.normal);
            [dot(d, frame.u), dot(d, frame.v), sign * z]
        });
        let cut = |z: f64| {
            let mut cuts = vec![];
            for i in 0..3 {
                let (a, b) = (local[i], local[(i + 1) % 3]);
                if (a[2] > z) != (b[2] > z) {
                    cuts.push(std::array::from_fn(|k| {
                        a[k] + (b[k] - a[k]) * (a[2] - z) / (a[2] - b[2])
                    }));
                }
            }
            (cuts.len() == 2 && dist(cuts[0], cuts[1]) > 1e-8).then_some(cuts)
        };
        if let Some(line) = cut(0.) {
            if dims.pitch.is_some() {
                let [a, b, c] = local;
                let [x, y, z] = cross(sub(b, a), sub(c, a));
                let norm = x * x + y * y;
                if norm > 0. {
                    let scale = -sign * z / norm;
                    walls
                        .slopes
                        .push(([line[0], line[1]], [x * scale, y * scale]));
                }
            }
            if surfaces.is_none() || selected.contains(&index) {
                walls.cuts.entry((0, 0)).or_default().push(line.clone());
            }
            segments.push(line);
        }
        // Slice the selected triangles at each tip height. This also handles
        // painted walls made up of many rows of triangles above the samples.
        if let Some(pitch) = dims.pitch.filter(|_| selected.contains(&index)) {
            let lo = local
                .iter()
                .map(|p| sign * p[2])
                .fold(f64::INFINITY, f64::min);
            let hi = local
                .iter()
                .map(|p| sign * p[2])
                .fold(f64::NEG_INFINITY, f64::max);
            let half = dims.thin.unwrap_or(dims.height) * 0.5;
            if lo.abs().max(hi.abs()) / pitch > 10000. {
                return Err(invalid("Increase branch spacing to reduce contact count"));
            }
            for i in ((lo - half) / pitch).ceil() as i32..=((hi + half) / pitch).floor() as i32 {
                if i == 0 {
                    continue;
                }
                for side in [-1, 1] {
                    if let Some(line) = cut(sign * tip_height(dims, i, side)) {
                        walls.cuts.entry((i, side)).or_default().push(line);
                    }
                }
            }
        }
    }
    if !walls.cuts.contains_key(&(0, 0)) {
        return Err(invalid("Choose walls crossing the support plane"));
    }
    let mut loops = join(segments, 1e-6);
    if loops.iter().any(|p| p.first() != p.last()) {
        return Err(invalid(
            "The body has a broken cross-section at these points",
        ));
    }
    for line in &mut loops {
        line.pop();
    }
    Ok((polygons(1, 0., &loops, &[])?, walls))
}

fn edges(path: &[P]) -> impl Iterator<Item = (P, P)> + '_ {
    path.iter()
        .copied()
        .zip(path.iter().copied().cycle().skip(1))
}
fn contains(path: &[P], p: P) -> bool {
    edges(path).fold(false, |inside, (a, b)| {
        inside
            ^ ((a[1] > p[1]) != (b[1] > p[1])
                && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
    })
}
fn project(p: P, a: P, b: P) -> f64 {
    let d = [b[0] - a[0], b[1] - a[1]];
    let t =
        (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0., 1.);
    dist(p, [a[0] + t * d[0], a[1] + t * d[1]])
}
fn rect(origin: P, tangent: P, x: [f64; 2], y: [f64; 2]) -> Vec<P> {
    [(x[0], y[0]), (x[1], y[0]), (x[1], y[1]), (x[0], y[1])]
        .map(|(s, t)| {
            [
                origin[0] + s * tangent[0] - t * tangent[1],
                origin[1] + s * tangent[1] + t * tangent[0],
            ]
        })
        .to_vec()
}
fn direction(a: P, b: P) -> P {
    let d = dist(a, b);
    [(b[0] - a[0]) / d, (b[1] - a[1]) / d]
}

// A single open chain of selected walls defines the sides and back of
// the slot. Its implicit closing edge spans the mouth and carries no tips.
fn selected_wall_outline(walls: &WallSections, center: P) -> Option<Vec<P>> {
    let mut chains = join(walls.cuts.get(&(0, 0))?.clone(), 1e-6);
    if chains.len() != 1 {
        return None;
    }
    let chain = chains.pop()?;
    (chain.len() >= 3 && chain.first() != chain.last() && contains(&chain, center)).then_some(chain)
}

// Find the empty cell containing the samples' centroid. With no enclosing
// contour or connected wall selection, fall back to the sampled extent.
fn opening(section: &Paths, samples: &[P], selected: Option<&WallSections>) -> Result<Paths> {
    let center = [0.; 2];
    let bad = || invalid("Spread points around one empty opening, across both walls");
    let nearest = section
        .iter()
        .filter(|p| contains(p, center))
        .min_by(|a, b| area(a).abs().total_cmp(&area(b).abs()));
    let boundary = if let Some(hole) = nearest {
        if area(hole) > 0. {
            return Err(bad());
        }
        hole.iter().rev().copied().collect()
    } else if let Some(chain) = selected.and_then(|walls| selected_wall_outline(walls, center)) {
        chain
    } else {
        let (a, b) = section
            .iter()
            .flat_map(|p| edges(p))
            .min_by(|&(a, b), &(c, d)| project(center, a, b).total_cmp(&project(center, c, d)))
            .ok_or_else(bad)?;
        let axis = direction(a, b);
        let bounds = |d: P| {
            samples
                .iter()
                .map(|p| p[0] * d[0] + p[1] * d[1])
                .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], x| {
                    [lo.min(x), hi.max(x)]
                })
        };
        let mut across = bounds([-axis[1], axis[0]]);
        across[0] -= 0.01;
        across[1] += 0.01;
        rect(center, axis, bounds(axis), across)
    };
    let free = polygons(2, 0., &[boundary], section)?;
    let outer = free
        .iter()
        .filter(|p| area(p) > 0. && contains(p, center))
        .min_by(|a, b| area(a).total_cmp(&area(b)))
        .ok_or_else(bad)?;
    if nearest.is_none() {
        // Require a pair of opposed real wall segments in an open slot.
        let mut contacts = vec![];
        for (a, b) in edges(outer) {
            let mid = [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.];
            if section
                .iter()
                .flat_map(|p| edges(p))
                .any(|(x, y)| project(mid, x, y) < EPS)
            {
                contacts.push(direction(a, b));
            }
        }
        if !contacts
            .iter()
            .any(|a| contacts.iter().any(|b| a[0] * b[0] + a[1] * b[1] < -0.5))
        {
            return Err(bad());
        }
    }
    let mut result = vec![outer.clone()];
    result.extend(
        free.iter()
            .filter(|p| area(p) < 0. && contains(outer, p[0]))
            .cloned(),
    );
    Ok(result)
}

// A section of the rim starts at this wall point and runs to the next.
// Levels describe the contiguous stack of sheets supported along that span.
#[derive(Clone)]
struct Rim {
    wall: P,
    slope: P,
    inner: P,
    levels: std::ops::Range<i32>,
    contact: bool,
}

fn interpolate(a: P, b: P, t: f64) -> P {
    std::array::from_fn(|k| a[k] + (b[k] - a[k]) * t)
}

fn at_height(p: P, slope: P, z: f64) -> P {
    [p[0] + slope[0] * z, p[1] + slope[1] * z]
}

// Intersect the two incident wall planes at unit height. For planar
// facets this gives the exact displacement at any parallel section, even
// when the samples tilt the membrane relative to the extrusion direction.
fn corner_slopes(path: &[P], walls: &WallSections) -> Vec<P> {
    if walls.slopes.is_empty() {
        return vec![[0.; 2]; path.len()];
    }
    let lines = edges(path)
        .map(|(a, b)| {
            let [dx, dy] = direction(a, b);
            let mid = interpolate(a, b, 0.5);
            // Include unselected neighbours for corner placement only. The
            // artificial end of an open slot has no wall and stays stationary.
            let speed = walls
                .slopes
                .iter()
                .find_map(|&([p, q], slope)| {
                    let tangent = direction(p, q);
                    (project(mid, p, q) < EPS && (dx * tangent[1] - dy * tangent[0]).abs() < EPS)
                        .then_some(-dy * slope[0] + dx * slope[1])
                })
                .unwrap_or(0.);
            ([-dy, dx], speed)
        })
        .collect::<Vec<_>>();
    lines
        .iter()
        .enumerate()
        .map(|(i, &(b, v))| {
            let (a, u) = lines[(i + lines.len() - 1) % lines.len()];
            let det = a[0] * b[1] - a[1] * b[0];
            if det.abs() < 1e-8 {
                return b.map(|x| x * v);
            }
            [(u * b[1] - v * a[1]) / det, (v * a[0] - u * b[0]) / det]
        })
        .collect()
}

// Move each corner along its bisector. Keep corresponding vertices on both
// contours so a sheet can turn a corner without seams or internal faces.
fn inset(path: &[P], depth: f64) -> Option<Vec<P>> {
    let n = path.len();
    let mut inner = vec![];
    for (i, &p) in path.iter().enumerate() {
        let a = direction(path[(i + n - 1) % n], p);
        let b = direction(p, path[(i + 1) % n]);
        let scale = depth / (1. + a[0] * b[0] + a[1] * b[1]);
        inner.push([p[0] - (a[1] + b[1]) * scale, p[1] + (a[0] + b[0]) * scale]);
    }
    for ((a, b), (x, y)) in edges(path).zip(edges(&inner)) {
        let axis = direction(a, b);
        if (y[0] - x[0]) * axis[0] + (y[1] - x[1]) * axis[1] <= EPS {
            return None;
        }
    }
    Some(inner)
}

fn rim(path: &[P], inner: &[P], walls: &WallSections, dims: &Dimensions) -> Result<Vec<Rim>> {
    let mut spans: Vec<Rim> = vec![];
    let slopes = corner_slopes(path, walls);
    for (((a, b), (x, y)), (sa, sb)) in edges(path).zip(edges(inner)).zip(edges(&slopes)) {
        let len = dist(a, b);
        let mut cuts = vec![0., len];
        let mut intervals = vec![];
        // Split only at changes of selection. Triangle boundaries within
        // a fully selected face must have no effect on the tab pattern.
        for (&(level, side), lines) in &walls.cuts {
            let z = tip_height(dims, level, side);
            let start = at_height(a, sa, z);
            let end = at_height(b, sb, z);
            let span = dist(start, end);
            if span < EPS {
                continue;
            }
            let axis = direction(start, end);
            // Map the actual section back to the same fraction along the
            // centre edge. On a tapered opening even its length can change.
            let along =
                |p: P| ((p[0] - start[0]) * axis[0] + (p[1] - start[1]) * axis[1]) * len / span;
            let across = |p: P| ((p[0] - start[0]) * axis[1] - (p[1] - start[1]) * axis[0]).abs();
            for w in lines {
                if across(w[0]).max(across(w[1])) > EPS {
                    continue;
                }
                let (s, t) = (along(w[0]), along(w[1]));
                let (lo, hi) = (s.min(t).max(0.), s.max(t).min(len));
                if hi - lo > EPS {
                    intervals.push(((level, side), lo, hi));
                    if lo > EPS {
                        cuts.push(lo);
                    }
                    if hi < len - EPS {
                        cuts.push(hi);
                    }
                }
            }
        }
        cuts.sort_by(f64::total_cmp);
        cuts.dedup_by(|a, b| (*a - *b).abs() < EPS);
        for pair in cuts.windows(2) {
            let at = (pair[0] + pair[1]) * 0.5;
            let selected = intervals
                .iter()
                .filter(|(_, lo, hi)| *lo <= at && at <= *hi)
                .map(|w| w.0)
                .collect::<BTreeSet<_>>();
            let mut levels = 0..0;
            let fits = |i| selected.contains(&(i, -1)) && selected.contains(&(i, 1));
            if selected.contains(&(0, 0)) || (dims.pitch.is_none() && dims.tabs.is_none()) {
                levels.end = 1;
                while fits(levels.start - 1) {
                    levels.start -= 1;
                }
                while fits(levels.end) {
                    levels.end += 1;
                }
            }
            if pair[0] > 0. && spans.last().is_some_and(|s| s.levels == levels) {
                continue;
            }
            let t = pair[0] / len;
            spans.push(Rim {
                wall: interpolate(a, b, t),
                slope: interpolate(sa, sb, t),
                inner: interpolate(x, y, t),
                levels,
                contact: true,
            });
        }
    }
    let Some((width, pitch)) = dims.tabs else {
        return Ok(spans);
    };
    // Centre tabs by arc length over each uninterrupted selected run.
    if let Some(i) = spans.iter().position(|s| s.levels.is_empty()) {
        spans.rotate_left(i);
    }
    let mut result = vec![];
    let mut i = 0;
    while i < spans.len() {
        if spans[i].levels.is_empty() {
            result.push(spans[i].clone());
            i += 1;
            continue;
        }
        let length = |i: usize| dist(spans[i].wall, spans[(i + 1) % spans.len()].wall);
        let start = i;
        let mut len = 0.;
        while i < spans.len() && !spans[i].levels.is_empty() {
            len += length(i);
            i += 1;
        }
        let count = ((len - width) / pitch).floor().max(0.) as usize;
        if count > 10000 || result.len() + count > 30000 {
            return Err(invalid("Increase spacing to reduce contact count"));
        }
        let mut next = ((len - count as f64 * pitch - width) * 0.5).max(0.);
        let mut contact = false;
        for j in start..i {
            let (a, b) = (&spans[j], &spans[(j + 1) % spans.len()]);
            let step = length(j);
            let mut at = 0.;
            loop {
                if next <= at + EPS {
                    contact = !contact;
                    next += if contact { width } else { pitch - width };
                }
                let t = at / step;
                result.push(Rim {
                    wall: interpolate(a.wall, b.wall, t),
                    slope: interpolate(a.slope, b.slope, t),
                    inner: interpolate(a.inner, b.inner, t),
                    levels: a.levels.clone(),
                    contact,
                });
                if next >= step - EPS {
                    break;
                }
                at = next;
            }
            next -= step;
        }
    }
    Ok(result)
}

fn generate(
    scene: &Scene,
    body: &BodyRef,
    points: &[[f64; 3]],
    surfaces: Option<&SupportSurfaces>,
    dims: Dimensions,
) -> Result<Arc<MeshAsset>> {
    let (origins, normal) = fit_planes(&[points])?;
    let frame = plane(origins[0], normal, None)?;
    let (section, walls) = section(scene, body, frame, surfaces, &dims)?;
    let samples = points
        .iter()
        .map(|&p| {
            let d = sub(p, frame.origin);
            [dot(d, frame.u), dot(d, frame.v)]
        })
        .collect::<Vec<_>>();
    let mut region = opening(&section, &samples, surfaces.map(|_| &walls))?;
    let clearance = || invalid("Reduce connection width or choose a wider opening");
    // Omit redundant vertices where the section crosses a triangulation
    // diagonal. The wall intervals below restore any selection boundaries.
    for path in &mut region {
        let n = path.len();
        *path = (0..n)
            .filter(|&i| project(path[i], path[(i + n - 1) % n], path[(i + 1) % n]) > EPS)
            .map(|i| path[i])
            .collect();
        if path.len() < 3 {
            return Err(clearance());
        }
    }
    let mut fan = dims.pitch.map_or(0., |p| p * 1.5);
    let inner = loop {
        let depth = dims.reach + fan;
        if let Some(paths) = region
            .iter()
            .map(|p| inset(p, depth))
            .collect::<Option<Paths>>()
        {
            // Reject collapsed necks or an island colliding with the rim.
            let cleaned = polygons(5, 0., &paths, &[])?;
            let sum = |p: &Paths| p.iter().map(|v| area(v)).sum::<f64>();
            if cleaned.len() == paths.len()
                && (sum(&cleaned) - sum(&paths)).abs() < EPS * sum(&paths).max(1.)
            {
                break paths;
            }
        }
        if fan < 0.01 {
            return Err(clearance());
        }
        fan *= 0.5;
    };
    let mut rims = region
        .iter()
        .zip(&inner)
        .map(|(p, q)| rim(p, q, &walls, &dims))
        .collect::<Result<Vec<_>>>()?;
    if !rims
        .iter()
        .flatten()
        .any(|r| !r.levels.is_empty() && r.contact)
    {
        return Err(invalid("Select wall surfaces inside the opening"));
    }
    // At an unselected edge keep the sheet flat up to the connection
    // clearance. Only the selected walls need room for a stack of tips.
    if fan > 0. {
        for r in rims.iter_mut().flatten().filter(|r| r.levels.is_empty()) {
            r.levels = 0..1;
            r.contact = false;
        }
    }
    let name = if surfaces.is_some() {
        "Branched Slot Support"
    } else {
        "Membrane Slot Support"
    };
    let mesh = build_mesh(name, frame, &rims, &dims, fan)?;
    Ok(Arc::new(MeshAsset { bodies: vec![mesh] }))
}

fn triangulate(paths: &Paths) -> Result<Vec<[P; 3]>> {
    unsafe extern "C" {
        fn pamat_support_cap(
            xy: *const P,
            sizes: *const usize,
            count: usize,
            out: *mut std::ffi::c_void,
            emit: extern "C" fn(*mut std::ffi::c_void, i32, i32, i32),
        ) -> bool;
    }
    extern "C" fn emit(out: *mut std::ffi::c_void, a: i32, b: i32, c: i32) {
        unsafe {
            (*out.cast::<Vec<[usize; 3]>>()).push([a as usize, b as usize, c as usize]);
        }
    }
    let sizes: Vec<_> = paths.iter().map(Vec::len).collect();
    let points: Vec<_> = paths.iter().flatten().copied().collect();
    let mut triangles: Vec<[usize; 3]> = vec![];
    let bad = || invalid("Unable to triangulate this support. Adjust thickness or spacing");
    // All buffers stay alive until the synchronous OCCT callback returns.
    if !unsafe {
        pamat_support_cap(
            points.as_ptr(),
            sizes.as_ptr(),
            sizes.len(),
            (&mut triangles as *mut Vec<[usize; 3]>).cast(),
            emit,
        )
    } {
        return Err(bad());
    }
    triangles
        .into_iter()
        .map(|ids| {
            if ids.iter().any(|&i| i >= points.len()) {
                return Err(bad());
            }
            let mut tri = ids.map(|i| points[i]);
            if area(&tri) < 0. {
                tri.swap(0, 1);
            }
            Ok(tri)
        })
        .collect()
}

// Sample one side section from the centre towards the wall. Each station
// gives the inward distance, axial pitch and half thickness. Insert the exact
// branch split so the two sheets share an edge where their surfaces meet.
fn profile(dims: &Dimensions, fan: f64) -> Vec<[f64; 3]> {
    let blend = |t: f64| t * t * (3. - 2. * t);
    let h = dims.height * 0.5;
    let pitch = dims.pitch.unwrap_or(0.);
    let mut stations = vec![];
    if fan > 0. {
        let (mut lo, mut hi) = (0., 1.);
        for _ in 0..48 {
            let t = (lo + hi) * 0.5;
            if blend(t) * pitch < dims.height {
                lo = t;
            } else {
                hi = t;
            }
        }
        let split = (lo + hi) * 0.5;
        for i in 0..=20 {
            let t = i as f64 / 20.;
            if (t - split).abs() > 1e-6 {
                stations.push([dims.reach + fan * (1. - t), pitch * blend(t), h]);
            }
        }
        stations.push([dims.reach + fan * (1. - split), dims.height, h]);
        stations.sort_by(|a, b| b[0].total_cmp(&a[0]));
    } else {
        stations.push([dims.reach, 0., h]);
    }
    if let Some(thin) = dims.thin {
        for i in (0..12).rev() {
            let t = i as f64 / 12.;
            stations.push([
                dims.reach * t,
                pitch,
                (thin + (dims.height - thin) * blend(t)) * 0.5,
            ]);
        }
    } else {
        stations.push([0., pitch, h]);
    }
    stations
}

fn build_mesh(
    name: &str,
    frame: PlaneFrame,
    rims: &[Vec<Rim>],
    dims: &Dimensions,
    fan: f64,
) -> Result<IndexedBody> {
    let mut mesh = IndexedBody {
        name: name.into(),
        ..Default::default()
    };
    let mut ids = BTreeMap::new();
    let mut vertex = |p: P, z: f64| {
        let key = [p[0], p[1], z].map(|v| (v * 1e7).round() as i64);
        *ids.entry(key).or_insert_with(|| {
            let i = mesh.points.len() as u32;
            mesh.points.push(std::array::from_fn(|k| {
                frame.origin[k] + frame.u[k] * p[0] + frame.v[k] * p[1] + frame.normal[k] * z
            }));
            i
        })
    };
    let h = dims.height * 0.5;
    let core = rims
        .iter()
        .map(|r| r.iter().map(|p| p.inner).collect())
        .collect();
    for tri in triangulate(&core)? {
        mesh.triangles.push(tri.map(|p| vertex(p, h)));
        let [a, b, c] = tri.map(|p| vertex(p, -h));
        mesh.triangles.push([a, c, b]);
    }
    let stations = profile(dims, fan);
    let shoulder = stations.iter().rposition(|s| s[0] >= dims.reach).unwrap();
    let mut budget = 1_000_000usize;
    let mut quad = |a, b, c, d| {
        let [a, b, c, d] = [a, b, c, d].map(|(p, z)| vertex(p, z));
        // A new sheet starts with zero exposed height at its root.
        if a != b && b != c && a != c {
            mesh.triangles.push([a, b, c]);
        }
        if a != c && c != d && a != d {
            mesh.triangles.push([a, c, d]);
        }
    };
    for rim in rims {
        let n = rim.len();
        for (i, a) in rim.iter().enumerate() {
            let prev = &rim[(i + n - 1) % n];
            let b = &rim[(i + 1) % n];
            if a.levels.is_empty() || (fan == 0. && !a.contact) {
                quad((a.inner, h), (a.inner, -h), (b.inner, -h), (b.inner, h));
                continue;
            }
            let cost = a.levels.len() * stations.len();
            if cost > budget {
                return Err(invalid("Increase spacing to reduce contact count"));
            }
            budget -= cost;
            for level in a.levels.clone() {
                let end = if a.contact {
                    stations.len() - 1
                } else {
                    shoulder
                };
                // Partition the overlapping roots at the surface of the
                // adjacent sheet. Only sweep exposed faces of their union.
                let section = |[depth, step, half]: [f64; 3]| {
                    let z = level as f64 * step;
                    let overlap = (2. * half - step).max(0.);
                    let top = z + half - if level < 0 { overlap } else { 0. };
                    let bottom = z - half + if level > 0 { overlap } else { 0. };
                    (depth, top, bottom)
                };
                let corners = |station| {
                    let (depth, top, bottom) = section(station);
                    let t = depth / (dims.reach + fan);
                    // Keep the membrane root fixed. At the shoulder and
                    // outward, follow the wall at each surface's own height.
                    let follow = if fan > 0. {
                        ((dims.reach + fan - depth) / fan).clamp(0., 1.)
                    } else {
                        0.
                    };
                    let point = |r: &Rim, z: f64| {
                        (
                            at_height(interpolate(r.wall, r.inner, t), r.slope, follow * z),
                            z,
                        )
                    };
                    [
                        point(a, top),
                        point(a, bottom),
                        point(b, top),
                        point(b, bottom),
                    ]
                };
                let mut last = corners(stations[0]);
                for &station in &stations[1..=end] {
                    let [at, ab, bt, bb] = last;
                    last = corners(station);
                    let [ct, cb, dt, db] = last;
                    let separate = station[1] > dims.height;
                    if separate || level == a.levels.end - 1 {
                        quad(at, ct, dt, bt);
                    }
                    if separate || level == a.levels.start {
                        quad(ab, bb, db, cb);
                    }
                    let exposed = |neighbor: &Rim| {
                        !neighbor.levels.contains(&level)
                            || (station[0] < dims.reach && !neighbor.contact)
                    };
                    if exposed(prev) {
                        quad(at, ab, cb, ct);
                    }
                    if exposed(b) {
                        quad(bt, dt, db, bb);
                    }
                }
                let [at, ab, bt, bb] = last;
                quad(at, ab, bb, bt);
            }
        }
    }
    let bad =
        || invalid("Support would be disconnected or open. Adjust spacing or connection width");
    let mut links = vec![vec![]; mesh.points.len()];
    let mut directed = BTreeSet::new();
    for &[a, b, c] in &mesh.triangles {
        for (u, v) in [(a, b), (b, c), (c, a)] {
            if u == v || !directed.insert((u, v)) {
                return Err(bad());
            }
            links[u as usize].push(v);
        }
    }
    if directed.is_empty() || directed.iter().any(|&(a, b)| !directed.contains(&(b, a))) {
        return Err(bad());
    }
    let mut seen = BTreeSet::new();
    let mut stack = vec![0];
    while let Some(i) = stack.pop() {
        if seen.insert(i) {
            stack.extend(&links[i as usize]);
        }
    }
    if seen.len() != mesh.points.len() {
        return Err(bad());
    }
    Ok(mesh)
}
