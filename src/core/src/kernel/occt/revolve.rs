use super::*;
use crate::protocol::AxisGeometry;
extern "C" {
    fn pamat_revolve_profiles(
        profiles: *const *const c_void, count: usize, origin: *const f64, direction: *const f64,
        first: f64, second: f64, double_sided: i32,
        sink: extern "C" fn(*mut c_void, *mut c_void, *const usize, *const usize, usize),
        context: *mut c_void, error: *mut c_char, size: usize,
    ) -> i32;
    fn pamat_revolve(
        profile: *const c_void,
        origin: *const f64,
        direction: *const f64,
        first: f64,
        second: f64,
        double_sided: i32,
        output: *mut *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_planar_profile(body: *const c_void, slot: usize, output: *mut *mut c_void,
                            error: *mut c_char, size: usize) -> i32;
    fn pamat_revolve_boundary(
        body: *const c_void,
        slot: usize,
        sink: extern "C" fn(*mut c_void, *mut c_void),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_revolve_contact(
        profile: *const c_void,
        origin: *const f64,
        direction: *const f64,
        target: *const c_void,
        slot: usize,
        angle: *mut f64,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_revolve_overlap(
        a: *const c_void,
        b: *const c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_revolve_edge_axis(
        body: *const c_void,
        edge: usize,
        slots: *const usize,
        count: usize,
        geometry: *mut f64,
        sink: extern "C" fn(*mut c_void, usize),
        context: *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
}
impl Shape {
    pub(crate) fn revolve_profiles(
        profiles: &[&Shape], axis: &AxisGeometry, first: f64, second: f64, double: bool,
    ) -> Result<Vec<Self>> {
        if let [profile] = profiles {
            let mut shape = profile.revolve(axis, first, second, double)?;
            shape.record_profile(0);
            return Ok(vec![shape]);
        }
        let handles: Vec<_> = profiles.iter().map(|p| p.raw.as_ptr().cast_const()).collect();
        let mut shapes = Vec::<Shape>::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve_profiles(handles.as_ptr(), handles.len(), axis.origin.as_ptr(), axis.direction.as_ptr(),
                first.to_radians(), second.to_radians(), double as i32, Self::receive_profile_shape,
                (&mut shapes as *mut Vec<Shape>).cast(), error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        Ok(shapes)
    }
    pub(crate) fn revolve(
        &self,
        axis: &AxisGeometry,
        first: f64,
        second: f64,
        double: bool,
    ) -> Result<Self> {
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve(
                self.raw.as_ptr(),
                axis.origin.as_ptr(),
                axis.direction.as_ptr(),
                first.to_radians(),
                second.to_radians(),
                double as i32,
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
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Revolve returned no shape"))
    }
    pub(crate) fn planar_profile(&self, slot: usize) -> Result<Self> {
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe { pamat_planar_profile(self.raw.as_ptr(), slot, &mut output, error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        NonNull::new(output).map(Self::from_raw)
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Missing planar profile"))
    }
    pub(crate) fn revolve_boundary(&self, slot: Option<usize>) -> Result<Vec<Shape>> {
        extern "C" fn receive(ctx: *mut c_void, raw: *mut c_void) {
            unsafe { (*ctx.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap())) }
        }
        let mut edges = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve_boundary(
                self.raw.as_ptr(),
                slot.unwrap_or(usize::MAX),
                receive,
                (&mut edges as *mut Vec<Shape>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        if edges.is_empty() {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "The selected face has no boundary curves"));
        }
        Ok(edges)
    }
    pub(crate) fn revolve_contact(
        &self,
        axis: &AxisGeometry,
        target: &Shape,
        slot: Option<usize>,
    ) -> Result<f64> {
        let mut angle = 0.;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve_contact(
                self.raw.as_ptr(),
                axis.origin.as_ptr(),
                axis.direction.as_ptr(),
                target.raw.as_ptr(),
                slot.unwrap_or(usize::MAX),
                &mut angle,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(angle.to_degrees())
    }
    pub(crate) fn reject_revolve_overlap(&self, other: &Shape) -> Result<()> {
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve_overlap(
                self.raw.as_ptr(),
                other.raw.as_ptr(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            Err(extrusion_failure(status, &error))
        } else {
            Ok(())
        }
    }
    pub(crate) fn revolve_edge_axis(
        &self,
        edge: usize,
        slots: &[usize],
    ) -> Result<(AxisGeometry, Vec<usize>)> {
        extern "C" fn sink(context: *mut c_void, slot: usize) {
            unsafe { &mut *context.cast::<Vec<usize>>() }.push(slot);
        }
        let mut faces = Vec::new();
        let mut geometry = [0.; 6];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_revolve_edge_axis(
                self.raw.as_ptr(),
                edge,
                slots.as_ptr(),
                slots.len(),
                geometry.as_mut_ptr(),
                sink,
                (&mut faces as *mut Vec<usize>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok((
            AxisGeometry {
                origin: geometry[..3].try_into().unwrap(),
                direction: geometry[3..].try_into().unwrap(),
            },
            faces,
        ))
    }
}
