{
  "targets": [
    {
      "target_name": "lobehub_mac_stream",
      "sources": [
        "native/addon.mm",
        "../mac-media/Sources/MacMedia/capture/Cursor.mm",
        "../mac-media/Sources/MacMedia/capture/DisplaySource.mm",
        "../mac-media/Sources/MacMedia/capture/ProcessTapSource.mm",
        "../mac-media/Sources/MacMedia/capture/WindowList.mm",
        "../mac-media/Sources/MacMedia/clipboard/Pasteboard.mm",
        "../mac-media/Sources/MacMedia/encode/OpusEncoder.mm",
        "../mac-media/Sources/MacMedia/encode/VideoEncoder.mm",
        "../mac-media/Sources/MacMedia/input/DisplayInput.mm",
        "../mac-media/Sources/MacMedia/input/KeyCapture.mm",
        "../mac-media/Sources/MacMedia/lock/ScreenLock.mm",
        "../mac-media/Sources/MacMedia/simulator/SimulatorHID.mm",
        "../mac-media/Sources/MacMedia/simulator/SimulatorSource.mm"
      ],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")",
        "../mac-media/Sources/MacMedia/capture",
        "../mac-media/Sources/MacMedia/encode",
        "../mac-media/Sources/MacMedia/input",
        "../mac-media/Sources/MacMedia/simulator",
        "../mac-media/Sources/MacMedia/clipboard",
        "../mac-media/Sources/MacMedia/lock"
      ],
      "dependencies": [
        "<!(node -p \"require('node-addon-api').gyp\")"
      ],
      "defines": [
        "NAPI_DISABLE_CPP_EXCEPTIONS"
      ],
      "conditions": [
        [
          "OS=='mac'",
          {
            "xcode_settings": {
              "OTHER_CPLUSPLUSFLAGS": [
                "-fobjc-arc",
                "-std=c++17"
              ],
              "OTHER_LDFLAGS": [
                "-framework Foundation",
                "-framework AppKit",
                "-framework ApplicationServices",
                "-framework AudioToolbox",
                "-framework CoreAudio",
                "-framework CoreGraphics",
                "-framework CoreMedia",
                "-framework CoreVideo",
                "-framework IOKit",
                "-framework IOSurface",
                "-framework ScreenCaptureKit",
                "-framework VideoToolbox"
              ],
              "MACOSX_DEPLOYMENT_TARGET": "14.2"
            }
          }
        ]
      ]
    },
    {
      "target_name": "lobehub-drop",
      "type": "executable",
      "sources": [
        "../mac-media/tools/DropHelper.mm"
      ],
      "conditions": [
        [
          "OS=='mac'",
          {
            "xcode_settings": {
              "OTHER_CPLUSPLUSFLAGS": [
                "-fobjc-arc",
                "-std=c++17"
              ],
              "OTHER_LDFLAGS": [
                "-framework Foundation",
                "-framework AppKit",
                "-framework ApplicationServices",
                "-framework CoreGraphics"
              ],
              "MACOSX_DEPLOYMENT_TARGET": "14.2"
            }
          }
        ]
      ]
    }
  ]
}
