use super::*;

impl Shape {
    pub(crate) fn fillet_edge(&self, id: usize, slots: &[usize]) -> Result<(usize, Vec<usize>)> {
        extern "C" {
            fn pamat_fillet_edge(body: *const c_void, id: usize, slots: *const usize, count: usize,
                resolved: *mut usize, sink: extern "C" fn(*mut c_void, usize), context: *mut c_void,
                error: *mut c_char, size: usize) -> i32;
        }
        extern "C" fn sink(ctx: *mut c_void, slot: usize) {
            unsafe { &mut *ctx.cast::<Vec<usize>>() }.push(slot);
        }
        let mut resolved = 0;
        let mut supports = vec![];
        let mut error = [0; 1024];
        let status = unsafe { pamat_fillet_edge(self.raw.as_ptr(), id, slots.as_ptr(), slots.len(),
            &mut resolved, sink, (&mut supports as *mut Vec<usize>).cast(), error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        Ok((resolved, supports))
    }

    pub(crate) fn fillet(&self, ids: &[usize], radius: f64, source_keys: &std::collections::BTreeMap<usize, String>) -> Result<Self> {
        extern "C" {
            fn pamat_fillet(body: *const c_void, ids: *const usize, count: usize, radius: f64,
                output: *mut *mut c_void, generated: extern "C" fn(*mut c_void, usize, i32, *const usize, usize),
                context: *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        extern "C" fn generated(ctx: *mut c_void, slot: usize, corner: i32, supports: *const usize, count: usize) {
            let origins = unsafe { &mut *ctx.cast::<Vec<(usize, bool, Vec<usize>)>>() };
            origins.push((slot, corner != 0, if count == 0 { vec![] } else { unsafe { std::slice::from_raw_parts(supports, count) }.to_vec() }));
        }
        let mut output = std::ptr::null_mut();
        let mut origins: Vec<(usize, bool, Vec<usize>)> = vec![];
        let mut error = [0; 1024];
        let status = unsafe { pamat_fillet(self.raw.as_ptr(), ids.as_ptr(), ids.len(), radius, &mut output,
            generated, (&mut origins as *mut Vec<_>).cast(), error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        let mut shape = NonNull::new(output).map(Self::from_raw)
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Fillet returned no shape"))?;
        for (slot, corner, supports) in origins {
            let mut keys = supports.into_iter().map(|s| source_keys.get(&s).cloned()
                .ok_or_else(|| CoreError::new(ErrorCode::InvalidState, "Fillet lost a supporting face")))
                .collect::<Result<Vec<_>>>()?;
            keys.sort(); keys.dedup();
            shape.fillet_faces.push((slot, corner, keys));
        }
        shape.fillet_faces.sort(); shape.fillet_faces.dedup();
        Ok(shape)
    }
}
