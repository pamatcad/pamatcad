include(FetchContent)
enable_language(C)
FetchContent_Declare(quickjs
  URL https://codeload.github.com/quickjs-ng/quickjs/tar.gz/refs/tags/v0.18.0
  URL_HASH SHA256=28bcd89aa3683fd2a946537e5ce3f11cc46b5cbf3383c7561aaef3df5ff9f1dd
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE SOURCE_SUBDIR unused)
FetchContent_Declare(clipper
  URL https://codeload.github.com/AngusJohnson/Clipper2/tar.gz/refs/tags/Clipper2_1.5.4
  URL_HASH SHA256=9d8a35a29d04cd1b7b45f542c0ba48015feece1210036ea9e4efaad3140af4b0
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(quickjs clipper)
set(quickjs_sources
  "${quickjs_SOURCE_DIR}/quickjs.c" "${quickjs_SOURCE_DIR}/libregexp.c"
  "${quickjs_SOURCE_DIR}/libunicode.c" "${quickjs_SOURCE_DIR}/dtoa.c")
set(poly "${clipper_SOURCE_DIR}/CPP/Clipper2Lib")
add_library(pamatcad_cam STATIC bridge.cpp ${quickjs_sources}
  "${poly}/src/clipper.engine.cpp" "${poly}/src/clipper.offset.cpp" "${poly}/src/clipper.rectclip.cpp")
target_compile_features(pamatcad_cam PRIVATE c_std_11 cxx_std_17)
target_compile_definitions(pamatcad_cam PRIVATE _GNU_SOURCE)
if(WIN32)
  target_compile_definitions(pamatcad_cam PRIVATE WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0601)
endif()
if(CMAKE_C_COMPILER_ID STREQUAL "MSVC")
  # Visual Studio evaluates target-wide language flags as C++ for mixed targets.
  set_source_files_properties(${quickjs_sources} PROPERTIES COMPILE_OPTIONS "/std:c11;/experimental:c11atomics")
endif()
target_include_directories(pamatcad_cam PRIVATE "${poly}/include" "${quickjs_SOURCE_DIR}")
install(TARGETS pamatcad_cam ARCHIVE DESTINATION lib)
foreach(dep quickjs clipper)
  install(FILES "${${dep}_SOURCE_DIR}/LICENSE" DESTINATION share/pamatcad/licenses RENAME ${dep}.txt)
endforeach()
