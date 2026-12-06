#!/bin/bash
# Replaces the Jarvis installed on this Windows PC with a build of this checkout.
# It stops the running app, rebuilds the sidecar bundle and the release shell, then copies them over
# the install in %LOCALAPPDATA%\Jarvis (the folder the Windows installer creates) and starts it again.
#
#   ./upgrade.sh          # build and install
#   ./upgrade.sh --no-run # build and install, leave Jarvis closed
set -euo pipefail
cd "$(dirname "$0")"

DEST="$(cygpath -u "${LOCALAPPDATA:?LOCALAPPDATA is not set}")/Jarvis"
if [ ! -f "$DEST/jarvis.exe" ]; then
  printf 'error: no Jarvis install in %s\n' "$DEST" >&2
  exit 1
fi

RUN=1
for a in "$@"; do [ "$a" = "--no-run" ] && RUN=0; done

say() { printf '%s\n' "-> $*"; }

say "stopping Jarvis"
for p in jarvis.exe jarvis-node.exe jarvis-voice.exe jarvis-hands.exe; do
  MSYS2_ARG_CONV_EXCL='*' taskkill /F /IM "$p" >/dev/null 2>&1 || true
done

say "building the sidecar bundle"
(cd sidecar && bash bundle.sh)

say "building the release shell"
(cd src-tauri && cargo build --release --locked)

# The Windows helpers ship beside the app and are spawned by the shell, so they must be the build that matches
# it: an older jarvis-voice can't read the newer speech model (it reports the model missing every time).
TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
case "$TRIPLE" in
  *-windows-*)
    say "building the helpers"
    for h in voice hands; do
      cargo build --release --locked --manifest-path "src-tauri/$h-win/Cargo.toml" --target "$TRIPLE"
      cp "src-tauri/$h-win/target/$TRIPLE/release/jarvis-$h.exe" "src-tauri/binaries/jarvis-$h-$TRIPLE.exe"
    done ;;
esac

say "installing into $DEST"
cp src-tauri/target/release/jarvis.exe "$DEST/jarvis.exe"
case "$TRIPLE" in
  *-windows-*)
    case "$(uname -s)" in
      MINGW*|MSYS*) cp "src-tauri/binaries/jarvis-voice-$TRIPLE.exe" "$DEST/jarvis-voice.exe"
                    cp "src-tauri/binaries/jarvis-hands-$TRIPLE.exe" "$DEST/jarvis-hands.exe" ;;
    esac ;;
esac
rm -rf "$DEST/sidecar"
mkdir -p "$DEST/sidecar"
cp -R sidecar/dist/. "$DEST/sidecar/"

if [ "$RUN" = 1 ]; then
  say "starting Jarvis"
  # Detached, so this script does not wait on the app it just started.
  cmd //c start "" "$(cygpath -w "$DEST/jarvis.exe")"
fi

say "done"
