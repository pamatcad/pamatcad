cmake_minimum_required(VERSION 3.24)
project(PamatCADGeometry LANGUAGES CXX)
include(ExternalProject)
include(dependencies.cmake)
if(MSVC)
  add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:/EHsc>")
endif()
add_subdirectory(../sketch sketch)

set(occt_install "${CMAKE_BINARY_DIR}/occt-${PAMATCAD_OCCT_VERSION}-install")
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
  add_compile_options(-fexceptions)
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
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/bounded-draft.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/same-domain-frames.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/guide-approximation.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/sweep-validation.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/patches/chamfer-apex.cmake"
  "${CMAKE_CURRENT_SOURCE_DIR}/sweep_validation.hxx")

add_library(pamatcad_occt STATIC bridge.cpp cam.cpp fillet.cpp chamfer.cpp offset_face.cpp shell.cpp extrusion.cpp revolution.cpp sweep.cpp loft.cpp construction.cpp boolean.cpp scene_io.cpp proxy.cpp sketch.cpp intersect_sketch.cpp measure.cpp)
target_compile_features(pamatcad_occt PRIVATE cxx_std_17)
target_include_directories(pamatcad_occt SYSTEM PRIVATE "${occt_install}/include/opencascade")
add_dependencies(pamatcad_occt occt_build)
install(TARGETS pamatcad_occt ARCHIVE DESTINATION lib)
install(DIRECTORY "${occt_install}/lib/" DESTINATION lib
  FILES_MATCHING PATTERN "*.a" PATTERN "*.lib")


target_sources(pamatcad_occt PRIVATE ../mesh/simplify.cpp
  "${meshoptimizer_SOURCE_DIR}/src/simplifier.cpp"
  "${meshoptimizer_SOURCE_DIR}/src/allocator.cpp")
target_include_directories(pamatcad_occt PRIVATE "${meshoptimizer_SOURCE_DIR}/src")
install(FILES "${meshoptimizer_SOURCE_DIR}/LICENSE.md" DESTINATION share/pamatcad/licenses RENAME meshoptimizer.txt)
add_subdirectory(../cam cam)
