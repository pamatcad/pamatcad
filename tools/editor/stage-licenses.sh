#!/usr/bin/env bash
set -euo pipefail
dest=$1
mkdir -p "$dest"
cp LICENSE NOTICE THIRD_PARTY_NOTICES.md native/sketch/fonts/OFL.txt "$dest/"
cp "$PAMATCAD_NATIVE_DIR"/share/pamatcad/licenses/*.txt "$dest/"
occt_docs="$PAMATCAD_OCCT_DIR/share/doc/opencascade"
if [[ -f "$PAMATCAD_OCCT_DIR/LICENSE_LGPL_21.txt" ]]; then occt_docs=$PAMATCAD_OCCT_DIR; fi
cp "$occt_docs"/{LICENSE_LGPL_21,OCCT_LGPL_EXCEPTION}.txt "$dest/"
cp "$PAMATCAD_NATIVE_DIR"/build/_deps/boost-src/LICENSE_1_0.txt "$dest/Boost.txt"
cp "$PAMATCAD_NATIVE_DIR"/build/_deps/eigen-src/COPYING.MPL2 "$dest/Eigen-MPL2.txt"
if [[ -f node_modules/three/LICENSE ]]; then
  cp node_modules/three/LICENSE "$dest/Three.js.txt"
  cp node_modules/html-to-image/LICENSE "$dest/html-to-image.txt"
fi
