{
  "targets": [
    {
      "target_name": "lobehub_win_stream",
      "sources": [
        "native/addon.cc"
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
          "OS=='win'",
          {
            "sources": [
              "native/Display.cc",
              "native/DisplayInput.cc",
              "native/DisplayStream.cc",
              "native/Duplication.cc",
              "native/HdrToSdr.cc",
              "native/OpaqueBounds.cc",
              "native/Encoder.cc",
              "native/H264.cc",
              "native/VideoStreamWrap.cc"
            ],
            "defines": [
              "WIN32_LEAN_AND_MEAN",
              "NOMINMAX",
              "UNICODE",
              "_UNICODE"
            ],
            "libraries": [
              "winmm.lib",
              "user32.lib",
              "shcore.lib",
              "d3d11.lib",
              "d3dcompiler.lib",
              "dxgi.lib",
              "mfplat.lib",
              "mf.lib",
              "mfuuid.lib",
              "windowsapp.lib"
            ],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "AdditionalOptions": [
                  "/bigobj",
                  "/permissive-"
                ]
              }
            }
          }
        ]
      ]
    }
  ]
}
