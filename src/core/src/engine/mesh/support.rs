//! Shared support settings and output, plus planar slot construction.
mod path;
use super::*;
use crate::{
    cam::geometry::{area, dist, join, polygons},
    kernel::{Shape, SupportSpan},
    model::construction::{cross, dot, plane, sub},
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
        Operation::MembraneSlot {
            inputs: self,
            warning: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let dims = Dimensions::resolve(scene, &mut self.thickness, &mut self.separation, None)?;
        let (shape, warning) = generate(scene, &self.body, &self.points, None, dims, self.cutoff_plane.as_ref())?;
        output(self.operation(), vec![shape], warning)
    }
}
impl ModelingCommand for BranchedSlot {
    const REUSE_PREVIEW: bool = true;
    fn scene_id(&self) -> Result<&str> {
        Ok(&self.body.scene_id)
    }
    fn operation(self) -> Operation {
        Operation::BranchedSlot {
            inputs: self,
            warning: None,
        }
    }
    fn evaluate(mut self, scene: &Scene) -> Result<ProposedChanges> {
        let dims = Dimensions::resolve(
            scene,
            &mut self.thickness,
            &mut self.separation,
            Some(&mut self.branch_spacing),
        )?;
        let (shape, warning) =
            generate(scene, &self.body, &self.points, Some(&self.surfaces), dims, self.cutoff_plane.as_ref())?;
        output(self.operation(), vec![shape], warning)
    }
}

fn output(
    mut operation: Operation,
    shapes: Vec<Shape>,
    warning: Option<String>,
) -> Result<ProposedChanges> {
    let (kind, asset, name) = match &mut operation {
        Operation::MembraneSlot { inputs, warning: message } => {
            *message = warning;
            (inputs.output, &mut inputs.mesh_asset, "Membrane Slot Support")
        }
        Operation::BranchedSlot { inputs, warning: message } => {
            *message = warning;
            (inputs.output, &mut inputs.mesh_asset, "Branched Slot Support")
        }
        Operation::MembraneBottom { inputs, .. } =>
            (inputs.output, &mut inputs.mesh_asset, "Membrane Bottom Support"),
        Operation::BranchedBottom { inputs, .. } =>
            (inputs.output, &mut inputs.mesh_asset, "Branched Bottom Support"),
        Operation::MembraneSide { inputs, .. } =>
            (inputs.output, &mut inputs.mesh_asset, "Membrane Side Support"),
        Operation::BranchedSide { inputs, .. } =>
            (inputs.output, &mut inputs.mesh_asset, "Branched Side Support"),
        _ => unreachable!(),
    };
    if kind == SupportOutput::Mesh {
        let bodies = shapes.iter().map(|shape| tessellate_body(shape, name.into(), Some((0.005, 5.)), false))
            .collect::<Result<Vec<_>>>()?;
        *asset = Some(Arc::new(MeshAsset { bodies }));
        changes(operation)
    } else {
        let mut result = changes(operation)?;
        result.created = shapes;
        Ok(result)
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
    approximate: bool,
    circles: Vec<[f64; 3]>,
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
    let mut segments = vec![];
    let mut walls = WallSections::default();
    if let Some(solid) = scene.bodies.get(&body.id) {
        let mut slots = Vec::new();
        if let Some(surfaces) = surfaces {
            let SupportSurfaces::Faces { faces } = surfaces else {
                return Err(invalid("Select solid faces"));
            };
            for face in faces {
                let (owner, slot) = scene.resolve_face(face)?;
                if owner.reference.id != body.id {
                    return Err(invalid("Select walls on the sampled body"));
                }
                slots.push(slot);
            }
            if slots.is_empty() {
                return Err(invalid("Select wall surfaces inside the opening"));
            }
        }
        let [lo, hi] = solid.shape.axial_bounds(None, frame)?;
        // A section exactly on an end cap may be an existing edge with
        // no ancestor wall. Sample just inside the body in that case.
        let z = 0f64.clamp(lo + EPS.min((hi - lo) / 4.), hi - EPS.min((hi - lo) / 4.));
        if z.abs() > EPS * 2. {
            return Err(invalid("Pick a plane through the body"));
        }
        for (_, cut, selected) in solid.shape.support_section(frame, &[z], &slots)? {
            let a = at_height(cut.a, cut.slope, -z);
            let b = at_height(cut.b, cut.slope, -z);
            if dist(a, b) < 1e-8 {
                continue;
            }
            if cut.circle[2] > 0. && !walls.circles.contains(&cut.circle) {
                walls.circles.push(cut.circle);
            }
            if selected {
                walls.cuts.entry((0, 0)).or_default().push(vec![a, b]);
            }
            walls.slopes.push(([a, b], cut.slope));
            segments.push(vec![a, b]);
        }
        if let Some(pitch) = dims.pitch {
            if lo.abs().max(hi.abs()) / pitch > 10000. {
                return Err(invalid("Increase branch spacing to reduce contact count"));
            }
            let mut levels = Vec::new();
            for level in (lo / pitch).ceil() as i32..=(hi / pitch).floor() as i32 {
                if level == 0 {
                    continue;
                }
                for side in [-1, 1] {
                    let z = tip_height(dims, level, side);
                    if z < lo || z > hi {
                        continue;
                    }
                    levels.push(((level, side), z));
                }
            }
            // Bound temporary section geometry even for very closely spaced tips.
            for batch in levels.chunks(32) {
                let heights: Vec<_> = batch.iter().map(|&(_, z)| z).collect();
                for (index, cut, selected) in solid.shape.support_section(frame, &heights, &slots)? {
                    if selected {
                        walls.cuts.entry(batch[index].0).or_default().push(vec![cut.a, cut.b]);
                    }
                }
            }
        }
    } else {
        let mut selected = BTreeSet::new();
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
            selected.extend(triangles.iter().copied());
        }
        let proxy = mesh.proxy(body.clone(), String::new());
        // At a rim, count vertices exactly on the plane on the outside
        // of the body, even when the samples lie on its uppermost face.
        let upper = !proxy.positions.chunks_exact(3).any(|p| {
            dot(
                sub([p[0] as f64, p[1] as f64, p[2] as f64], frame.origin),
                frame.normal,
            ) > 1e-7
        });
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
                for i in ((lo - half) / pitch).ceil() as i32..=((hi + half) / pitch).floor() as i32
                {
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
    }
    if !walls.cuts.contains_key(&(0, 0)) {
        return Err(invalid("Choose walls crossing the support plane"));
    }
    let mut loops = join(segments, 1e-6);
    if loops.iter().any(|p| p.first() != p.last()) {
        if !scene.bodies.contains_key(&body.id) {
            // The fitted boundary replaces the mesh section. Retain painted
            // cuts for contact placement, but never snap back to scan edges.
            walls.approximate = true;
            walls.slopes.clear();
            if surfaces.is_none() {
                walls.cuts.clear();
            }
            return Ok((vec![], walls));
        }
        return Err(invalid(
            "The body has a broken cross-section at these points",
        ));
    }
    for line in &mut loops {
        line.pop();
    }
    Ok((polygons(1, 0., &loops, &[])?, walls))
}

const EXPANSION: f64 = 1.05;

// Fit in the existing plane coordinates. Its origin is the sample centroid.
fn approximate_outline(samples: &[P], reach: f64) -> Result<Vec<P>> {
    let bad = || {
        invalid(
            "Pick distinct points around the opening to approximate the incomplete mesh section",
        )
    };
    let mut picks = vec![];
    for &p in samples {
        if picks.iter().all(|&q| dist(p, q) > EPS) {
            picks.push(p);
        }
    }
    if picks.len() < 3 {
        return Err(bad());
    }
    let simple = |path: &[P]| -> Result<bool> {
        if path.len() < 3 || area(path).abs() < EPS || edges(path).any(|(a, b)| dist(a, b) < EPS) {
            return Ok(false);
        }
        // A crossing splits the even-odd fill or changes the enclosed area.
        let loops = polygons(1, 0., &[path.to_vec()], &[])?;
        Ok(loops.len() == 1
            && (area(&loops[0]).abs() - area(path).abs()).abs() < EPS * area(path).abs().max(1.))
    };
    for angular in [false, true] {
        if angular {
            picks.sort_by(|a, b| a[1].atan2(a[0]).total_cmp(&b[1].atan2(b[0])));
        }
        if !simple(&picks)? {
            continue;
        }
        let Ok(mut path) = Shape::support_outline(&picks) else {
            continue;
        };
        if !simple(&path)? {
            continue;
        }
        if area(&path) < 0. {
            path.reverse();
        }
        // Short spline chords next to a sharp corner can reverse when
        // offset. Coarsen only that chord and keep every original pick.
        while let Err(i) = inset(&path, reach / EXPANSION) {
            let j = (i + 1) % path.len();
            let removable = [i, j]
                .into_iter()
                .filter(|&k| !picks.iter().any(|&p| dist(path[k], p) < EPS))
                .min_by(|&a, &b| {
                    let deviation = |k: usize| {
                        project(
                            path[k],
                            path[(k + path.len() - 1) % path.len()],
                            path[(k + 1) % path.len()],
                        )
                    };
                    deviation(a).total_cmp(&deviation(b))
                });
            let Some(k) = removable else {
                break;
            };
            path.remove(k);
        }
        if !simple(&path)? {
            continue;
        }
        for p in &mut path {
            *p = p.map(|x| x * EXPANSION);
        }
        return Ok(path);
    }
    Err(bad())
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
fn opening(
    section: &Paths,
    samples: &[P],
    heights: &[f64],
    walls: &WallSections,
    selected: bool,
) -> Result<Paths> {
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
    } else if let Some(chain) = selected.then(|| selected_wall_outline(walls, center)).flatten() {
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
        let transverse = [-axis[1], axis[0]];
        let mut across = bounds(transverse);
        // Picks made above or below the fitted plane may project inside the
        // opening even though they lie on a wall. Follow that wall back to
        // its true section before limiting the transverse extent.
        for (&sample, &height) in samples.iter().zip(heights) {
            for &([start, end], slope) in &walls.slopes {
                let on_section = at_height(sample, slope, -height);
                if project(on_section, start, end) < EPS {
                    let distance = on_section[0] * transverse[0] + on_section[1] * transverse[1];
                    across[0] = across[0].min(distance);
                    across[1] = across[1].max(distance);
                }
            }
        }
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
fn inset(path: &[P], depth: f64) -> std::result::Result<Vec<P>, usize> {
    let n = path.len();
    let mut inner = vec![];
    for (i, &p) in path.iter().enumerate() {
        let a = direction(path[(i + n - 1) % n], p);
        let b = direction(p, path[(i + 1) % n]);
        let scale = depth / (1. + a[0] * b[0] + a[1] * b[1]);
        inner.push([p[0] - (a[1] + b[1]) * scale, p[1] + (a[0] + b[0]) * scale]);
    }
    for (i, ((a, b), (x, y))) in edges(path).zip(edges(&inner)).enumerate() {
        let axis = direction(a, b);
        if (y[0] - x[0]) * axis[0] + (y[1] - x[1]) * axis[1] <= EPS {
            return Err(i);
        }
    }
    Ok(inner)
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
            // Match paint before the 5% expansion. Map cut intervals back
            // to the expanded edge by their fractional length below.
            let (start, end) = if walls.approximate {
                (a.map(|x| x / EXPANSION), b.map(|x| x / EXPANSION))
            } else {
                (at_height(a, sa, z), at_height(b, sb, z))
            };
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
                let (s, t) = (along(w[0]), along(w[1]));
                let (lo, hi) = (s.min(t).max(0.), s.max(t).min(len));
                if walls.approximate {
                    // Ignore transverse cuts and remote paint. Measure at
                    // the overlap, since a scan triangle can span many chords.
                    if hi <= lo || (s - t).abs() * span < 0.5 * dist(w[0], w[1]) * len {
                        continue;
                    }
                    let at = |d| interpolate(w[0], w[1], (d - s) / (t - s));
                    if across(at(lo)).max(across(at(hi))) > dims.reach {
                        continue;
                    }
                } else if across(w[0]).max(across(w[1])) > EPS {
                    continue;
                }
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
            if selected.contains(&(0, 0))
                || (dims.pitch.is_none() && (dims.tabs.is_none() || walls.approximate))
            {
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

// Resolve the reference in active-part coordinates and orient the normal
// toward the strict majority of the original (not projected) samples.
fn support_plane(scene: &Scene, cutoff: &SupportCutoffPlane) -> Result<PlaneFrame> {
    Ok(match cutoff {
        SupportCutoffPlane::Plane { plane } => scene.plane(plane)?.frame,
        SupportCutoffPlane::Face { face } => {
            let (body, slot) = scene.resolve_face(face)?;
            body.shape.face_frame(slot).map_err(|_| invalid("Choose a planar cutoff face"))?
        }
        SupportCutoffPlane::Triangle { body, triangle } => {
            if body.scene_id != scene.data.id {
                return Err(invalid("Choose a cutoff polygon in this scene"));
            }
            let meshes = scene.mesh_bodies();
            let mesh = meshes.get(&body.id).ok_or_else(|| invalid("Choose a mesh cutoff polygon"))?;
            let geometry = mesh.geometry();
            let indices = geometry.triangles.get(*triangle).ok_or_else(|| invalid("Reselect the cutoff polygon"))?;
            let [a, b, c] = indices.map(|i| vector(mesh.matrix, geometry.points[i as usize], true));
            plane(a, cross(sub(b, a), sub(c, a)), None)?
        }
    })
}

fn cutoff_frame(scene: &Scene, cutoff: &SupportCutoffPlane, points: &[[f64; 3]]) -> Result<PlaneFrame> {
    let frame = support_plane(scene, cutoff)?;
    let (mut positive, mut negative) = (0, 0);
    for &p in points {
        let d = dot(sub(p, frame.origin), frame.normal);
        if d > EPS { positive += 1; }
        if d < -EPS { negative += 1; }
    }
    if positive == negative {
        return Err(invalid("Cutoff plane needs more opening points on one side"));
    }
    if positive > negative { Ok(frame) } else {
        plane(frame.origin, frame.normal.map(|n| -n), Some(frame.u))
    }
}

fn generate(
    scene: &Scene,
    body: &BodyRef,
    points: &[[f64; 3]],
    surfaces: Option<&SupportSurfaces>,
    dims: Dimensions,
    cutoff: Option<&SupportCutoffPlane>,
) -> Result<(Shape, Option<String>)> {
    let (origins, normal) = fit_planes(&[points])?;
    let frame = plane(origins[0], normal, None)?;
    let cutoff = cutoff.map(|c| cutoff_frame(scene, c, points)).transpose()?;
    let (section, walls) = section(scene, body, frame, surfaces, &dims)?;
    let (samples, heights): (Vec<P>, Vec<f64>) = points
        .iter()
        .map(|&p| {
            let d = sub(p, frame.origin);
            ([dot(d, frame.u), dot(d, frame.v)], dot(d, frame.normal))
        })
        .unzip();
    let mut region = if walls.approximate {
        vec![approximate_outline(&samples, dims.reach)?]
    } else {
        opening(&section, &samples, &heights, &walls, surfaces.is_some())?
    };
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
        // Polygon clipping rounds to a grid coarser than the BRep boolean
        // tolerance. Recover the section vertices (or project a clipped
        // endpoint onto its wall) before fitting slopes and making tips.
        for point in path.iter_mut() {
            if let Some(&vertex) = walls
                .slopes
                .iter()
                .flat_map(|(edge, _)| edge)
                .find(|&&v| dist(v, *point) < EPS)
            {
                *point = vertex;
            } else if let Some(&([a, b], _)) = walls
                .slopes
                .iter()
                .find(|&&([a, b], _)| project(*point, a, b) < EPS)
            {
                let d = direction(a, b);
                let along = (point[0] - a[0]) * d[0] + (point[1] - a[1]) * d[1];
                *point = at_height(a, d, along);
            }
        }
    }
    let mut fan = dims.pitch.map_or(0., |p| p * 1.5);
    let inner = loop {
        let depth = dims.reach + fan;
        if let Ok(paths) = region
            .iter()
            .map(|p| inset(p, depth))
            .collect::<std::result::Result<Paths, _>>()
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
    let depth = dims.reach + fan;
    let mut circles = Vec::new();
    let mut rings = Vec::new();
    let mut budget = 100_000usize;
    for (path, rim) in region.iter().zip(&rims) {
        // Only identify complete cylindrical walls from native section
        // metadata. Never fit a circle to an arbitrary mesh or polygon.
        let circle = walls
            .circles
            .iter()
            .copied()
            .find(|&[x, y, r]| {
                path.len() > 4 && path.iter().all(|&p| (dist(p, [x, y]) - r).abs() < EPS)
            })
            .unwrap_or_default();
        circles.push(circle);
        let [x, y, radius] = circle;
        let mut ring: Vec<SupportSpan> = vec![];
        for (index, s) in rim.iter().enumerate() {
            let (wall, inner) = if radius > 0. {
                let axis = direction([x, y], s.wall);
                let radius_at = |d: f64| [x + axis[0] * d, y + axis[1] * d];
                let prev = &rim[(index + rim.len() - 1) % rim.len()];
                if s.levels == prev.levels
                    && s.contact == prev.contact
                    && ring
                        .last()
                        .is_some_and(|p| dist(p.wall, radius_at(radius)) < radius)
                {
                    continue;
                }
                let inner_radius = if area(path) > 0. {
                    radius - depth
                } else {
                    radius + depth
                };
                (radius_at(radius), radius_at(inner_radius))
            } else {
                (s.wall, s.inner)
            };
            budget = budget
                .checked_sub(s.levels.len().max(1))
                .ok_or_else(|| invalid("Increase spacing to reduce contact count"))?;
            ring.push(SupportSpan {
                wall,
                inner,
                slope: s.slope,
                first: s.levels.start,
                end: s.levels.end,
                contact: i32::from(s.contact),
            });
        }
        rings.push(ring);
    }
    let shape = Shape::support_solid(
        frame,
        &rings,
        &circles,
        [
            dims.height,
            dims.reach,
            fan,
            dims.pitch.unwrap_or(0.),
            dims.thin.unwrap_or(dims.height),
        ],
    )?;
    let shape = if let Some(frame) = cutoff {
        let [lo, hi] = shape.axial_bounds(None, frame)?;
        if lo >= -1e-7 {
            shape
        } else if hi <= 1e-7 {
            return Err(invalid("Cutoff plane removes the entire support"));
        } else {
            shape.clip_support(frame)?
        }
    } else { shape };
    let warning = walls.approximate.then(|| "The mesh section is incomplete. The boundary was estimated from your points and expanded by 5%. Check wall contact.".to_owned());
    Ok((shape, warning))
}
