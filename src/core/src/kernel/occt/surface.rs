use super::*;
use crate::protocol::{BodyKind, FitDiagnostics, GuideDraft, GuidePanel, PatchIssue, SurfaceNet, SurfaceNetInfo, SurfaceProperties};

#[repr(i32)]
pub(crate) enum SheetOp {
    Patch,
    Net,
    Extrude,
    Revolve,
    Sweep,
    Loft,
    Stitch,
    Unstitch,
    Reverse,
    Cut,
    Trim,
    Extend,
    Edit,
    RemainingFaces,
    SelectedFaces,
    FitFlat,
    FitCurved,
    FitNetwork,
    FitGuide,
    SweepDraft,
}

#[derive(Default)]
pub(crate) struct SheetBuilder<'a> {
    pub sweep: Option<SweepOptions>,
    pub extrusion: Option<PrismOptions<'a>>,
    pub bodies: Vec<Shape>,
    pub edges: Vec<Shape>,
    pub paths: Vec<i32>,
    pub slots: Vec<usize>,
    pub params: Vec<f64>,
}

// Opaque OCCT data for a single preview. C++ initializes the handle
// inside pamat_sheet and releases it even when a later update fails.
pub(crate) struct GuideCache(*mut c_void);
impl Default for GuideCache {
    fn default() -> Self { Self(std::ptr::null_mut()) }
}
impl Drop for GuideCache {
    fn drop(&mut self) {
        unsafe { pamat_guide_cache_free(self.0) };
    }
}

// All slices are borrowed only during pamat_sheet. The result sink owns every output.
#[repr(C)]
struct Inputs {
    sweep: *const SweepOptions,
    extrusion: *const c_void,
    bodies: *const *mut c_void,
    body_count: usize,
    edges: *const *mut c_void,
    paths: *const i32,
    path_count: usize,
    slots: *const usize,
    slot_count: usize,
    values: *const f64,
    count: usize,
    extend_handle: *mut f64,
    extend_context: *mut c_void,
    extend_edge: extern "C" fn(*mut c_void, usize, bool),
    max_point_error: *mut f64,
    fit_context: *mut c_void,
    fit_sink: extern "C" fn(*mut c_void, i32, *const [f64; 3], usize),
    guide_cache: *mut *mut c_void,
    guide_context: *mut c_void,
    panel_sink: extern "C" fn(*mut c_void, u32, bool, *const [f32; 3], *const [f32; 3], usize),
    span_sink: extern "C" fn(*mut c_void, usize, usize, *const [f64; 3], usize),
    validate: bool,
    send_all: bool,
    sweep_context: *mut c_void,
    sweep_fault: extern "C" fn(*mut c_void, usize, usize),
    patch_context: *mut c_void,
    patch_issue: extern "C" fn(*mut c_void, i32, *const usize, usize, *const [f64; 3], *const [f64; 3]),
}

extern "C" {
    fn pamat_guide_cache_free(handle: *mut c_void);
    fn pamat_is_solid(shape: *const c_void) -> bool;
    fn pamat_sheet_orientation(
        bodies: *const *mut c_void,
        count: usize,
        precision: f64,
        reference: usize,
        flips: *mut u8,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_sheet_properties(
        shape: *const c_void,
        area: *mut f64,
        edges: *mut usize,
        faces: *mut usize,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_sheet(
        op: i32,
        input: *const Inputs,
        sink: extern "C" fn(*mut c_void, *mut c_void),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_control_net(
        shape: *const c_void,
        slot: usize,
        sink: extern "C" fn(*mut c_void, *const f64, usize),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_boundary(
        shape: *const c_void,
        slot: usize,
        index: *mut usize,
        code: *mut i32,
        error: *mut c_char,
        size: usize,
    ) -> i32;
}

impl SheetBuilder<'_> {
    pub fn orientation(&self, reference: usize, precision: f64) -> Result<Vec<u8>> {
        let bodies: Vec<_> = self.bodies.iter().map(|shape| shape.raw.as_ptr()).collect();
        let mut flips = vec![0; bodies.len()];
        let mut err = [0; 1024];
        let status = unsafe {
            pamat_sheet_orientation(
                bodies.as_ptr(), bodies.len(), precision, reference, flips.as_mut_ptr(),
                err.as_mut_ptr(), err.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &err));
        }
        Ok(flips)
    }


    pub fn build(&self, op: SheetOp) -> Result<Vec<Shape>> {
        self.build_with_outputs(op, None, None, None)
    }

    pub fn build_with_outputs(
        &self,
        op: SheetOp,
        extension: Option<(&mut [f64; 6], &mut Vec<usize>)>,
        max_point_error: Option<&mut f64>,
        diagnostics: Option<&mut Option<FitDiagnostics>>,
    ) -> Result<Vec<Shape>> {
        self.build_with_guides(op, extension, max_point_error, diagnostics, None)
    }

    pub fn build_with_guides(
        &self,
        op: SheetOp,
        extension: Option<(&mut [f64; 6], &mut Vec<usize>)>,
        max_point_error: Option<&mut f64>,
        mut diagnostics: Option<&mut Option<FitDiagnostics>>,
        guides: Option<(&mut GuideCache, &mut GuideDraft, bool)>,
    ) -> Result<Vec<Shape>> {
        extern "C" fn receive_panel(ctx: *mut c_void, id: u32, rebuilt: bool, points: *const [f32; 3],
                                   normals: *const [f32; 3], count: usize) {
            let draft = unsafe { &mut *ctx.cast::<GuideDraft>() };
            let copy = |p| if count==0 { vec![] } else { unsafe { std::slice::from_raw_parts(p, count) }.to_vec() };
            draft.rebuilt += usize::from(rebuilt);
            draft.panels.push(GuidePanel { id, positions: copy(points), normals: copy(normals) });
        }
        extern "C" fn receive_span(ctx: *mut c_void, path: usize, segment: usize, points: *const [f64; 3], count: usize) {
            let draft = unsafe { &mut *ctx.cast::<GuideDraft>() };
            let positions = unsafe { std::slice::from_raw_parts(points, count) }.to_vec();
            draft.adjusted_spans.push(crate::protocol::GuideSpan { line: path.checked_sub(1), segment, positions });
        }
        let (guide_cache, guide_context, validate, send_all) = match guides {
            Some((cache, output, all)) => (&mut cache.0 as *mut _, (output as *mut GuideDraft).cast(), output.validated, all),
            None => (std::ptr::null_mut(), std::ptr::null_mut(), true, false),
        };
        extern "C" fn receive_fit(ctx: *mut c_void, kind: i32, points: *const [f64; 3], count: usize) {
            // The native sink borrows both buffers during this call only.
            let output = unsafe { &mut *ctx.cast::<Option<FitDiagnostics>>() }.get_or_insert_with(FitDiagnostics::default);
            let positions = unsafe { std::slice::from_raw_parts(points, count) };
            match kind {
                0 => output.rejected_triangles.extend_from_slice(positions),
                1 => output.tight_bend_triangles.extend_from_slice(positions),
                2 => output.collapse_points.extend_from_slice(positions),
                3 => output.intersections.push(positions.to_vec()),
                4 => output.reversed_triangles.extend_from_slice(positions),
                _ => {}
            }
        }

        extern "C" fn receive(ctx: *mut c_void, raw: *mut c_void) {
            unsafe {
                (*ctx.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        let edges: Vec<_> = self.edges.iter().map(|s| s.raw.as_ptr()).collect();
        let bodies: Vec<_> = self.bodies.iter().map(|s| s.raw.as_ptr()).collect();
        extern "C" fn sweep_fault(ctx: *mut c_void, body: usize, face: usize) {
            // The checker reports faults synchronously after its workers join.
            unsafe { (*ctx.cast::<Vec<[usize; 2]>>()).push([body, face]) };
        }
        // Mirrors PatchFault. The native callback borrows all data for this call only.
        extern "C" fn patch_issue(ctx: *mut c_void, kind: i32, ids: *const usize, count: usize,
                                  start: *const [f64; 3], end: *const [f64; 3]) {
            let edges = unsafe { std::slice::from_raw_parts(ids, count) }.to_vec();
            let issue = match kind {
                0 | 1 => {
                    let (from, to) = unsafe { (*start, *end) };
                    let distance_mm = from.iter().zip(to).map(|(a, b)| (a-b).powi(2)).sum::<f64>().sqrt();
                    PatchIssue::Gap { edges, from, to, distance_mm, candidate: kind == 1 }
                }
                2 => PatchIssue::Branch { edges, at: unsafe { *start } },
                3 => PatchIssue::OpenEnd { edges, at: unsafe { *start } },
                4 => PatchIssue::SeparateLoop { edges },
                5 => PatchIssue::Support { edges },
                6 => PatchIssue::Continuity { edges },
                _ => return,
            };
            unsafe { (*ctx.cast::<Vec<PatchIssue>>()).push(issue) };
        }
        extern "C" fn extend_edge(ctx: *mut c_void, id: usize, failed: bool) {
            // Callback is synchronous and runs on the engine thread.
            let (selected, missed) = unsafe { &mut *ctx.cast::<(Vec<usize>, Vec<usize>)>() };
            if failed { missed.push(id); } else { selected.push(id); }
        }
        let mut extension_edges = (Vec::<usize>::new(), Vec::<usize>::new());
        let (extend_handle, resolved) = match extension {
            Some((h, ids)) => (h.as_mut_ptr(), Some(ids)),
            None => (std::ptr::null_mut(), None),
        };
        let mut patch_issues = Vec::<PatchIssue>::new();
        let mut faults = Vec::<[usize; 2]>::new();
        let draft = matches!(op, SheetOp::SweepDraft);
        let input = Inputs {
            sweep: self.sweep.as_ref().map_or(std::ptr::null(), std::ptr::from_ref),
            extrusion: self.extrusion.as_ref().map_or(std::ptr::null(), |p| std::ptr::from_ref(p).cast()),
            bodies: bodies.as_ptr(),
            body_count: bodies.len(),
            edges: edges.as_ptr(),
            paths: self.paths.as_ptr(),
            path_count: self.paths.len(),
            slots: self.slots.as_ptr(),
            slot_count: self.slots.len(),
            values: self.params.as_ptr(),
            count: self.params.len(),
            fit_context: diagnostics.as_deref_mut().map_or(std::ptr::null_mut(), |d| std::ptr::from_mut(d).cast()),
            fit_sink: receive_fit,
            sweep_context: std::ptr::from_mut(&mut faults).cast(),
            sweep_fault,
            patch_context: std::ptr::from_mut(&mut patch_issues).cast(),
            patch_issue,
            guide_cache, guide_context, validate: validate && !draft, send_all, panel_sink: receive_panel, span_sink: receive_span,
            max_point_error: max_point_error.map_or(std::ptr::null_mut(), std::ptr::from_mut),
            extend_handle,
            extend_context: std::ptr::from_mut(&mut extension_edges).cast(),
            extend_edge,
        };
        let mut err = [0; 1024];
        let mut shapes = Vec::new();
        let status = unsafe {
            pamat_sheet(
                if draft { SheetOp::Sweep as i32 } else { op as i32 },
                &input,
                receive,
                (&mut shapes as *mut Vec<Shape>).cast(),
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if status != 0 {
            let mut error = extrusion_failure(status, &err);
            if !extension_edges.1.is_empty() { error.extend_edges = Some(extension_edges.1); }
            error.patch_issues = (!patch_issues.is_empty()).then_some(patch_issues);
            error.sweep_faces = (!faults.is_empty()).then_some(faults);
            error.fit_diagnostics = diagnostics.and_then(Option::take).map(Box::new);
            return Err(error);
        }
        if let Some(edges) = resolved { *edges = extension_edges.0; }
        Ok(shapes)
    }
}
impl Shape {
    pub(crate) fn is_solid(&self) -> bool {
        unsafe { pamat_is_solid(self.raw.as_ptr()) }
    }
    pub(crate) fn kind(&self) -> BodyKind {
        if self.is_solid() {
            BodyKind::Solid
        } else {
            BodyKind::Surface
        }
    }
    pub(crate) fn surface_properties(&self) -> Result<SurfaceProperties> {
        let mut p = SurfaceProperties {
            area_mm2: 0.,
            free_edges: 0,
            faces: 0,
        };
        let mut err = [0; 1024];
        let status = unsafe {
            pamat_sheet_properties(
                self.raw.as_ptr(),
                &mut p.area_mm2,
                &mut p.free_edges,
                &mut p.faces,
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &err));
        }
        Ok(p)
    }
    pub(crate) fn boundary(&self, slot: usize, edge: &mut usize, code: &mut i32) -> Result<()> {
        let mut err = [0; 1024];
        let status = unsafe {
            pamat_boundary(
                self.raw.as_ptr(),
                slot,
                edge,
                code,
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &err));
        }
        Ok(())
    }
    pub(crate) fn control_net(&self, slot: usize) -> Result<SurfaceNetInfo> {
        extern "C" fn receive(ctx: *mut c_void, data: *const f64, len: usize) {
            unsafe {
                (*ctx.cast::<Vec<f64>>()).extend_from_slice(std::slice::from_raw_parts(data, len));
            }
        }
        let mut a: Vec<f64> = vec![];
        let mut err = [0; 1024];
        let status = unsafe {
            pamat_control_net(
                self.raw.as_ptr(),
                slot,
                receive,
                (&mut a as *mut Vec<f64>).cast(),
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &err));
        }
        let u = a[0] as usize;
        let v = a[1] as usize;
        let split = 8 + a[6] as usize;
        let end = split + a[7] as usize;
        let mut net = SurfaceNet {
            u,
            v,
            degree_u: a[2] as usize,
            degree_v: a[3] as usize,
            periodic_u: Some(a[4] != 0.),
            periodic_v: Some(a[5] != 0.),
            knots_u: Some(a[8..split].to_vec()),
            knots_v: Some(a[split..end].to_vec()),
            poles: vec![],
            weights: None,
        };
        let mut weights = vec![];
        let mut locked = vec![];
        let mut inactive = vec![];
        let mut normals = vec![];
        for (i, p) in a[end..].chunks_exact(8).enumerate() {
            normals.push([p[5], p[6], p[7]]);
            net.poles.push([p[0], p[1], p[2]]);
            weights.push(p[3]);
            if p[4] != 0. {
                locked.push(i);
            }
            if p[4] == 2. {
                inactive.push(i);
            }
        }
        net.weights = Some(weights);
        Ok(SurfaceNetInfo {
            normals,
            net,
            locked,
            inactive,
            layout: format!("{:?}", &a[..end]),
        })
    }
}
