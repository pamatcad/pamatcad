include(FetchContent)
enable_language(C)
FetchContent_Declare(quickjs
  URL https://bellard.org/quickjs/quickjs-2025-09-13-2.tar.xz
  URL_HASH SHA256=996c6b5018fc955ad4d06426d0e9cb713685a00c825aa5c0418bd53f7df8b0b4
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE SOURCE_SUBDIR unused)
FetchContent_Declare(clipper
  URL https://codeload.github.com/AngusJohnson/Clipper2/tar.gz/refs/tags/Clipper2_1.5.4
  URL_HASH SHA256=9d8a35a29d04cd1b7b45f542c0ba48015feece1210036ea9e4efaad3140af4b0
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(quickjs clipper)
set(poly "${clipper_SOURCE_DIR}/CPP/Clipper2Lib")
add_library(pamatcad_cam STATIC bridge.cpp
  "${poly}/src/clipper.engine.cpp" "${poly}/src/clipper.offset.cpp" "${poly}/src/clipper.rectclip.cpp"
  "${quickjs_SOURCE_DIR}/quickjs.c" "${quickjs_SOURCE_DIR}/libregexp.c"
  "${quickjs_SOURCE_DIR}/libunicode.c" "${quickjs_SOURCE_DIR}/cutils.c" "${quickjs_SOURCE_DIR}/dtoa.c")
target_compile_features(pamatcad_cam PRIVATE cxx_std_17)
target_compile_definitions(pamatcad_cam PRIVATE _GNU_SOURCE CONFIG_VERSION="2025-09-13")
configure_file("${quickjs_SOURCE_DIR}/quickjs.h" "${CMAKE_CURRENT_BINARY_DIR}/quickjs.h" COPYONLY)
target_include_directories(pamatcad_cam PRIVATE "${poly}/include" "${CMAKE_CURRENT_BINARY_DIR}")
install(TARGETS pamatcad_cam ARCHIVE DESTINATION lib)
foreach(dep quickjs clipper)
  install(FILES "${${dep}_SOURCE_DIR}/LICENSE" DESTINATION share/pamatcad/licenses RENAME ${dep}.txt)
endforeach()
