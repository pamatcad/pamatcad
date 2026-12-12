use super::*;
type Curves = Vec<Vec<[f64; 3]>>;
extern "C" {
    fn pamat_cam_curves(
        shape: *const c_void,
        mode: i32,
        index: usize,
        origin: *const f64,
        normal: *const f64,
        sink: extern "C" fn(*mut c_void, *const [f64; 3], usize),
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> i32;
}
impl Shape {
    pub(crate) fn cam_curves(
        &self,
        edge: Option<usize>,
        face: Option<usize>,
        origin: [f64; 3],
        normal: [f64; 3],
    ) -> Result<Curves> {
        extern "C" fn receive(context: *mut c_void, points: *const [f64; 3], len: usize) {
            // The native section owns its samples only for this callback.
            unsafe {
                (*context.cast::<Curves>()).push(std::slice::from_raw_parts(points, len).to_vec())
            }
        }
        let (mode, index) = match (edge, face) {
            (Some(id), _) => (0, id),
            (_, Some(id)) => (1, id),
            _ => (2, 0),
        };
        let mut curves = Curves::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_cam_curves(
                self.raw.as_ptr(),
                mode,
                index,
                origin.as_ptr(),
                normal.as_ptr(),
                receive,
                (&mut curves as *mut Curves).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(curves)
    }
}
