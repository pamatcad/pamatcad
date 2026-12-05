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

    pub(crate) fn fillet(&self, ids: &[usize], radii: &[f64], points: &[f64], transition: f64,
        parameters: &crate::protocol::FilletParameters, source_keys: &std::collections::BTreeMap<usize, String>)
        -> Result<(Self, Vec<crate::protocol::FilletChain>)> {
        use crate::protocol::{FilletChain, FilletChainEdge, FilletRadiusType};
        extern "C" {
            fn pamat_fillet(body: *const c_void, ids: *const usize, radii: *const f64, count: usize,
                mode: i32, points: *const f64, point_count: usize, smoothing: f64, reverse: i32, every_edge: i32, transition: f64,
                names: *const *const c_char, name_count: usize,
                output: *mut *mut c_void, generated: extern "C" fn(*mut c_void, usize, i32, *const usize, usize),
                context: *mut c_void, chain: extern "C" fn(*mut c_void, usize, i32, usize, i32, f64),
                chain_context: *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        extern "C" fn generated(ctx: *mut c_void, slot: usize, corner: i32, supports: *const usize, count: usize) {
            let origins = unsafe { &mut *ctx.cast::<Vec<(usize, bool, Vec<usize>)>>() };
            origins.push((slot, corner != 0, if count == 0 { vec![] } else { unsafe { std::slice::from_raw_parts(supports, count) }.to_vec() }));
        }
        extern "C" fn chain(ctx: *mut c_void, index: usize, closed: i32, edge: usize, reversed: i32, length: f64) {
            let chains = unsafe { &mut *ctx.cast::<Vec<FilletChain>>() };
            while chains.len() <= index { chains.push(FilletChain { edges: vec![], closed: closed != 0 }); }
            chains[index].edges.push(FilletChainEdge { edge, reversed: reversed != 0, length });
        }
        let mut output = std::ptr::null_mut();
        let mut origins: Vec<(usize, bool, Vec<usize>)> = vec![];
        let mut chains = vec![];
        let mode = match parameters.radius_type { FilletRadiusType::Constant => 0, FilletRadiusType::PerEdge => 1, FilletRadiusType::StartEnd => 2, FilletRadiusType::Variable => 3 };
        let names = (0..source_keys.keys().next_back().map(|n| n+1).unwrap_or(0)).map(|slot|
            std::ffi::CString::new(source_keys.get(&slot).map(String::as_str).unwrap_or("")).unwrap()).collect::<Vec<_>>();
        let name_pointers = names.iter().map(|name| name.as_ptr()).collect::<Vec<_>>();
        let mut error = [0; 1024];
        let status = unsafe { pamat_fillet(self.raw.as_ptr(), ids.as_ptr(), radii.as_ptr(), ids.len(), mode,
            points.as_ptr(), points.len()/2, parameters.smoothing, parameters.reverse as i32,
            (parameters.chaining == crate::protocol::FilletChaining::EveryEdge) as i32, transition,
            name_pointers.as_ptr(), name_pointers.len(), &mut output,
            generated, (&mut origins as *mut Vec<_>).cast(), chain, (&mut chains as *mut Vec<FilletChain>).cast(), error.as_mut_ptr(), error.len()) };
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
        Ok((shape, chains))
    }
}
