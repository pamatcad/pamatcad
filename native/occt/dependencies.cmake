include(FetchContent)
set(PAMATCAD_OCCT_VERSION 8.0.2)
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

if(PAMATCAD_OCCT_ONLY)
  set(occt_install "${CMAKE_INSTALL_PREFIX}")
else()
  set(occt_install "${CMAKE_BINARY_DIR}/occt-${PAMATCAD_OCCT_VERSION}-install")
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
    "-DCMAKE_CXX_FLAGS=-fexceptions" "-DUSE_GLES2=OFF")
endif()
foreach(module FoundationClasses ModelingData ModelingAlgorithms Visualization ApplicationFramework DataExchange Draw)
  list(APPEND occt_options "-DBUILD_MODULE_${module}=OFF")
endforeach()
ExternalProject_Add(occt_build
  PREFIX "${CMAKE_BINARY_DIR}/occt-${PAMATCAD_OCCT_VERSION}-prefix"
  SOURCE_DIR "${occt_SOURCE_DIR}"
  BINARY_DIR "${CMAKE_BINARY_DIR}/occt-${PAMATCAD_OCCT_VERSION}"
  DOWNLOAD_COMMAND "" UPDATE_COMMAND ""
  PATCH_COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/stack-trace.cmake"
    COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/bounded-draft.cmake"
    COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/same-domain-frames.cmake"
    COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/guide-approximation.cmake"
    COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/sweep-validation.cmake"
    COMMAND "${CMAKE_COMMAND}" "-DOCCT_SOURCE=${occt_SOURCE_DIR}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/patches/chamfer-apex.cmake"
  CMAKE_ARGS ${occt_options}
  BUILD_COMMAND "${CMAKE_COMMAND}" --build <BINARY_DIR> --config Release --parallel ${PAMATCAD_BUILD_JOBS}
  INSTALL_COMMAND "${CMAKE_COMMAND}" --install <BINARY_DIR> --config Release
  LOG_CONFIGURE TRUE LOG_BUILD TRUE LOG_INSTALL TRUE LOG_OUTPUT_ON_FAILURE TRUE)
ExternalProject_Add_StepDependencies(occt_build patch
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/stack-trace.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/bounded-draft.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/same-domain-frames.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/guide-approximation.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/sweep-validation.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/chamfer-apex.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/sweep_validation.hxx")
