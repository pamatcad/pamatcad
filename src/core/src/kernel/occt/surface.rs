use super::*;
use crate::protocol::{BodyKind, SurfaceNet, SurfaceNetInfo, SurfaceProperties};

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
}

#[derive(Default)]
pub(crate) struct SheetBuilder<'a> {
    pub extrusion: Option<PrismOptions<'a>>,
    pub bodies: Vec<Shape>,
    pub edges: Vec<Shape>,
    pub paths: Vec<i32>,
    pub slots: Vec<usize>,
    pub params: Vec<f64>,
}

// All slices are borrowed only during pamat_sheet. The result sink owns every output.
#[repr(C)]
struct Inputs {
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
}

extern "C" {
    fn pamat_is_solid(shape: *const c_void) -> bool;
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
    pub fn build(&self, op: SheetOp) -> Result<Vec<Shape>> {
        self.build_with_handle(op, None)
    }

    pub fn build_with_handle(&self, op: SheetOp, handle: Option<&mut [f64; 6]>) -> Result<Vec<Shape>> {
        extern "C" fn receive(ctx: *mut c_void, raw: *mut c_void) {
            unsafe {
                (*ctx.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        let edges: Vec<_> = self.edges.iter().map(|s| s.raw.as_ptr()).collect();
        let bodies: Vec<_> = self.bodies.iter().map(|s| s.raw.as_ptr()).collect();
        let input = Inputs {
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
            extend_handle: handle.map_or(std::ptr::null_mut(), |h| h.as_mut_ptr()),
        };
        let mut err = [0; 1024];
        let mut shapes = Vec::new();
        let status = unsafe {
            pamat_sheet(
                op as i32,
                &input,
                receive,
                (&mut shapes as *mut Vec<Shape>).cast(),
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &err));
        }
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
        for (i, p) in a[end..].chunks_exact(5).enumerate() {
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
            net,
            locked,
            inactive,
            layout: format!("{:?}", &a[..end]),
        })
    }
}
