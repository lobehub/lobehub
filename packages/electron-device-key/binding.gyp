{
  "targets": [
    {
      "target_name": "lobehub_device_key",
      "sources": ["native/addon.cc"],
      "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")"],
      "dependencies": ["<!(node -p \"require('node-addon-api').gyp\")"],
      "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS"],
      "conditions": [
        [
          "OS=='mac'",
          {
            "sources": ["native/DeviceKeyMac.mm"],
            "xcode_settings": {
              "OTHER_CPLUSPLUSFLAGS": ["-fobjc-arc", "-std=c++17"],
              "OTHER_LDFLAGS": ["-framework Foundation", "-framework Security"],
              "MACOSX_DEPLOYMENT_TARGET": "12.0"
            }
          }
        ],
        [
          "OS=='win'",
          {
            "sources": ["native/DeviceKeyWin.cc"],
            "defines": ["WIN32_LEAN_AND_MEAN", "NOMINMAX", "UNICODE", "_UNICODE"],
            "libraries": ["ncrypt.lib"]
          }
        ],
        [
          "OS=='linux'",
          {
            "sources": ["native/DeviceKeyLinux.cc"],
            "cflags_cc": ["-std=c++17"],
            "libraries": ["-ldl"]
          }
        ]
      ]
    }
  ]
}
