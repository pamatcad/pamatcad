use super::*;
use crate::protocol::PlaneFrame;

pub(crate) enum SplitTool<'a> {
    Plane(PlaneFrame),
    Face(&'a Shape, usize),
}

#[repr(C)]
struct NativeTool {
    body: *const c_void,
    slot: usize,
    origin: [f64; 3],
    normal: [f64; 3],
}

impl Shape {
    pub(crate) fn split_body(&self, tools: &[SplitTool<'_>]) -> Result<Vec<Self>> {
        extern "C" {
            fn pamat_split_body(body: *const c_void, tools: *const NativeTool, count: usize,
                sink: extern "C" fn(*mut c_void, *mut c_void), context: *mut c_void,
                error: *mut c_char, size: usize) -> i32;
        }
        extern "C" fn receive(context: *mut c_void, raw: *mut c_void) {
            // The native sink transfers ownership of each result.
            unsafe {
                (*context.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        let native: Vec<_> = tools.iter().map(|tool| match tool {
            SplitTool::Plane(frame) => NativeTool {
                body: std::ptr::null(), slot: 0, origin: frame.origin, normal: frame.normal,
            },
            SplitTool::Face(shape, slot) => NativeTool {
                body: shape.raw.as_ptr(), slot: *slot, origin: [0.; 3], normal: [0.; 3],
            },
        }).collect();
        let mut results = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe { pamat_split_body(self.raw.as_ptr(), native.as_ptr(), native.len(),
            receive, (&mut results as *mut Vec<Shape>).cast(), error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        Ok(results)
    }
}
