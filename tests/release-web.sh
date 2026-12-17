#!/usr/bin/env bash
# Exercise the installed CLI without a build-tree or environment override.
set -euo pipefail
cli=$1
fixture=$2
site=$3
unset PAMATCAD_VIEWER_RUNTIME
"$cli" export-web "$fixture/model.pamatcad" --config "$fixture/config.json" --output "$site"
for file in index.html viewer.js viewer.css model.pamatcad config.json revision.txt preview.bin \
            wasm/pamatcad.mjs wasm/pamatcad.wasm licenses/LICENSE_LGPL_21.txt; do
  test -s "$site/$file"
done
# The CLI verifies the asset hashes when loading the runtime. Compare the resulting
# manifest to the one from the browser, including its custom HTML and CSS.
test "$(<"$site/runtime.json")" = "$(<"$fixture/runtime.json")"
