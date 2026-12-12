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
    fn pamat_measure_edge_length(
        shape: *const c_void,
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

pub(crate) struct MeasurementShape(Shape);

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
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_shape(
                handle,
                kind,
                index,
                point.as_ptr(),
                &mut output,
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
        Ok(Self(Shape::from_raw(output)))
    }

    pub(crate) fn sample(&self, hit: [f64; 3]) -> Result<[f64; 3]> {
        let mut output = [0.; 3];
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_sample(
                self.0.raw.as_ptr(),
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

    pub(crate) fn edge_length(&self) -> Result<f64> {
        let mut output = 0.;
        let mut error = [0; 1024];
        let status = unsafe {
            pamat_measure_edge_length(
                self.0.raw.as_ptr(),
                &mut output,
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
                self.0.raw.as_ptr(),
                other.0.raw.as_ptr(),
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
