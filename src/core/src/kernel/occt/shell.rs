use super::*;

#[repr(C)]
struct Wall {
    slot: usize,
    distances: [f64; 2],
}

impl Shape {
    pub(crate) fn shell(
        &self,
        openings: &[usize],
        distances: [f64; 2],
        walls: &[(usize, [f64; 2])],
        rounded: bool,
        radii: [f64; 2],
    ) -> Result<Self> {
        extern "C" {
            fn pamat_shell(
                body: *const c_void,
                openings: *const usize,
                count: usize,
                distances: *const f64,
                walls: *const Wall,
                wall_count: usize,
                rounded: i32,
                radii: *const f64,
                output: *mut *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let walls: Vec<_> = walls
            .iter()
            .map(|&(slot, distances)| Wall { slot, distances })
            .collect();
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_shell(
                self.raw.as_ptr(),
                openings.as_ptr(),
                openings.len(),
                distances.as_ptr(),
                walls.as_ptr(),
                walls.len(),
                rounded.into(),
                radii.as_ptr(),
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
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Shell returned no solid"))
    }
}
