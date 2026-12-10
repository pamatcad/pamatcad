use super::*;
use crate::{
    protocol::{LoftConnection, LoftSection},
    sketch::Frame,
};

impl Shape {
    pub(crate) fn loft(
        profiles: &[(Shape, Option<usize>, Frame)],
        sections: &[LoftSection],
        rails: &[Vec<Shape>],
    ) -> Result<(Self, Vec<Vec<LoftConnection>>)> {
        type Points = Vec<Vec<LoftConnection>>;
        extern "C" fn add_point(
            context: *mut c_void,
            section: usize,
            x: f64,
            y: f64,
            z: f64,
            source: f64,
            parameter: f64,
            editable: bool,
            guided: bool,
            samples: *const [f64; 3],
            sample_count: usize,
        ) {
            let samples = if sample_count == 0 {
                Vec::new()
            } else {
                unsafe { std::slice::from_raw_parts(samples, sample_count) }.to_vec()
            };
            unsafe {
                (&mut *context.cast::<Points>())[section].push(LoftConnection {
                    position: [x, y, z],
                    source,
                    parameter,
                    editable,
                    guided,
                    samples,
                });
            }
        }
        extern "C" {
            fn pamat_loft(
                profiles: *const *const c_void,
                slots: *const usize,
                offsets: *const i64,
                pins: *const [f64; 2],
                pin_counts: *const usize,
                count: usize,
                curves: *const *const c_void,
                lengths: *const usize,
                rail_count: usize,
                callback: extern "C" fn(
                    *mut c_void,
                    usize,
                    f64,
                    f64,
                    f64,
                    f64,
                    f64,
                    bool,
                    bool,
                    *const [f64; 3],
                    usize,
                ),
                context: *mut c_void,
                output: *mut *mut c_void,
                error: *mut c_char,
                size: usize,
            ) -> i32;
        }
        let faces: Vec<_> = profiles
            .iter()
            .map(|(s, _, _)| s.raw.as_ptr().cast_const())
            .collect();
        let slots: Vec<_> = profiles
            .iter()
            .map(|(_, i, _)| i.unwrap_or(usize::MAX))
            .collect();
        let offsets: Vec<_> = sections
            .iter()
            .map(|s| s.offset.map(i64::from).unwrap_or(i64::MIN))
            .collect();
        let pins: Vec<_> = sections
            .iter()
            .flat_map(|s| s.points.iter().copied())
            .collect();
        let pin_counts: Vec<_> = sections.iter().map(|s| s.points.len()).collect();
        let curves: Vec<_> = rails
            .iter()
            .flatten()
            .map(|s| s.raw.as_ptr().cast_const())
            .collect();
        let lengths: Vec<_> = rails.iter().map(Vec::len).collect();
        let mut points: Points = vec![vec![]; profiles.len()];
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_loft(
                faces.as_ptr(),
                slots.as_ptr(),
                offsets.as_ptr(),
                pins.as_ptr(),
                pin_counts.as_ptr(),
                faces.len(),
                curves.as_ptr(),
                lengths.as_ptr(),
                lengths.len(),
                add_point,
                (&mut points as *mut Points).cast(),
                &mut output,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(extrusion_failure(status, &error));
        }
        let shape = NonNull::new(output)
            .map(Self::from_raw)
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Loft returned no solid"))?;
        Ok((shape, points))
    }
}
