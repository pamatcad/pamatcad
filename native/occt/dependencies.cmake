include(FetchContent)
set(PAMATCAD_OCCT_VERSION 8.0.2)
if(EMSCRIPTEN)
  # OCCT 8.0.2 and Clipper 1.5.4 rely on transitive includes removed in libc++ 23.
  set(emscripten_headers -D_LIBCPP_KEEP_TRANSITIVE_INCLUDES_LLVM23)
  add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:${emscripten_headers}>")
endif()
# CI restores only the patched kernel installation. Never reuse a build tree.
if(PAMATCAD_OCCT_DIR)
  file(TO_CMAKE_PATH "${PAMATCAD_OCCT_DIR}" occt_install)
  set(headers "${occt_install}/include/opencascade")
  file(STRINGS "${headers}/Standard_Version.hxx" version REGEX "^#define OCC_VERSION_COMPLETE ")
  if(NOT version STREQUAL "#define OCC_VERSION_COMPLETE \"${PAMATCAD_OCCT_VERSION}\"" OR
      NOT EXISTS "${headers}/IntPatch_PamatSweepValidation.hxx" OR
      NOT EXISTS "${occt_install}/lib/${CMAKE_STATIC_LIBRARY_PREFIX}TKernel${CMAKE_STATIC_LIBRARY_SUFFIX}")
    message(FATAL_ERROR "Invalid PamatCAD OCCT installation at ${occt_install}")
  endif()
  file(SHA256 "${headers}/IntPatch_PamatSweepValidation.hxx" installed_budget)
  file(SHA256 "${CMAKE_CURRENT_LIST_DIR}/sweep_validation.hxx" expected_budget)
  if(NOT installed_budget STREQUAL expected_budget)
    message(FATAL_ERROR "Rebuild the cached OCCT installation with the current Sweep validation patch")
  endif()
  return()
endif()

string(REPLACE "." "_" occt_tag "${PAMATCAD_OCCT_VERSION}")
FetchContent_Declare(occt
  URL https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/V${occt_tag}
  URL_HASH SHA256=4b3ecaa559cd4f772a8a763668ca692bf79a36b05c41e8871139eb8d4625de9c
  TIMEOUT 120
  INACTIVITY_TIMEOUT 20
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(occt)

# CMake binds a configured build directory to one source tree. Keep the
# original directory usable when switching to or from a source override.
set(occt_build_dir "${CMAKE_BINARY_DIR}/occt-${PAMATCAD_OCCT_VERSION}")
if(EXISTS "${occt_build_dir}/CMakeCache.txt")
  file(STRINGS "${occt_build_dir}/CMakeCache.txt" previous_source REGEX "^CMAKE_HOME_DIRECTORY:INTERNAL=")
  if(NOT previous_source STREQUAL "CMAKE_HOME_DIRECTORY:INTERNAL=${occt_SOURCE_DIR}")
    string(SHA256 source_hash "${occt_SOURCE_DIR}")
    string(SUBSTRING "${source_hash}" 0 12 source_id)
    string(APPEND occt_build_dir "-${source_id}")
  endif()
endif()
if(PAMATCAD_OCCT_ONLY)
  set(occt_install "${CMAKE_INSTALL_PREFIX}")
else()
  set(occt_install "${occt_build_dir}-install")
endif()
set(occt_options
  -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON
  -DBUILD_LIBRARY_TYPE=Static -DBUILD_RELEASE_DISABLE_EXCEPTIONS=OFF
  -DCMAKE_EXPORT_NO_PACKAGE_REGISTRY=ON
  -DUSE_FREETYPE=OFF -DUSE_TK=OFF -DUSE_TCL=OFF -DUSE_XLIB=OFF -DUSE_OPENGL=OFF
  "-DBUILD_ADDITIONAL_TOOLKITS=TKOffset TKBO TKMesh TKDESTEP"
  "-DINSTALL_DIR=${occt_install}"
  -DINSTALL_DIR_INCLUDE=include/opencascade -DINSTALL_DIR_LIB=lib)
set(PAMATCAD_BUILD_JOBS 4 CACHE STRING "Parallel OCCT compilation jobs")
if(EMSCRIPTEN)
  list(APPEND occt_options "-DCMAKE_TOOLCHAIN_FILE=${CMAKE_TOOLCHAIN_FILE}"
    "-DCMAKE_CXX_FLAGS=-fexceptions ${emscripten_headers}" "-DUSE_GLES2=OFF")
endif()
foreach(module FoundationClasses ModelingData ModelingAlgorithms Visualization ApplicationFramework DataExchange Draw)
  list(APPEND occt_options "-DBUILD_MODULE_${module}=OFF")
endforeach()
set(occt_patches bounded-draft same-domain-frames guide-approximation sweep-validation chamfer-apex)
if(PAMATCAD_MUSL)
  list(APPEND occt_patches stack-trace)
endif()
set(patch_commands)
set(patch_files)
foreach(patch IN LISTS occt_patches)
  set(script "${CMAKE_CURRENT_SOURCE_DIR}/patches/${patch}.cmake")
  list(APPEND patch_files "${script}")
  if(patch_commands)
    list(APPEND patch_commands COMMAND)
  endif()
  list(APPEND patch_commands "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}" -P "${script}")
endforeach()
ExternalProject_Add(occt_build
  PREFIX "${occt_build_dir}-prefix"
  SOURCE_DIR "${occt_SOURCE_DIR}"
  BINARY_DIR "${occt_build_dir}"
  DOWNLOAD_COMMAND "" UPDATE_COMMAND ""
  PATCH_COMMAND ${patch_commands}
  CMAKE_ARGS ${occt_options}
  BUILD_COMMAND "${CMAKE_COMMAND}" --build <BINARY_DIR> --config Release --parallel ${PAMATCAD_BUILD_JOBS}
  INSTALL_COMMAND "${CMAKE_COMMAND}" --install <BINARY_DIR> --config Release
  LOG_CONFIGURE TRUE LOG_BUILD TRUE LOG_INSTALL TRUE LOG_OUTPUT_ON_FAILURE TRUE)
ExternalProject_Add_StepDependencies(occt_build patch
  ${patch_files}
  "${CMAKE_CURRENT_SOURCE_DIR}/sweep_validation.hxx")
