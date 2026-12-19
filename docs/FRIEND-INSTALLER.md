# Fresh Windows installation

The complete installer is intended for 64-bit Windows 10 or 11. It contains the app, Node runtime, Windows helpers and C++ runtime, offline WebView2 installer, local Qwen3-ASR speech recognition model, Agent Browser, a clean Chromium runtime, FFmpeg, and the local embedding model. Installation and first-run model adoption need several gigabytes of free disk space. The speech model is copied to the new user's local app data and verified before use.

The model *choices* include the configured public presets, including Qwen3.8 27B Uncensored and the Numes DeepSeek preset. No API key, account, chat, browser profile, personal settings or notes are intentionally included. Each user connects their own account or enters their own key in the Model/Accounts page. Online AI models still require internet access, and different providers can require different accounts or keys. Some optional external integrations require their own authorization.

The experimental local context-retrieval feature is currently behind `JARVIS_CONTEXT_V2=1` and is not enabled by default; it must not be described as a fully verified default feature. The installer is unsigned unless a signing certificate is separately configured, so Windows may show an unrecognized publisher warning.

The build is not an in-place migration test. Do not claim that it preserves a pre-existing installation until an upgrade has been tested with representative data and an independently restorable backup. See `THIRD-PARTY-BUNDLE.md` in the installed sidecar for component licensing and source links.

## Build notes

- Output: `showcase/tauri/src-tauri/target/release/bundle/nsis/Jarvis_0.2.13_x64-setup.exe` (1,587,030,463 bytes; SHA-256 `4b5ac127f7343d82a950381f9915da122c133e09237cd1e62920719a8486ba72`).
- The package is too large for NSIS solid compression: the installer compiler failed while mapping the single solid data block. It is built with per-file Deflate compression instead — in Tauri's generated `installer.nsi`, replace `SetCompressor /SOLID "zlib"` with `SetCompressor "zlib"`, then run NSIS `makensis` from that directory.
- The archive was verified with 7-Zip: 5,832 files, all 5,818 files from `sidecar/dist` present, full integrity test passed.
