use super::*;

impl Shape {
    pub(crate) fn offset_face(&self, slots: &[usize], distance: f64) -> Result<Self> {
        extern "C" {
            fn pamat_offset_face(body: *const c_void, slots: *const usize, count: usize, distance: f64,
                output: *mut *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe { pamat_offset_face(self.raw.as_ptr(), slots.as_ptr(), slots.len(), distance,
            &mut output, error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        NonNull::new(output).map(Self::from_raw).ok_or_else(||
            CoreError::new(ErrorCode::KernelFailure, "Offset Face returned no solid"))
    }
}
