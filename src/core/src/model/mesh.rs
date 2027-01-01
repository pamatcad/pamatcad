//! Indexed geometry shared by mesh import, placements, and the portable archive.
use super::placement::{vector, IDENTITY};
use crate::{
    error::{CoreError, ErrorCode, Result},
    protocol::*,
};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Cursor, Read},
    sync::Arc,
};

pub(crate) fn invalid(message: impl ToString) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message.to_string())
}
pub(crate) mod regions;
mod sections;

const MAX_BYTES: usize = 512 * 1024 * 1024;
type Point = [f64; 3];

#[derive(Default, Debug)]
pub(crate) struct IndexedBody {
    pub inherited: Option<Arc<MeshRegionData>>,
    pub name: String,
    pub points: Vec<Point>,
    pub triangles: Vec<[u32; 3]>,
}
#[derive(Debug)]
pub(crate) struct MeshAsset {
    pub bodies: Vec<IndexedBody>,
}
impl IndexedBody {
    fn validate(&self) -> Result<()> {
        if self.triangles.is_empty()
            || self.points.iter().flatten().any(|v| !v.is_finite())
            || self
                .triangles
                .iter()
                .flatten()
                .any(|i| *i as usize >= self.points.len())
        {
            return Err(invalid(
                "Mesh contains invalid coordinates, triangle indices, or no triangles",
            ));
        }
        Ok(())
    }
}
impl MeshAsset {
    pub fn parse(bytes: &[u8], format: MeshFormat, filename: &str) -> Result<Self> {
        let name = filename.rsplit_once('.').map_or(filename, |p| p.0);
        let bodies = match format {
            MeshFormat::Stl => vec![stl(bytes, name)?],
            MeshFormat::Obj => obj(bytes, name)?,
            MeshFormat::ThreeMf => three_mf(bytes, name)?,
        };
        if bodies.is_empty() {
            return Err(invalid("Mesh file contains no objects with triangles"));
        }
        for body in &bodies {
            body.validate()?;
        }
        Ok(Self { bodies })
    }
    pub fn encode(&self) -> Vec<u8> {
        let has_regions = self.bodies.iter().any(|b| b.inherited.is_some());
        let mut bytes = if has_regions { b"PMESH\x02" } else { b"PMESH\x01" }.to_vec();
        bytes.extend((self.bodies.len() as u32).to_le_bytes());
        for body in &self.bodies {
            for n in [body.name.len(), body.points.len(), body.triangles.len()] {
                bytes.extend((n as u32).to_le_bytes());
            }
            bytes.extend(body.name.as_bytes());
            for v in body.points.iter().flatten() {
                bytes.extend(v.to_le_bytes());
            }
            for i in body.triangles.iter().flatten() {
                bytes.extend(i.to_le_bytes());
            }
            if has_regions {
                if let Some(data) = &body.inherited {
                    let table = serde_json::to_vec(&data.items).expect("serializable regions");
                    bytes.extend((table.len() as u32).to_le_bytes());
                    bytes.extend(table);
                    for id in &data.triangle_regions {
                        bytes.extend(id.to_le_bytes());
                    }
                } else {
                    bytes.extend(0u32.to_le_bytes());
                }
            }
        }
        bytes
    }
    pub fn decode(mut bytes: &[u8]) -> Result<Self> {
        fn take<'a>(s: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
            let (a, b) = s
                .split_at_checked(n)
                .ok_or_else(|| invalid("Truncated mesh asset"))?;
            *s = b;
            Ok(a)
        }
        fn count(s: &mut &[u8]) -> Result<usize> {
            Ok(u32::from_le_bytes(take(s, 4)?.try_into().unwrap()) as usize)
        }
        let has_regions = match take(&mut bytes, 6)? {
            b"PMESH\x01" => false,
            b"PMESH\x02" => true,
            _ => return Err(invalid("Unknown mesh asset version")),
        };
        let n = count(&mut bytes)?;
        let mut bodies = Vec::new();
        for _ in 0..n {
            let (name, points, triangles) =
                (count(&mut bytes)?, count(&mut bytes)?, count(&mut bytes)?);
            let name = std::str::from_utf8(take(&mut bytes, name)?)
                .map_err(invalid)?
                .into();
            let points = take(
                &mut bytes,
                points
                    .checked_mul(24)
                    .ok_or_else(|| invalid("Mesh too large"))?,
            )?
            .chunks_exact(24)
            .map(|p| {
                std::array::from_fn(|i| f64::from_le_bytes(p[i * 8..i * 8 + 8].try_into().unwrap()))
            })
            .collect();
            let triangles: Vec<[u32; 3]> = take(
                &mut bytes,
                triangles
                    .checked_mul(12)
                    .ok_or_else(|| invalid("Mesh too large"))?,
            )?
            .chunks_exact(12)
            .map(|p| {
                std::array::from_fn(|i| u32::from_le_bytes(p[i * 4..i * 4 + 4].try_into().unwrap()))
            })
            .collect();
            let size = if has_regions { count(&mut bytes)? } else { 0 };
            let inherited = if size == 0 {
                None
            } else {
                let regions: Vec<MeshRegion> =
                    serde_json::from_slice(take(&mut bytes, size)?).map_err(invalid)?;
                let mut counts = BTreeMap::new();
                let mut triangle_regions = Vec::with_capacity(triangles.len());
                for _ in &triangles {
                    let id = count(&mut bytes)? as u32;
                    *counts.entry(id).or_insert(0usize) += 1;
                    triangle_regions.push(id);
                }
                if regions
                    .iter()
                    .any(|g| g.id == 0 || counts.remove(&g.id) != Some(g.count))
                    || !counts.is_empty()
                {
                    return Err(invalid("Invalid mesh regions"));
                }
                Some(Arc::new(MeshRegionData {
                    triangle_regions,
                    items: regions,
                }))
            };
            let body = IndexedBody {
                inherited,
                name,
                points,
                triangles,
            };
            body.validate()?;
            bodies.push(body);
        }
        if !bytes.is_empty() || bodies.is_empty() {
            return Err(invalid("Invalid mesh asset"));
        }
        Ok(Self { bodies })
    }
}

fn xyz<'a>(mut values: impl Iterator<Item = &'a str>) -> Result<Point> {
    let mut p = [0.; 3];
    for v in &mut p {
        *v = values
            .next()
            .ok_or_else(|| invalid("Missing vertex coordinate"))?
            .parse()
            .map_err(invalid)?;
    }
    Ok(p)
}
fn stl(bytes: &[u8], name: &str) -> Result<IndexedBody> {
    let mut body = IndexedBody {
        name: name.into(),
        ..Default::default()
    };
    let mut indices = HashMap::new();
    let mut facet = |points: [Point; 3]| {
        let triangle = points.map(|p| {
            *indices.entry(p.map(f64::to_bits)).or_insert_with(|| {
                body.points.push(p);
                (body.points.len() - 1) as u32
            })
        });
        body.triangles.push(triangle);
    };
    if let Some(raw) = bytes.get(80..84) {
        let n = u32::from_le_bytes(raw.try_into().unwrap()) as usize;
        if n.checked_mul(50) == Some(bytes.len() - 84) {
            for row in bytes[84..].chunks_exact(50) {
                facet(std::array::from_fn(|i| {
                    std::array::from_fn(|j| {
                        let k = 12 + i * 12 + j * 4;
                        f32::from_le_bytes(row[k..k + 4].try_into().unwrap()) as f64
                    })
                }));
            }
            return Ok(body);
        }
    }
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("Invalid binary STL length"))?;
    let mut points = Vec::new();
    let mut inside = false;
    for line in text.lines() {
        let mut words = line.split_whitespace();
        match words.next() {
            Some("facet") if !inside => {
                inside = true;
                points.clear();
            }
            Some("vertex") if inside && points.len() < 3 => points.push(xyz(words)?),
            Some("endfacet") if inside && points.len() == 3 => {
                facet([points[0], points[1], points[2]]);
                inside = false;
            }
            Some("facet" | "vertex" | "endfacet") => return Err(invalid("Invalid STL facet")),
            _ => {}
        }
    }
    if inside {
        return Err(invalid("Incomplete STL facet"));
    }
    Ok(body)
}

fn polygon(face: &[u32], body: &mut IndexedBody) -> Result<()> {
    if face.len() < 3 {
        return Err(invalid("OBJ face requires three vertices"));
    }
    if face.len() == 3 {
        body.triangles.push([face[0], face[1], face[2]]);
        return Ok(());
    }
    // Project into the polygon's dominant plane and clip convex ears in winding order.
    let mut normal = [0.; 3];
    for (a, b) in face.iter().zip(face.iter().cycle().skip(1)) {
        let (p, q) = (body.points[*a as usize], body.points[*b as usize]);
        for i in 0..3 {
            let j = (i + 1) % 3;
            let k = (i + 2) % 3;
            normal[i] += (p[j] - q[j]) * (p[k] + q[k]);
        }
    }
    let axis = (0..3)
        .max_by(|&a, &b| normal[a].abs().total_cmp(&normal[b].abs()))
        .unwrap();
    let cross = |a: u32, b: u32, c: u32| {
        let [a, b, c] = [a, b, c].map(|i| body.points[i as usize]);
        let (x, y) = ((axis + 1) % 3, (axis + 2) % 3);
        ((b[x] - a[x]) * (c[y] - a[y]) - (b[y] - a[y]) * (c[x] - a[x])) * normal[axis].signum()
    };
    let mut ring = face.to_vec();
    while ring.len() > 3 {
        let n = ring.len();
        let ear = (0..n)
            .find(|&i| {
                let (a, b, c) = (ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]);
                cross(a, b, c) > 0.
                    && !ring.iter().any(|&v| {
                        v != a
                            && v != b
                            && v != c
                            && cross(a, b, v) >= 0.
                            && cross(b, c, v) >= 0.
                            && cross(c, a, v) >= 0.
                    })
            })
            .ok_or_else(|| invalid("Cannot triangulate OBJ polygon"))?;
        body.triangles
            .push([ring[(ear + n - 1) % n], ring[ear], ring[(ear + 1) % n]]);
        ring.remove(ear);
    }
    body.triangles.push([ring[0], ring[1], ring[2]]);
    Ok(())
}
fn obj(bytes: &[u8], name: &str) -> Result<Vec<IndexedBody>> {
    let mut points = Vec::new();
    let mut objects = Vec::new();
    let mut body = IndexedBody {
        name: name.into(),
        ..Default::default()
    };
    let mut local = HashMap::new();
    for line in std::str::from_utf8(bytes).map_err(invalid)?.lines() {
        let mut words = line.split('#').next().unwrap().split_whitespace();
        match words.next() {
            Some("v") => points.push(xyz(words)?),
            Some("o") => {
                let next = IndexedBody {
                    name: words.collect::<Vec<_>>().join(" "),
                    ..Default::default()
                };
                let prev = std::mem::replace(&mut body, next);
                if !prev.triangles.is_empty() {
                    objects.push(prev);
                }
                local.clear();
            }
            Some("f") => {
                let mut face = Vec::new();
                for token in words {
                    let index: i64 = token.split('/').next().unwrap().parse().map_err(invalid)?;
                    let i = if index < 0 {
                        points.len() as i64 + index
                    } else {
                        index - 1
                    };
                    let p = *points
                        .get(i as usize)
                        .ok_or_else(|| invalid("OBJ vertex index outside file"))?;
                    face.push(*local.entry(i).or_insert_with(|| {
                        body.points.push(p);
                        (body.points.len() - 1) as u32
                    }));
                }
                polygon(&face, &mut body)?;
            }
            _ => {}
        }
    }
    if !body.triangles.is_empty() {
        objects.push(body);
    }
    Ok(objects)
}

#[derive(Deserialize)]
struct Relationships {
    #[serde(rename = "Relationship", default)]
    links: Vec<Relationship>,
}
#[derive(Deserialize)]
struct Relationship {
    #[serde(rename = "@Type")]
    kind: String,
    #[serde(rename = "@Target")]
    target: String,
}
#[derive(Deserialize)]
struct Model {
    #[serde(rename = "@unit", default)]
    unit: String,
    #[serde(rename = "@requiredextensions", default)]
    required: String,
    resources: Resources,
    build: Build,
}
#[derive(Deserialize)]
struct Resources {
    #[serde(default, rename = "object")]
    objects: Vec<Object>,
}
#[derive(Deserialize)]
struct Object {
    #[serde(rename = "@id")]
    id: u32,
    #[serde(rename = "@name", default)]
    name: String,
    mesh: Option<Geometry>,
    components: Option<Components>,
}
#[derive(Deserialize)]
struct Geometry {
    vertices: Vertices,
    triangles: Triangles,
}
#[derive(Deserialize)]
struct Vertices {
    vertex: Vec<Vertex>,
}
#[derive(Deserialize)]
struct Vertex {
    #[serde(rename = "@x")]
    x: f64,
    #[serde(rename = "@y")]
    y: f64,
    #[serde(rename = "@z")]
    z: f64,
}
#[derive(Deserialize)]
struct Triangles {
    triangle: Vec<Tri>,
}
#[derive(Deserialize)]
struct Tri {
    #[serde(rename = "@v1")]
    a: u32,
    #[serde(rename = "@v2")]
    b: u32,
    #[serde(rename = "@v3")]
    c: u32,
}
#[derive(Deserialize)]
struct Components {
    component: Vec<Item>,
}
#[derive(Deserialize)]
struct Build {
    item: Vec<Item>,
}
#[derive(Deserialize)]
struct Item {
    #[serde(rename = "@objectid")]
    id: u32,
    #[serde(rename = "@transform")]
    transform: Option<String>,
}
impl Item {
    fn matrix(&self) -> Result<PlacementMatrix> {
        let Some(text) = &self.transform else {
            return Ok(IDENTITY);
        };
        let values: Vec<f64> = text
            .split_whitespace()
            .map(str::parse)
            .collect::<std::result::Result<_, _>>()
            .map_err(invalid)?;
        if values.len() != 12 || values.iter().any(|v| !v.is_finite()) {
            return Err(invalid("Invalid 3MF transform"));
        }
        Ok(std::array::from_fn(|i| {
            std::array::from_fn(|j| values[j * 3 + i])
        }))
    }
}
fn three_mf(bytes: &[u8], name: &str) -> Result<Vec<IndexedBody>> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(invalid)?;
    let mut read = |path: &str| -> Result<Vec<u8>> {
        let mut member = zip.by_name(path).map_err(invalid)?;
        if member.size() > MAX_BYTES as u64 {
            return Err(invalid("3MF member too large"));
        }
        let mut buf = Vec::new();
        (&mut member)
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut buf)
            .map_err(invalid)?;
        if buf.len() > MAX_BYTES {
            return Err(invalid("3MF member too large"));
        }
        Ok(buf)
    };
    let rels: Relationships =
        quick_xml::de::from_reader(read("_rels/.rels")?.as_slice()).map_err(invalid)?;
    let root = rels
        .links
        .iter()
        .find(|r| r.kind.ends_with("/3dmodel"))
        .ok_or_else(|| invalid("3MF model relationship missing"))?;
    let model: Model =
        quick_xml::de::from_reader(read(root.target.trim_start_matches('/'))?.as_slice())
            .map_err(invalid)?;
    if !model.required.trim().is_empty() {
        return Err(invalid("Unsupported required 3MF extension"));
    }
    let scale = match model.unit.as_str() {
        "" | "millimeter" => 1.,
        "micron" => 0.001,
        "centimeter" => 10.,
        "inch" => 25.4,
        "foot" => 304.8,
        "meter" => 1000.,
        _ => return Err(invalid("Unknown 3MF unit")),
    };
    let mut objects = BTreeMap::new();
    for o in &model.resources.objects {
        if objects.insert(o.id, o).is_some() {
            return Err(invalid("Duplicate 3MF object ID"));
        }
    }
    fn append(
        item: &Item,
        objects: &BTreeMap<u32, &Object>,
        parent: PlacementMatrix,
        path: &mut HashSet<u32>,
        out: &mut IndexedBody,
        budget: &mut usize,
    ) -> Result<()> {
        if path.len() >= 128 || !path.insert(item.id) {
            return Err(invalid("Invalid recursive 3MF component"));
        }
        let obj = objects
            .get(&item.id)
            .ok_or_else(|| invalid("Missing 3MF component"))?;
        let matrix = super::placement::compose(parent, item.matrix()?);
        match (&obj.mesh, &obj.components) {
            (Some(mesh), None) => {
                *budget = budget
                    .checked_sub(
                        mesh.vertices.vertex.len() * 24 + mesh.triangles.triangle.len() * 12,
                    )
                    .ok_or_else(|| invalid("Expanded 3MF too large"))?;
                let start = out.points.len() as u32;
                out.points.extend(
                    mesh.vertices
                        .vertex
                        .iter()
                        .map(|v| vector(matrix, [v.x, v.y, v.z], true)),
                );
                for t in &mesh.triangles.triangle {
                    if [t.a, t.b, t.c]
                        .iter()
                        .any(|i| *i as usize >= mesh.vertices.vertex.len())
                    {
                        return Err(invalid("Invalid 3MF vertex index"));
                    }
                    let mut triangle = [start + t.a, start + t.b, start + t.c];
                    let [a, b, c] = matrix;
                    if a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                        + a[2] * (b[0] * c[1] - b[1] * c[0])
                        < 0.
                    {
                        triangle.swap(1, 2);
                    }
                    out.triangles.push(triangle);
                }
            }
            (None, Some(group)) => {
                for child in &group.component {
                    append(child, objects, matrix, path, out, budget)?;
                }
            }
            _ => return Err(invalid("Invalid 3MF object geometry")),
        }
        path.remove(&item.id);
        Ok(())
    }
    let mut bodies = Vec::new();
    let mut budget = MAX_BYTES;
    for item in &model.build.item {
        let mut body = IndexedBody::default();
        append(
            item,
            &objects,
            IDENTITY,
            &mut HashSet::new(),
            &mut body,
            &mut budget,
        )?;
        body.name = objects
            .get(&item.id)
            .map(|o| o.name.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(name)
            .into();
        for v in body.points.iter_mut().flatten() {
            *v *= scale;
        }
        bodies.push(body);
    }
    Ok(bodies)
}

#[derive(Clone)]
pub(crate) struct PlacedMesh {
    pub regions: Option<Arc<MeshRegionData>>,
    pub source: Arc<MeshAsset>,
    pub index: usize,
    pub matrix: PlacementMatrix,
    pub revision: String,
}
impl PlacedMesh {
    pub fn geometry(&self) -> &IndexedBody {
        &self.source.bodies[self.index]
    }
    pub fn triangles(&self) -> TriangleMesh {
        let g = self.geometry();
        TriangleMesh {
            triangles: g
                .triangles
                .iter()
                .map(|ids| ids.map(|i| vector(self.matrix, g.points[i as usize], true)))
                .collect(),
        }
    }
    pub fn proxy(&self, body: BodyRef, revision: String) -> BodyProxy {
        let g = self.geometry();
        let mut proxy = BodyProxy {
            body_number: None,
            surface_number: None,
            kind: crate::protocol::BodyKind::Mesh,
            body,
            revision,
            mesh_name: Some(g.name.clone()),
            regions: self.regions.as_ref().map(|g| g.placed(self.matrix)),
            positions: vec![],
            normals: vec![],
            triangles: g.triangles.as_flattened().to_vec(),
            faces: vec![],
            edge_points: vec![],
            edges: vec![],
            vertices: vec![],
        };
        #[cfg(not(target_arch = "wasm32"))]
        if g.points.len() >= 16_384 {
            let len = 3 * g.points.len();
            proxy.positions.reserve_exact(len);
            proxy.normals.reserve_exact(len);
            // Both buffers have space for three floats per vertex. The pool
            // joins before returning and only success initializes every entry.
            unsafe {
                if pamat_mesh_proxy(
                    g.points.as_ptr(), g.points.len(), g.triangles.as_ptr(), g.triangles.len(),
                    self.matrix.as_ptr(), proxy.positions.as_mut_ptr(), proxy.normals.as_mut_ptr(),
                ) {
                    proxy.positions.set_len(len);
                    proxy.normals.set_len(len);
                    return proxy;
                }
            }
        }
        let positions: Vec<_> = g
            .points
            .iter()
            .map(|p| vector(self.matrix, *p, true))
            .collect();
        let mut normals = vec![[0.; 3]; positions.len()];
        for &tri in &g.triangles {
            let [a, b, c] = tri.map(|i| positions[i as usize]);
            let (u, v): ([f64; 3], [f64; 3]) = (
                std::array::from_fn(|i| b[i] - a[i]),
                std::array::from_fn(|i| c[i] - a[i]),
            );
            let n: [f64; 3] = std::array::from_fn(|i| {
                u[(i + 1) % 3] * v[(i + 2) % 3] - u[(i + 2) % 3] * v[(i + 1) % 3]
            });
            for i in tri {
                for j in 0..3 {
                    normals[i as usize][j] += n[j];
                }
            }
        }
        proxy.positions.extend(positions.into_iter().flatten().map(|v| v as f32));
        proxy.normals.reserve_exact(3 * normals.len());
        for n in normals {
            let length = n.iter().map(|v| v * v).sum::<f64>().sqrt();
            proxy.normals.extend(if length > 0. {
                n.map(|v| (v / length) as f32)
            } else {
                [0.; 3]
            });
        }
        proxy
    }
}

unsafe extern "C" {
    #[cfg(not(target_arch = "wasm32"))]
    fn pamat_mesh_proxy(
        points: *const Point,
        vertices: usize,
        triangles: *const [u32; 3],
        count: usize,
        matrix: *const [f64; 4],
        positions: *mut f32,
        normals: *mut f32,
    ) -> bool;
    fn pamatcad_simplify(
        points: *mut f64,
        vertices: usize,
        indices: *mut u32,
        faces: usize,
        target: usize,
        minimum: usize,
        uniform: bool,
        boundaries: bool,
        angle: f64,
        tolerance: f64,
        optimize: bool,
        prune: bool,
        stats: *mut u32,
    ) -> usize;
}

impl PlacedMesh {
    /// Keep the placement a similarity so later mesh axes, fitting tolerances and
    /// simplification stay in the original mesh frame. Only bake unequal factors.
    pub(crate) fn scaled_asset(&self, scale: PlacementMatrix) -> Result<Option<Arc<MeshAsset>>> {
        use super::placement::compose;
        if (0..3).all(|i| (0..3).all(|j| scale[i][j] == if i == j { scale[0][0] } else { 0. })) {
            return Ok(None);
        }
        let source = self.geometry();
        let mut placed = compose(scale, self.matrix);
        for (i, row) in placed.iter_mut().enumerate() {
            row[3] -= self.matrix[i][3];
        }
        // Invert the linear part of the old placement (rotation times uniform scale).
        let squared = self.matrix.iter().map(|row| row[0] * row[0]).sum::<f64>();
        let inverse = std::array::from_fn(|i| [
            self.matrix[0][i] / squared, self.matrix[1][i] / squared, self.matrix[2][i] / squared, 0.,
        ]);
        let local = compose(inverse, placed);
        let mut body = IndexedBody {
            name: source.name.clone(),
            points: source.points.iter().map(|&p| vector(local, p, true)).collect(),
            triangles: source.triangles.clone(),
            inherited: None,
        };
        body.validate()?;
        if let Some(regions) = &self.regions {
            body.inherited = Some(Arc::new(body.scaled_regions(regions)?));
        }
        Ok(Some(Arc::new(MeshAsset { bodies: vec![body] })))
    }

    pub fn simplify(&self, input: &mut MeshSimplify, scene: &super::Scene) -> Result<(MeshAsset, [MeshDiagnostics; 2])> {
        let source = self.geometry();
        let count = source.triangles.len();
        let minimum = 100.max(count.div_ceil(100));
        if count <= 100 {
            return Err(invalid("Select a mesh with more than 100 polygons"));
        }
        if !(minimum..=count).contains(&input.target_polygons) {
            return Err(invalid(format!(
                "Target polygons must be between {minimum} and {count}"
            )));
        }
        let angle = input.feature_angle.resolve_in_scene(scene, scene.data.units.angle)?;
        if !(angle > 0. && angle <= 180.) {
            return Err(invalid(
                "Feature angle must be greater than 0 and at most 180 degrees",
            ));
        }
        // Import applies the source unit as a uniform scale in the placement matrix.
        let scale = self
            .matrix
            .iter()
            .take(3)
            .map(|row| row[0].powi(2))
            .sum::<f64>()
            .sqrt();
        let tolerance = input.tolerance_mm.as_mut()
            .map(|f| f.resolve_in_scene(scene, scene.data.units.length)).transpose()?
            .map(|mm| mm / scale);
        if tolerance.is_some_and(|t| !(t as f32).is_finite() || t as f32 <= 0.) {
            return Err(invalid("Deviation tolerance must be positive"));
        }
        let mut points = source.points.clone();
        let mut triangles = source.triangles.clone();
        let mut stats = [[0u32; 3]; 2];
        // The bridge operates on owned copies of validated triples. Both output
        // buffers are bounded by the input sizes and stats holds two triples.
        let n = unsafe {
            pamatcad_simplify(
                points.as_mut_ptr().cast(),
                points.len(),
                triangles.as_mut_ptr().cast(),
                count,
                input.target_polygons,
                minimum,
                input.mode == MeshSimplifyMode::Uniform,
                input.preserve_boundaries,
                if input.preserve_sharp_edges {
                    angle
                } else {
                    0.
                },
                tolerance.unwrap_or(0.),
                input.optimize_positions,
                input.remove_fragments,
                stats.as_mut_ptr().cast(),
            )
        };
        if !(minimum..=count).contains(&n) {
            return Err(invalid(
                "Simplification failed to produce a mesh within the polygon limits",
            ));
        }
        triangles.truncate(n);
        // Keep only referenced points. Orphans would affect bounds and vertex picks.
        if n < count {
            let mut remap = vec![u32::MAX; points.len()];
            for &i in triangles.iter().flatten() {
                remap[i as usize] = 0;
            }
            let mut next = 0;
            for (i, dst) in remap.iter_mut().enumerate() {
                if *dst == 0 {
                    points[next] = points[i];
                    *dst = next as u32;
                    next += 1;
                }
            }
            points.truncate(next);
            for i in triangles.iter_mut().flatten() {
                *i = remap[*i as usize];
            }
        }
        let body = IndexedBody {
            inherited: None,
            name: source.name.clone(),
            points,
            triangles,
        };
        body.validate()?;
        let diagnostics =
            stats.map(
                |[open_edges, non_manifold_edges, components]| MeshDiagnostics {
                    open_edges,
                    non_manifold_edges,
                    components,
                },
            );
        Ok((MeshAsset { bodies: vec![body] }, diagnostics))
    }
}
