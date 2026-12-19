#!/usr/bin/env bash
# Builds the release APK and signs it with the release key (CI only):
#   build-android-release.sh <output.apk>
# The programs have to be in place already, see build-android-backend.mjs.
set -euo pipefail

output="$(realpath -m "$1")"
cd "$(dirname "$0")/../.."

# Phones only accept updates signed with the same certificate.
certificate_sha256=3dfb0e1a41a4c8d830a3307da6fd13d08cdd02c7a1ee0ca16b332a3a1407bee5

export LIVEAGENT_ANDROID_KEYSTORE="$RUNNER_TEMP/release.keystore"
trap 'rm -f "$LIVEAGENT_ANDROID_KEYSTORE"' EXIT
# Windows tools add CRLF and BEGIN/END lines.
(umask 077 && sed '/^-----/d' <<<"$ANDROID_KEYSTORE_BASE64" | base64 --decode --ignore-garbage > "$LIVEAGENT_ANDROID_KEYSTORE")

# Android refuses to install a lower code over a higher one. Minutes since 1970
# go up across workflows, whose run numbers are unrelated.
LIVEAGENT_ANDROID_VERSION_CODE="$(($(date +%s) / 60))"
export LIVEAGENT_ANDROID_VERSION_CODE

(cd crates/agent-mobile/android && sh gradlew --console=plain assembleRelease)

mkdir -p "$(dirname "$output")"
cp crates/agent-mobile/android/app/build/outputs/apk/release/app-release.apk "$output"

build_tools="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -1)"
badging="$("$build_tools/aapt2" dump badging "$output")"
head -1 <<<"$badging"
if [ -n "${LIVEAGENT_APP_VERSION:-}" ]; then
  grep -qF "versionName='$LIVEAGENT_APP_VERSION'" <<<"$badging"
fi
certificates="$("$build_tools/apksigner" verify --print-certs "$output")"
echo "$certificates"
grep -qF "certificate SHA-256 digest: $certificate_sha256" <<<"$certificates"
