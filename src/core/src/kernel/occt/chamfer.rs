use super::*;

impl Shape {
    pub(crate) fn chamfer(&self, ids: &[usize], sides: &[usize], mode: i32, first: f64, second: f64, selected_only: bool,
        source_keys: &std::collections::BTreeMap<usize, String>) -> Result<Self> {
        extern "C" {
            fn pamat_chamfer(body: *const c_void, ids: *const usize, sides: *const usize, count: usize,
                mode: i32, first: f64, second: f64, selected_only: i32, output: *mut *mut c_void,
                generated: extern "C" fn(*mut c_void, usize, i32, *const usize, usize),
                context: *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        extern "C" fn generated(context: *mut c_void, slot: usize, corner: i32, supports: *const usize, count: usize) {
            let origins = unsafe { &mut *context.cast::<Vec<(usize, bool, Vec<usize>)>>() };
            let supports = if count == 0 { vec![] }
                else { unsafe { std::slice::from_raw_parts(supports, count) }.to_vec() };
            origins.push((slot, corner != 0, supports));
        }

        let mut origins: Vec<(usize, bool, Vec<usize>)> = vec![];
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe { pamat_chamfer(self.raw.as_ptr(), ids.as_ptr(), sides.as_ptr(), ids.len(),
            mode, first, second, selected_only as i32, &mut output, generated, (&mut origins as *mut Vec<_>).cast(),
            error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        let mut shape = NonNull::new(output).map(Self::from_raw)
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Chamfer returned no shape"))?;
        for (slot, corner, supports) in origins {
            let mut keys = supports.into_iter().map(|source| source_keys.get(&source).cloned()
                .ok_or_else(|| CoreError::new(ErrorCode::InvalidState, "Chamfer lost a supporting face")))
                .collect::<Result<Vec<_>>>()?;
            keys.sort();
            keys.dedup();
            shape.chamfer_faces.push((slot, corner, keys));
        }
        shape.chamfer_faces.sort();
        shape.chamfer_faces.dedup();
        Ok(shape)
    }
}
