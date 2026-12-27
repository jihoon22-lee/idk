#!/usr/bin/env bash
# Run real, pre-installed executables against disposable test profiles and a loopback-only fake API.
set -euo pipefail
cd "$(dirname "$0")/../../.."
bindings=()
if [[ -n "${IDK_TEST_SDK_PREFIX:-}" ]]; then
  test -f "$IDK_TEST_SDK_PREFIX/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"
  bindings+=(--ro-bind "$IDK_TEST_SDK_PREFIX/node_modules" /sdk/node_modules)
fi
for tool in node codex claude opencode pi omp; do
  path="$(command -v "$tool")" || { echo "missing $tool" >&2; exit 2; }
  exe="$(readlink -f "$path")"
  target="/cli/$tool"
  if [[ "$tool" == pi && -f "$(dirname "$exe")/package.json" ]]; then
    # Pi reads the adjacent distribution manifest and uses Photon to process image input.
    target=/pi/pi
    bindings+=(--ro-bind "$(dirname "$exe")/package.json" /pi/package.json)
    if [[ -f "$(dirname "$exe")/photon_rs_bg.wasm" ]]; then
      bindings+=(--ro-bind "$(dirname "$exe")/photon_rs_bg.wasm" /pi/photon_rs_bg.wasm)
    fi
  fi
  bindings+=(--ro-bind "$exe" "$target")
done
exec bwrap --unshare-all --new-session --die-with-parent \
  --ro-bind /usr /usr --symlink /usr/bin /bin --symlink /usr/lib /lib --symlink /usr/lib64 /lib64 \
  --tmpfs /tmp --dev /dev --proc /proc --dir /etc \
  --ro-bind /etc/passwd /etc/passwd --ro-bind /etc/group /etc/group "${bindings[@]}" \
  --ro-bind "$PWD/packages/providers" /work/packages/providers \
  --ro-bind "$PWD/node_modules" /work/node_modules --ro-bind "$PWD/package.json" /work/package.json \
  --ro-bind "$PWD/tsconfig.json" /work/tsconfig.json --dir /home/test --chdir /work \
  --clearenv --setenv HOME /home/test --setenv TERM dumb --setenv PATH /pi:/cli:/usr/bin:/bin \
  --setenv LANG C.UTF-8 --setenv IDK_TEST_FIXTURE loopback-only \
  --setenv NO_COLOR 1 --setenv CI 1 -- /cli/node --import tsx packages/providers/test/native-smoke.ts
