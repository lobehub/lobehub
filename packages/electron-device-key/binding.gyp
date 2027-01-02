{
  "targets": [
    {
      "target_name": "lobehub_device_key",
      "sources": ["native/addon.cc"],
      "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")"],
      "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS"],
      "conditions": [
        [
          "OS=='mac'",
          {
            "sources": ["native/DeviceKeyMac.mm", "native/PasskeyMac.mm"],
            "variables": {
              "conditions": [
                ["target_arch=='x64'", { "swift_arch": "x86_64" }, { "swift_arch": "arm64" }]
              ]
            },
            # Swift's runtime is part of macOS; `-L` is where the SDK lists it.
            "actions": [
              {
                "action_name": "swift",
                "inputs": ["native/PostQuantum.swift"],
                "outputs": ["<(INTERMEDIATE_DIR)/PostQuantum.o"],
                "process_outputs_as_sources": 1,
                "action": [
                  "xcrun", "--sdk", "macosx", "swiftc",
                  "-emit-object", "-parse-as-library", "-wmo", "-O",
                  "-swift-version", "5",
                  "-module-name", "LobeHubPostQuantum",
                  "-target", "<(swift_arch)-apple-macosx12.0",
                  "-runtime-compatibility-version", "none",
                  "-o", "<@(_outputs)",
                  "<@(_inputs)"
                ]
              }
            ],
            "xcode_settings": {
              "OTHER_CPLUSPLUSFLAGS": ["-fobjc-arc", "-std=c++17"],
              "OTHER_LDFLAGS": [
                "-framework AppKit",
                "-framework AuthenticationServices",
                "-framework Foundation",
                "-framework Security",
                "-L/usr/lib/swift"
              ],
              "MACOSX_DEPLOYMENT_TARGET": "12.0"
            }
          }
        ],
        [
          "OS=='win'",
          {
            "sources": ["native/DeviceKeyWin.cc", "native/PasskeyWin.cc"],
            "defines": ["WIN32_LEAN_AND_MEAN", "NOMINMAX", "UNICODE", "_UNICODE"],
            "libraries": ["ncrypt.lib"]
          }
        ],
        [
          "OS=='linux'",
          {
            "sources": ["native/DeviceKeyLinux.cc", "native/PasskeyLinux.cc"],
            "cflags_cc": ["-std=c++17"],
            "libraries": ["-ldl"]
          }
        ]
      ]
    }
  ]
}
