#!/bin/sh
# Fetches the upstream LOOM-8 files the web app uses, at the commit pinned in UPSTREAM_COMMIT, into web/vendor/
# (not committed): the sample bank and USB-MIDI code of the official Samples page (MPL-2.0, Charles Vestal and
# fm1-base's contributors) and LOOM-8's factory sounds as the official site publishes them.
#   web/tools/fetch-upstream.sh
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMMIT=$(cat "$ROOT/UPSTREAM_COMMIT")
V="$ROOT/web/vendor"
RAW="https://raw.githubusercontent.com/charlesvestal/fm1-loom/$COMMIT"
BASE=$(curl -fsSL "https://api.github.com/repos/charlesvestal/fm1-loom/contents/base?ref=$COMMIT" |
  sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' | head -1)
mkdir -p "$V/fm1-loom/app/web/samples" "$V/fm1-loom/base/web"
curl -fsSL "$RAW/app/web/samples/loom_samples.js" -o "$V/fm1-loom/app/web/samples/loom_samples.js"
curl -fsSL "https://raw.githubusercontent.com/charlesvestal/fm1-base/$BASE/web/fm1ports.js" -o "$V/fm1-loom/base/web/fm1ports.js"
curl -fsSL "https://charlesvestal.github.io/fm1-loom/samples/factory.bin" -o "$V/factory.bin"
printf '{"commit": "%s", "base": "%s"}\n' "$COMMIT" "$BASE" > "$V/upstream.json"
echo "upstream $COMMIT (fm1-base $BASE) -> $V"
