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
              "native/DisplayInput.cc"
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
              "shcore.lib"
            ]
          }
        ]
      ]
    }
  ]
}
