use super::*;
use crate::protocol::{LoftConnection, LoftContinuity};

impl Shape {
    pub(crate) fn loft(
        profiles: &[(Shape, Option<usize>)],
        sections: &[(Option<i32>, Option<LoftContinuity>, &[[f64; 2]])],
        solid: bool,
        // MIN marks a tip, zero a face, signed counts a chain of curves.
        paths: &[i32],
        strengths: &[f64],
        tips: &[[f64; 3]; 2],
        rails: &[Vec<Shape>],
        smooth: bool,
        modes: [i32; 2],
        supports: [Vec<Option<(&Shape, usize)>>; 2],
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
                    tangents: vec![],
                });
            }
        }
        extern "C" {
            fn pamat_loft(
                profiles: *const *const c_void,
                slots: *const usize,
                solid: bool,
                paths: *const i32,
                strengths: *const f64,
                tips: *const [f64; 3],
                tangents: *mut [[f64; 3]; 2],
                offsets: *const i64,
                pins: *const [f64; 2],
                pin_counts: *const usize,
                count: usize,
                curves: *const *const c_void,
                lengths: *const usize,
                rail_count: usize,
                joints: *const i32,
                modes: *const i32,
                support_shapes: *const *const c_void,
                support_slots: *const usize,
                support_counts: *const usize,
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
        assert_eq!(sections.len(), paths.len());
        assert_eq!(sections.len(), strengths.len());
        let faces: Vec<_> = profiles
            .iter()
            .map(|(s, _)| s.raw.as_ptr().cast_const())
            .collect();
        let slots: Vec<_> = profiles
            .iter()
            .map(|(_, i)| i.unwrap_or(usize::MAX))
            .collect();
        let offsets: Vec<_> = sections
            .iter()
            .map(|s| s.0.map(i64::from).unwrap_or(i64::MIN))
            .collect();
        let pins: Vec<_> = sections
            .iter()
            .flat_map(|s| s.2.iter().copied())
            .collect();
        let pin_counts: Vec<_> = sections.iter().map(|s| s.2.len()).collect();
        let curves: Vec<_> = rails
            .iter()
            .flatten()
            .map(|s| s.raw.as_ptr().cast_const())
            .collect();
        let lengths: Vec<_> = rails.iter().map(Vec::len).collect();
        let joints: Vec<i32> = sections.iter().map(|section| match section.1 {
            Some(LoftContinuity::G0) => 0,
            Some(LoftContinuity::G1) => 1,
            Some(LoftContinuity::G2) => 2,
            None => i32::from(smooth),
        }).collect();
        // Preserve the position of sketch spans in a mixed path.
        let support_shapes: Vec<_> = supports.iter().flatten()
            .map(|wall| wall.map_or(std::ptr::null(), |(s, _)| s.raw.as_ptr().cast_const())).collect();
        let support_slots: Vec<_> = supports.iter().flatten()
            .map(|wall| wall.map_or(usize::MAX, |(_, i)| i)).collect();
        let support_counts = supports.each_ref().map(Vec::len);
        let mut points: Points = vec![vec![]; sections.len()];
        let mut tangents = vec![[[0.; 3]; 2]; 2 * sections.len()];
        let mut output = std::ptr::null_mut();
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_loft(
                faces.as_ptr(),
                slots.as_ptr(),
                solid,
                paths.as_ptr(),
                strengths.as_ptr(),
                tips.as_ptr(),
                tangents.as_mut_ptr(),
                offsets.as_ptr(),
                pins.as_ptr(),
                pin_counts.as_ptr(),
                sections.len(),
                curves.as_ptr(),
                lengths.as_ptr(),
                lengths.len(),
                joints.as_ptr(), modes.as_ptr(), support_shapes.as_ptr(), support_slots.as_ptr(), support_counts.as_ptr(),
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
            .ok_or_else(|| CoreError::new(ErrorCode::KernelFailure, "Loft returned no geometry"))?;
        for (row, handles) in points.iter_mut().zip(tangents.chunks_exact(2)) {
            if let Some(first) = row.first_mut() {
                first.tangents.extend(handles.iter().copied().filter(|h| h[1] != [0.; 3]));
            }
        }
        Ok((shape, points))
    }
}
