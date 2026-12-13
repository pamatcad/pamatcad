use super::*;

pub(crate) type SpatialEdge = (Shape, Vec<[f64; 3]>);

impl Shape {
    pub(crate) fn intersect_sketch(
        first: &[Shape],
        second: &[Shape],
        u: &[f64; 3],
        v: &[f64; 3],
    ) -> Result<Vec<SpatialEdge>> {
        extern "C" {
            fn pamat_intersect_sketch(
                first: *const *const c_void,
                n: usize,
                second: *const *const c_void,
                m: usize,
                u: *const f64,
                v: *const f64,
                sink: extern "C" fn(*mut c_void, *mut c_void, *const [f64; 3], usize),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn sink(
            context: *mut c_void,
            edge: *mut c_void,
            points: *const [f64; 3],
            n: usize,
        ) {
            let shape = Shape::from_raw(NonNull::new(edge).unwrap());
            unsafe {
                (*context.cast::<Vec<SpatialEdge>>())
                    .push((shape, std::slice::from_raw_parts(points, n).to_vec()));
            }
        }
        let raw = |edges: &[Shape]| {
            edges
                .iter()
                .map(|s| s.raw.as_ptr().cast_const())
                .collect::<Vec<_>>()
        };
        let first = raw(first);
        let second = raw(second);
        let mut edges = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_intersect_sketch(
                first.as_ptr(),
                first.len(),
                second.as_ptr(),
                second.len(),
                u.as_ptr(),
                v.as_ptr(),
                sink,
                (&mut edges as *mut Vec<SpatialEdge>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(edges)
    }
}
