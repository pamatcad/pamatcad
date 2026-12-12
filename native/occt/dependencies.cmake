include(FetchContent)
set(PAMATCAD_OCCT_VERSION 8.0.2)
string(REPLACE "." "_" occt_tag "${PAMATCAD_OCCT_VERSION}")
FetchContent_Declare(occt
  URL https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/V${occt_tag}
  URL_HASH SHA256=4b3ecaa559cd4f772a8a763668ca692bf79a36b05c41e8871139eb8d4625de9c
  TIMEOUT 120
  INACTIVITY_TIMEOUT 20
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(occt)


FetchContent_Declare(meshoptimizer
  URL https://codeload.github.com/zeux/meshoptimizer/tar.gz/refs/tags/v1.1.1
  URL_HASH SHA256=30cd4d28fe71bf58c614c23c87fed385bac223acbb2dfaf343d20ffc3584a083
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(meshoptimizer)
