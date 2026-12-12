cmake_minimum_required(VERSION 3.24)
project(muse_clap LANGUAGES CXX)

if(NOT WIN32 OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "The reference host requires 64-bit Windows")
endif()

include(FetchContent)
# Only consume headers. Do not build examples, install packages or run upstream tests.
FetchContent_Declare(clap
  URL https://codeload.github.com/free-audio/clap/zip/e0657772aac32bb40ab383d9bc2e342ee77aab6a
  URL_HASH SHA256=902d185ae3b9b379e540aa38bb8248e03a1a2dff4ac859b94734d376c9fe1021
  SOURCE_SUBDIR include)
FetchContent_Declare(json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
  SOURCE_SUBDIR include)
FetchContent_MakeAvailable(clap json)
configure_file("${clap_SOURCE_DIR}/LICENSE" licenses/CLAP.txt COPYONLY)
configure_file("${json_SOURCE_DIR}/LICENSE.MIT" licenses/nlohmann-json.txt COPYONLY)

add_executable(muse-clap-host host.cpp render.cpp)
target_include_directories(muse-clap-host SYSTEM PRIVATE "${json_SOURCE_DIR}/include")
target_compile_definitions(muse-clap-host PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN CLAP_EXPORT=)
target_link_libraries(muse-clap-host PRIVATE bcrypt)

add_library(reference-sine MODULE reference-sine.cpp)
set_target_properties(reference-sine PROPERTIES PREFIX "" SUFFIX ".clap")
foreach(target muse-clap-host reference-sine)
  target_compile_features(${target} PRIVATE cxx_std_17)
  target_include_directories(${target} SYSTEM PRIVATE "${clap_SOURCE_DIR}/include")
  set_target_properties(${target} PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<CONFIG>"
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<CONFIG>")
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4 /utf-8 /permissive-)
  elseif(MINGW)
    target_compile_options(${target} PRIVATE -Wall -Wextra)
    target_link_options(${target} PRIVATE -static)
  endif()
endforeach()
