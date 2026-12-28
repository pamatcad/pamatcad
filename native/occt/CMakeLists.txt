cmake_minimum_required(VERSION 3.24)
project(PamatCADGeometry LANGUAGES CXX)
include(ExternalProject)
include(dependencies.cmake)
if(PAMATCAD_OCCT_ONLY)
  return()
endif()

FetchContent_Declare(meshoptimizer
  URL https://codeload.github.com/zeux/meshoptimizer/tar.gz/refs/tags/v1.1.1
  URL_HASH SHA256=30cd4d28fe71bf58c614c23c87fed385bac223acbb2dfaf343d20ffc3584a083
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(meshoptimizer)

if(MSVC)
  add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:/EHsc>")
endif()
add_subdirectory(../sketch sketch)
if(EMSCRIPTEN)
  add_compile_options(-fexceptions)
endif()

add_library(pamatcad_occt STATIC sheet_metal.cpp surface.cpp bridge.cpp cam.cpp fillet.cpp chamfer.cpp offset_face.cpp shell.cpp extrusion.cpp revolution.cpp sweep.cpp helical.cpp thread.cpp loft.cpp construction.cpp boolean.cpp cut_with_pins.cpp scene_io.cpp support.cpp proxy.cpp sketch.cpp intersect_sketch.cpp measure.cpp)
target_compile_features(pamatcad_occt PRIVATE cxx_std_17)
if(PAMATCAD_SWEEP_BENCHMARK AND NOT EMSCRIPTEN)
  set_property(SOURCE bridge.cpp sweep.cpp APPEND PROPERTY COMPILE_DEFINITIONS PAMATCAD_SWEEP_BENCHMARK)
endif()
target_include_directories(pamatcad_occt SYSTEM PRIVATE "${occt_install}/include/opencascade")
if(TARGET occt_build)
  add_dependencies(pamatcad_occt occt_build)
endif()
install(TARGETS pamatcad_occt ARCHIVE DESTINATION lib)
install(DIRECTORY "${occt_install}/lib/" DESTINATION lib
  FILES_MATCHING PATTERN "*.a" PATTERN "*.lib")


target_sources(pamatcad_occt PRIVATE ../mesh/simplify.cpp ../mesh/cut_with_pins.cpp
  "${meshoptimizer_SOURCE_DIR}/src/simplifier.cpp"
  "${meshoptimizer_SOURCE_DIR}/src/allocator.cpp")
target_include_directories(pamatcad_occt PRIVATE "${meshoptimizer_SOURCE_DIR}/src")
install(FILES "${meshoptimizer_SOURCE_DIR}/LICENSE.md" DESTINATION share/pamatcad/licenses RENAME meshoptimizer.txt)
add_subdirectory(../cam cam)
