# scrcpy server

`scrcpy-server-v5.1` is the unmodified release asset of
[scrcpy v5.1](https://github.com/Genymobile/scrcpy/releases/tag/v5.1) (Apache-2.0, see `LICENSE`).
Remote view pushes it to an Android phone to mirror and control it.

It is committed so that neither a build nor a user ever downloads it: GitHub can stall from some
networks. The stream host build copies it next to `streamHost.js` and fails if its SHA-256 differs
from `SCRCPY_SERVER_SHA256` in `src/main/modules/streaming/sources/android/scrcpyServer.ts`.

To upgrade: replace the file with the new release asset, update `SCRCPY_SERVER_VERSION` and
`SCRCPY_SERVER_SHA256` there, and check the wire format in `scrcpyProtocol.ts` against the new
version's `app/src/control_msg.c` and `app/src/demuxer.c`.
