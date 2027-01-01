mod cut_with_pins;
pub(crate) use cut_with_pins::{PinCut, PinMeshSplit};
mod cam;
mod fillet;
mod chamfer;
mod offset_face;
mod shell;
pub(crate) mod surface;
mod split_body;
pub(crate) use split_body::SplitTool;
mod revolve;
mod helical;
mod sweep;
mod loft;
mod sheet_metal;
pub(crate) use sheet_metal::SheetChange;
mod support;
pub(crate) use support::SupportSpan;
pub(crate) use sweep::SweepOptions;
mod construction;
mod intersect_sketch;
mod output;
mod measure;
pub(crate) use measure::MeasurementShape;
use crate::error::{CoreError, ErrorCode, Result};
use crate::{
    protocol::{
        BodyProxy, BodyRef, BodyVertex, EdgeRef, ExtrudeMode, FaceProperties, FaceRef, ProxyEdge,
        ProxyFace, SurfaceType, VertexRef,
    },
    sketch::Frame,
};
use std::{
    ffi::{c_char, c_void, CStr},
    ops::Range,
    ptr::NonNull,
};

pub(crate) fn performance(request: crate::protocol::PerformanceRequest, cache_mib: u32) -> Result<crate::protocol::ThreadStatus> {
    use crate::protocol::{ThreadSettings, ThreadStatus};
    extern "C" {
        fn pamat_performance(update: bool, enabled: bool, spare: u32, info: *mut u32, error: *mut c_char, size: usize) -> i32;
    }
    let mut info = [0; 5];
    let mut error = [0; 512];
    let update = request.settings.is_some();
    let input = request.settings.unwrap_or(ThreadSettings { multithreading: true, spare_threads: 2 });
    let status = unsafe {
        pamat_performance(update, input.multithreading, input.spare_threads, info.as_mut_ptr(), error.as_mut_ptr(), error.len())
    };
    if status != 0 { return Err(failure(&error)); }
    let [logical_cpus, ceiling, threads, enabled, spare_threads] = info;
    Ok(ThreadStatus {
        cache_mib, logical_cpus, ceiling, threads,
        settings: ThreadSettings { multithreading: enabled != 0, spare_threads },
    })
}

#[repr(C)]
struct CellGroup {
    targets: *const usize,
    target_count: usize,
    tools: *const usize,
    tool_count: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct PrismSide<'a> {
    target: *const c_void,
    pub target_face: usize,
    length: f64,
    taper: f64,
    extent: i32,
    borrow: std::marker::PhantomData<&'a Shape>,
}
impl<'a> PrismSide<'a> {
    pub fn new(target: Option<&'a Shape>, length: f64, taper: f64, extent: i32) -> Self {
        Self {
            target: target.map_or(std::ptr::null(), |s| s.raw.as_ptr()),
            target_face: usize::MAX,
            length,
            taper: taper.to_radians(),
            extent,
            borrow: std::marker::PhantomData,
        }
    }
}
#[repr(C)]
pub(crate) struct PrismOptions<'a> {
    pub normal: [f64; 3],
    pub origin: [f64; 3],
    pub offset: f64,
    pub sides: [PrismSide<'a>; 2],
    pub two_sides: i32,
}
extern "C" {
    fn pamat_face_boundary(shape: *const c_void, slot: usize, profile_order: i32,
        sink: extern "C" fn(*mut c_void, usize, usize, *const usize, usize), context: *mut c_void,
        error: *mut c_char, size: usize) -> i32;
    fn pamat_partition(
        targets: *const *const c_void,
        target_count: usize,
        tools: *const *const c_void,
        tool_count: usize,
        mode: i32,
        output: *mut *mut c_void,
        count: *mut usize,
        resolved_mode: *mut i32,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_partition_group(partition: *const c_void, index: usize) -> CellGroup;
    fn pamat_partition_result(
        partition: *mut c_void,
        group: usize,
        survivor: usize,
        sink: extern "C" fn(*mut c_void, *mut c_void),
        context: *mut c_void,
        changed: *mut i32,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_partition_free(partition: *mut c_void);

    fn pamat_extrude_face(
        body: *const c_void,
        face_id: usize,
        options: *const PrismOptions,
        output: *mut *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_extrude_profiles(
        profiles: *const *const c_void, count: usize, options: *const PrismOptions,
        sink: extern "C" fn(*mut c_void, *mut c_void, *const usize, *const usize, usize),
        context: *mut c_void, error: *mut c_char, error_size: usize,
    ) -> i32;
    fn pamat_axial_bounds(
        body: *const c_void,
        slot: usize,
        origin: *const f64,
        normal: *const f64,
        bounds: *mut f64,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_face_properties(
        body: *const c_void,
        slot: usize,
        props: *mut f64,
        surface: *mut i32,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_face_count(shape: *const c_void, face_id: usize) -> usize;
    fn pamat_face_slots(shape: *const c_void) -> usize;
    fn pamat_face_parts(
        shape: *const c_void,
        sink: extern "C" fn(*mut c_void, usize, usize, *const c_char),
        context: *mut c_void,
    );
    fn pamat_face_ids(
        shape: *const c_void,
        first: usize,
        count: usize,
        sink: extern "C" fn(*mut c_void, usize),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_face_by_normal(
        shape: *const c_void,
        normal: *const f64,
        count: *mut usize,
        face_id: *mut usize,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_face_frame(
        shape: *const c_void,
        face_id: usize,
        frame: *mut f64,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_write_step(
        shapes: *const *const c_void,
        count: usize,
        sink: extern "C" fn(*mut c_void, *const u8, usize),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_vertices(
        shape: *const c_void,
        sink: extern "C" fn(*mut c_void, usize, *const f64),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_proxy_cache_new() -> *mut c_void;
    fn pamat_proxy_cache_free(cache: *mut c_void);
    fn pamat_proxy_cache_bytes(cache: *const c_void) -> usize;
    fn pamat_proxy(
        shape: *const c_void,
        cache: *mut c_void,
        cache_budget: usize,
        coil_level: *mut i32,
        triangle_limit: usize,
        face_sink: extern "C" fn(
            *mut c_void,
            usize,
            usize,
            *const f32,
            *const f32,
            usize,
            *const u32,
            *const usize,
            usize,
        ),
        edge_sink: extern "C" fn(*mut c_void, usize, usize, *const f32, i32),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_mesh(
        shape: *const c_void,
        sink: extern "C" fn(*mut c_void, *const f64),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_physical_properties(shape: *const c_void, output: *mut f64, error: *mut c_char, size: usize) -> i32;
    fn pamat_volume(
        shape: *const c_void,
        output: *mut f64,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
    fn pamat_shape_free(shape: *mut c_void);
    fn pamat_shape_save(shape: *const c_void, sink: extern "C" fn(*mut c_void, *const u8, usize), context: *mut c_void, error: *mut c_char, error_size: usize) -> i32;
    fn pamat_shape_load(data: *const u8, length: usize, output: *mut *mut c_void, error: *mut c_char, error_size: usize) -> i32;
    fn pamat_read_solid(data: *const u8, length: usize, step: i32, scale: f64,
        sink: extern "C" fn(*mut c_void, *mut c_void), context: *mut c_void,
        error: *mut c_char, error_size: usize) -> i32;
}

// Owns the last display mesh independently of model geometry and undo history.
#[derive(Default)]
pub(crate) struct DisplayMeshCache(Option<NonNull<c_void>>);

impl DisplayMeshCache {
    pub(crate) fn bytes(&self) -> usize {
        self.0.map_or(0, |cache| unsafe { pamat_proxy_cache_bytes(cache.as_ptr()) })
    }
}

impl Drop for DisplayMeshCache {
    fn drop(&mut self) {
        if let Some(cache) = self.0 {
            unsafe { pamat_proxy_cache_free(cache.as_ptr()) };
        }
    }
}

// Immutable native geometry is shared only on its engine thread.
#[derive(Clone)]
pub struct Shape {
    // A runtime-only evaluation of this exact sheet version. New geometry
    // starts empty, including shapes loaded from an archive.
    pub(crate) sheet: std::cell::OnceCell<std::rc::Rc<crate::sheet_metal::Sheet>>,
    pub(super) raw: std::rc::Rc<NativeShape>,
    // Transient source revision for an orientation-only update of the same sheet.
    pub(crate) reversed_from: Option<u64>,
    // Slots generated by the current command, keyed by input profile index.
    // Commit moves these into the feature's record before publishing the body.
    pub(crate) profile_slots: Vec<(usize, Range<usize>)>,
    // Source face slots and their canonical descendants on this proposed body.
    pub(crate) inherited_faces: Vec<((String, usize), Vec<usize>)>,
    pub(crate) fillet_faces: Vec<(usize, bool, Vec<String>)>,
    pub(crate) chamfer_faces: Vec<(usize, bool, Vec<String>)>,
}

fn failure(error: &[c_char]) -> CoreError {
    let message = unsafe { CStr::from_ptr(error.as_ptr()) }
        .to_string_lossy()
        .into_owned();
    CoreError::new(ErrorCode::KernelFailure, message)
}

fn extrusion_failure(status: i32, error: &[c_char]) -> CoreError {
    let mut result = failure(error);
    if status == 2 {
        result.code = ErrorCode::InvalidParameter;
    }
    result
}

impl Shape {
    pub(crate) fn face_parts(&self) -> Vec<(usize, usize, String)> {
        extern "C" fn receive(
            context: *mut c_void, slot: usize, parent: usize, partition: *const c_char,
        ) {
            unsafe {
                (*context.cast::<Vec<(usize, usize, String)>>()).push((
                    slot, parent, CStr::from_ptr(partition).to_string_lossy().into_owned(),
                ));
            }
        }
        let mut parts = Vec::<(usize, usize, String)>::new();
        unsafe {
            pamat_face_parts(self.raw.as_ptr(), receive, (&mut parts as *mut Vec<_>).cast());
        }
        parts
    }
    pub(crate) fn face_boundary(&self, slot: usize, profile_order: bool) -> Result<Vec<Vec<Vec<usize>>>> {
        extern "C" fn receive(context: *mut c_void, wire: usize, edge: usize, slots: *const usize, count: usize) {
            let loops = unsafe { &mut *context.cast::<Vec<Vec<Vec<usize>>>>() };
            loops.resize_with(loops.len().max(wire + 1), Vec::new);
            let length = loops[wire].len().max(edge + 1);
            loops[wire].resize_with(length, Vec::new);
            if count > 0 { loops[wire][edge] = unsafe { std::slice::from_raw_parts(slots, count) }.to_vec(); }
        }
        let mut loops: Vec<Vec<Vec<usize>>> = vec![];
        let mut error = [0; 1024];
        let status = unsafe { pamat_face_boundary(self.raw.as_ptr(), slot, profile_order as i32, receive,
            (&mut loops as *mut Vec<Vec<Vec<usize>>>).cast(), error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(failure(&error)); }
        Ok(loops)
    }
    pub(super) fn from_raw(raw: NonNull<c_void>) -> Self {
        Self {
            raw: std::rc::Rc::new(NativeShape(raw)),
            sheet: Default::default(),
            reversed_from: None,
            profile_slots: Vec::new(),
            inherited_faces: Vec::new(),
            fillet_faces: Vec::new(),
            chamfer_faces: Vec::new(),
        }
    }

    pub(crate) fn record_profile(&mut self, index: usize) {
        let slots = self.slot_count();
        self.profile_slots.push((index, 0..slots));
    }

    pub(crate) fn extrude_face(&self, face_id: usize, options: &PrismOptions) -> Result<Self> {
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_extrude_face(
                self.raw.as_ptr(),
                face_id,
                options,
                &mut output,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        NonNull::new(output).map(Self::from_raw).ok_or_else(|| {
            CoreError::new(
                ErrorCode::KernelFailure,
                "OCCT returned an empty shape handle",
            )
        })
    }

    extern "C" fn receive_profile_shape(context: *mut c_void, raw: *mut c_void,
                              profiles: *const usize, lengths: *const usize, count: usize) {
            let mut shape = Shape::from_raw(NonNull::new(raw).expect("profile solid"));
            let profiles = unsafe { std::slice::from_raw_parts(profiles, count) };
            let lengths = unsafe { std::slice::from_raw_parts(lengths, count) };
            let mut offset = 0;
            for (&profile, &length) in profiles.iter().zip(lengths) {
                shape.profile_slots.push((profile, offset..offset + length));
                offset += length;
            }
            unsafe { (*context.cast::<Vec<Shape>>()).push(shape); }
    }

    pub(crate) fn extrude_profiles(profiles: &[&Shape], options: &PrismOptions) -> Result<Vec<Self>> {
        let handles: Vec<_> = profiles.iter().map(|p| p.raw.as_ptr().cast_const()).collect();
        let mut shapes = Vec::<Shape>::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_extrude_profiles(handles.as_ptr(), handles.len(), options, Self::receive_profile_shape,
                (&mut shapes as *mut Vec<Shape>).cast(), error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        Ok(shapes)
    }

    pub(crate) fn axial_bounds(&self, slot: Option<usize>, frame: Frame) -> Result<[f64; 2]> {
        if let Some(id) = slot {
            Self::require_one_face(unsafe { pamat_face_count(self.raw.as_ptr(), id) })?;
        }
        let mut error = [0; 1024];
        let mut bounds = [0.; 2];
        let status = unsafe {
            pamat_axial_bounds(
                self.raw.as_ptr(),
                slot.unwrap_or(usize::MAX),
                frame.origin.as_ptr(),
                frame.normal.as_ptr(),
                bounds.as_mut_ptr(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(bounds)
    }

    pub(crate) fn face_properties(&self, id: usize) -> Result<FaceProperties> {
        Self::require_one_face(unsafe { pamat_face_count(self.raw.as_ptr(), id) })?;
        let mut error = [0; 1024];
        let mut values = [0.; 4];
        let mut surface = 0;
        let status = unsafe {
            pamat_face_properties(
                self.raw.as_ptr(),
                id,
                values.as_mut_ptr(),
                &mut surface,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        let [area_mm2, x, y, z] = values;
        Ok(FaceProperties {
            area_mm2,
            centroid: [x, y, z],
            frame: if surface == 1 {
                Some(self.face_frame(id)?)
            } else {
                None
            },
            surface: match surface {
                1 => SurfaceType::Plane,
                2 => SurfaceType::Cylinder,
                3 => SurfaceType::Cone,
                _ => SurfaceType::Other,
            },
        })
    }

    pub(crate) fn slot_count(&self) -> usize {
        unsafe { pamat_face_slots(self.raw.as_ptr()) }
    }

    pub fn face_ids(&self, slots: Option<Range<usize>>) -> Result<Vec<usize>> {
        extern "C" fn append(context: *mut c_void, id: usize) {
            // The caller owns this vector for the duration of the synchronous traversal.
            unsafe { (*context.cast::<Vec<usize>>()).push(id) }
        }
        let (first, count) = slots.map_or((0, usize::MAX), |r| (r.start, r.len()));
        let mut ids = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_face_ids(
                self.raw.as_ptr(),
                first,
                count,
                append,
                (&mut ids as *mut Vec<usize>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(ids)
    }

    pub fn face_by_normal(&self, direction: [f64; 3]) -> Result<usize> {
        let norm = direction[0].hypot(direction[1]).hypot(direction[2]);
        if !norm.is_finite() || norm == 0. {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Face normal must be finite and nonzero",
            ));
        }
        let normal = direction.map(|x| x / norm);
        let mut count = 0;
        let mut id = 0;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_face_by_normal(
                self.raw.as_ptr(),
                normal.as_ptr(),
                &mut count,
                &mut id,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Self::require_one_face(count)?;
        Ok(id)
    }

    fn require_one_face(count: usize) -> Result<()> {
        match count {
            1 => Ok(()),
            0 => Err(CoreError::new(ErrorCode::NotFound, "No matching face")),
            _ => Err(CoreError::new(
                ErrorCode::AmbiguousFace,
                "Multiple matching faces",
            )),
        }
    }

    pub fn face_frame(&self, id: usize) -> Result<Frame> {
        Self::require_one_face(unsafe { pamat_face_count(self.raw.as_ptr(), id) })?;
        let mut coords = [[0.; 3]; 4];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_face_frame(
                self.raw.as_ptr(),
                id,
                coords.as_mut_ptr().cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        let [origin, u, v, normal] = coords;
        Ok(Frame {
            origin,
            u,
            v,
            normal,
        })
    }

    pub(crate) fn cache_bytes(&self) -> Result<Vec<u8>> {
        extern "C" fn append(ctx: *mut c_void, data: *const u8, len: usize) {
            unsafe { (*ctx.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(data, len)); }
        }
        let mut bytes = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe { pamat_shape_save(self.raw.as_ptr(), append, (&mut bytes as *mut Vec<u8>).cast(), error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(failure(&error)); }
        Ok(bytes)
    }
    pub(crate) fn from_cache(bytes: &[u8]) -> Result<Self> {
        let mut raw = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe { pamat_shape_load(bytes.as_ptr(), bytes.len(), &mut raw, error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(failure(&error)); }
        NonNull::new(raw).map(Self::from_raw).ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Empty cached shape"))
    }

    pub(crate) fn import_solids(bytes: &[u8], step: bool, scale: f64) -> Result<Vec<Self>> {
        Self::read_shapes(bytes,i32::from(step),scale)
    }
    pub(crate) fn read_shapes(bytes: &[u8], format: i32, scale: f64) -> Result<Vec<Self>> {
        extern "C" fn receive(context: *mut c_void, shape: *mut c_void) {
            let shape = Shape::from_raw(NonNull::new(shape).expect("OCCT returned a null imported shape"));
            unsafe { (*context.cast::<Vec<Shape>>()).push(shape); }
        }
        let mut shapes = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_read_solid(bytes.as_ptr(), bytes.len(), format, scale,
                receive, (&mut shapes as *mut Vec<Shape>).cast(), error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(failure(&error)); }
        Ok(shapes)
    }

    pub fn write_step(shapes: &[&Shape]) -> Result<Vec<u8>> {
        extern "C" fn append(context: *mut c_void, data: *const u8, len: usize) {
            // Both pointers are valid for this synchronous call; the writer owns the byte slice.
            unsafe {
                (*context.cast::<Vec<u8>>())
                    .extend_from_slice(std::slice::from_raw_parts(data, len))
            }
        }
        let handles: Vec<_> = shapes.iter().map(|s| s.raw.as_ptr().cast_const()).collect();
        let mut bytes = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_write_step(
                handles.as_ptr(),
                handles.len(),
                append,
                (&mut bytes as *mut Vec<u8>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(bytes)
    }

    pub fn vertices(&self, body: &BodyRef, revision: &str) -> Result<Vec<BodyVertex>> {
        extern "C" fn receive(ctx: *mut c_void, _id: usize, xyz: *const f64) {
            unsafe {
                let output = &mut *ctx.cast::<Vec<[f64; 3]>>();
                output.push([*xyz, *xyz.add(1), *xyz.add(2)]);
            }
        }
        let mut points = Vec::<[f64; 3]>::new();
        let mut error = [0; 1024];
        if unsafe {
            pamat_vertices(
                self.raw.as_ptr(),
                receive,
                (&mut points as *mut Vec<[f64; 3]>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        } != 0
        {
            return Err(failure(&error));
        }
        Ok(points
            .into_iter()
            .enumerate()
            .map(|(vertex_id, position)| BodyVertex {
                vertex: VertexRef {
                    scene_id: body.scene_id.clone(),
                    body_id: body.id.clone(),
                    vertex_id,
                    revision: revision.to_owned(),
                },
                position,
            })
            .collect())
    }

    pub(crate) fn proxy(&self, body: BodyRef, revision: String,
        cache: &mut DisplayMeshCache, cache_budget: usize,
        coil: Option<(&mut i32, usize)>) -> Result<BodyProxy> {
        if cache_budget != 0 && cache.0.is_none() {
            cache.0 = NonNull::new(unsafe { pamat_proxy_cache_new() });
        }
        let vertices = self.vertices(&body, &revision)?;
        extern "C" fn face(
            ctx: *mut c_void,
            id: usize,
            nodes: usize,
            xyz: *const f32,
            normals: *const f32,
            triangles: usize,
            indices: *const u32,
            edge_ids: *const usize,
            edge_count: usize,
        ) {
            // Each slice lives for this callback and is copied into the owned proxy.
            unsafe {
                let p = &mut *ctx.cast::<BodyProxy>();
                let base = (p.positions.len() / 3) as u32;
                p.faces.push(ProxyFace {
                    face_keys: vec![],
                    edge_ids: if edge_count == 0 { vec![] } else { std::slice::from_raw_parts(edge_ids, edge_count).to_vec() },
                    face: FaceRef::Selected {
                        scene_id: p.body.scene_id.clone(),
                        body_id: p.body.id.clone(),
                        face_id: id,
                    },
                    first_triangle: p.triangles.len() / 3,
                    triangle_count: triangles,
                });
                p.positions
                    .extend_from_slice(std::slice::from_raw_parts(xyz, nodes * 3));
                p.normals
                    .extend_from_slice(std::slice::from_raw_parts(normals, nodes * 3));
                p.triangles.extend(
                    std::slice::from_raw_parts(indices, triangles * 3)
                        .iter()
                        .map(|i| base + i),
                );
            }
        }
        extern "C" fn edge(
            ctx: *mut c_void,
            id: usize,
            count: usize,
            xyz: *const f32,
            closed: i32,
        ) {
            unsafe {
                let p = &mut *ctx.cast::<BodyProxy>();
                p.edges.push(ProxyEdge {
                    edge: EdgeRef {
                        scene_id: p.body.scene_id.clone(),
                        body_id: p.body.id.clone(),
                        edge_id: id,
                        boundary:None,
                        revision: p.revision.clone(),
                    },
                    first_point: p.edge_points.len() / 3,
                    point_count: count,
                    closed: closed != 0,
                });
                p.edge_points
                    .extend_from_slice(std::slice::from_raw_parts(xyz, count * 3));
            }
        }
        let mut p = BodyProxy {
            body_number: None,
            surface_number: None,
            kind: self.kind(),
            mesh_name: None,
            regions: None,
            body,
            revision,
            positions: vec![],
            normals: vec![],
            triangles: vec![],
            faces: vec![],
            edge_points: vec![],
            edges: vec![],
            vertices,
        };
        let mut error = [0; 1024];
        let (level, limit) = coil.map_or((std::ptr::null_mut(), 0), |(level, limit)| (level as *mut i32, limit));
        let status = unsafe {
            pamat_proxy(
                self.raw.as_ptr(),
                cache.0.map_or(std::ptr::null_mut(), NonNull::as_ptr),
                cache_budget,
                level,
                limit,
                face,
                edge,
                (&mut p as *mut BodyProxy).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(p)
    }

    pub fn triangle_mesh(&self) -> Result<crate::protocol::TriangleMesh> {
        let mut triangles = Vec::new();
        self.mesh(&mut triangles)?;
        Ok(crate::protocol::TriangleMesh { triangles })
    }

    pub fn mesh(&self, triangles: &mut Vec<[[f64; 3]; 3]>) -> Result<()> {
        self.collect_triangles(triangles, None, None)
    }

    pub(crate) fn collect_triangles(&self, triangles: &mut Vec<[[f64; 3]; 3]>, quality: Option<(f64, f64)>, surfaces: Option<&mut Vec<(usize, [f64; 9])>>) -> Result<()> {
        extern "C" {
            fn pamat_mesh_for_export(
                shape: *const c_void, linear: f64, angular: f64,
                sink: extern "C" fn(*mut c_void, *const f64),
                surface: Option<extern "C" fn(*mut c_void, *const f64)>, context: *mut c_void,
                error: *mut c_char, error_size: usize,
            ) -> i32;
        }
        struct Output<'a> {
            triangles: &'a mut Vec<[[f64; 3]; 3]>,
            surfaces: Option<&'a mut Vec<(usize, [f64; 9])>>,
        }
        extern "C" fn append(context: *mut c_void, xyz: *const f64) {
            unsafe { (*context.cast::<Output>()).triangles.push(*xyz.cast::<[[f64; 3]; 3]>()) }
        }
        extern "C" fn face(context: *mut c_void, data: *const f64) {
            let out = unsafe { &mut *context.cast::<Output>() };
            if let Some(records) = &mut out.surfaces {
                records.push((out.triangles.len(), unsafe { *data.cast::<[f64; 9]>() }));
            }
        }
        let mut error = [0; 1024];
        let status = unsafe {
            let tag = if surfaces.is_some() { Some(face as extern "C" fn(_, _)) } else { None };
            let mut out = Output { triangles, surfaces };
            let context = (&mut out as *mut Output).cast();
            match quality {
                Some((linear, angular)) => pamat_mesh_for_export(self.raw.as_ptr(), linear, angular, append, tag, context, error.as_mut_ptr(), error.len()),
                None => pamat_mesh(self.raw.as_ptr(), append, context, error.as_mut_ptr(), error.len()),
            }
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(())
    }

    pub(crate) fn physical_properties(&self) -> Result<[f64; 7]> {
        let mut output = [0.; 7];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_physical_properties(self.raw.as_ptr(), output.as_mut_ptr(), error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(failure(&error)); }
        Ok(output)
    }

    pub fn volume(&self) -> Result<f64> {
        if !self.is_solid() { return Err(CoreError::new(ErrorCode::InvalidParameter, "An open surface has area but no volume")); }
        let mut output = 0.0;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_volume(
                self.raw.as_ptr(),
                &mut output,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(output)
    }
}

pub(super) struct NativeShape(NonNull<c_void>);
impl NativeShape {
    pub(super) fn as_ptr(&self) -> *mut c_void { self.0.as_ptr() }
}
impl Drop for NativeShape {
    fn drop(&mut self) { unsafe { pamat_shape_free(self.0.as_ptr()) } }
}

// The partition borrows its input shapes. Each materialized result has its own owner.
pub(crate) struct CellPartition<'a> {
    pub(super) raw: NonNull<c_void>,
    pub group_count: usize,
    pub mode: ExtrudeMode,
    inputs: std::marker::PhantomData<&'a Shape>,
}

impl<'a> CellPartition<'a> {
    pub fn new(targets: &[&'a Shape], tools: &'a [Shape], mode: ExtrudeMode) -> Result<Self> {
        Self::build(targets, tools, match mode {
            ExtrudeMode::NewBody => 0,
            ExtrudeMode::Cut => 1,
            ExtrudeMode::Join => 2,
            ExtrudeMode::Intersect => 3,
            ExtrudeMode::Auto => 4,
        })
    }

    pub(crate) fn pattern_join(target: &'a Shape, copies: &'a [Shape]) -> Result<Self> {
        const PAMAT_PATTERN_JOIN: i32 = 5;
        Self::build(&[target], copies, PAMAT_PATTERN_JOIN)
    }

    fn build(targets: &[&'a Shape], tools: &'a [Shape], mode: i32) -> Result<Self> {
        let handles = |s: &Shape| s.raw.as_ptr().cast_const();
        let bodies: Vec<_> = targets.iter().map(|s| handles(s)).collect();
        let tools: Vec<_> = tools.iter().map(handles).collect();
        let mut raw = std::ptr::null_mut();
        let mut group_count = 0;
        let mut resolved_mode = 0;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_partition(
                bodies.as_ptr(),
                bodies.len(),
                tools.as_ptr(),
                tools.len(),
                mode,
                &mut raw,
                &mut group_count,
                &mut resolved_mode,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(Self {
            raw: NonNull::new(raw).expect("successful partition"),
            group_count,
            mode: match resolved_mode {
                0 => ExtrudeMode::NewBody,
                1 => ExtrudeMode::Cut,
                2 => ExtrudeMode::Join,
                3 => ExtrudeMode::Intersect,
                _ => unreachable!("native partition returned an unresolved mode"),
            },
            inputs: std::marker::PhantomData,
        })
    }

    pub(crate) fn pattern_join_order(&self, first: &Shape, seed: &Shape) -> bool {
        extern "C" {
            fn pamat_pattern_join_order(partition: *const c_void, first: *const c_void, seed: *const c_void) -> i32;
        }
        unsafe { pamat_pattern_join_order(self.raw.as_ptr(), first.raw.as_ptr(), seed.raw.as_ptr()) != 0 }
    }

    pub fn members(&self, group: usize) -> (&[usize], &[usize]) {
        assert!(group < self.group_count);
        let info = unsafe { pamat_partition_group(self.raw.as_ptr(), group) };
        // Empty C++ vectors may have a null data pointer; both lists live with self.
        let targets = if info.target_count == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(info.targets, info.target_count) }
        };
        let tools = unsafe { std::slice::from_raw_parts(info.tools, info.tool_count) };
        (targets, tools)
    }

    pub fn result(&mut self, group: usize, survivor: usize) -> Result<(Vec<Shape>, bool)> {
        extern "C" fn append(context: *mut c_void, raw: *mut c_void) {
            // The native sink transfers one validated shape at a time to this vector.
            unsafe {
                (*context.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        assert!(group < self.group_count);
        let mut shapes = Vec::<Shape>::new();
        let mut changed = 0;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_partition_result(
                self.raw.as_ptr(),
                group,
                survivor,
                append,
                (&mut shapes as *mut Vec<Shape>).cast(),
                &mut changed,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok((shapes, changed != 0))
    }
}

impl Drop for CellPartition<'_> {
    fn drop(&mut self) {
        unsafe { pamat_partition_free(self.raw.as_ptr()) }
    }
}
