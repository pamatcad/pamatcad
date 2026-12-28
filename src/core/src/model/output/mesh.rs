use super::ExportBody;
use crate::{
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    model::mesh::IndexedBody,
    protocol::{ExportEncoding, ExportMeshQuality, ExportScene, ShapeFormat},
};
use std::{
    collections::HashMap,
    fmt::Write as _,
    io::{Cursor, Write as _},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

type Point = [f64; 3];
type Triangle = [Point; 3];

#[derive(Default)]
struct IndexedMesh {
    points: Vec<Point>,
    faces: Vec<[usize; 3]>,
}

fn kernel_error(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::KernelFailure, message)
}

impl IndexedMesh {
    fn weld(triangles: &[Triangle], mut accepted: impl FnMut(usize)) -> Result<Self> {
        let tolerance = 1e-7;
        let mut mesh = Self::default();
        let mut cells = HashMap::<[i64; 3], Vec<usize>>::new();
        for (index, triangle) in triangles.iter().enumerate() {
            let mut face = [0; 3];
            for (index, &point) in triangle.iter().enumerate() {
                let cell = point.map(|x| (x / tolerance).floor() as i64);
                let mut existing = None;
                'search: for dx in [-1, 0, 1] {
                    for dy in [-1, 0, 1] {
                        for dz in [-1, 0, 1] {
                            let neighbor = [
                                cell[0].saturating_add(dx),
                                cell[1].saturating_add(dy),
                                cell[2].saturating_add(dz),
                            ];
                            for &candidate in cells.get(&neighbor).into_iter().flatten() {
                                let distance: f64 = mesh.points[candidate]
                                    .iter()
                                    .zip(point)
                                    .map(|(a, b)| (a - b).powi(2))
                                    .sum();
                                if distance <= tolerance * tolerance {
                                    existing = Some(candidate);
                                    break 'search;
                                }
                            }
                        }
                    }
                }
                face[index] = existing.unwrap_or_else(|| {
                    let id = mesh.points.len();
                    mesh.points.push(point);
                    cells.entry(cell).or_default().push(id);
                    id
                });
            }
            if face[0] != face[1] && face[1] != face[2] && face[2] != face[0] {
                accepted(index);
                mesh.faces.push(face);
            }
        }
        if mesh.faces.is_empty() {
            return Err(kernel_error("Mesh contains no valid triangles"));
        }
        Ok(mesh)
    }

    fn check_closed(&self, name: &str) -> Result<()> {
        let mut edges = HashMap::<_, (usize, i32)>::new();
        for &[a, b, c] in &self.faces {
            for (from, to) in [(a, b), (b, c), (c, a)] {
                let (count, direction) = edges.entry((from.min(to), from.max(to))).or_default();
                *count += 1;
                *direction += if from < to { 1 } else { -1 };
            }
        }
        if edges
            .values()
            .any(|&(count, direction)| count != 2 || direction != 0)
        {
            return Err(kernel_error(format!(
                "{name} did not tessellate into a closed, consistently oriented 3MF mesh"
            )));
        }
        Ok(())
    }
}

fn normal([a, b, c]: Triangle) -> Point {
    let [x, y, z] = std::array::from_fn(|i| b[i] - a[i]);
    let [u, v, w] = std::array::from_fn(|i| c[i] - a[i]);
    let n: Point = [y * w - z * v, z * u - x * w, x * v - y * u];
    let length = n.into_iter().map(|value| value * value).sum::<f64>().sqrt();
    if length > 0. && length.is_finite() {
        n.map(|value| value / length)
    } else {
        [0.; 3]
    }
}

fn stl(meshes: &[Vec<Triangle>], text: bool) -> Result<Vec<u8>> {
    let triangles = meshes.iter().flatten();
    if text {
        let mut output = String::from("solid PamatCAD\n");
        for &triangle in triangles {
            let [x, y, z] = normal(triangle);
            writeln!(output, "  facet normal {x:e} {y:e} {z:e}\n    outer loop").unwrap();
            for [x, y, z] in triangle {
                writeln!(output, "      vertex {x:e} {y:e} {z:e}").unwrap();
            }
            output.push_str("    endloop\n  endfacet\n");
        }
        output.push_str("endsolid PamatCAD\n");
        return Ok(output.into_bytes());
    }
    let count = u32::try_from(meshes.iter().map(Vec::len).sum::<usize>())
        .map_err(|_| kernel_error("The mesh exceeds STL's triangle count limit"))?;
    let mut output = vec![0; 80];
    output[..8].copy_from_slice(b"PamatCAD");
    output.extend_from_slice(&count.to_le_bytes());
    for &triangle in triangles {
        for value in normal(triangle)
            .into_iter()
            .chain(triangle.into_iter().flatten())
        {
            let coordinate = value as f32;
            if !coordinate.is_finite() {
                return Err(kernel_error(
                    "A coordinate exceeds binary STL's numeric range",
                ));
            }
            output.extend_from_slice(&coordinate.to_le_bytes());
        }
        output.extend_from_slice(&[0; 2]);
    }
    Ok(output)
}

fn obj(meshes: &[(String, IndexedMesh)]) -> Vec<u8> {
    let mut output = String::from("# PamatCAD; coordinates in millimeters\n");
    let mut offset = 1;
    for (name, mesh) in meshes {
        writeln!(output, "o {}", name.replace(['\n', '\r', '#'], "_")).unwrap();
        for [x, y, z] in &mesh.points {
            writeln!(output, "v {x} {y} {z}").unwrap();
        }
        for [a, b, c] in &mesh.faces {
            writeln!(output, "f {} {} {}", a + offset, b + offset, c + offset).unwrap();
        }
        offset += mesh.points.len();
    }
    output.into_bytes()
}

fn three_mf(meshes: &[(String, IndexedMesh)]) -> Result<Vec<u8>> {
    let mut model = String::from(concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>"#,
    ));
    for (index, (name, mesh)) in meshes.iter().enumerate() {
        mesh.check_closed(name)?;
        let name = name
            .replace('&', "&amp;")
            .replace('"', "&quot;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        write!(
            model,
            r#"<object id="{}" type="model" name="{name}"><mesh><vertices>"#,
            index + 1
        )
        .unwrap();
        for [x, y, z] in &mesh.points {
            write!(model, r#"<vertex x="{x}" y="{y}" z="{z}"/>"#).unwrap();
        }
        model.push_str("</vertices><triangles>");
        for [a, b, c] in &mesh.faces {
            write!(model, r#"<triangle v1="{a}" v2="{b}" v3="{c}"/>"#).unwrap();
        }
        model.push_str("</triangles></mesh></object>");
    }
    model.push_str("</resources><build>");
    for index in 1..=meshes.len() {
        write!(model, r#"<item objectid="{index}"/>"#).unwrap();
    }
    model.push_str("</build></model>");
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (path, data) in [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"#,
        ),
        ("3D/3dmodel.model", &model),
    ] {
        archive
            .start_file(path, options)
            .map_err(|error| kernel_error(error.to_string()))?;
        archive
            .write_all(data.as_bytes())
            .map_err(|error| kernel_error(error.to_string()))?;
    }
    Ok(archive
        .finish()
        .map_err(|error| kernel_error(error.to_string()))?
        .into_inner())
}

impl ExportMeshQuality {
    pub(crate) fn resolve(&mut self, scene: &crate::model::Scene) -> Result<(f64, f64)> {
        Ok((
            self.surface_deviation_mm.resolve_in_scene(scene, scene.data.units.length)?,
            self.angular_deviation_degrees.resolve_in_scene(scene, scene.data.units.angle)?,
        ))
    }
}

fn deviations(quality: Option<(f64, f64)>) -> Result<(f64, f64)> {
    let (linear, angular) = quality.unwrap_or((0.1, 12.));
    if !linear.is_finite()
        || linear <= 0.
        || !angular.is_finite()
        || angular <= 0.
        || angular > 180.
    {
        return Err(CoreError::new(ErrorCode::InvalidParameter,
            "Surface deviation must be positive and angular deviation must be between 0 and 180 degrees"));
    }
    Ok((linear, angular.to_radians()))
}

fn triangles_for(shape: &Shape, name: &str, quality: (f64, f64),
    mut tags: Option<&mut Vec<(usize,[f64;9])>>) -> Result<Vec<Triangle>> {
    let mut triangles = Vec::new();
    shape.collect_triangles(&mut triangles, Some(quality), tags.as_deref_mut())?;
    if triangles.iter().flatten().flatten().any(|x| !x.is_finite()) {
        return Err(kernel_error(
            "Tessellation produced a non-finite coordinate",
        ));
    }
    // Keep face offsets aligned through both degeneracy filtering and welding.
    let (mut current, mut seen, mut kept) = (0, 0, 0);
    triangles.retain(|triangle| {
        if let Some(tags) = tags.as_mut() {
            while current < tags.len() && tags[current].0 == seen {
                tags[current].0 = kept;
                current += 1;
            }
        }
        seen += 1;
        let keep = normal(*triangle) != [0.; 3];
        kept += usize::from(keep);
        keep
    });
    if triangles.is_empty() {
        return Err(kernel_error(format!(
            "{name} did not tessellate into any triangles"
        )));
    }
    Ok(triangles)
}

pub(crate) fn tessellate_body(
    shape: &Shape,
    name: String,
    quality: Option<(f64, f64)>,
    inherit: bool,
) -> Result<IndexedBody> {
    let mut surfaces = Vec::new();
    let mut labels = Vec::new();
    let triangles = triangles_for(shape, &name, deviations(quality)?, inherit.then_some(&mut surfaces))?;
    let mut current = 0;
    if inherit {labels.reserve(triangles.len());}
    let mesh = IndexedMesh::weld(&triangles, |index| {
        if inherit {
            while current < surfaces.len() && surfaces[current].0 <= index {
                current += 1;
            }
            labels.push(current as u32);
        }
    })?;
    if mesh.points.len() > u32::MAX as usize {
        return Err(kernel_error("Too many mesh vertices"));
    }
    let mut body = IndexedBody {
        inherited: None,
        name,
        points: mesh.points,
        triangles: mesh
            .faces
            .into_iter()
            .map(|face| face.map(|i| i as u32))
            .collect(),
    };
    if inherit {
        body.inherited = Some(body.inherit_regions(labels, &surfaces)?.into());
    }
    Ok(body)
}

pub(super) fn export(
    scene: &crate::model::Scene,
    request: &ExportScene,
    bodies: &[ExportBody<'_>],
    imported: &[crate::model::mesh::PlacedMesh],
) -> Result<(Vec<u8>, &'static str)> {
    let quality = deviations(request.mesh.clone().map(|mut q| q.resolve(scene)).transpose()?)?;
    let mut meshes = Vec::with_capacity(bodies.len());
    for body in bodies {
        meshes.push(triangles_for(&body.shape, &body.name, quality, None)?);
    }
    meshes.extend(imported.iter().map(|m| m.triangles().triangles));
    if matches!(request.format, ShapeFormat::Stl) {
        return Ok((
            stl(
                &meshes,
                matches!(request.encoding, Some(ExportEncoding::Text)),
            )?,
            "model/stl",
        ));
    }
    let mut used_names = HashMap::new();
    let indexed = bodies
        .iter()
        .map(|b| b.name.as_str())
        .chain(imported.iter().map(|m| m.geometry().name.as_str()))
        .zip(meshes)
        .map(|(name, triangles)| {
            let count = used_names.entry(name).or_insert(0);
            *count += 1;
            let name = if *count > 1 {
                format!("{name} ({count})")
            } else {
                name.to_owned()
            };
            Ok((name, IndexedMesh::weld(&triangles, |_| {})?))
        })
        .collect::<Result<Vec<_>>>()?;
    match request.format {
        ShapeFormat::Obj => Ok((obj(&indexed), "model/obj")),
        ShapeFormat::ThreeMf => Ok((three_mf(&indexed)?, "model/3mf")),
        _ => unreachable!("mesh export called for a solid format"),
    }
}
