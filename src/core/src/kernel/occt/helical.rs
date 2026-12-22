use super::*;
extern "C" {
    fn pamat_helix(
        frame: *const f64,
        stations: *const [f64; 3],
        count: usize,
        profile: *const c_void,
        slot: usize,
        samples: *mut [f64; 3],
        n: usize,
        out: *mut *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_coil_section(
        path: *const c_void,
        config: *const f64,
        profile: *const c_void,
        slot: usize,
        guide: *mut [f64; 3],
        out: *mut *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_thread_face(
        body: *const c_void,
        slot: usize,
        info: *mut f64,
        error: *mut c_char,
        size: usize,
    ) -> i32;
    fn pamat_thread(
        body: *const c_void,
        slot: usize,
        config: *const f64,
        profile: *const [f64; 4],
        count: usize,
        out: *mut *mut c_void,
        error: *mut c_char,
        size: usize,
    ) -> i32;
}
fn reference(profile: Option<(&Shape, Option<usize>)>) -> (*const c_void, usize) {
    profile
        .map(|(s, i)| (s.raw.as_ptr().cast_const(), i.unwrap_or(usize::MAX)))
        .unwrap_or((std::ptr::null(), usize::MAX))
}
fn build(run: impl FnOnce(*mut *mut c_void, *mut c_char, usize) -> i32) -> Result<Shape> {
    let mut ptr = std::ptr::null_mut();
    let mut error = [0; 1024];
    let status = run(&mut ptr, error.as_mut_ptr(), error.len());
    if status != 0 {
        return Err(extrusion_failure(status, &error));
    }
    NonNull::new(ptr)
        .map(Shape::from_raw)
        .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Missing helical geometry"))
}
impl Shape {
    pub(crate) fn helix(
        frame: &[f64; 17],
        stations: &[[f64; 3]],
        profile: Option<(&Shape, Option<usize>)>,
        samples: &mut [[f64; 3]],
    ) -> Result<Shape> {
        let (p, i) = reference(profile);
        build(|out, err, len| unsafe {
            pamat_helix(
                frame.as_ptr(),
                stations.as_ptr(),
                stations.len(),
                p,
                i,
                samples.as_mut_ptr(),
                samples.len(),
                out,
                err,
                len,
            )
        })
    }
    pub(crate) fn coil_section(
        &self,
        config: &[f64; 12],
        profile: Option<(&Shape, Option<usize>)>,
        guide: &mut [[f64; 3]; 6],
    ) -> Result<Shape> {
        let (p, i) = reference(profile);
        build(|out, err, len| unsafe {
            pamat_coil_section(self.raw.as_ptr(), config.as_ptr(), p, i, guide.as_mut_ptr(), out, err, len)
        })
    }
    pub(crate) fn thread_face(&self, slot: usize) -> Result<[f64; 16]> {
        let mut info = [0.; 16];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_thread_face(
                self.raw.as_ptr(),
                slot,
                info.as_mut_ptr(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(info)
    }
    pub(crate) fn thread(
        &self,
        slot: usize,
        config: &[f64; 18],
        profile: &[[f64; 4]],
    ) -> Result<Shape> {
        build(|out, err, len| unsafe {
            pamat_thread(
                self.raw.as_ptr(),
                slot,
                config.as_ptr(),
                profile.as_ptr(),
                profile.len(),
                out,
                err,
                len,
            )
        })
    }
}
