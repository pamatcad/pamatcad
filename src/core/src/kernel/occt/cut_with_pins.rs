use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};

#[repr(C)]
pub(crate) struct PinCut {
    pub axes: [[f64; 3]; 4],
    pub radius: f64,
    pub depth: f64,
    pub offset: f64,
    pub slope: f64,
    pub limit: f64,
    pub half_height: f64,
    pub sides: u32,
    pub automatic: bool,
    pub reverse: bool,
    pub smooth: bool,
    pub legacy_rectangle: bool,
}

impl PinCut {
    pub(crate) fn split(
        &mut self,
        body: &Shape,
        samples: &[[f64; 3]],
        boundary: &mut PinMeshSplit,
    ) -> Result<Vec<Shape>> {
        unsafe extern "C" {
            fn pamat_cut_with_pins(
                cut: *mut PinCut,
                body: *const c_void,
                samples: *const [f64; 3],
                count: usize,
                outline: *const [f64; 3],
                outline_count: usize,
                seam: extern "C" fn(*mut c_void, *const Point, usize),
                seam_context: *mut c_void,
                sink: extern "C" fn(*mut c_void, *mut c_void),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn seam(context: *mut c_void, p: *const Point, n: usize) {
            unsafe {
                *context.cast::<Vec<Point>>() = std::slice::from_raw_parts(p, n).to_vec();
            }
        }
        extern "C" fn receive(context: *mut c_void, raw: *mut c_void) {
            unsafe {
                (*context.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        let mut pieces = vec![];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_cut_with_pins(
                self,
                body.raw.as_ptr(),
                samples.as_ptr(),
                samples.len(),
                boundary.outline.as_ptr(),
                boundary.outline.len(),
                seam,
                (&mut boundary.seam as *mut Vec<Point>).cast(),
                receive,
                (&mut pieces as *mut Vec<Shape>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            let mut failure = extrusion_failure(status, &error);
            failure.highlight = Some(boundary.seam.clone());
            return Err(failure);
        }
        Ok(pieces)
    }
}

use crate::{
    model::mesh::{IndexedBody, MeshAsset, PlacedMesh},
    protocol::{ConstructionGuide, PinMeshPreview, PlacementMatrix},
};
use std::sync::{Arc, Weak};

type Point = [f64; 3];
type Face = [u32; 3];

// The native cache owns the local spatial index and the two uncapped shells.
// Never reuse it for another asset, placement, set of picks or surface.
pub(crate) struct PinMeshSplit {
    pub preview: Vec<PinMeshPreview>,
    pub guide: Option<ConstructionGuide>,
    source: Weak<MeshAsset>,
    previous: Option<Arc<MeshAsset>>,
    index: usize,
    matrix: PlacementMatrix,
    axes: [Point; 4],
    samples: Vec<Point>,
    smooth: bool,
    pub outline: Vec<Point>,
    pub seam: Vec<Point>,
    raw: *mut c_void,
}
impl Drop for PinMeshSplit {
    fn drop(&mut self) {
        unsafe { pamat_drop_pin_mesh(self.raw) }
    }
}
unsafe extern "C" {
    fn pamat_drop_pin_mesh(raw: *mut c_void);
    fn pamat_pin_section(
        cut: *const PinCut,
        points: *const Point,
        vertices: u32,
        faces: *const Face,
        count: u32,
        matrix: *const [f64; 4],
        samples: *const Point,
        n: usize,
        solid: bool,
        output: *mut *mut c_void,
        receive: extern "C" fn(*mut c_void, *const Point, usize),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_cut_pin_mesh(
        cut: *mut PinCut,
        split: *mut c_void,
        faces: *const Face,
        failed: *mut u32,
        receive: extern "C" fn(
            *mut c_void,
            *const Point,
            usize,
            *const Face,
            usize,
            *const u32,
            usize,
            usize,
            usize,
            usize,
            *const Point,
        ),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
}

impl PinCut {
    pub(crate) fn trace<'a>(
        &self,
        mesh: &PlacedMesh,
        samples: &[Point],
        solid: bool,
        cache: &'a mut Option<PinMeshSplit>,
    ) -> Result<&'a mut PinMeshSplit> {
        extern "C" fn section(context: *mut c_void, ptr: *const Point, count: usize) {
            unsafe {
                (*context.cast::<Vec<Point>>())
                    .extend_from_slice(std::slice::from_raw_parts(ptr, count));
            }
        }
        let g = mesh.geometry();
        let source = Arc::downgrade(&mesh.source);
        let mut error = [0; 1024];
        if solid
            || !cache.as_ref().is_some_and(|s| {
                !s.raw.is_null()
                    && s.source.ptr_eq(&source)
                    && mesh.index == s.index
                    && s.matrix == mesh.matrix
                    && s.axes == self.axes
                    && s.samples == samples
                    && s.smooth == self.smooth
            })
        {
            *cache = None;
            let mut raw = std::ptr::null_mut();
            let mut outline = Vec::<Point>::new();
            let status = unsafe {
                pamat_pin_section(
                    self,
                    g.points.as_ptr(),
                    g.points.len() as u32,
                    g.triangles.as_ptr(),
                    g.triangles.len() as u32,
                    mesh.matrix.as_ptr(),
                    samples.as_ptr(),
                    samples.len(),
                    solid,
                    &mut raw,
                    section,
                    (&mut outline as *mut Vec<Point>).cast(),
                    error.as_mut_ptr(),
                    error.len(),
                )
            };
            let seam: Vec<Point> = outline
                .iter()
                .map(|p| {
                    std::array::from_fn(|i| {
                        self.axes[0][i]
                            + self.axes[1][i] * p[0]
                            + self.axes[2][i] * p[1]
                            + self.axes[3][i] * p[2]
                    })
                })
                .collect();
            if status != 0 {
                let mut failure = extrusion_failure(status, &error);
                if !seam.is_empty() {
                    failure.highlight = Some(seam);
                }
                return Err(failure);
            }
            *cache = Some(PinMeshSplit {
                preview: Vec::new(),
                previous: None,
                guide: None,
                source,
                index: mesh.index,
                matrix: mesh.matrix,
                axes: self.axes,
                samples: samples.to_vec(),
                smooth: self.smooth,
                seam,
                outline,
                raw,
            });
        }
        Ok(cache.as_mut().unwrap())
    }
    pub(crate) fn split_mesh(
        &mut self,
        mesh: &PlacedMesh,
        samples: &[Point],
        cache: &mut Option<PinMeshSplit>,
    ) -> Result<Arc<MeshAsset>> {
        type Pieces = (Vec<IndexedBody>, Vec<PinMeshPreview>, std::vec::IntoIter<IndexedBody>);
        extern "C" fn piece(
            context: *mut c_void,
            p: *const Point,
            np: usize,
            t: *const Face,
            nt: usize,
            r: *const u32,
            nr: usize,
            unchanged: usize,
            base_points: usize,
            base_faces: usize,
            d: *const Point,
        ) {
            // The native split keeps the shell prefixes fixed across dimension
            // edits. Reuse an exclusively owned preview, never a published asset.
            let ((bodies, preview, previous), source, faces, runs, shift) = unsafe {
                (
                    &mut *context.cast::<Pieces>(),
                    std::slice::from_raw_parts(p, np),
                    std::slice::from_raw_parts(t, nt),
                    if nr == 0 { vec![] } else { std::slice::from_raw_parts(r, nr).to_vec() },
                    *d,
                )
            };
            let mut body = previous.next().unwrap_or_default();
            let points = &mut body.points;
            let triangles = &mut body.triangles;
            triangles.truncate(base_faces);
            triangles.extend_from_slice(&faces[triangles.len()..]);
            if shift == [0.; 3] {
                points.truncate(base_points);
                points.extend_from_slice(&source[points.len()..]);
            } else {
                // Always translate from the original split to avoid cumulative drift.
                points.clear();
                points.extend(source.iter().map(|p| std::array::from_fn(|i| p[i] + shift[i])));
            }
            let mut corners = Vec::with_capacity((nt - unchanged) * 36);
            for &i in triangles[unchanged..].iter().flatten() {
                for v in points[i as usize] {
                    corners.extend_from_slice(&(v as f32).to_le_bytes());
                }
            }
            preview.push(PinMeshPreview {
                runs,
                shift,
                corners: STANDARD.encode(corners),
            });
            bodies.push(body);
        }

        let g = mesh.geometry();
        let mut error = [0; 1024];
        let split = self.trace(mesh, samples, false, cache)?;
        let previous = split.previous.take().and_then(|asset| Arc::try_unwrap(asset).ok())
            .map(|asset| asset.bodies).unwrap_or_default();
        let mut pieces: Pieces = (Vec::new(), Vec::new(), previous.into_iter());
        let mut failed = u32::MAX;
        let status = unsafe {
            pamat_cut_pin_mesh(
                self,
                split.raw,
                g.triangles.as_ptr(),
                &mut failed,
                piece,
                (&mut pieces as *mut Pieces).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            let mut failure = extrusion_failure(status, &error);
            let n = split.seam.len();
            failure.highlight = if (failed as usize) < n {
                let width = (n / 40).clamp(1, 12);
                Some(
                    (0..=2 * width)
                        .map(|k| split.seam[(failed as usize + n + k - width) % n])
                        .collect(),
                )
            } else {
                Some(std::mem::take(&mut split.seam))
            };
            *cache = None;
            return Err(failure);
        }
        for (i, b) in pieces.0.iter_mut().enumerate() {
            b.name = if i == 0 {
                g.name.clone()
            } else {
                format!("{} {}", g.name, i + 1)
            };
        }
        let asset = Arc::new(MeshAsset { bodies: pieces.0 });
        split.previous = Some(asset.clone());
        split.preview = pieces.1;
        Ok(asset)
    }
}
