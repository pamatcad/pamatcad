//! Headless rendering of committed geometry for archive previews and scene.capture.
use crate::{
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    model::{
        output::{occurrences, within},
        placement::{vector, IDENTITY},
        Body, Scene,
    },
    protocol::{BodyKind, BodyProxy, BodyRef, CaptureScene, MaterialAppearance, PlacementMatrix},
};
use jpeg_encoder::{ColorType, Encoder};
use std::collections::{BTreeMap, BTreeSet};

type Point = [f64; 3];
type Triangle = [Point; 3];

const WIDTH: usize = 512;
const HEIGHT: usize = 384;

// Read only optional display hints. Arbitrary presentation data remains opaque to modeling.
#[derive(serde::Deserialize)]
struct View {
    position: Point,
    target: Point,
    up: Option<Point>,
    mode: Option<String>,
}

struct Camera {
    axes: Triangle,
    center: Point,
    offset: PixelPoint,
    scale: f64,
    focal: f64,
}

impl Camera {
    fn new(view: Option<View>, [lo, hi]: [Point; 2]) -> Self {
        let eye = view
            .as_ref()
            .and_then(|v| unit(minus(v.position, v.target)))
            .unwrap_or_else(|| unit([1., -1., 1.]).unwrap());
        let up = view.as_ref().and_then(|v| v.up).unwrap_or([0., 0., 1.]);
        let right = unit(cross(up, eye))
            .or_else(|| unit(cross([0., 0., 1.], eye)))
            .unwrap_or([1., 0., 0.]);
        let diagonal = minus(hi, lo);
        // Start at Viewport.home(true)'s perspective distance. Fit the projected
        // geometry below without changing that perspective or the saved roll.
        let span = (dot(diagonal, diagonal).sqrt() * 1.4).max(12.);
        let perspective = view.is_some_and(|v| v.mode.as_deref() == Some("perspective"));
        Self {
            axes: [right, cross(eye, right), eye],
            center: std::array::from_fn(|i| (lo[i] + hi[i]) * 0.5),
            offset: [0.; 2],
            scale: 2. * HEIGHT as f64 / span,
            focal: if perspective {
                HEIGHT as f64 / (std::f64::consts::PI / 8.).tan()
            } else {
                f64::INFINITY
            },
        }
    }

    fn rotate(&self, p: Point) -> Point {
        self.axes.map(|axis| dot(p, axis))
    }

    fn project(&self, p: Point) -> Point {
        let [x, y, z] = self.rotate(minus(p, self.center));
        // Project depth too, so both rasterized edges and faces interpolate it linearly.
        let s = self.scale / (1. - z * self.scale / self.focal);
        [self.offset[0] + x * s, self.offset[1] - y * s, z * s]
    }

    fn fit(&mut self, points: impl Iterator<Item = Point>) {
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        for p in points {
            let q = self.project(p);
            for i in 0..2 {
                lo[i] = lo[i].min(q[i]);
                hi[i] = hi[i].max(q[i]);
            }
        }
        // Leave 5% on each side of the limiting dimension, in supersampled pixels.
        let half = [WIDTH as f64, HEIGHT as f64];
        let zoom = 1.8 * (half[0] / (hi[0] - lo[0])).min(half[1] / (hi[1] - lo[1]));
        if zoom.is_finite() && zoom > 0. {
            self.scale *= zoom;
            self.focal *= zoom;
            self.offset = std::array::from_fn(|i| half[i] - (lo[i] + hi[i]) * 0.5 * zoom);
        } else {
            self.offset = half;
        }
    }
}

// A fixed studio in camera space keeps the material readable on any Home theme.
struct Finish {
    color: Point,
    metal: f64,
    roughness: f64,
    brushing: f64,
    coat: f64,
    reflectance: f64,
    opacity: f64,
}

impl Finish {
    fn new(kind: BodyKind, a: &MaterialAppearance) -> Self {
        let rgb = match kind {
            BodyKind::Mesh => 0x9ba6d3,
            BodyKind::Surface => 0x79b6cd,
            BodyKind::Solid => {
                u32::from_str_radix(a.color.trim_start_matches('#'), 16).unwrap_or(0xc8ced2)
            }
        };
        let color = [16, 8, 0].map(|shift| ((rgb >> shift) & 255u32) as f64);
        if kind != BodyKind::Solid {
            return Self {
                color,
                metal: 0.,
                roughness: 0.94,
                brushing: 0.,
                coat: 0.,
                reflectance: 0.04,
                opacity: 1.,
            };
        }
        Self {
            color,
            metal: a.metalness,
            roughness: a.roughness,
            brushing: a.anisotropy,
            coat: a.clearcoat,
            reflectance: ((a.ior - 1.) / (a.ior + 1.)).powi(2),
            opacity: 1. - 0.68 * a.transmission,
        }
    }

    fn shade(&self, n: Point) -> [u8; 3] {
        let key = dot(n, [-0.42, 0.74, 0.52]).max(0.);
        let fill = dot(n, [0.83, 0.28, 0.48]).max(0.);
        let diffuse = 0.72 + 0.38 * key + 0.18 * fill;
        // An elongated softbox reflection, with a tighter clearcoat highlight.
        let [x, y, z] = n;
        let width = 0.035 + 0.38 * self.roughness;
        let d = ((x + 0.24).powi(2) / (1. + 5. * self.brushing)
            + (y - 0.42).powi(2)
            + (z - 0.875).powi(2))
            / (width * width);
        let spec = (1. - 0.65 * self.roughness) / (1. + d).powi(2);
        let rim = (1. - z.abs()).powi(4);
        let studio = 0.62 + 0.24 * key + 0.12 * fill + 0.34 * spec + 0.15 * rim;
        let gloss = (1. - self.metal) * (self.reflectance * 3. * spec + 0.06 * rim)
            + self.coat * 0.18 / (1. + d * 4.).powi(2);
        self.color
            .map(|c| (c * (diffuse + self.metal * (studio - diffuse)) + 255. * gloss).round() as u8)
    }
}

fn point(v: &[f32]) -> Point {
    [v[0] as f64, v[1] as f64, v[2] as f64]
}

pub(crate) fn thumbnail<'a>(
    scene: &Scene,
    presentation: Option<&str>,
    originals: impl Iterator<Item = String>,
    proxy: impl Fn(&Body) -> Result<BodyProxy>,
    material: impl Fn(&str) -> &'a MaterialAppearance,
) -> Result<Vec<u8>> {
    let hints: serde_json::Value = presentation
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let ids = |key: &str| {
        hints[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s.as_str())
            .collect::<BTreeSet<_>>()
    };
    let shown = ids("shownOriginals");
    let mut hidden = ids("hiddenObjects");
    let originals: Vec<_> = originals.filter(|s| !shown.contains(s.as_str())).collect();
    hidden.extend(originals.iter().map(String::as_str));
    let parts = scene.parts();
    let instances = occurrences(&parts);
    let mut placed = BTreeMap::<&str, Vec<_>>::new();
    for (path, item) in &instances {
        if !hidden.iter().any(|id| within(path, id)) {
            placed
                .entry(item.part)
                .or_default()
                .push((path, item.world));
        }
    }
    let placements = |id: &str| -> Vec<PlacementMatrix> {
        if hidden.contains(id) {
            return vec![];
        }
        let Some(owner) = parts.owners.get(id) else {
            return vec![IDENTITY];
        };
        placed
            .get(owner.as_str())
            .into_iter()
            .flatten()
            .filter(|(path, _)| !hidden.contains(format!("{path}#{id}").as_str()))
            .map(|(_, m)| *m)
            .collect()
    };

    let mut bounds = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
    let mut expand = |p: Point| {
        for (i, v) in p.into_iter().enumerate() {
            bounds[0][i] = bounds[0][i].min(v);
            bounds[1][i] = bounds[1][i].max(v);
        }
    };
    let meshes = scene.mesh_bodies();
    let mut bodies = Vec::new();
    for id in scene.bodies.keys().chain(meshes.keys()) {
        let transforms = placements(id);
        if transforms.is_empty() {
            continue;
        }
        let geometry = if let Some(body) = scene.bodies.get(id) {
            proxy(body)?
        } else {
            let mesh = &meshes[id];
            mesh.proxy(
                BodyRef {
                    scene_id: scene.data.id.clone(),
                    id: id.clone(),
                },
                mesh.revision.clone(),
            )
        };
        for &m in &transforms {
            for p in geometry.positions.chunks_exact(3) {
                expand(vector(m, point(p), true));
            }
        }
        bodies.push((
            Finish::new(geometry.kind, material(id)),
            geometry,
            transforms,
        ));
    }
    let mut lines = Vec::new();
    if bodies.is_empty() {
        for sketch in scene.sketches.values().filter(|s| s.data.completed) {
            let transforms = placements(&sketch.data.id);
            if transforms.is_empty() {
                continue;
            }
            for curve in sketch.proxy(false)?.curves {
                for &m in &transforms {
                    for pair in curve.points.windows(2) {
                        let line = [pair[0], pair[1]].map(|p| vector(m, p, true));
                        for p in line {
                            expand(p);
                        }
                        lines.push(line);
                    }
                }
            }
        }
    }
    let mut raster = Raster::new(WIDTH * 2, HEIGHT * 2);
    let mut alpha = vec![0u8; raster.depth.len()];
    if bounds[0][0].is_finite() {
        let mut camera = Camera::new(serde_json::from_value(hints["view"].clone()).ok(), bounds);
        let vertices = bodies.iter().flat_map(|(_, geometry, transforms)| {
            transforms.iter().flat_map(move |&m| {
                geometry
                    .positions
                    .chunks_exact(3)
                    .map(move |p| vector(m, point(p), true))
            })
        });
        camera.fit(vertices.chain(lines.iter().flatten().copied()));
        // Resolve opaque depth first. Glass is a tinted layer over that image.
        bodies.sort_by_key(|(finish, _, _)| finish.opacity < 1.);
        for (finish, geometry, transforms) in &bodies {
            for &m in transforms {
                raster.body(&camera, geometry, m, finish, &mut alpha);
            }
        }
        for (_, geometry, transforms) in &bodies {
            for &m in transforms {
                for edge in &geometry.edges {
                    let points = &geometry.edge_points
                        [3 * edge.first_point..3 * (edge.first_point + edge.point_count)];
                    let mut points = points
                        .chunks_exact(3)
                        .map(|p| camera.project(vector(m, point(p), true)));
                    let Some(mut a) = points.next() else { continue };
                    for b in points {
                        raster.line(a, b, 0.65, [32, 46, 59], Some(&mut alpha));
                        a = b;
                    }
                }
            }
        }
        for line in lines {
            let [a, b] = line.map(|p| camera.project(p));
            raster.line(a, b, 2.3, [94, 132, 168], Some(&mut alpha));
        }
    }
    // Average premultiplied samples, then return straight alpha for PNG.
    let mut pixels = vec![0u8; WIDTH * HEIGHT * 4];
    for (y, row) in pixels.chunks_exact_mut(WIDTH * 4).enumerate() {
        for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
            let i = y * 2 * raster.width + x * 2;
            let samples = [i, i + 1, i + raster.width, i + raster.width + 1];
            if alpha[i] | alpha[i + 1] | alpha[i + raster.width] | alpha[i + raster.width + 1] == 0
            {
                continue;
            }
            let coverage = samples.map(|j| u32::from(alpha[j]));
            let sum = coverage.iter().sum::<u32>();
            pixel[3] = ((sum + 2) / 4) as u8;
            for k in 0..3 {
                let rgb = samples
                    .iter()
                    .zip(coverage)
                    .map(|(j, a)| u32::from(raster.rgb[3 * j + k]) * a)
                    .sum::<u32>();
                pixel[k] = ((rgb + sum / 2) / sum) as u8;
            }
        }
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, WIDTH as u32, HEIGHT as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| invalid(&e.to_string()))?;
        writer
            .write_image_data(&pixels)
            .map_err(|e| invalid(&e.to_string()))?;
    }
    Ok(bytes)
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn minus(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}
fn unit(v: Point) -> Option<Point> {
    let length = v[0].hypot(v[1]).hypot(v[2]);
    (length.is_finite() && length > 0.).then(|| v.map(|n| n / length))
}
fn invalid(msg: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, msg)
}

pub fn jpeg(bodies: &[&Shape], request: &CaptureScene) -> Result<Vec<u8>> {
    let (width, height) = (request.width.unwrap_or(1200), request.height.unwrap_or(900));
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
        return Err(invalid(
            "Image dimensions must be between 1 and 4096 pixels",
        ));
    }
    let options = request.camera.clone().unwrap_or_default();
    let padding = options.padding_px.unwrap_or(32);
    if 2 * u64::from(padding) >= u64::from(width.min(height)) {
        return Err(invalid("Camera padding leaves no drawable area"));
    }
    let target = options.target.unwrap_or([0.; 3]);
    if !target.iter().all(|v| v.is_finite()) {
        return Err(invalid("Camera target must be finite"));
    }
    let eye = unit(options.from_direction.unwrap_or([1.; 3]))
        .ok_or_else(|| invalid("Invalid camera direction"))?;
    let up = unit(options.up.unwrap_or([0., 0., 1.]))
        .ok_or_else(|| invalid("Invalid camera up vector"))?;
    let right = unit(cross(up, eye))
        .ok_or_else(|| invalid("Camera direction and up must be independent"))?;
    let vertical = cross(eye, right);

    let mut triangles = Vec::new();
    for body in bodies {
        body.mesh(&mut triangles)?;
    }
    let mut extent = [0_f64; 2];
    for p in triangles.iter_mut().flatten() {
        let d = minus(*p, target);
        *p = [dot(d, right), dot(d, vertical), dot(d, eye)];
        if !p.iter().all(|v| v.is_finite()) {
            return Err(invalid("Projected bounds are not finite"));
        }
        for i in 0..2 {
            extent[i] = extent[i].max(p[i].abs());
        }
    }
    let scale = ((width - 2 * padding) as f64 / (2. * extent[0]))
        .min((height - 2 * padding) as f64 / (2. * extent[1]));
    if !scale.is_finite() || scale <= 0. {
        return Err(invalid("Empty projected bounds"));
    }

    let mut image = Raster::new(width as usize, height as usize);
    for triangle in triangles {
        image.draw(triangle, scale, [115., 161., 188.]);
    }
    if request.show_axes.unwrap_or(false) {
        let origin = image.screen(-dot(target, right), -dot(target, vertical), scale);
        image.draw_axes(origin, right, vertical);
    }
    let mut bytes = Vec::new();
    Encoder::new(&mut bytes, 90)
        .encode(&image.rgb, width as u16, height as u16, ColorType::Rgb)
        .map_err(|e| {
            CoreError::new(
                ErrorCode::KernelFailure,
                format!("JPEG encoding failed: {e}"),
            )
        })?;
    Ok(bytes)
}

struct Raster {
    width: usize,
    height: usize,
    rgb: Vec<u8>,
    depth: Vec<f64>,
}

type PixelPoint = [f64; 2];

impl Raster {
    fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            rgb: [246, 248, 250].repeat(width * height),
            depth: vec![f64::NEG_INFINITY; width * height],
        }
    }

    fn screen(&self, x: f64, y: f64, scale: f64) -> PixelPoint {
        [
            self.width as f64 / 2. + x * scale,
            self.height as f64 / 2. - y * scale,
        ]
    }

    fn draw_axes(&mut self, origin: PixelPoint, right: Point, vertical: Point) {
        let size = self.width.min(self.height) as f64;
        let length = size * 0.12;
        let pen = (size / 420.).clamp(0.7, 6.);
        // Upright X, Y and Z labels in screen coordinates.
        let axes: [([u8; 3], &[[f64; 4]]); 3] = [
            ([181, 43, 45], &[[-0.7, -1., 0.7, 1.], [-0.7, 1., 0.7, -1.]]),
            (
                [22, 124, 66],
                &[[-0.7, -1., 0., 0.], [0.7, -1., 0., 0.], [0., 0., 0., 1.]],
            ),
            (
                [36, 82, 179],
                &[
                    [-0.7, -1., 0.7, -1.],
                    [0.7, -1., -0.7, 1.],
                    [-0.7, 1., 0.7, 1.],
                ],
            ),
        ];
        for (i, (color, glyph)) in axes.iter().enumerate() {
            let dx = right[i];
            let dy = -vertical[i];
            let projected = dx.hypot(dy);
            let tip = [origin[0] + length * dx, origin[1] + length * dy];
            // A view along an axis projects it to the origin. Offset its label diagonally.
            let (ux, uy) = if projected > 1e-8 {
                (dx / projected, dy / projected)
            } else {
                (
                    std::f64::consts::FRAC_1_SQRT_2,
                    -std::f64::consts::FRAC_1_SQRT_2,
                )
            };
            let label = [tip[0] + ux * pen * 10., tip[1] + uy * pen * 10.];
            for (ink, radius) in [([255; 3], pen * 1.85), (*color, pen)] {
                self.stroke(origin, tip, radius, ink);
                let head = (length * projected * 0.4).min(6. * pen);
                for side in [-0.45, 0.45] {
                    let wing = [
                        tip[0] - head * (ux + side * uy),
                        tip[1] - head * (uy - side * ux),
                    ];
                    self.stroke(wing, tip, radius, ink);
                }
                let letter_point = |x, y| [label[0] + x * pen * 6., label[1] + y * pen * 6.];
                for &[x1, y1, x2, y2] in *glyph {
                    self.stroke(letter_point(x1, y1), letter_point(x2, y2), radius, ink);
                }
            }
        }
        self.stroke(origin, origin, pen * 3., [255; 3]);
        self.stroke(origin, origin, pen * 1.8, [37, 46, 54]);
    }

    // Paint a round-ended stroke, clipping its pixel bounds to the image.
    fn stroke(&mut self, a: PixelPoint, b: PixelPoint, radius: f64, color: [u8; 3]) {
        self.line([a[0], a[1], 0.], [b[0], b[1], 0.], radius, color, None);
    }

    fn line(
        &mut self,
        a: Point,
        b: Point,
        radius: f64,
        color: [u8; 3],
        mut alpha: Option<&mut [u8]>,
    ) {
        let [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        let squared = dx * dx + dy * dy;
        let bounds = |start: f64, end: f64, limit| {
            let lo = (start.min(end) - radius - 1.).floor() as usize;
            let hi = (start.max(end) + radius + 1.).ceil() as usize;
            lo..hi.min(limit)
        };
        let columns = bounds(a[0], b[0], self.width);
        for y in bounds(a[1], b[1], self.height) {
            let py = y as f64 + 0.5 - a[1];
            // Keep long diagonal edges linear in their length.
            let mut span = columns.clone();
            if dy.abs() > 1. {
                let center = a[0] + dx * (py / dy);
                let reach = (radius + 0.5) * squared.sqrt() / dy.abs() + 1.;
                span.start = span.start.max((center - reach) as usize);
                span.end = span.end.min((center + reach).ceil() as usize);
            }
            for x in span {
                let px = x as f64 + 0.5 - a[0];
                let t = if squared == 0. {
                    0.
                } else {
                    ((px * dx + py * dy) / squared).clamp(0., 1.)
                };
                let coverage = (radius + 0.5 - (px - t * dx).hypot(py - t * dy)).clamp(0., 1.);
                let i = y * self.width + x;
                let coverage = if let Some(mask) = alpha.as_deref_mut() {
                    // A subpixel bias keeps a face from obscuring its own boundary.
                    if coverage == 0. || a[2] + t * (b[2] - a[2]) + 1.25 < self.depth[i] {
                        continue;
                    }
                    let opacity = coverage + (1. - coverage) * f64::from(mask[i]) / 255.;
                    mask[i] = (255. * opacity).round() as u8;
                    coverage / opacity
                } else {
                    coverage
                };
                let index = 3 * i;
                for (dst, src) in self.rgb[index..index + 3].iter_mut().zip(color) {
                    *dst = (f64::from(*dst) + coverage * (f64::from(src) - f64::from(*dst))).round()
                        as u8;
                }
            }
        }
    }

    fn draw(&mut self, tri: Triangle, scale: f64, base: [f64; 3]) {
        let [a, b, c] = tri;
        let normal = cross(minus(b, a), minus(c, a));
        if normal[2] <= 0. {
            return;
        }
        let normal = match unit(normal) {
            Some(n) => n,
            None => return,
        };
        let light = 0.51 + 0.49 * dot(normal, [-0.44, 0.69, 0.57]).max(0.);
        let color = base.map(|v| (v * light).round() as u8);
        let points = tri.map(|[x, y, z]| {
            let [px, py] = self.screen(x, y, scale);
            [px, py, z]
        });
        self.triangle(points, |_, _, _| color);
    }

    fn body(
        &mut self,
        camera: &Camera,
        geometry: &BodyProxy,
        m: PlacementMatrix,
        finish: &Finish,
        alpha: &mut [u8],
    ) {
        let positions: Vec<_> = geometry
            .positions
            .chunks_exact(3)
            .map(|p| camera.project(vector(m, point(p), true)))
            .collect();
        let flat = geometry.kind == BodyKind::Mesh;
        let normals: Vec<_> = if flat {
            Vec::new()
        } else {
            geometry
                .normals
                .chunks_exact(3)
                .map(|n| camera.rotate(vector(m, point(n), false)))
                .collect()
        };
        for tri in geometry.triangles.chunks_exact(3) {
            let ids = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
            let points = ids.map(|i| positions[i]);
            if flat {
                let [a, b, c] = ids.map(|i| point(&geometry.positions[3 * i..]));
                let normal = cross(minus(b, a), minus(c, a));
                let Some(mut n) = unit(camera.rotate(vector(m, normal, false))) else {
                    continue;
                };
                if n[2] < 0. {
                    n = n.map(|v| -v);
                }
                let rgb = finish.shade(n);
                self.triangle(points, |i, _, _| {
                    alpha[i] = 255;
                    rgb
                });
                continue;
            }
            let mut ns = ids.map(|i| normals[i]);
            if finish.opacity == 1. && ns[0] == ns[1] && ns[1] == ns[2] {
                let mut n = unit(ns[0]).unwrap_or([0., 0., 1.]);
                if n[2] < 0. {
                    n = n.map(|v| -v);
                }
                let rgb = finish.shade(n);
                self.triangle(points, |i, _, _| {
                    alpha[i] = 255;
                    rgb
                });
                continue;
            }
            // Smooth normals remain perspective correct under projection.
            if camera.focal.is_finite() {
                for (n, p) in ns.iter_mut().zip(points) {
                    *n = n.map(|c| c * (1. + p[2] / camera.focal));
                }
            }
            self.triangle(points, |i, [u, v, w], behind| {
                let [a, b, c] = ns;
                let mut n = unit(std::array::from_fn(|k| u * a[k] + v * b[k] + w * c[k]))
                    .unwrap_or([0., 0., 1.]);
                if n[2] < 0. {
                    n = n.map(|v| -v);
                }
                let rgb = finish.shade(n);
                if finish.opacity >= 1. {
                    alpha[i] = 255;
                    return rgb;
                }
                let bg = (1. - finish.opacity) * f64::from(alpha[i]) / 255.;
                let opacity = finish.opacity + bg;
                alpha[i] = (opacity * 255.).round() as u8;
                std::array::from_fn(|k| {
                    ((finish.opacity * f64::from(rgb[k]) + bg * f64::from(behind[k])) / opacity)
                        .round() as u8
                })
            });
        }
    }

    fn triangle(
        &mut self,
        [a, b, c]: Triangle,
        mut shade: impl FnMut(usize, Point, &[u8]) -> [u8; 3],
    ) {
        let edge = |a: Point, b: Point, x: f64, y: f64| {
            (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
        };
        let area = edge(a, b, c[0], c[1]);
        if area == 0. {
            return;
        }
        let x_min = a[0].min(b[0]).min(c[0]).floor() as usize;
        let y_min = a[1].min(b[1]).min(c[1]).floor() as usize;
        let x_max = (a[0].max(b[0]).max(c[0]).ceil() as usize).min(self.width);
        let y_max = (a[1].max(b[1]).max(c[1]).ceil() as usize).min(self.height);
        for y in y_min..y_max {
            for x in x_min..x_max {
                let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
                let u = edge(b, c, px, py) / area;
                let v = edge(c, a, px, py) / area;
                let w = 1. - u - v;
                if u.min(v).min(w) < -1e-10 {
                    continue;
                }
                let z = u * a[2] + v * b[2] + w * c[2];
                let i = y * self.width + x;
                if z > self.depth[i] {
                    self.depth[i] = z;
                    let pixel = &mut self.rgb[3 * i..3 * i + 3];
                    let color = shade(i, [u, v, w], pixel);
                    pixel.copy_from_slice(&color);
                }
            }
        }
    }
}
