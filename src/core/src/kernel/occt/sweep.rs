use super::*;

#[repr(C)]
pub(crate) struct SweepOptions {
    pub orientation: i32,
    pub transition: i32,
    pub correction: i32,
    pub contact: i32,
    pub correspondence: i32,
    pub reverse: i32,
    pub guide_reverse: i32,
    pub frame: [f64; 12],
    pub rotation: f64,
    pub end_scale: f64,
    pub separated_coil: i32,
}
impl Shape {
    pub(crate) fn sweep(
        profiles: &[(&Shape, Option<usize>)], percentages: &[f64], path: &[Shape], path_keys: &[String], guide: &[Shape],
        supports: &[(&Shape, usize)], options: &SweepOptions, draft: bool, body: usize,
    ) -> Result<Self> {
        extern "C" {
            fn pamat_sweep(profiles: *const *const c_void, slots: *const usize, percentages: *const f64, profile_count: usize,
                path: *const *const c_void, path_keys: *const *const c_char, path_count: usize, guide: *const *const c_void, guide_count: usize,
                supports: *const *const c_void, support_slots: *const usize, support_count: usize, options: *const SweepOptions,
                draft: bool, context: *mut c_void, fault: extern "C" fn(*mut c_void, usize),
                output: *mut *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        let profiles_raw: Vec<_> = profiles.iter().map(|(s,_)| s.raw.as_ptr().cast_const()).collect();
        let slots: Vec<_> = profiles.iter().map(|(_,i)| i.unwrap_or(usize::MAX)).collect();
        let path: Vec<_> = path.iter().map(|s| s.raw.as_ptr().cast_const()).collect();
        let keys = path_keys.iter().map(|s| std::ffi::CString::new(s.as_str()).map_err(|_| CoreError::new(ErrorCode::InvalidParameter,"Invalid Sweep path identity"))).collect::<Result<Vec<_>>>()?;
        let keys_raw: Vec<_> = keys.iter().map(|s| s.as_ptr()).collect();
        let guide: Vec<_> = guide.iter().map(|s| s.raw.as_ptr().cast_const()).collect();
        let support_raw: Vec<_> = supports.iter().map(|(s,_)| s.raw.as_ptr().cast_const()).collect();
        let support_slots: Vec<_> = supports.iter().map(|(_,i)| *i).collect();
        extern "C" fn fault(ctx: *mut c_void, face: usize) {
            unsafe { (*ctx.cast::<Vec<usize>>()).push(face); }
        }
        let mut faults = Vec::<usize>::new();
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe { pamat_sweep(profiles_raw.as_ptr(), slots.as_ptr(), percentages.as_ptr(), profiles.len(),
            path.as_ptr(), keys_raw.as_ptr(), path.len(), guide.as_ptr(), guide.len(), support_raw.as_ptr(), support_slots.as_ptr(), supports.len(),
            options, draft, std::ptr::from_mut(&mut faults).cast(), fault, &mut output, error.as_mut_ptr(), error.len()) };
        if status != 0 {
            let mut error = extrusion_failure(status, &error);
            if !faults.is_empty() {
                error.sweep_faces = Some(faults.into_iter().map(|face| [body, face]).collect());
            }
            return Err(error);
        }
        NonNull::new(output).map(Self::from_raw).ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Sweep returned no shape"))
    }
}
