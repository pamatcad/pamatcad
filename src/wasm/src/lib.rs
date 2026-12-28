use pamatcad_core::{
    error::{CoreError, ErrorCode},
    Engine,
};
use std::{
    cell::RefCell,
    ffi::{c_char, CStr, CString},
};

thread_local! { static ENGINE: RefCell<Engine> = RefCell::new(Engine::default()); }

#[cfg(target_os = "emscripten")]
extern "C" {
    fn pamatcad_open_progress(command: *const u8, len: usize, current: usize, total: usize);
}

/// Dispatch one SDK request to the engine owned by this worker.
///
/// # Safety
/// `input` must point to a valid NUL-terminated JSON string for the duration of this call.
/// The caller owns the returned string and must release it with `pamatcad_release`.
#[no_mangle]
pub unsafe extern "C" fn pamatcad_execute(input: *const c_char) -> *mut c_char {
    let result = serde_json::from_slice(CStr::from_ptr(input).to_bytes())
        .map_err(|e| CoreError::new(ErrorCode::InvalidParameter, e.to_string()))
        .and_then(|request| ENGINE.with(|engine| {
            #[cfg(target_os = "emscripten")]
            if matches!(request, pamatcad_core::protocol::Request::SceneOpen(_)) {
                let report: pamatcad_core::OpenProgress = Box::new(|command, current, total| {
                    let bytes = command.unwrap_or_default().as_bytes();
                    pamatcad_open_progress(bytes.as_ptr(), bytes.len(), current, total);
                });
                return engine.borrow_mut().execute_with_progress(0, request, Some(report));
            }
            engine.borrow_mut().execute(request)
        }));
    CString::new(serde_json::to_vec(&result).unwrap())
        .unwrap()
        .into_raw()
}

/// # Safety
/// `result` must be a live pointer returned by `pamatcad_execute` and released exactly once.
#[no_mangle]
pub unsafe extern "C" fn pamatcad_release(result: *mut c_char) {
    drop(CString::from_raw(result));
}

/// Dispatch a library command with browser storage supplied by the runtime.
/// # Safety
/// Both pointers must reference live NUL-terminated strings. A null storage
/// pointer means that the store is empty. Release the result with pamatcad_release.
#[no_mangle]
pub unsafe extern "C" fn pamatcad_execute_with_library(
    input: *const c_char,
    storage: *const c_char,
) -> *mut c_char {
    let result = serde_json::from_slice(CStr::from_ptr(input).to_bytes())
        .map_err(|e| CoreError::new(ErrorCode::InvalidParameter, e.to_string()))
        .and_then(|request| {
            let bytes = if storage.is_null() {
                None
            } else {
                Some(
                    CStr::from_ptr(storage)
                        .to_str()
                        .map_err(|e| CoreError::new(ErrorCode::InvalidParameter, e.to_string()))?,
                )
            };
            ENGINE.with(|engine| {
                engine
                    .borrow_mut()
                    .execute_with_material_storage(request, bytes)
            })
        });
    CString::new(serde_json::to_vec(&result).unwrap())
        .unwrap()
        .into_raw()
}

/// # Safety
/// Same ownership and lifetime rules as `pamatcad_execute`.
#[no_mangle]
pub unsafe extern "C" fn pamatcad_execute_batch(input: *const c_char) -> *mut c_char {
    let result = serde_json::from_slice::<pamatcad_core::batch::Batch>(CStr::from_ptr(input).to_bytes())
        .map_err(|e| CoreError::new(ErrorCode::InvalidParameter, e.to_string()))
        .and_then(|batch| ENGINE.with(|engine| {
            let mut engine = engine.borrow_mut();
            batch.run(&mut engine, |engine, request| engine.execute(request))
        }));
    CString::new(serde_json::to_vec(&result).unwrap()).unwrap().into_raw()
}
