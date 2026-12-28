use super::*;

impl Shape {
    pub(crate) fn construction_subshape(
        &self,
        vertex: bool,
        id: usize,
        slots: &[usize],
    ) -> Result<(Option<Shape>, [f64; 3], Vec<usize>)> {
        extern "C" {
            fn pamat_construction_subshape(
                body: *const c_void,
                vertex: bool,
                id: usize,
                slots: *const usize,
                count: usize,
                output: *mut *mut c_void,
                position: *mut f64,
                sink: extern "C" fn(*mut c_void, usize),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn sink(context: *mut c_void, slot: usize) {
            unsafe { &mut *context.cast::<Vec<usize>>() }.push(slot);
        }
        let mut output = std::ptr::null_mut();
        let mut position = [0.; 3];
        let mut faces = Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_construction_subshape(
                self.raw.as_ptr(),
                vertex,
                id,
                slots.as_ptr(),
                slots.len(),
                &mut output,
                position.as_mut_ptr(),
                sink,
                (&mut faces as *mut Vec<usize>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok((NonNull::new(output).map(Self::from_raw), position, faces))
    }
    pub(crate) fn construction_path(
        curves: &[Shape],
        reverse: bool,
        percentage: f64,
        tangent: bool,
        line: bool,
    ) -> Result<([f64; 6], [f64; 3], f64)> {
        Self::sample_path(curves, reverse, percentage, tangent, line, false)
    }

    pub(crate) fn sample_path(
        curves: &[Shape],
        reverse: bool,
        percentage: f64,
        tangent: bool,
        line: bool,
        natural: bool,
    ) -> Result<([f64; 6], [f64; 3], f64)> {
        extern "C" {
            fn pamat_construction_path(
                curves: *const *const c_void,
                count: usize,
                reverse: bool,
                percentage: f64,
                tangent: bool,
                line: bool,
                natural: bool,
                pose: *mut f64,
                start: *mut f64,
                length: *mut f64,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let raw: Vec<_> = curves
            .iter()
            .map(|s| s.raw.as_ptr() as *const c_void)
            .collect();
        let mut pose = [0.; 6];
        let mut start = [0.; 3];
        let mut length = 0.;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_construction_path(
                raw.as_ptr(),
                raw.len(),
                reverse,
                percentage,
                tangent,
                line,
                natural,
                pose.as_mut_ptr(),
                start.as_mut_ptr(),
                &mut length,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok((pose, start, length))
    }
    pub(crate) fn construction_circle(&self, slot: Option<usize>, allow_planar: bool) -> Result<(Frame, f64)> {
        extern "C" {
            fn pamat_construction_circle(
                shape: *const c_void,
                slot: usize,
                cylinder: bool,
                allow_planar: bool,
                frame: *mut f64,
                radius: *mut f64,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let mut frame = [0.; 12];
        let mut radius = 0.;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_construction_circle(
                self.raw.as_ptr(),
                slot.unwrap_or(0),
                slot.is_some(),
                allow_planar,
                frame.as_mut_ptr(),
                &mut radius,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok((
            Frame {
                origin: frame[..3].try_into().unwrap(),
                u: frame[3..6].try_into().unwrap(),
                v: frame[6..9].try_into().unwrap(),
                normal: frame[9..].try_into().unwrap(),
            },
            radius,
        ))
    }
}

impl Shape {
    pub(crate) fn transformed(&self, matrix:&crate::protocol::PlacementMatrix) -> Result<Shape> {
        extern "C" {fn pamat_transform_solid(source:*const c_void,matrix:*const f64,out:*mut *mut c_void,error:*mut c_char,size:usize)->i32;}
        let mut out=std::ptr::null_mut();
        let mut error=[0;1024];
        let status=unsafe {pamat_transform_solid(self.raw.as_ptr(),matrix.as_ptr().cast(),&mut out,error.as_mut_ptr(),error.len())};
        if status!=0 {return Err(extrusion_failure(status,&error));}
        Ok(Self::from_raw(NonNull::new(out).expect("transformed solid")))
    }
    pub(crate) fn pattern_copy(&self, pose: &[f64;10]) -> Result<Shape> {
        extern "C" {
            fn pamat_pattern_copy(shape: *const c_void, pose: *const f64, output: *mut *mut c_void,
                error: *mut c_char, size: usize) -> i32;
        }
        let mut output = std::ptr::null_mut();
        let mut error = [0;1024];
        let status = unsafe { pamat_pattern_copy(self.raw.as_ptr(), pose.as_ptr(), &mut output, error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status,&error)); }
        Ok(Self::from_raw(NonNull::new(output).expect("transformed solid")))
    }
    pub(crate) fn pattern_path(curves: &[Shape], reverse: bool, tangent: bool, distances: &[f64]) -> Result<(Vec<[f64;6]>, f64, bool)> {
        extern "C" {
            fn pamat_pattern_path(curves: *const *const c_void, count: usize, reverse: bool, tangent: bool,
                distances: *const f64, samples: usize, poses: *mut f64, length: *mut f64, closed: *mut bool,
                error: *mut c_char, size: usize) -> i32;
        }
        let raw: Vec<_> = curves.iter().map(|s| s.raw.as_ptr() as *const c_void).collect();
        let mut poses = vec![[0.;6]; distances.len()];
        let mut length = 0.;
        let mut closed = false;
        let mut error = [0;1024];
        let status = unsafe { pamat_pattern_path(raw.as_ptr(), raw.len(), reverse, tangent, distances.as_ptr(),
            poses.len(), poses.as_mut_ptr().cast(), &mut length, &mut closed, error.as_mut_ptr(), error.len()) };
        if status != 0 { return Err(extrusion_failure(status,&error)); }
        Ok((poses,length,closed))
    }
}
