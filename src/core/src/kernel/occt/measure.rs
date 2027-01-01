use super::{failure, Shape};
use crate::error::{CoreError, ErrorCode, Result};
use std::ffi::{c_char, c_int, c_void};
use std::ptr::NonNull;

extern "C" {
    fn pamat_measure_shape(
        body: *const c_void,
        kind: c_int,
        index: usize,
        point: *const f64,
        output: *mut *mut c_void,
        edge_length: *mut f64,
        radius: *mut f64,
        error: *mut c_char,
        size: usize,
    ) -> c_int;
    fn pamat_measure_sample(
        shape: *const c_void,
        hit: *const f64,
        output: *mut f64,
        error: *mut c_char,
        size: usize,
    ) -> c_int;
    fn pamat_measure_pair(
        first: *const c_void,
        second: *const c_void,
        shortest: *mut f64,
        longest: *mut f64,
        has_longest: *mut bool,
        error: *mut c_char,
        size: usize,
    ) -> c_int;
}

type Endpoints = [[f64; 3]; 2];

impl Shape {
    pub(crate) fn sweep_clear(
        &self,
        obstacle: &Self,
        frames: &[crate::protocol::PlacementMatrix; 3],
        joint: Option<(
            &crate::protocol::PlacementMatrix,
            crate::protocol::JointKind,
        )>,
        clearance: f64,
    ) -> Result<bool> {
        extern "C" {
            fn pamat_sweep_clear(
                shaft: *const c_void,
                obstacle: *const c_void,
                frames: *const f64,
                joint: *const f64,
                envelope: c_int,
                clearance: f64,
                clear: *mut bool,
                error: *mut c_char,
                size: usize,
            ) -> c_int;
        }
        let mut clear = false;
        let mut error = [0; 1024];
        let status = unsafe {
            use crate::protocol::JointKind::*;
            pamat_sweep_clear(
                self.raw.as_ptr(),
                obstacle.raw.as_ptr(),
                frames.as_ptr().cast(),
                joint.map_or(std::ptr::null(), |(m, _)| m.as_ptr().cast()),
                match joint.map(|(_, kind)| kind) {
                    Some(Ball) => 1,
                    Some(Slider) => 2,
                    Some(PinSlot) => 3,
                    Some(Cylindrical | Revolute) | None => 0,
                    _ => return Ok(false),
                },
                clearance,
                &mut clear,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(clear)
    }

    pub(crate) fn solid_pairs<'a>(
        pairs: impl Iterator<Item = ([(&'a Shape, &'a crate::protocol::PlacementMatrix); 2], bool)>,
    ) -> std::result::Result<impl Iterator<Item = (Endpoints, f64, f64)>, (usize, CoreError)> {
        #[repr(C)]
        struct Pair {
            shapes: [*const c_void; 2],
            frames: [*const f64; 2],
            points: Endpoints,
            gap: f64,
            volume: f64,
            refine: bool,
            done: bool,
        }
        extern "C" {
            fn pamat_solid_pairs(
                pairs: *mut Pair,
                count: usize,
                error: *mut c_char,
                size: usize,
            ) -> c_int;
        }
        let mut jobs: Vec<_> = pairs
            .map(|(bodies, refine)| Pair {
                shapes: bodies.map(|(shape, _)| shape.raw.as_ptr().cast_const()),
                frames: bodies.map(|(_, frame)| {
                    if *frame == crate::model::placement::IDENTITY {
                        std::ptr::null()
                    } else {
                        frame.as_ptr().cast()
                    }
                }),
                points: [[0.; 3]; 2],
                gap: 0.,
                volume: 0.,
                refine,
                done: false,
            })
            .collect();
        if !jobs.is_empty() {
            let mut error = [0; 1024];
            // The pool joins before returning. Only placed geometry reads
            // and disjoint output slots cross the engine thread boundary.
            let status = unsafe {
                pamat_solid_pairs(
                    jobs.as_mut_ptr(),
                    jobs.len(),
                    error.as_mut_ptr(),
                    error.len(),
                )
            };
            if status != 0 {
                // parallel_ranges rethrows the earliest range failure.
                let first = jobs.iter().position(|job| !job.done).unwrap_or(0);
                return Err((first, failure(&error)));
            }
        }
        Ok(jobs
            .into_iter()
            .map(|job| (job.points, job.gap, job.volume)))
    }
}

pub(crate) struct MeasurementShape {
    shape: Shape,
    pub(crate) edge_length_mm: f64,
    pub(crate) radius_mm: Option<f64>,
}

impl MeasurementShape {
    pub(crate) fn point(point: [f64; 3]) -> Result<Self> {
        Self::new(None, 0, 0, point)
    }

    pub(crate) fn vertex(body: &Shape, index: usize) -> Result<Self> {
        Self::new(Some(body), 1, index, [0.; 3])
    }

    pub(crate) fn edge(body: &Shape, index: usize) -> Result<Self> {
        Self::new(Some(body), 2, index, [0.; 3])
    }

    pub(crate) fn face(body: &Shape, index: usize) -> Result<Self> {
        Self::new(Some(body), 3, index, [0.; 3])
    }

    fn new(body: Option<&Shape>, kind: c_int, index: usize, point: [f64; 3]) -> Result<Self> {
        let handle = body.map_or(std::ptr::null(), |shape| shape.raw.as_ptr().cast_const());
        let mut output = std::ptr::null_mut();
        let mut edge_length_mm = 0.;
        let mut radius_mm = 0.;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_shape(
                handle,
                kind,
                index,
                point.as_ptr(),
                &mut output,
                &mut edge_length_mm,
                &mut radius_mm,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        let output = NonNull::new(output).ok_or_else(|| {
            CoreError::new(
                ErrorCode::KernelFailure,
                "Measurement geometry is unavailable",
            )
        })?;
        Ok(Self {
            shape: Shape::from_raw(output),
            edge_length_mm,
            radius_mm: (radius_mm > 0.).then_some(radius_mm),
        })
    }

    pub(crate) fn sample(&self, hit: [f64; 3]) -> Result<[f64; 3]> {
        let mut output = [0.; 3];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_sample(
                self.shape.raw.as_ptr(),
                hit.as_ptr(),
                output.as_mut_ptr(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok(output)
    }

    pub(crate) fn distances(&self, other: &Self) -> Result<(Endpoints, Option<Endpoints>)> {
        let mut shortest = [[0.; 3]; 2];
        let mut longest = [[0.; 3]; 2];
        let mut has_longest = false;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_pair(
                self.shape.raw.as_ptr(),
                other.shape.raw.as_ptr(),
                shortest.as_mut_ptr().cast(),
                longest.as_mut_ptr().cast(),
                &mut has_longest,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 0 {
            return Err(failure(&error));
        }
        Ok((shortest, has_longest.then_some(longest)))
    }
}
