use super::*;
use std::ffi::CString;
extern "C" {
    fn cam_post(
        source: *const i8,
        n: usize,
        out: *mut std::ffi::c_void,
        write: extern "C" fn(*mut std::ffi::c_void, *const u8, usize),
    ) -> i32;
}
extern "C" fn write(out: *mut std::ffi::c_void, bytes: *const u8, len: usize) {
    // The bridge calls synchronously with a borrowed QuickJS string.
    unsafe {
        (*out.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(bytes, len));
    }
}
pub(crate) fn post(
    mut program: CamProgram,
    source: Option<String>,
    split: Option<bool>,
) -> Result<Vec<CamFile>> {
    if program.paths.iter().all(|p| p.moves.is_empty()) {
        return Err(invalid("Select enabled steps"));
    }
    if let Some(value) = split {
        program.machine.split = value;
    }
    let js = match source {
        Some(s) => s,
        None if program.machine.post == "grbl" => include_str!("grbl.js").into(),
        None => return Err(invalid("Provide the selected custom post source")),
    };
    if js.len() > 512 * 1024 {
        return Err(invalid("Post exceeds 512 KiB"));
    }
    let input = serde_json::to_string(&program).map_err(|_| invalid("Invalid program"))?;
    let code = CString::new(format!(
        "'use strict';\n{js}\n;JSON.stringify(post({input}));"
    ))
    .map_err(|_| invalid("Invalid post source"))?;
    let mut bytes = Vec::new();
    let ok = unsafe {
        cam_post(
            code.as_ptr().cast(),
            code.as_bytes().len(),
            (&mut bytes as *mut Vec<u8>).cast(),
            write,
        )
    };
    if ok == 0 {
        return Err(invalid(&format!(
            "Post failed or exceeded limits: {}",
            String::from_utf8_lossy(&bytes)
                .chars()
                .take(500)
                .collect::<String>()
        )));
    }
    let files: Vec<CamFile> = serde_json::from_slice(&bytes)
        .map_err(|_| invalid("Expected [{name, content}] from post"))?;
    let mut seen = std::collections::BTreeSet::new();
    if files.is_empty()
        || files.iter().any(|f| {
            f.name.starts_with('.')
                || f.name.is_empty()
                || f.name.len() > 150
                || f.name.contains(['/', '\\', ':'])
                || f.name.chars().any(char::is_control)
                || !seen.insert(f.name.to_lowercase())
                || f.content.trim().is_empty()
        })
    {
        return Err(invalid("Invalid or duplicate post output"));
    }
    Ok(files)
}
