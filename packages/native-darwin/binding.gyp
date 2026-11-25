{
  "targets": [
    {
      "target_name": "strukt_native",
      "sources": ["native/addon.c"],
      "defines": ["NAPI_VERSION=8"],
      "cflags": ["-Wall", "-Wextra"],
      "link_settings": {
        "libraries": ["-framework IOKit", "-framework CoreFoundation"]
      },
      "xcode_settings": {
        "MACOSX_DEPLOYMENT_TARGET": "13.0",
        "OTHER_CFLAGS": ["-Wall", "-Wextra", "-Werror"]
      }
    }
  ]
}
