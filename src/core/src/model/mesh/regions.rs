//! Mesh segmentation and fitting in asset coordinates. Only display proxies
//! transform the measured surfaces to the active modeling frame.
use super::*;
use crate::model::construction::{cross, dot, plane, sub};

use std::collections::{BTreeMap, BTreeSet};
use MeshSurfaceKind as Kind;

/// Shared geometry inputs. Selections borrow the command's original triangle lists.
#[derive(Default)]
pub(crate) struct RegionSettings<'a> {
    pub regions: &'a [u32],
    pub triangles: &'a [usize],
    pub surface: Option<RegionSurface>,
    pub method: Option<RegionMethod>,
    pub recognition: Option<MeshRecognition>,
    pub detect_curved_surfaces: Option<bool>,
    pub smoothness_angle_degrees: Option<f64>,
    pub curvature_tolerance_percent: Option<f64>,
    pub merge_sensitivity: Option<f64>,
    pub angle_degrees: Option<f64>,
    pub min_triangles: Option<usize>,
    pub tolerance_mm: Option<f64>,
}

pub(crate) fn sample_center(points: &[[f64; 3]]) -> Result<[f64; 3]> {
    if points.is_empty() || points.iter().flatten().any(|x| !x.is_finite()) {
        return Err(invalid("Pick at least one finite point on every plane"));
    }
    let mut origin = points[0];
    for (i, p) in points.iter().enumerate().skip(1) {
        for j in 0..3 {
            origin[j] += (p[j] - origin[j]) / (i + 1) as f64;
        }
    }
    if origin.iter().any(|v| !v.is_finite()) {
        return Err(invalid("Sample coordinates are too large"));
    }
    Ok(origin)
}

pub(crate) fn fit_planes(groups: &[&[[f64; 3]]]) -> Result<(Vec<[f64; 3]>, [f64; 3])> {
    if !groups.iter().any(|points| points.len() >= 3) {
        return Err(invalid("Pick at least three points on one plane"));
    }
    // Eliminate each plane's offset separately. Pool the centered outer products
    // without dividing by group size so every sample has the same weight.
    let mut origins = Vec::with_capacity(groups.len());
    let mut a = [[0.; 3]; 3];
    for &points in groups {
        let origin = sample_center(points)?;
        origins.push(origin);
        for p in points {
            let d = sub(*p, origin);
            for i in 0..3 {
                for j in 0..3 {
                    a[i][j] += d[i] * d[j];
                }
            }
        }
    }
    let trace = a[0][0] + a[1][1] + a[2][2];
    let ambiguous = || invalid("Pick points that span a unique plane");
    if !trace.is_finite() || trace <= 0. {
        return Err(ambiguous());
    }

    // Jacobi rotations diagonalize the symmetric scatter matrix. Its least
    // eigenvector minimizes squared orthogonal distances in any orientation.
    let mut axes = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    for _ in 0..12 {
        let mut converged = true;
        for (i, j) in [(0, 1), (0, 2), (1, 2)] {
            if a[i][j].abs() <= f64::EPSILON * trace {
                continue;
            }
            converged = false;
            let angle = 0.5 * (2. * a[i][j]).atan2(a[j][j] - a[i][i]);
            let (s, c) = angle.sin_cos();
            let rotate = |x, y| (c * x - s * y, s * x + c * y);
            for row in &mut a {
                (row[i], row[j]) = rotate(row[i], row[j]);
            }
            for k in 0..3 {
                (a[i][k], a[j][k]) = rotate(a[i][k], a[j][k]);
                (axes[i][k], axes[j][k]) = rotate(axes[i][k], axes[j][k]);
            }
        }
        if converged {
            break;
        }
    }
    let mut order = [0, 1, 2];
    order.sort_by(|&i, &j| a[i][i].total_cmp(&a[j][j]));
    let [i, j, _] = order;
    if a[j][j] - a[i][i] <= trace * 1e-12 {
        return Err(ambiguous());
    }
    // Fix the eigenvector sign for repeatable sketch coordinates.
    let mut normal = axes[i];
    let dominant = normal
        .into_iter()
        .max_by(|a, b| a.abs().total_cmp(&b.abs()))
        .unwrap();
    if dominant < 0. {
        normal = normal.map(|v| -v);
    }
    Ok((origins, normal))
}

fn length(v: Point) -> f64 {
    dot(v, v).sqrt()
}
fn along(p: Point, d: Point, t: f64) -> Point {
    std::array::from_fn(|i| p[i] + d[i] * t)
}
fn scale(m: PlacementMatrix) -> f64 {
    length(vector(m, [1., 0., 0.], false))
}

impl MeshRegionData {
    // All stored fits are in the immutable asset frame, including after Move/Copy.
    pub(super) fn placed(&self, m: PlacementMatrix) -> Self {
        let mut result = self.clone();
        let k = scale(m);
        let direction = |d| vector(m, d, false).map(|x| x / k);
        for g in &mut result.items {
            g.center = vector(m, g.center, true);
            g.axis = g.axis.map(direction);
            g.radius = g.radius.map(|x| x * k);
            g.minor_radius = g.minor_radius.map(|x| x * k);
            g.area_mm2 *= k * k;
            g.max_error_mm = g.max_error_mm.map(|x| x * k);
            g.rms_error_mm = g.rms_error_mm.map(|x| x * k);
            for c in &mut g.circles {
                c.center = vector(m, c.center, true);
                c.axis = direction(c.axis);
                c.radius *= k;
            }
        }
        result
    }
}

#[derive(Clone, Copy)]
struct Fit {
    kind: Kind,
    center: Point,
    axis: Point,
    radius: f64,
    minor_radius: f64,
    slope: f64,
}

impl Fit {
    fn accepts_normal(self, normal: Point) -> bool {
        let expected = self.slope.abs() / self.slope.hypot(1.);
        (dot(normal, self.axis).abs() - expected).abs() < 0.06
    }

    fn distance(self, p: Point) -> f64 {
        let v = sub(p, self.center);
        let z = dot(v, self.axis);
        match self.kind {
            Kind::Plane => z.abs(),
            Kind::Sphere => (length(v) - self.radius).abs(),
            Kind::Torus => {
                ((length(cross(v, self.axis)) - self.radius).hypot(z) - self.minor_radius).abs()
            }
            _ => {
                (length(cross(v, self.axis)) - self.radius - self.slope * z).abs()
                    / self.slope.hypot(1.)
            }
        }
    }

    fn inherited(d: [f64; 9]) -> Self {
        let kind = match d[0] as u8 {
            1 => Kind::Plane,
            2 => Kind::Cylinder,
            3 => Kind::Cone,
            4 => Kind::Sphere,
            5 => Kind::Torus,
            6 => Kind::Bezier,
            7 => Kind::BSpline,
            8 => Kind::Revolution,
            9 => Kind::Extrusion,
            10 => Kind::Offset,
            _ => Kind::Other,
        };
        Self {
            kind,
            center: [d[1], d[2], d[3]],
            axis: [d[4], d[5], d[6]],
            radius: d[7],
            minor_radius: if kind == Kind::Torus { d[8] } else { 0. },
            slope: if kind == Kind::Cone { d[8].tan() } else { 0. },
        }
    }
}

pub(crate) fn section_circle(points: &[[f64;2]]) -> Option<([f64;2], f64)> {
    let xyz: Vec<_> = points.iter().map(|&[x,y]| [x,y,0.]).collect();
    let fit = circle(&xyz, [0.,0.,1.])?;
    Some(([fit.center[0], fit.center[1]], fit.radius))
}

// Solve the centered two-dimensional circle equations. Centering avoids loss
// of precision for parts far from the origin. Reject nearly collinear data.
fn circle(points: &[Point], axis: Point) -> Option<Fit> {
    let mut origin = points[0];
    for (i, p) in points.iter().enumerate().skip(1) {
        origin = along(origin, sub(*p, origin), 1. / (i + 1) as f64);
    }
    let frame = plane(origin, axis, None).ok()?;
    let (mut xx, mut xy, mut yy, mut xq, mut yq) = (0., 0., 0., 0., 0.);
    for &p in points {
        let v = sub(p, origin);
        let (x, y) = (dot(v, frame.u), dot(v, frame.v));
        let q = (x * x + y * y) * 0.5;
        xx += x * x;
        xy += x * y;
        yy += y * y;
        xq += x * q;
        yq += y * q;
    }
    let det = xx * yy - xy * xy;
    if det <= 1e-12 * (xx + yy).powi(2) {
        return None;
    }
    let center = along(
        along(origin, frame.u, (xq * yy - yq * xy) / det),
        frame.v,
        (yq * xx - xq * xy) / det,
    );
    let radius = points
        .iter()
        .map(|p| length(cross(sub(*p, center), axis)))
        .sum::<f64>()
        / points.len() as f64;
    Some(Fit {
        kind: Kind::Cylinder,
        center,
        axis,
        radius,
        minor_radius: 0.,
        slope: 0.,
    })
}

fn round_fit(points: &[Point], axis: Point, tol: f64, force: Option<RegionSurface>) -> Option<Fit> {
    let mut fit = circle(points, axis)?;
    let radial = |p: Point, c: Point| length(cross(sub(p, c), axis));
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for &p in points {
        let z = dot(sub(p, fit.center), axis);
        lo = lo.min(z);
        hi = hi.max(z);
    }
    if hi - lo <= tol {
        return None;
    }
    if points.iter().all(|&p| fit.distance(p) <= tol) {
        return (force != Some(RegionSurface::Cone)).then_some(fit);
    }
    if force == Some(RegionSurface::Cylinder) {
        return None;
    }
    // Nonuniform cones can have different numbers of samples on each ring.
    // Seed from a single end ring before regressing radius against height.
    for z in [lo, hi] {
        let ring: Vec<_> = points
            .iter()
            .copied()
            .filter(|p| (dot(sub(*p, fit.center), axis) - z).abs() <= tol)
            .collect();
        if ring.len() >= 4 {
            if let Some(end) = circle(&ring, axis) {
                fit.center = along(end.center, axis, dot(sub(fit.center, end.center), axis));
                break;
            }
        }
    }
    let (mut zz, mut zr, mut sum) = (0., 0., 0.);
    for &p in points {
        let z = dot(sub(p, fit.center), axis);
        let r = radial(p, fit.center);
        zz += z * z;
        zr += z * r;
        sum += r;
    }
    fit.radius = sum / points.len() as f64;
    fit.slope = zr / zz;
    fit.kind = Kind::Cone;
    if fit.slope.abs() * (hi - lo) <= tol
        || fit.radius + (lo * fit.slope).min(hi * fit.slope) < -tol
    {
        return None;
    }
    points
        .iter()
        .all(|&p| fit.distance(p) <= tol)
        .then_some(fit)
}

type Edge = (u32, u32);
struct Topology<'a> {
    mesh: &'a IndexedBody,
    normals: Vec<Point>,
    areas: Vec<f64>,
    neighbors: Vec<[Option<usize>; 3]>,
    tol: f64,
}
impl<'a> Topology<'a> {
    fn new(mesh: &'a IndexedBody, tolerance: Option<f64>) -> Self {
        let mut normals = Vec::new();
        let mut areas = Vec::new();
        let mut neighbors = vec![[None::<usize>; 3]; mesh.triangles.len()];
        let mut edges = HashMap::<Edge, (usize, usize)>::new();
        for (i, &tri) in mesh.triangles.iter().enumerate() {
            let [a, b, c] = tri.map(|k| mesh.points[k as usize]);
            let n = cross(sub(b, a), sub(c, a));
            let size = length(n);
            areas.push(size * 0.5);
            normals.push(if size > 0. {
                n.map(|x| x / size)
            } else {
                [0.; 3]
            });
            for j in 0..3 {
                let (u, v) = (tri[j], tri[(j + 1) % 3]);
                if let Some(&(f, k)) = edges.get(&(u.min(v), u.max(v))) {
                    if f == usize::MAX {
                        continue;
                    }
                    // A non-manifold edge cannot provide a reliable continuation.
                    if let Some(other) = neighbors[f][k] {
                        for slot in &mut neighbors[other] {
                            if *slot == Some(f) {
                                *slot = None
                            }
                        }
                        neighbors[f][k] = None;
                        edges.insert((u.min(v), u.max(v)), (usize::MAX, 0));
                    } else {
                        neighbors[f][k] = Some(i);
                        neighbors[i][j] = Some(f);
                    }
                } else {
                    edges.insert((u.min(v), u.max(v)), (i, j));
                }
            }
        }
        let max = mesh
            .points
            .iter()
            .flatten()
            .map(|x| x.abs())
            .fold(1., f64::max);
        Self {
            mesh,
            normals,
            areas,
            neighbors,
            tol: tolerance.unwrap_or((max * 2e-7).max(1e-7)),
        }
    }
    fn points(&self, faces: &[usize]) -> Vec<Point> {
        let mut ids = faces
            .iter()
            .flat_map(|&f| self.mesh.triangles[f])
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids.dedup();
        ids.into_iter()
            .map(|i| self.mesh.points[i as usize])
            .collect()
    }
    fn fit(&self, faces: &[usize], force: Option<RegionSurface>) -> Option<Fit> {
        if force == Some(RegionSurface::Unknown) {
            return None;
        }
        let points = self.points(faces);
        if matches!(force, None | Some(RegionSurface::Plane)) {
            if let Ok((origins, axis)) = fit_planes(&[&points]) {
                let fit = Fit {
                    kind: Kind::Plane,
                    center: origins[0],
                    axis,
                    radius: 0.,
                    minor_radius: 0.,
                    slope: 0.,
                };
                if points.iter().all(|&p| fit.distance(p) <= self.tol) {
                    return Some(fit);
                }
            }
            if force.is_some() {
                return None;
            }
        }
        if points.len() < 5 || faces.len() < 3 {
            return None;
        }
        let mut normals = faces.iter().map(|&f| self.normals[f]).collect::<Vec<_>>();
        // Cylinder normals lie on a plane through zero. Cone normals also lie
        // on a plane, but with a nonzero offset from the origin.
        let mut axes = Vec::new();
        if force != Some(RegionSurface::Cone) {
            // Constrain the cylinder normal plane through zero by pairing
            // each sample with its opposite. This stabilizes short, tilted
            // strips under STL rounding without inventing a slight taper.
            normals.extend(faces.iter().map(|&f| self.normals[f].map(|v| -v)));
            if let Ok((_, axis)) = fit_planes(&[&normals]) {
                axes.push(axis);
            }
            normals.truncate(faces.len());
        }
        if force != Some(RegionSurface::Cylinder) {
            if let Ok((_, axis)) = fit_planes(&[&normals]) {
                axes.push(axis)
            }
        }
        // An end cap supplies a more precise axis on irregular cone meshes.
        let mut caps = Vec::new();
        for &face in faces {
            for &n in self.neighbors[face].iter().flatten() {
                if dot(self.normals[n], self.normals[face]).abs() < 0.95
                    && faces.binary_search(&n).is_err()
                {
                    caps.push((self.areas[n], self.normals[n]));
                }
            }
        }
        caps.sort_by(|a, b| b.0.total_cmp(&a.0));
        axes.extend(caps.iter().take(4).map(|c| c.1));
        for axis in axes {
            let Some(fit) = round_fit(&points, axis, self.tol, force) else {
                continue;
            };
            // Exclude caps and accidental cocircular samples (e.g. a box).
            if normals.iter().all(|&n| fit.accepts_normal(n)) {
                return Some(fit);
            }
        }
        None
    }
    fn fit_sphere(&self, faces: &[usize]) -> Option<Fit> {
        if faces.len() < 5 {
            return None;
        }
        let points = self.points(faces);
        if points.len() < 6 {
            return None;
        }
        // Center the linear sphere equations to avoid subtracting squared
        // world coordinates. Near-planar samples cannot determine a center.
        let mut origin = points[0];
        for (i, &p) in points.iter().enumerate().skip(1) {
            origin = along(origin, sub(p, origin), 1. / (i + 1) as f64);
        }
        let mut rows = [[0.; 3]; 3];
        let mut rhs = [0.; 3];
        for &p in &points {
            let d = sub(p, origin);
            for i in 0..3 {
                rows[i] = along(rows[i], d, d[i]);
            }
            rhs = along(rhs, d, 0.5 * dot(d, d));
        }
        let [x, y, z] = rows;
        let det = dot(x, cross(y, z));
        if det <= 1e-10 * (x[0] + y[1] + z[2]).powi(3) {
            return None;
        }
        let offset = [cross(y, z), cross(z, x), cross(x, y)].map(|v| dot(v, rhs) / det);
        let center = along(origin, offset, 1.);
        let radius =
            points.iter().map(|&p| length(sub(p, center))).sum::<f64>() / points.len() as f64;
        let fit = Fit {
            kind: Kind::Sphere,
            center,
            axis: [0.; 3],
            radius,
            minor_radius: 0.,
            slope: 0.,
        };
        if !radius.is_finite()
            || radius <= self.tol
            || points.iter().any(|&p| fit.distance(p) > self.tol)
        {
            return None;
        }
        // A prism or a pair of rings can also have cospherical vertices.
        // Check the facet directions and require consistent winding.
        let support = |f: usize| {
            let p = self.mesh.points[self.mesh.triangles[f][0] as usize];
            dot(self.normals[f], sub(p, center)) / radius
        };
        let sign = support(faces[0]).signum();
        faces
            .iter()
            .all(|&f| sign * support(f) > 0.85)
            .then_some(fit)
    }

    // A circular rim has a circular cross-section in (distance to axis, height).
    // Use the flat adjoining face or a complete ring to establish the axis.
    // Refit on the extreme ring so short arcs also work on rounded slot ends.
    fn fit_torus(&self, faces: &[usize]) -> Option<Fit> {
        if faces.len() < 12 {
            return None;
        }
        let points = self.points(faces);
        let mut caps = Vec::new();
        for &face in faces {
            for &n in self.neighbors[face].iter().flatten() {
                if faces.binary_search(&n).is_err() {
                    caps.push((self.areas[n], self.normals[n]));
                }
            }
        }
        caps.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut axes = Vec::new();
        for (_, candidate) in caps {
            if !axes
                .iter()
                .any(|&axis| dot(axis, candidate).abs() > 1. - 1e-10)
            {
                axes.push(candidate);
                if axes.len() == 6 {
                    break;
                }
            }
        }
        if let Ok((_, axis)) = fit_planes(&[&points]) {
            axes.push(axis);
        }
        for candidate in axes {
            let height = |p| dot(sub(p, points[0]), candidate);
            let (mut lo, mut hi) = (0_f64, 0_f64);
            for &p in &points {
                lo = lo.min(height(p));
                hi = hi.max(height(p));
            }
            for z in [lo, hi] {
                let ring: Vec<_> = points
                    .iter()
                    .copied()
                    .filter(|&p| (height(p) - z).abs() <= 4. * self.tol)
                    .collect();
                if ring.len() < 5 {
                    continue;
                }
                let Ok((_, axis)) = fit_planes(&[&ring]) else {
                    continue;
                };
                let Some(rim) = circle(&ring, axis) else {
                    continue;
                };
                if ring.iter().any(|&p| rim.distance(p) > self.tol) {
                    continue;
                }
                let section: Vec<_> = points
                    .iter()
                    .map(|&p| {
                        let v = sub(p, rim.center);
                        [length(cross(v, axis)), dot(v, axis), 0.]
                    })
                    .collect();
                let Some(profile) = circle(&section, [0., 0., 1.]) else {
                    continue;
                };
                let fit = Fit {
                    kind: Kind::Torus,
                    center: along(rim.center, axis, profile.center[1]),
                    axis,
                    radius: profile.center[0],
                    minor_radius: profile.radius,
                    slope: 0.,
                };
                if fit.minor_radius <= self.tol
                    || fit.radius <= fit.minor_radius
                    || points.iter().any(|&p| fit.distance(p) > self.tol)
                {
                    continue;
                }
                // Three coaxial rings alone always admit a circle through
                // their profiles, including two intersecting conical bands.
                let mut samples = Vec::new();
                for &p in &section {
                    if samples.iter().all(|&q| length(sub(p, q)) > 4. * self.tol) {
                        samples.push(p);
                        if samples.len() == 4 {
                            return Some(fit);
                        }
                    }
                }
            }
        }
        None
    }

    fn components(
        &self,
        enabled: &[bool],
        angle: f64,
        planar: bool,
        compatible: impl Fn(usize, usize) -> bool,
    ) -> Vec<Vec<usize>> {
        let mut seen = vec![false; enabled.len()];
        let mut result = Vec::new();
        let cosine = angle.to_radians().cos();
        for seed in 0..enabled.len() {
            if !enabled[seed] || seen[seed] {
                continue;
            }
            let mut list = vec![seed];
            seen[seed] = true;
            let origin = self.mesh.points[self.mesh.triangles[seed][0] as usize];
            let mut cursor = 0;
            while cursor < list.len() {
                let f = list[cursor];
                cursor += 1;
                for &n in self.neighbors[f].iter().flatten() {
                    if seen[n]
                        || !enabled[n]
                        || dot(self.normals[f], self.normals[n]) + 1e-12 < cosine
                        || !compatible(f, n)
                    {
                        continue;
                    }
                    if planar
                        && self.mesh.triangles[n].iter().any(|&v| {
                            dot(
                                sub(self.mesh.points[v as usize], origin),
                                self.normals[seed],
                            )
                            .abs()
                                > self.tol
                        })
                    {
                        continue;
                    }
                    seen[n] = true;
                    list.push(n);
                }
            }
            list.sort_unstable();
            result.push(list);
        }
        result
    }

    // Trace a round across the long sides of successive strips. A strip
    // may span several lengthwise subdivisions, so measure the shared
    // boundary, not the number of triangles or individual edge lengths.
    fn curved_strips(
        &self,
        patches: &[Vec<usize>],
        owner: &[usize],
        areas: &[f64],
        remaining: &mut [bool],
        input: &RegionSettings<'_>,
        can_join: impl Fn(usize, usize) -> bool,
    ) -> Vec<Vec<usize>> {
        let mut sides = vec![Vec::new(); patches.len()];
        let mut supported = vec![false; patches.len()];
        // The middle setting preserves the original 3:1 width limit and
        // minimum aspect ratio. Compare widths across a common side.
        let sensitivity = input.merge_sensitivity.unwrap_or(50.) / 100.;
        let width_ratio = 1. + 4. * sensitivity;
        let aspect = 4.5 - 3. * sensitivity;
        for (i, patch) in patches.iter().enumerate() {
            let mut lengths = BTreeMap::new();
            for &f in patch {
                for (k, neighbor) in self.neighbors[f].iter().enumerate() {
                    let Some(n) = *neighbor else {
                        supported[i] = true;
                        continue;
                    };
                    let j = owner[n];
                    if j == i {
                        continue;
                    }
                    let c = dot(self.normals[f], self.normals[n]);
                    if j == usize::MAX || !can_join(f, n) || areas[i] > width_ratio * areas[j] {
                        supported[i] = true;
                        continue;
                    }
                    if c > 0.5_f64.to_radians().cos() || areas[j] > width_ratio * areas[i] {
                        continue;
                    }
                    let triangle = self.mesh.triangles[f];
                    let p = self.mesh.points[triangle[k] as usize];
                    let q = self.mesh.points[triangle[(k + 1) % 3] as usize];
                    *lengths.entry(j).or_insert(0.) += length(sub(p, q));
                }
            }
            for (j, span) in lengths {
                if span * span > aspect * areas[i].max(areas[j]) {
                    sides[i].push(j);
                }
            }
        }
        let mut seen = vec![false; patches.len()];
        let mut out = Vec::new();
        for start in 0..patches.len() {
            if seen[start] || sides[start].is_empty() {
                continue;
            }
            let mut strip = vec![start];
            seen[start] = true;
            let mut cursor = 0;
            while cursor < strip.len() {
                for &j in &sides[strip[cursor]] {
                    if !seen[j] {
                        strip.push(j);
                        seen[j] = true;
                    }
                }
                cursor += 1;
            }
            // A toroidal grid can have long cells too. Require evidence
            // of ends, e.g. a scale change into a compact corner patch.
            if strip.len() < 3 || strip.iter().filter(|&&i| supported[i]).count() * 2 < strip.len()
            {
                continue;
            }
            let normal = |i: usize| self.normals[patches[i][0]];
            let axis = cross(normal(start), normal(strip[1]));
            if length(axis) < 1e-8
                || strip.iter().any(|&i| {
                    dot(normal(i), axis).abs() > 0.1 * length(axis)
                        || sides[i].len() > 2
                        || (sides[i].len() == 2
                            && dot(
                                cross(normal(i), normal(sides[i][0])),
                                cross(normal(i), normal(sides[i][1])),
                            ) >= 0.)
                })
            {
                continue;
            }
            let mut faces: Vec<_> = strip
                .iter()
                .flat_map(|&i| patches[i].iter().copied())
                .collect();
            faces.sort_unstable();
            // These strips may have been linked at the aggressive angle.
            // Require a verified fit before crossing any sharper crease.
            if self.fit(&faces, None).is_none() && !self.is_smooth_region(&faces, input, false) {
                continue;
            }
            for &f in &faces {
                remaining[f] = false;
            }
            out.push(faces);
        }
        out
    }

    fn segment(&self, enabled: &[bool], input: &RegionSettings<'_>) -> Vec<Vec<usize>> {
        if input.method == Some(RegionMethod::Angular) {
            return self.components(
                enabled,
                input.angle_degrees.unwrap_or(30.),
                false,
                |_, _| true,
            );
        }
        let limits: &[f64] = if input.recognition == Some(MeshRecognition::Aggressive) {
            &[46., 20.]
        } else {
            &[20.]
        };
        let turn = limits[0];
        let mut out = Vec::new();
        let mut remaining = enabled.to_vec();
        // A wide turn can bridge a real crease (e.g. a countersink meeting
        // its bore). Retry only unresolved components at tighter angles.
        // Leave single planar strips available for the tangent pass below.
        for &limit in limits {
            if !remaining.contains(&true) {
                break;
            }
            for region in self.components(&remaining, limit, false, |_, _| true) {
                if let Some(fit) = self.fit(&region, None) {
                    if limit < turn && fit.kind == Kind::Plane {
                        continue;
                    }
                    for &f in &region {
                        remaining[f] = false;
                    }
                    out.push(region);
                }
            }
        }
        if !remaining.contains(&true) {
            out.sort_by_key(|r| r[0]);
            return out;
        }
        // Smooth chains can include several tangent surfaces. Find curved
        // seeds spanning three neighboring planar strips, then grow each
        // primitive to its own vertex-distance boundary.
        // A single skinny triangle can give a poor plane normal on an
        // imported, tilted flat. Try the entire near-coplanar patch first.
        let mut patches = Vec::new();
        let mut split = vec![false; remaining.len()];
        for patch in self.components(&remaining, 0.5, false, |_, _| true) {
            if patch.len() == 1 || self.fit(&patch, Some(RegionSurface::Plane)).is_some() {
                patches.push(patch);
            } else {
                for f in patch {
                    split[f] = true;
                }
            }
        }
        if split.contains(&true) {
            patches.extend(self.components(&split, 0.5, true, |_, _| true));
            patches.sort_by_key(|r| r[0]);
        }
        let mut owner = vec![usize::MAX; enabled.len()];
        for (i, patch) in patches.iter().enumerate() {
            for &f in patch {
                owner[f] = i
            }
        }
        let mut linked = vec![BTreeSet::new(); patches.len()];
        for (i, patch) in patches.iter().enumerate() {
            for &f in patch {
                for &n in self.neighbors[f].iter().flatten() {
                    if remaining[n]
                        && owner[n] != i
                        && dot(self.normals[f], self.normals[n]) >= turn.to_radians().cos()
                    {
                        linked[i].insert(owner[n]);
                    }
                }
            }
        }
        let areas: Vec<f64> = patches
            .iter()
            .map(|p| p.iter().map(|&f| self.areas[f]).sum())
            .collect();
        let curved = input.detect_curved_surfaces == Some(true);
        let smooth_angle = input.smoothness_angle_degrees.unwrap_or(20.);
        // Estimate unsigned local bending by integrating normal turns along
        // the patch boundary and dividing by area. Interior diagonals and
        // splitting a long edge into shorter segments leave the sum unchanged.
        let curvature = input.curvature_tolerance_percent.map(|percent| {
            let cosine = smooth_angle.to_radians().cos();
            let mut values = vec![0.; patches.len()];
            for (i, patch) in patches.iter().enumerate() {
                for &f in patch {
                    for (edge, neighbor) in self.neighbors[f].iter().enumerate() {
                        let Some(n) = *neighbor else { continue };
                        let j = owner[n];
                        if j <= i {
                            continue;
                        }
                        let c = dot(self.normals[f], self.normals[n]);
                        if c + 1e-12 < cosine {
                            continue;
                        }
                        let t = self.mesh.triangles[f];
                        let p = self.mesh.points[t[edge] as usize];
                        let q = self.mesh.points[t[(edge + 1) % 3] as usize];
                        let bend = length(sub(p, q)) * c.clamp(-1., 1.).acos();
                        values[i] += bend;
                        // A selected patch still bends against the rest of the
                        // mesh, even though its neighbor cannot be regrouped.
                        if j != usize::MAX {
                            values[j] += bend;
                        }
                    }
                }
            }
            for (bend, &area) in values.iter_mut().zip(&areas) {
                if area > 0. {
                    *bend /= 2. * area;
                }
            }
            (values, percent / 100.)
        });
        // Below the midpoint reject strong size jumps in both passes. A
        // rejected strip must not rejoin its corner via the smooth fallback.
        let sensitivity = input.merge_sensitivity.unwrap_or(50.);
        let area_ratio = 1. + 0.06 * sensitivity;
        let min_area_fraction = (1. - sensitivity / 50.).max(if smooth_angle < 20. {
            1. / area_ratio
        } else {
            0.
        });
        let compatible = |f: usize, n: usize| {
            if min_area_fraction > 0. {
                let (a, b) = (areas[owner[f]], areas[owner[n]]);
                if a.min(b) < min_area_fraction * a.max(b) {
                    return false;
                }
            }
            let Some((values, fraction)) = &curvature else {
                return true;
            };
            let (a, b) = (values[owner[f]], values[owner[n]]);
            (a - b).abs() <= (fraction + 1e-10) * a.max(b)
        };
        let strip_cosine = input
            .smoothness_angle_degrees
            .unwrap_or(turn)
            .to_radians()
            .cos();
        if curved {
            out.extend(self.curved_strips(
                &patches,
                &owner,
                &areas,
                &mut remaining,
                input,
                |f, n| dot(self.normals[f], self.normals[n]) >= strip_cosine && compatible(f, n),
            ));
        }
        for (i, links) in linked.iter().enumerate() {
            if !(2..=8).contains(&links.len()) || !remaining[patches[i][0]] {
                continue;
            }
            // End neighbors can be tangent fillets. Seek two neighbors
            // across the strip whose normals rotate about the same axis.
            // Avoid quadratic pair searches on broad, many-sided caps.
            let normal = self.normals[patches[i][0]];
            let mut seed = None;
            'pair: for (k, &a) in links.iter().enumerate() {
                for &b in links.iter().skip(k + 1) {
                    if !remaining[patches[a][0]]
                        || !remaining[patches[b][0]]
                        || areas[i] > 4. * areas[a].max(areas[b])
                    {
                        continue;
                    }
                    let u = cross(normal, self.normals[patches[a][0]]);
                    let v = cross(normal, self.normals[patches[b][0]]);
                    if dot(u, v) >= -0.98 * length(u) * length(v) {
                        continue;
                    }
                    // A row of cells on a doubly curved grid also fits a
                    // short cylinder to rounding precision. Require either
                    // a real end or a size break into the adjoining blend.
                    if links.len() > 2
                        && !links
                            .iter()
                            .any(|&j| j != a && j != b && areas[i] > 3. * areas[j])
                    {
                        continue;
                    }
                    let seeds = vec![i, a, b];
                    let mut region = seeds
                        .iter()
                        .flat_map(|&j| patches[j].iter().copied())
                        .collect::<Vec<_>>();
                    region.sort_unstable();
                    // A single row on a torus can fit a cone exactly. Only
                    // accept cone seeds when both ends are actual boundaries.
                    let force = (links.len() > 2).then_some(RegionSurface::Cylinder);
                    if let Some(fit) = self.fit(&region, force).filter(|s| s.kind != Kind::Plane) {
                        seed = Some((seeds, region, fit));
                        break 'pair;
                    }
                }
            }
            let Some((mut seeds, mut region, mut fit)) = seed else {
                continue;
            };
            let mut visited = BTreeSet::from_iter(seeds.iter().copied());
            let mut cursor = 0;
            let mut refit_at = 5;
            while cursor < seeds.len() {
                for &j in &linked[seeds[cursor]] {
                    if !remaining[patches[j][0]] || !visited.insert(j) {
                        continue;
                    }
                    // A tiny corner triangle can lie within the radial
                    // tolerance while already turning away from the axis.
                    if patches[j]
                        .iter()
                        .any(|&f| !fit.accepts_normal(self.normals[f]))
                    {
                        continue;
                    }
                    let error = patches[j]
                        .iter()
                        .flat_map(|&f| self.mesh.triangles[f])
                        .map(|v| fit.distance(self.mesh.points[v as usize]))
                        .fold(0., f64::max);
                    if error > 8. * self.tol {
                        continue;
                    }
                    // Short arcs amplify coordinate rounding. Refit periodically
                    // and check borderline strips against the enlarged region.
                    if error > self.tol || seeds.len() >= refit_at {
                        let mut trial = region.clone();
                        trial.extend(&patches[j]);
                        trial.sort_unstable();
                        let Some(updated) = self.fit(&trial, None) else {
                            continue;
                        };
                        if updated.kind != fit.kind {
                            continue;
                        }
                        fit = updated;
                        refit_at = seeds.len() * 2;
                    }
                    seeds.push(j);
                    region.extend(&patches[j]);
                }
                cursor += 1;
            }
            region.sort_unstable();
            if self.fit(&region, None).is_some() {
                for &f in &region {
                    remaining[f] = false;
                }
                out.push(region);
            }
        }
        // Keep supported flats separate even when their first neighboring
        // strip is tangent. Small planar pairs often just triangulate one
        // cell of a doubly curved fillet.
        for (i, patch) in patches.iter().enumerate() {
            if !remaining[patch[0]] {
                continue;
            }
            // A strip excluded by a manual limit cannot support its neighbor.
            // Otherwise a long isolated strip may attach to a tiny corner cell.
            let largest = linked[i]
                .iter()
                .filter(|&&j| {
                    let (f, n) = (patch[0], patches[j][0]);
                    remaining[n]
                        && compatible(f, n)
                        && (input.smoothness_angle_degrees.is_none()
                            || dot(self.normals[f], self.normals[n]) >= strip_cosine)
                })
                .map(|&j| areas[j])
                .fold(0., f64::max);
            let supported_plane = if curved {
                // A triangulated corner often has many small coplanar
                // cells. Only isolate a flat with more support than the
                // neighboring cells, regardless of subdivision count.
                patch.len() >= 2 && areas[i] > area_ratio * largest
            } else {
                patch.len() >= 3 || (patch.len() == 2 && areas[i] > 4. * largest)
            };
            if supported_plane {
                for &f in patch {
                    remaining[f] = false;
                }
                out.push(patch.clone());
            }
        }
        // Use the smoothness limit independently of the recognition mode.
        for region in self.components(&remaining, smooth_angle, false, compatible) {
            if self.is_smooth_region(&region, input, curved)
                || (curved && self.fit_sphere(&region).is_some())
            {
                for &f in &region {
                    remaining[f] = false;
                }
                out.push(region);
            }
        }
        out.extend(patches.into_iter().filter(|p| remaining[p[0]]));
        out.sort_by_key(|r| r[0]);
        out
    }

    fn is_smooth_region(
        &self,
        faces: &[usize],
        input: &RegionSettings<'_>,
        allow_outliers: bool,
    ) -> bool {
        let sensitivity = input.merge_sensitivity.unwrap_or(50.);
        if faces.len() < 5 || sensitivity == 0. {
            return false;
        }
        let cosine = input
            .smoothness_angle_degrees
            .unwrap_or(20.)
            .to_radians()
            .cos();
        let mut turns = 0;
        let mut sharp = 0;
        for &f in faces {
            for &n in self.neighbors[f].iter().flatten() {
                if f < n && faces.binary_search(&n).is_ok() {
                    let c = dot(self.normals[f], self.normals[n]);
                    if c + 1e-12 < cosine {
                        if !allow_outliers {
                            return false;
                        }
                        sharp += 1;
                        continue;
                    }
                    if c < 0.5_f64.to_radians().cos() {
                        turns += 1;
                    }
                }
            }
        }
        // Components are still grown across smooth edges only. An isolated
        // outlier reached around its other sides need not split the corner.
        // Auto (50) permits one outlier for twelve smooth turns.
        turns >= 3 && sharp as f64 * 600. <= turns as f64 * sensitivity
    }
}

impl Topology<'_> {
    fn boundaries(&self, faces: &[usize], labels: &[u32]) -> BTreeMap<u32, Vec<Edge>> {
        let mut edges = BTreeMap::<u32, Vec<Edge>>::new();
        for &f in faces {
            let t = self.mesh.triangles[f];
            for j in 0..3 {
                let other = self.neighbors[f][j].map_or(0, |n| labels[n]);
                if other != labels[f] {
                    edges.entry(other).or_default().push((t[j], t[(j + 1) % 3]));
                }
            }
        }
        edges
    }

    fn circles(&self, edges: &[Edge]) -> Vec<RegionCircle> {
        if edges.len() < 3 {
            return vec![];
        }
        let mut next = BTreeMap::<u32, Vec<u32>>::new();
        for &(u, v) in edges {
            next.entry(u).or_default().push(v);
            next.entry(v).or_default().push(u);
        }
        let mut found = Vec::new();
        let mut used = BTreeSet::new();
        let ends = next.iter().filter(|(_, v)| v.len() != 2).map(|(&k, _)| k);
        for start in ends.chain(next.keys().copied()) {
            for &first in &next[&start] {
                let mut a = start;
                let mut b = first;
                let mut path = Vec::new();
                while used.insert((a.min(b), a.max(b))) {
                    path.push(self.mesh.points[a as usize]);
                    if b == start || next[&b].len() != 2 {
                        break;
                    }
                    let pair = &next[&b];
                    (a, b) = (b, if pair[0] == a { pair[1] } else { pair[0] });
                }
                if path.len() < 3 {
                    continue;
                }
                let closed = b == start;
                if !closed {
                    path.push(self.mesh.points[b as usize])
                }
                if closed && path.len() < 8 {
                    continue;
                }
                let Ok((origins, axis)) = fit_planes(&[&path]) else {
                    continue;
                };
                let Some(fit) = circle(&path, axis) else {
                    continue;
                };
                if path.iter().any(|&p| {
                    dot(sub(p, origins[0]), axis).abs() > self.tol || fit.distance(p) > self.tol
                }) {
                    continue;
                }
                if closed {
                    path.push(path[0])
                }
                let mut sweep: f64 = 0.;
                for pair in path.windows(2) {
                    let a = sub(pair[0], fit.center);
                    let b = sub(pair[1], fit.center);
                    let turn = dot(cross(a, b), axis).atan2(dot(a, b)).to_degrees();
                    if turn.abs() > 46. || turn * sweep < 0. {
                        sweep = 0.;
                        break;
                    }
                    sweep += turn;
                }
                if sweep.abs() > 1e-4 && sweep.abs() <= 360.0001 {
                    found.push(RegionCircle {
                        center: fit.center,
                        axis,
                        radius: fit.radius,
                        sweep_degrees: sweep.abs(),
                    });
                }
            }
        }
        found
    }

    fn describe(
        &self,
        labels: Vec<u32>,
        mut records: BTreeMap<u32, MeshRegion>,
        origin: RegionOrigin,
        mut resolve: impl FnMut(u32, &[usize]) -> Result<(Kind, Option<Fit>)>,
    ) -> Result<MeshRegionData> {
        let mut sets = BTreeMap::<u32, Vec<usize>>::new();
        for (f, &id) in labels.iter().enumerate() {
            sets.entry(id).or_default().push(f)
        }
        let mut items = Vec::with_capacity(sets.len());
        for (id, faces) in sets {
            let boundaries = self.boundaries(&faces, &labels);
            let adjacent = boundaries.keys().copied().filter(|k| *k != 0).collect();
            let circles = boundaries
                .values()
                .flat_map(|edges| self.circles(edges))
                .collect();
            if let Some(mut old) = records.remove(&id) {
                old.adjacent = adjacent;
                old.circles = circles;
                items.push(old);
                continue;
            }
            let (kind, fit) = resolve(id, &faces)?;
            let points = self.points(&faces);
            let measurable = matches!(
                kind,
                Kind::Plane | Kind::Cylinder | Kind::Cone | Kind::Sphere | Kind::Torus
            );
            let mut max: f64 = 0.;
            let mut sum = 0.;
            if let Some(s) = fit.filter(|_| measurable) {
                for &p in &points {
                    let d = s.distance(p);
                    max = max.max(d);
                    sum += d * d
                }
            }
            let rms = (sum / points.len() as f64).sqrt();
            let center = fit.filter(|_| measurable).map_or_else(
                || {
                    let mut c = points[0];
                    for (i, p) in points.iter().enumerate().skip(1) {
                        c = along(c, sub(*p, c), 1. / (i + 1) as f64)
                    }
                    c
                },
                |s| s.center,
            );
            items.push(MeshRegion {
                id,
                origin,
                surface: kind,
                count: faces.len(),
                center,
                adjacent,
                circles,
                area_mm2: faces.iter().map(|&f| self.areas[f]).sum(),
                axis: fit
                    .filter(|f| measurable && f.axis != [0.; 3])
                    .map(|f| f.axis),
                radius: fit
                    .filter(|_| measurable && kind != Kind::Plane)
                    .map(|f| f.radius),
                minor_radius: fit.filter(|_| kind == Kind::Torus).map(|f| f.minor_radius),
                half_angle_degrees: fit
                    .filter(|_| kind == Kind::Cone)
                    .map(|f| f.slope.atan().to_degrees()),
                max_error_mm: measurable.then_some(max),
                rms_error_mm: measurable.then_some(rms),
                confidence: if origin == RegionOrigin::Inherited {
                    1.
                } else if !measurable {
                    0.
                } else {
                    (1. - rms / self.tol).clamp(0., 1.)
                },
            });
        }
        Ok(MeshRegionData {
            triangle_regions: labels,
            items,
        })
    }
}

impl IndexedBody {
    pub(super) fn scaled_regions(&self, previous: &MeshRegionData) -> Result<MeshRegionData> {
        let topology = Topology::new(self, None);
        let records: BTreeMap<_, _> = previous.items.iter().map(|r| (r.id, r)).collect();
        // Preserve the segmentation, including manual assignments. Recompute the
        // measurements and discard analytic dimensions no longer supported by the points.
        let mut data = topology.describe(
            previous.triangle_regions.clone(), BTreeMap::new(), RegionOrigin::Generated,
            |id, faces| {
                let old = records[&id].surface;
                let fit = match old {
                    Kind::Plane => topology.fit(faces, Some(RegionSurface::Plane)),
                    Kind::Cylinder => topology.fit(faces, Some(RegionSurface::Cylinder)),
                    Kind::Cone => topology.fit(faces, Some(RegionSurface::Cone)),
                    Kind::Sphere => topology.fit_sphere(faces),
                    Kind::Torus => topology.fit_torus(faces),
                    Kind::Smooth => topology.fit(faces, None)
                        .or_else(|| topology.fit_torus(faces)).or_else(|| topology.fit_sphere(faces)),
                    _ => return Ok((old, None)),
                };
                Ok((fit.map(|f| f.kind).unwrap_or(Kind::Smooth), fit))
            },
        )?;
        for region in &mut data.items {
            region.origin = records[&region.id].origin;
        }
        Ok(data)
    }

    pub(crate) fn inherit_regions(
        &self,
        labels: Vec<u32>,
        surfaces: &[(usize, [f64; 9])],
    ) -> Result<MeshRegionData> {
        Topology::new(self, None).describe(
            labels,
            BTreeMap::new(),
            RegionOrigin::Inherited,
            |id, _| {
                let (_, data) = surfaces
                    .get(id.wrapping_sub(1) as usize)
                    .ok_or_else(|| invalid("Missing tessellated face"))?;
                let fit = Fit::inherited(*data);
                Ok((fit.kind, Some(fit)))
            },
        )
    }
}

impl PlacedMesh {
    pub(crate) fn compute_regions(
        &self,
        action: RegionAction,
        input: &RegionSettings<'_>,
        input_key: &mut Option<String>,
    ) -> Result<MeshRegionData> {
        use RegionAction::*;
        let mesh = self.geometry();
        let count = mesh.triangles.len();
        let selected = BTreeSet::from_iter(input.regions.iter().copied());
        let painted = BTreeSet::from_iter(input.triangles.iter().copied());
        if input.smoothness_angle_degrees.is_some()
            || input.curvature_tolerance_percent.is_some()
            || input.merge_sensitivity.is_some()
        {
            if input.detect_curved_surfaces != Some(true) {
                return Err(invalid(
                    "Enable curved surface detection to set its parameters",
                ));
            }
            if input
                .smoothness_angle_degrees
                .is_some_and(|v| !(0.0..=90.).contains(&v))
            {
                return Err(invalid("Smoothness angle must be between 0 and 90 degrees"));
            }
            if [input.curvature_tolerance_percent, input.merge_sensitivity]
                .into_iter()
                .flatten()
                .any(|v| !(0.0..=100.).contains(&v))
            {
                return Err(invalid(
                    "Curvature tolerance and merge sensitivity must be between 0 and 100",
                ));
            }
        }
        let (mut labels, mut records) = if let Some(source) = &self.regions {
            (
                source.triangle_regions.clone(),
                source
                    .items
                    .iter()
                    .map(|g| (g.id, g.clone()))
                    .collect::<BTreeMap<_, _>>(),
            )
        } else {
            (vec![1; count], BTreeMap::new())
        };
        if selected.len() != input.regions.len()
            || selected.iter().any(|id| !records.contains_key(id))
            || painted.len() != input.triangles.len()
            || painted.iter().any(|&f| f >= count)
            || input
                .tolerance_mm
                .is_some_and(|x| !x.is_finite() || x <= 0.)
            || input
                .angle_degrees
                .is_some_and(|x| !(0.0..=180.).contains(&x))
            || input.min_triangles == Some(0)
            || (input.detect_curved_surfaces == Some(true)
                && (action != Generate || input.method == Some(RegionMethod::Angular)))
            || (action == Assign) != input.surface.is_some()
            || matches!(action, Split | Create | Reassign) == painted.is_empty()
            || (action != Generate
                && (input.method.is_some()
                    || input.angle_degrees.is_some()
                    || input.min_triangles.is_some()
                    || input.recognition.is_some()))
        {
            return Err(invalid("Invalid region parameters or selection"));
        }
        // Bind manual picks to their source triangle layout across timeline replay.
        if !selected.is_empty() || !painted.is_empty() {
            use sha2::{Digest, Sha256};
            let mut digest = Sha256::new();
            for (tri, id) in mesh.triangles.iter().zip(&labels) {
                for v in tri {
                    digest.update(v.to_le_bytes());
                }
                digest.update(id.to_le_bytes());
            }
            let key = format!("{:x}", digest.finalize());
            if input_key.as_ref().is_some_and(|k| k != &key) {
                return Err(invalid(
                    "Mesh regions changed. Select the affected regions again",
                ));
            }
            *input_key = Some(key);
        }
        let topology = Topology::new(mesh, input.tolerance_mm.map(|t| t / scale(self.matrix)));
        let mut next = labels
            .iter()
            .copied()
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .filter(|&id| id.checked_add(count as u32).is_some())
            .ok_or_else(|| invalid("Too many regions"))?;
        let mut touched = selected.clone();
        let target = selected.first().copied().unwrap_or(0);
        match action {
            Generate => {
                if selected.is_empty() {
                    records.clear();
                    next = 1;
                }
                let enabled: Vec<_> = labels
                    .iter()
                    .map(|id| selected.is_empty() || selected.contains(id))
                    .collect();
                for region in topology.segment(&enabled, input) {
                    for f in region {
                        labels[f] = next
                    }
                    next += 1;
                }
            }
            Combine if selected.len() >= 2 => {
                let mut connected = BTreeSet::new();
                let mut queue = vec![target];
                while let Some(id) = queue.pop() {
                    if connected.insert(id) {
                        queue.extend(
                            records[&id]
                                .adjacent
                                .iter()
                                .filter(|g| selected.contains(g)),
                        );
                    }
                }
                if connected != selected {
                    return Err(invalid("Select adjacent regions to combine"));
                }
                for id in &mut labels {
                    if selected.contains(id) {
                        *id = target
                    }
                }
            }
            Split | Create | Reassign => {
                if action == Create && !selected.is_empty()
                    || action != Create && selected.len() != 1
                    || action == Split
                        && (painted.iter().any(|&i| labels[i] != target)
                            || painted.len() == records[&target].count)
                    || action == Reassign && painted.iter().all(|&i| labels[i] == target)
                {
                    return Err(invalid("Paint a valid subset of the input triangles"));
                }
                for i in painted {
                    touched.insert(labels[i]);
                    labels[i] = if action == Reassign {
                        target
                    } else {
                        next
                    };
                }
            }
            Assign if selected.len() == 1 => {}
            Refit if !selected.is_empty() => {}
            _ => return Err(invalid("Select the required regions")),
        }
        let mut refit_spheres = BTreeSet::new();
        for id in touched {
            if let Some(old) = records.remove(&id) {
                if action == Refit
                    && old.surface == Kind::Sphere
                    && old.origin != RegionOrigin::Inherited
                {
                    refit_spheres.insert(id);
                }
            }
        }
        let generated = action == Generate;
        topology.describe(
            labels,
            records,
            if generated {
                RegionOrigin::Generated
            } else {
                RegionOrigin::Manual
            },
            |id, faces| {
                if generated && faces.len() < input.min_triangles.unwrap_or(2) {
                    return Ok((Kind::Unknown, None));
                }
                let fit = topology
                    .fit(faces, input.surface)
                    .or_else(|| {
                        if input.surface.is_none() {
                            topology.fit_torus(faces)
                        } else {
                            None
                        }
                    })
                    .or_else(|| {
                        if input.detect_curved_surfaces == Some(true) || refit_spheres.contains(&id)
                        {
                            topology.fit_sphere(faces)
                        } else {
                            None
                        }
                    });
                if input.surface.is_some_and(|s| s != RegionSurface::Unknown) && fit.is_none() {
                    return Err(invalid(
                        "Selected triangles do not fit the requested surface within tolerance",
                    ));
                }
                let kind = if let Some(s) = fit {
                    s.kind
                } else if (generated && input.method != Some(RegionMethod::Angular)
                    || action == Refit)
                    && topology.is_smooth_region(
                        faces,
                        input,
                        input.detect_curved_surfaces == Some(true),
                    )
                {
                    Kind::Smooth
                } else {
                    Kind::Unknown
                };
                Ok((kind, fit))
            },
        )
    }
}
