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

# libopus, which build-deps.ps1 takes from vcpkg: the desktop's sound as Opus.
set(OPUS "${CMAKE_CURRENT_SOURCE_DIR}/vendor/opus")
if(NOT EXISTS "${OPUS}/lib/opus.lib")
  message(FATAL_ERROR "Run scripts/build-deps.ps1 first (libopus is missing)")
endif()
add_library(opus_static INTERFACE)
target_include_directories(opus_static INTERFACE "${OPUS}/include")
target_link_libraries(opus_static INTERFACE "${OPUS}/lib/opus.lib")

# Capture, encoding and input, shared with the Electron addon (packages/electron-win-stream) so both
# publishers keep the same Media Foundation threading and SendInput behavior.
set(WIN_STREAM "${CMAKE_CURRENT_SOURCE_DIR}/../../packages/electron-win-stream/native")
add_library(win_media STATIC
  "${WIN_STREAM}/Display.cc" "${WIN_STREAM}/DisplayInput.cc" "${WIN_STREAM}/DisplayStream.cc" "${WIN_STREAM}/Duplication.cc"
  "${WIN_STREAM}/HdrToSdr.cc"
  "${WIN_STREAM}/Encoder.cc" "${WIN_STREAM}/H264.cc")
target_include_directories(win_media PUBLIC "${WIN_STREAM}")
target_compile_options(win_media PRIVATE /EHsc /W3)
target_link_libraries(win_media PUBLIC winmm user32 shcore d3d11 d3dcompiler dxgi mfplat mf mfuuid windowsapp)

# The publisher's PeerConnection, shared with the Mac native publisher (apps/stream-mac), so the SDP,
# SSRCs, payload types and DataChannels are the same for every viewer.
set(PUBLISHER_PEER "${CMAKE_CURRENT_SOURCE_DIR}/../stream-mac/Sources/CPublisherPeer")
add_library(publisher_peer STATIC "${PUBLISHER_PEER}/PublisherPeer.cpp")
target_include_directories(publisher_peer PUBLIC "${PUBLISHER_PEER}/include")
target_compile_options(publisher_peer PRIVATE /EHsc /W3)
target_link_libraries(publisher_peer PUBLIC rtc_static)

# nlohmann/json, which libdatachannel carries in its source.
set(NLOHMANN_JSON "${CMAKE_CURRENT_SOURCE_DIR}/vendor/src/libdatachannel-v0.24.6/deps/json/single_include")

# The version LobeHub ships it with (CI passes LobeHub's), four parts for the version resource.
set(RC_VERSION "0.0.0.0" CACHE STRING "Program version, a.b.c.d")
if(NOT RC_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$")
  message(FATAL_ERROR "RC_VERSION must have four numeric parts, got '${RC_VERSION}'")
endif()
string(REPLACE "." "," RC_VERSION_COMMAS "${RC_VERSION}")
# Ed25519 key publisher programs must be signed with. Empty: a development key made for this build
# folder (build/dev-signing-key.hex), and the program is signed with it after every build.
set(LOBEHUB_RC_PUBLIC_KEY "" CACHE STRING "Ed25519 public key, hex")

add_library(rc_crypto STATIC src/common/Crypto.cc src/service/Signature.cc)
target_include_directories(rc_crypto PUBLIC src)
target_compile_options(rc_crypto PRIVATE /EHsc /WX)
target_link_libraries(rc_crypto PUBLIC rtc_static version)
add_executable(rc_sign tools/rc_sign.cc)
target_link_libraries(rc_sign PRIVATE rc_crypto)

set(GENERATED "${CMAKE_CURRENT_BINARY_DIR}/generated")
set(DEV_KEY "${CMAKE_CURRENT_BINARY_DIR}/dev-signing-key.hex")
if(LOBEHUB_RC_PUBLIC_KEY)
  add_custom_command(OUTPUT "${GENERATED}/rc_public_key.h"
    COMMAND rc_sign public-header ${LOBEHUB_RC_PUBLIC_KEY} "${GENERATED}/rc_public_key.h" DEPENDS rc_sign)
else()
  add_custom_command(OUTPUT "${GENERATED}/rc_public_key.h"
    COMMAND rc_sign keygen "${GENERATED}/rc_public_key.h" "${DEV_KEY}" DEPENDS rc_sign)
endif()
add_custom_target(rc_public_key DEPENDS "${GENERATED}/rc_public_key.h")

# The program's own code, a library so the tests link what the program runs.
add_library(remote_control_core STATIC
  src/app/PublisherRuntime.cc src/common/SerialQueue.cc
  src/service/Config.cc src/service/Install.cc src/service/Placement.cc src/service/Service.cc src/ui/PresencePill.cc
  src/gateway/GatewayClient.cc src/gateway/GatewayMessages.cc src/gateway/WinHttpWebSocket.cc src/gateway/ProxyUrl.cc
  src/helper/HelperProtocol.cc src/helper/PipeServer.cc
  src/stream/DesktopController.cc src/stream/PeerSession.cc src/stream/Policy.cc src/stream/SessionManager.cc
  src/stream/StreamProtocol.cc src/stream/SharedDisplay.cc src/stream/Clipboard.cc src/stream/FileReceiver.cc src/stream/RdpTunnel.cc src/stream/RdpUdpRelay.cc src/stream/RdpFrameRate.cc
  src/stream/DropProbe.cc
  src/media/WindowsCursor.cc src/media/WindowsDesktop.cc src/media/WindowsAudio.cc src/media/WindowsClipboard.cc
  src/media/WindowsFiles.cc src/media/DropTool.cc src/media/WindowsDropProbe.cc src/media/WindowsRdp.cc src/media/WindowsRdpUdp.cc src/media/WindowsRdpDrop.cc
  src/media/DragCatch.cc src/media/WindowsRdpDragOut.cc
  src/stream/CursorWatch.cc
  src/input/InputBridge.cc src/input/ScanCodes.cc)
target_include_directories(remote_control_core PUBLIC src "${NLOHMANN_JSON}" "${GENERATED}")
target_compile_options(remote_control_core PRIVATE /EHsc /WX)
target_link_libraries(remote_control_core PUBLIC rc_crypto win_media publisher_peer opus_static advapi32 winhttp windowscodecs ole32
  gdi32 wtsapi32 userenv shell32 d2d1 dwrite shcore dwmapi version netapi32)
add_dependencies(remote_control_core rc_public_key)

configure_file(resources/version.rc.in "${GENERATED}/version.rc" @ONLY)
add_executable(lobehub_remote_control WIN32 src/main.cc "${GENERATED}/version.rc")
set_target_properties(lobehub_remote_control PROPERTIES OUTPUT_NAME lobehub-remote-control)
target_compile_definitions(lobehub_remote_control PRIVATE LOBEHUB_RC_VERSION="${RC_VERSION}")
target_compile_options(lobehub_remote_control PRIVATE /EHsc /WX)
target_link_libraries(lobehub_remote_control PRIVATE remote_control_core)
if(NOT LOBEHUB_RC_PUBLIC_KEY)
  add_custom_command(TARGET lobehub_remote_control POST_BUILD
    COMMAND rc_sign sign "$<TARGET_FILE:lobehub_remote_control>" "${DEV_KEY}")
endif()

# Packaging builds (apps/desktop/scripts/remoteControlWin.mjs) turn the tests off: no GoogleTest download.
option(LOBEHUB_RC_TESTS "Build the tests" ON)
if(LOBEHUB_RC_TESTS)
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
add_executable(remote_control_tests tests/smoke_test.cc tests/h264_test.cc tests/publisher_peer_test.cc tests/turn_relay_test.cc tests/rdp_frame_rate_test.cc
  tests/helper_protocol_test.cc tests/pipe_server_test.cc
  tests/gateway_messages_test.cc tests/gateway_client_test.cc tests/gateway_live_test.cc
  tests/stream_policy_test.cc tests/stream_protocol_test.cc tests/session_manager_test.cc
  tests/desktop_video_test.cc tests/scan_codes_test.cc tests/input_bridge_test.cc
  tests/cursor_watch_test.cc tests/windows_cursor_test.cc tests/crypto_test.cc tests/publisher_runtime_test.cc
  tests/install_test.cc tests/presence_pill_test.cc tests/shared_display_test.cc
  tests/clipboard_test.cc tests/windows_clipboard_test.cc tests/file_receiver_test.cc tests/windows_files_test.cc
  tests/drag_catch_test.cc tests/rdp_tunnel_test.cc tests/placement_test.cc tests/windows_rdp_test.cc tests/rdp_session_test.cc
  tests/hardware_encoder_test.cc tests/drop_probe_test.cc tests/rdp_udp_peer_test.cc tests/rdp_udp_relay_test.cc)
# The viewer end, for loopback tests against a real PeerConnection.
add_library(viewer_peer STATIC "${PUBLISHER_PEER}/ViewerPeer.cpp")
target_include_directories(viewer_peer PUBLIC "${PUBLISHER_PEER}/include")
target_compile_options(viewer_peer PRIVATE /EHsc /W3)
target_link_libraries(viewer_peer PUBLIC rtc_static)
target_link_libraries(remote_control_tests PRIVATE viewer_peer rtc_static win_media publisher_peer remote_control_core GTest::gtest_main)
target_compile_definitions(remote_control_tests PRIVATE
  HELPER_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/../desktop/src/main/modules/streaming/native/__fixtures__/helper-protocol"
  WINDOWS_SCAN_CODES_TS="${CMAKE_CURRENT_SOURCE_DIR}/../desktop/src/main/modules/streaming/input/windowsScanCodes.ts")
include(GoogleTest)
gtest_discover_tests(remote_control_tests DISCOVERY_MODE PRE_TEST)
endif()
