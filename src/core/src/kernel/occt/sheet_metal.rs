use super::*;
use crate::protocol::FlatPattern;

// Keep this layout in sync with SheetChange in native/occt/sheet_metal.cpp.
// Distances use mm, angles use radians. The first four fields form the local frame.
#[repr(C)]
#[derive(Default, Clone)]
pub(crate) struct SheetChange {
    pub origin: [f64; 3],
    pub span: [f64; 3],
    pub outward: [f64; 3],
    pub normal: [f64; 3],
    pub thickness: f64,
    pub radius: f64,
    pub angle: f64,
    pub leg: f64,
    pub allowance: f64,
    pub flat: f64,
    pub fold: f64,
    pub trim: f64,
    pub left: f64,
    pub right: f64,
    pub relief_width: f64,
    pub relief_depth: f64,
    pub round: f64,
    pub trim_start: f64,
    pub trim_end: f64,
    // At shared corners: tangent intersection inset, leg root and tip extensions, radius × cot(half angle).
    pub miter_start: [f64; 4],
    pub miter_end: [f64; 4],
    pub corner_extension: f64,
    pub miter_stage: f64,
    // Outward extension at each end from centerline to moving tangent.
    pub fold_shift: [f64; 2],
    pub partial: [f64; 2],
    pub parent: f64,
}

impl Shape {
    pub(crate) fn sheet_profile(
        source: Option<&Self>,
        frame: [[f64; 3]; 3],
        kind: i32,
        width: f64,
        height: f64,
        radius: f64,
    ) -> Result<Self> {
        unsafe extern "C" {
            fn pamat_sheet_profile(
                source: *const c_void,
                frame: *const f64,
                kind: i32,
                width: f64,
                height: f64,
                radius: f64,
                output: *mut *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_sheet_profile(
                source.map_or(std::ptr::null(), |s| s.raw.as_ptr()),
                frame.as_ptr().cast(),
                kind,
                width,
                height,
                radius,
                &mut output,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        NonNull::new(output)
            .map(Self::from_raw)
            .ok_or_else(|| failure(&error))
    }

    pub(crate) fn sheet_change(&self, tool: Option<&Shape>, data: &SheetChange) -> Result<Shape> {
        self.sheet_operation(tool, data, &[])
    }

    pub(crate) fn sheet_cut(
        &self,
        tool: &Shape,
        data: &SheetChange,
        panels: &[SheetChange],
    ) -> Result<Shape> {
        self.sheet_operation(Some(tool), data, panels)
    }

    fn sheet_operation(
        &self,
        tool: Option<&Shape>,
        data: &SheetChange,
        panels: &[SheetChange],
    ) -> Result<Shape> {
        unsafe extern "C" {
            fn pamat_sheet_change(
                input: *const c_void,
                tool: *const c_void,
                data: *const SheetChange,
                panels: *const SheetChange,
                count: usize,
                collision: *mut f64,
                output: *mut *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let mut collision = [f64::NAN; 6];
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_sheet_change(
                self.raw.as_ptr(),
                tool.map_or(std::ptr::null(), |s| s.raw.as_ptr()),
                data,
                panels.as_ptr(),
                panels.len(),
                collision.as_mut_ptr(),
                &mut output,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            let mut issue = extrusion_failure(status, &error);
            if collision.iter().all(|v| v.is_finite()) {
                // Trace the twelve edges of the intersection bounds with one polyline.
                issue.highlight = Some(
                    [0, 1, 3, 2, 0, 4, 5, 7, 6, 4, 5, 1, 3, 7, 6, 2]
                        .into_iter()
                        .map(|bits: usize| {
                            std::array::from_fn(|i| collision[i + 3 * ((bits >> i) & 1)])
                        })
                        .collect(),
                );
            }
            return Err(issue);
        }
        NonNull::new(output)
            .map(Self::from_raw)
            .ok_or_else(|| failure(&error))
    }

    pub(crate) fn sheet_contours(&self, frame: Frame, pattern: &mut FlatPattern) -> Result<()> {
        unsafe extern "C" {
            fn pamat_sheet_contours(
                input: *const c_void,
                axes: *const [f64; 3],
                tolerance: f64,
                receive: extern "C" fn(*mut c_void, i32, f64, f64, f64),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn receive(context: *mut c_void, kind: i32, x: f64, y: f64, r: f64) {
            let pattern = unsafe { &mut *context.cast::<FlatPattern>() };
            if kind == 2 || kind == 3 {
                pattern.circular_outline |= kind == 3;
                pattern.circles.push([x, y, r]);
                return;
            }
            if kind == 4 {
                pattern.edges.push(crate::protocol::SheetEdge {
                    start: [x, y, 0.],
                    end: [x, y, 0.],
                });
                return;
            }
            if kind == 5 {
                if let Some(edge) = pattern.edges.last_mut() {
                    edge.end = [x, y, 0.];
                }
                return;
            }
            if kind == 1 {
                pattern.contours.push(Vec::new());
            }
            if let Some(points) = pattern.contours.last_mut() {
                points.push([x, y]);
            }
        }
        let axes = [frame.origin, frame.u, frame.v, frame.normal];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_sheet_contours(
                self.raw.as_ptr(),
                axes.as_ptr(),
                0.01,
                receive,
                (pattern as *mut FlatPattern).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(())
    }
}
