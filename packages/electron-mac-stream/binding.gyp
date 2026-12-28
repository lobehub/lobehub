{
  "targets": [
    {
      "target_name": "lobehub_mac_stream",
      "sources": [
        "native/addon.mm",
        "native/Cursor.mm",
        "native/DisplayInput.mm",
        "native/DisplaySource.mm",
        "native/KeyCapture.mm",
        "native/OpusEncoder.mm",
        "native/Pasteboard.mm",
        "native/ProcessTapSource.mm",
        "native/ScreenLock.mm",
        "native/SimulatorHID.mm",
        "native/SimulatorSource.mm",
        "native/VideoEncoder.mm",
        "native/WindowList.mm"
      ],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")"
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
        "native/DropHelper.mm"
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
