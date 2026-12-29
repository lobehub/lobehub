cmake_minimum_required(VERSION 3.24)
project(lobehub_remote_control LANGUAGES C CXX)

if(NOT WIN32)
  message(FATAL_ERROR "lobehub-remote-control builds on Windows only")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# The static MSVC runtime everywhere, like the vendored libraries: no redistributable to install.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_compile_definitions(WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
add_compile_options(/utf-8 /permissive- /W4 /bigobj)

set(VENDOR "${CMAKE_CURRENT_SOURCE_DIR}/vendor/libdatachannel")
if(NOT EXISTS "${VENDOR}/VERSION")
  message(FATAL_ERROR "Run scripts/build-deps.ps1 first")
endif()

add_library(rtc_static INTERFACE)
target_include_directories(rtc_static INTERFACE "${VENDOR}/include")
target_compile_definitions(rtc_static INTERFACE RTC_STATIC)
target_link_libraries(rtc_static INTERFACE
  "${VENDOR}/lib/datachannel.lib" "${VENDOR}/lib/juice.lib" "${VENDOR}/lib/srtp2.lib"
  "${VENDOR}/lib/usrsctp.lib" "${VENDOR}/lib/libssl.lib" "${VENDOR}/lib/libcrypto.lib"
  ws2_32 iphlpapi bcrypt crypt32 user32 advapi32)

# Capture, encoding and input, shared with the Electron addon (packages/electron-win-stream) so both
# publishers keep the same Media Foundation threading and SendInput behavior.
set(WIN_STREAM "${CMAKE_CURRENT_SOURCE_DIR}/../../packages/electron-win-stream/native")
add_library(win_media STATIC
  "${WIN_STREAM}/Display.cc" "${WIN_STREAM}/DisplayInput.cc" "${WIN_STREAM}/DisplayStream.cc"
  "${WIN_STREAM}/Encoder.cc" "${WIN_STREAM}/H264.cc")
target_include_directories(win_media PUBLIC "${WIN_STREAM}")
target_compile_options(win_media PRIVATE /EHsc /W3)
target_link_libraries(win_media PUBLIC winmm user32 shcore d3d11 dxgi mfplat mf mfuuid windowsapp)

# The publisher's PeerConnection, shared with the Mac native publisher (apps/stream-mac), so the SDP,
# SSRCs, payload types and DataChannels are the same for every viewer.
set(PUBLISHER_PEER "${CMAKE_CURRENT_SOURCE_DIR}/../stream-mac/Sources/CPublisherPeer")
add_library(publisher_peer STATIC "${PUBLISHER_PEER}/PublisherPeer.cpp")
target_include_directories(publisher_peer PUBLIC "${PUBLISHER_PEER}/include")
target_compile_options(publisher_peer PRIVATE /EHsc /W3)
target_link_libraries(publisher_peer PUBLIC rtc_static)

include(FetchContent)
# A copy in vendor/ (what build-deps.ps1 leaves there) when GitHub is unreachable from this machine.
set(GTEST_ZIP "${CMAKE_CURRENT_SOURCE_DIR}/vendor/googletest-1.15.2.zip")
if(NOT EXISTS "${GTEST_ZIP}")
  set(GTEST_ZIP https://github.com/google/googletest/archive/refs/tags/v1.15.2.zip)
endif()
FetchContent_Declare(googletest URL "${GTEST_ZIP}" DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
set(gtest_force_shared_crt OFF CACHE BOOL "" FORCE)
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(googletest)

enable_testing()
add_executable(remote_control_tests tests/smoke_test.cc tests/h264_test.cc tests/publisher_peer_test.cc)
target_link_libraries(remote_control_tests PRIVATE rtc_static win_media publisher_peer GTest::gtest_main)
include(GoogleTest)
gtest_discover_tests(remote_control_tests DISCOVERY_MODE PRE_TEST)
