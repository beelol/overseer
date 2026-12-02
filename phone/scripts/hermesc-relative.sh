#!/usr/bin/env bash
# hermesc for the Release bundle phase (react-native-xcode.sh, through HERMES_CLI_PATH in
# ios/.xcode.env, plugins/with-release-paths.js). Hermes records the file name it was given in the
# bytecode; react-native-xcode.sh gives it the Metro bundle's absolute path under the build folder,
# which is under the builder's home (AC-330). This runs the same hermesc from that folder with the
# file's name alone. Every other argument, including the absolute -out path, is passed unchanged.
set -euo pipefail
real="${OVERSEER_HERMESC:-${PODS_ROOT:?PODS_ROOT is not set}/hermes-engine/destroot/bin/hermesc}"
[ "$#" -ge 1 ] || exec "$real"
input="${!#}"
if [ -f "$input" ]; then
  cd "$(dirname "$input")"
  exec "$real" "${@:1:$#-1}" "$(basename "$input")"
fi
exec "$real" "$@"
