fn main() {
    // Release packages stage a single external copy shared with the CLI.
    // Local desktop builds can still embed the viewer or run without it.
    let viewer = "../../../build/viewer-runtime.zip";
    let staged = "target/viewer-runtime.zip";
    println!("cargo:rerun-if-changed={viewer}");
    println!("cargo:rerun-if-changed={staged}");
    println!("cargo:rustc-check-cfg=cfg(bundled_viewer)");
    if std::path::Path::new(viewer).is_file() && !std::path::Path::new(staged).is_file() {
        println!("cargo:rustc-cfg=bundled_viewer");
    }
    tauri_build::build()
}
