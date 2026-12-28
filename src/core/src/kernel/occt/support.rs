use super::*;

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct SupportSpan {
    pub wall: [f64; 2],
    pub inner: [f64; 2],
    pub slope: [f64; 2],
    pub first: i32,
    pub end: i32,
    pub contact: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub(crate) struct WallCut {
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub slope: [f64; 2],
    pub circle: [f64; 3],
}

impl Shape {
    pub(crate) fn clip_support(&self, frame: Frame) -> Result<Self> {
        unsafe extern "C" {
            fn pamat_clip_support(shape: *const c_void, origin: *const f64, normal: *const f64,
                output: *mut *mut c_void, error: *mut c_char, size: usize) -> i32;
        }
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_clip_support(self.raw.as_ptr(), frame.origin.as_ptr(), frame.normal.as_ptr(),
                &mut output, error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        NonNull::new(output).map(Self::from_raw)
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "No clipped support returned"))
    }

    pub(crate) fn support_outline(points: &[[f64; 2]]) -> Result<Vec<[f64; 2]>> {
        unsafe extern "C" {
            fn pamat_support_outline(
                points: *const [f64; 2],
                count: usize,
                emit: extern "C" fn(*mut c_void, f64, f64),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn emit(context: *mut c_void, x: f64, y: f64) {
            unsafe {
                (*context.cast::<Vec<[f64; 2]>>()).push([x, y]);
            }
        }
        let mut path = vec![];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_support_outline(
                points.as_ptr(),
                points.len(),
                emit,
                (&mut path as *mut Vec<_>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(path)
    }

    pub(crate) fn support_section(
        &self,
        frame: Frame,
        heights: &[f64],
        slots: &[usize],
    ) -> Result<Vec<(usize, WallCut, bool)>> {
        unsafe extern "C" {
            fn pamat_support_section(
                shape: *const c_void,
                frame: *const [f64; 3],
                heights: *const f64,
                levels: usize,
                slots: *const usize,
                count: usize,
                emit: extern "C" fn(*mut c_void, usize, *const WallCut, i32),
                context: *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        extern "C" fn emit(context: *mut c_void, index: usize, cut: *const WallCut, selected: i32) {
            unsafe {
                (*context.cast::<Vec<(usize, WallCut, bool)>>()).push((index, *cut, selected != 0));
            }
        }
        let mut cuts = Vec::new();
        let mut error = [0; 1024];
        let axes = [frame.origin, frame.u, frame.v, frame.normal];
        let status = unsafe {
            pamat_support_section(
                self.raw.as_ptr(),
                axes.as_ptr(),
                heights.as_ptr(),
                heights.len(),
                slots.as_ptr(),
                slots.len(),
                emit,
                (&mut cuts as *mut Vec<_>).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        Ok(cuts)
    }

    pub(crate) fn support_solid(
        frame: Frame,
        rings: &[Vec<SupportSpan>],
        circles: &[[f64; 3]],
        dimensions: [f64; 5],
    ) -> Result<Self> {
        unsafe extern "C" {
            fn pamat_support_solid(
                frame: *const [f64; 3],
                spans: *const SupportSpan,
                sizes: *const usize,
                circles: *const [f64; 3],
                count: usize,
                dimensions: *const f64,
                output: *mut *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let axes = [frame.origin, frame.u, frame.v, frame.normal];
        let sizes: Vec<_> = rings.iter().map(Vec::len).collect();
        let spans: Vec<_> = rings.iter().flatten().copied().collect();
        assert_eq!(rings.len(), circles.len());
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_support_solid(
                axes.as_ptr(),
                spans.as_ptr(),
                sizes.as_ptr(),
                circles.as_ptr(),
                rings.len(),
                dimensions.as_ptr(),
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
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "No support solid returned"))
    }

    pub(crate) fn path_support(
        source: Option<&Self>, selection: &[usize], mesh: &[[[f64; 3]; 3]],
        frame: Frame, points: &[[f64; 3]], settings: [f64; 11],
    ) -> Result<(Vec<Self>,Vec<crate::protocol::ConstructionGuide>)> {
        use crate::protocol::ConstructionGuide;
        unsafe extern "C" {
            fn pamat_path_support(
                source: *const c_void, selection: *const usize, selected: usize,
                mesh: *const [[f64; 3]; 3], triangles: usize,
                frame: *const [f64; 3], points: *const [f64; 3], count: usize,
                settings: *const f64, emit: extern "C" fn(*mut c_void,*const [[f64;3];3]),
                context: *mut c_void, piece: extern "C" fn(*mut c_void, *mut c_void),
                pieces: *mut c_void, error: *mut c_char, size: usize,
            ) -> i32;
        }
        extern "C" fn emit(context: *mut c_void, sample: *const [[f64;3];3]) {
            unsafe {
                let [origin,direction,radial]=*sample;
                (*context.cast::<Vec<ConstructionGuide>>()).push(ConstructionGuide{origin,direction,radial});
            }
        }
        extern "C" fn receive(context: *mut c_void, raw: *mut c_void) {
            unsafe {
                (*context.cast::<Vec<Shape>>()).push(Shape::from_raw(NonNull::new(raw).unwrap()));
            }
        }
        let mut guide=Vec::new();
        let axes = [frame.origin, frame.u, frame.v, frame.normal];
        let mut pieces=Vec::new();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_path_support(source.map_or(std::ptr::null(), |s| s.raw.as_ptr()), selection.as_ptr(),
                selection.len(), mesh.as_ptr(), mesh.len(), axes.as_ptr(), points.as_ptr(),
                points.len(), settings.as_ptr(), emit, (&mut guide as *mut Vec<_>).cast(),
                receive, (&mut pieces as *mut Vec<Shape>).cast(), error.as_mut_ptr(), error.len())
        };
        if status != 0 { return Err(extrusion_failure(status, &error)); }
        if pieces.is_empty() {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "Base plane removes the entire support"));
        }
        Ok((pieces,guide))
    }
}
