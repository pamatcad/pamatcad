use std::{env, path::PathBuf};

fn main() {
    use sha2::{Digest, Sha256};
    fn hash_tree(path: &std::path::Path, hash: &mut Sha256) {
        if path.is_dir() {
            let mut paths: Vec<_> = std::fs::read_dir(path).unwrap().map(|p| p.unwrap().path()).collect();
            paths.sort();
            for path in paths { hash_tree(&path, hash); }
        } else {
            hash.update(path.file_name().unwrap().as_encoded_bytes());
            hash.update(std::fs::read(path).unwrap());
        }
    }
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let mut fingerprint = Sha256::new();
    for path in ["src", "build.rs", "Cargo.toml", "../../native/occt", "../../native/mesh", "../../native/cam", "../../native/sketch", "../../native/assembly", "../../Cargo.lock", "../../VERSION"] {
        let path = root.join(path);
        println!("cargo:rerun-if-changed={}", path.display());
        hash_tree(&path, &mut fingerprint);
    }
    fingerprint.update(env::var("TARGET").unwrap());
    println!("cargo:rustc-env=PAMATCAD_ENGINE_FINGERPRINT={:x}", fingerprint.finalize());
    let source = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../native/occt");
    println!("cargo:rerun-if-changed={}", source.display());
    println!(
        "cargo:rerun-if-changed={}",
        source.join("../sketch").display()
    );
    // Cargo assigns different OUT_DIR hashes to build/check. Share native artifacts
    // within the target/profile so static checks do not rebuild the CAD kernel.
    let cargo_output = PathBuf::from(env::var("OUT_DIR").unwrap());
    let native_output = cargo_output
        .ancestors()
        .nth(3)
        .unwrap()
        .join("pamatcad-native");
    // Separate desktop and CLI Cargo workspaces may share a same-target OCCT build.
    println!("cargo:rerun-if-env-changed=PAMATCAD_NATIVE_DIR");
    let target = env::var("TARGET").unwrap();
    let native_output = if target == env::var("HOST").unwrap() {
        env::var_os("PAMATCAD_NATIVE_DIR")
            .map(PathBuf::from)
            .unwrap_or(native_output)
    } else {
        native_output
    };
    let mut config = cmake::Config::new(source);
    let wasm = target == "wasm32-unknown-emscripten";
    let sweep_benchmark = !wasm && cfg!(feature = "sweep-benchmark");
    // An ordinary editor build can run concurrently in the shared native directory.
    let native_output = if sweep_benchmark { native_output.join("sweep-benchmark") } else { native_output };
    config.define("PAMATCAD_SWEEP_BENCHMARK", if sweep_benchmark { "ON" } else { "OFF" });
    let occt_dir = if wasm { "PAMATCAD_WASM_OCCT_DIR" } else { "PAMATCAD_OCCT_DIR" };
    println!("cargo:rerun-if-env-changed={occt_dir}");
    let occt = env::var_os(occt_dir)
        .filter(|_| {
            (wasm || target == env::var("HOST").unwrap()) && env::var_os("PAMATCAD_OCCT_SOURCE").is_none()
        })
        .unwrap_or_default();
    config.define("PAMATCAD_OCCT_DIR", occt);
    config.define("PAMATCAD_MUSL", if target.contains("linux-musl") { "ON" } else { "OFF" });
    println!("cargo:rerun-if-env-changed=PAMATCAD_BUILD_JOBS");
    if let Some(jobs) = env::var_os("PAMATCAD_BUILD_JOBS") {
        config.define("PAMATCAD_BUILD_JOBS", jobs);
    }
    for (env_name, setting) in [
        ("PAMATCAD_OCCT_SOURCE", "FETCHCONTENT_SOURCE_DIR_OCCT"),
        (
            "PAMATCAD_PLANEGCS_SOURCE",
            "FETCHCONTENT_SOURCE_DIR_PLANEGCS",
        ),
        ("PAMATCAD_EIGEN_SOURCE", "FETCHCONTENT_SOURCE_DIR_EIGEN"),
        ("PAMATCAD_BOOST_SOURCE", "FETCHCONTENT_SOURCE_DIR_BOOST"),
    ] {
        println!("cargo:rerun-if-env-changed={env_name}");
        // An omitted -D leaves the previous source override in CMakeCache.txt.
        config.define(setting, env::var_os(env_name).unwrap_or_default());
    }
    let install = config
        .out_dir(native_output)
        .profile("Release")
        .define("CMAKE_POSITION_INDEPENDENT_CODE", "ON")
        .build();
    println!("cargo:rustc-link-search=native={}/lib", install.display());
    for library in ["pamatcad_occt", "pamatcad_cam", "pamatcad_sketch"] {
        println!("cargo:rustc-link-lib=static={library}");
    }
    // Native executables link OCCT directly to avoid copying it into every core rlib.
    // The web build passes only libpamatcad_wasm.a to em++, so it must include OCCT.
    let occt_link = if target.starts_with("wasm") {
        "static"
    } else {
        "static:-bundle"
    };
    for library in [
        "TKDESTEP",
        "TKDE",
        "TKXCAF",
        "TKXSBase",
        "TKVCAF",
        "TKCAF",
        "TKV3d",
        "TKOffset",
        "TKFillet",
        "TKBool",
        "TKBO",
        "TKHLR",
        "TKLCAF",
        "TKMesh",
        "TKService",
        "TKCDF",
        "TKShHealing",
        "TKPrim",
        "TKTopAlgo",
        "TKGeomAlgo",
        "TKBRep",
        "TKGeomBase",
        "TKG3d",
        "TKG2d",
        "TKMath",
        "TKernel",
    ] {
        println!("cargo:rustc-link-lib={occt_link}={library}");
    }
    if target.contains("apple") {
        println!("cargo:rustc-link-lib=c++");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=IOKit");
    } else if target.contains("linux-musl") {
        // Keep the static C++ runtime after the OCCT archives in link order.
        println!("cargo:rustc-link-lib=static:-bundle=stdc++");
    } else if target.contains("linux") {
        println!("cargo:rustc-link-lib=stdc++");
    } else if target.contains("windows") {
        for library in ["user32", "advapi32", "psapi", "gdi32", "winmm", "wsock32"] {
            println!("cargo:rustc-link-lib={library}");
        }
    }
}
