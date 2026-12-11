use super::{failure, Shape};
use crate::error::{CoreError, ErrorCode, Result};
use std::ffi::{c_char, c_int, c_void, CString};

type ByteSink = extern "C" fn(*mut c_void, *const u8, usize);

extern "C" {
    fn pamat_write_step_assembly(
        shapes: *const *const c_void,
        names: *const *const c_char,
        parents: *const c_int,
        count: usize,
        ap242: c_int,
        sink: ByteSink,
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> c_int;
    fn pamat_write_brep(
        shapes: *const *const c_void,
        count: usize,
        binary: c_int,
        sink: ByteSink,
        context: *mut c_void,
        error: *mut c_char,
        error_size: usize,
    ) -> c_int;
}

fn write_bytes(
    write: impl FnOnce(ByteSink, *mut c_void, &mut [c_char]) -> c_int,
) -> Result<Vec<u8>> {
    extern "C" fn append(context: *mut c_void, data: *const u8, len: usize) {
        unsafe {
            (*context.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(data, len));
        }
    }
    let mut bytes = Vec::new();
    let mut error = [0; 1024];
    if write(append, (&mut bytes as *mut Vec<u8>).cast(), &mut error) != 0 {
        return Err(failure(&error));
    }
    Ok(bytes)
}

impl Shape {
    pub(crate) fn write_step_assembly(
        entries: &[(&str, Option<&Shape>, i32)],
        ap242: bool,
    ) -> Result<Vec<u8>> {
        let names = entries
            .iter()
            .map(|(name, _, _)| CString::new(name.replace('\0', "�")))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| CoreError::new(ErrorCode::InvalidParameter, "Invalid STEP object name"))?;
        let labels: Vec<_> = names.iter().map(|name| name.as_ptr()).collect();
        let handles: Vec<_> = entries
            .iter()
            .map(|(_, shape, _)| {
                shape.map_or(std::ptr::null(), |shape| shape.raw.as_ptr().cast_const())
            })
            .collect();
        let parents: Vec<_> = entries.iter().map(|(_, _, parent)| *parent).collect();
        write_bytes(|sink, context, error| unsafe {
            pamat_write_step_assembly(
                handles.as_ptr(),
                labels.as_ptr(),
                parents.as_ptr(),
                handles.len(),
                i32::from(ap242),
                sink,
                context,
                error.as_mut_ptr(),
                error.len(),
            )
        })
    }

    pub(crate) fn write_brep(shapes: &[&Shape], binary: bool) -> Result<Vec<u8>> {
        let handles: Vec<_> = shapes
            .iter()
            .map(|shape| shape.raw.as_ptr().cast_const())
            .collect();
        write_bytes(|sink, context, error| unsafe {
            pamat_write_brep(
                handles.as_ptr(),
                handles.len(),
                i32::from(binary),
                sink,
                context,
                error.as_mut_ptr(),
                error.len(),
            )
        })
    }
}
