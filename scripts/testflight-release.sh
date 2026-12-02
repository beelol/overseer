#!/usr/bin/env bash
#
# testflight-release.sh — build, sign and upload the Overseer phone app to TestFlight (iOS).
#
# Runs locally on a Mac with Xcode. It builds phone/ from the CURRENT checkout (build from the
# real source, never a stale copy), archives it, exports an App Store .ipa signed with the
# team's distribution cert + the App Store provisioning profile, validates it, and
# uploads it to TestFlight. Auto-distribution to the internal group then delivers it to testers.
#
# ─── THE BUILD-NUMBER RULE ────────────────────────────────────────────────────────────────────
# App Store Connect REJECTS an upload whose build number (CFBundleVersion) reuses one already
# uploaded for the same marketing version ("The bundle version must be higher than the previously
# uploaded version"). This script stamps a timestamp build number (YYYYMMDDHHMM) by default, so
# every upload is unique and strictly increasing — you never hit that error. Override with
# BUILD_NUMBER=... if you want a specific one (it must still be higher than the last upload).
#
# ─── ONE-TIME SETUP (release maintainer) ──────────────────────────────────────────────────────
#   • Xcode installed; the team's "Apple Distribution" cert in the login keychain.
#   • The App Store provisioning profile for the bundle id installed in
#     ~/Library/MobileDevice/Provisioning Profiles/ (create once in the Developer portal).
#   • An App Store Connect API key (App Manager role), its .p8 kept outside the repository.
#   • The identifiers below in the environment, or in an untracked env file
#     (default ~/.config/overseer-release/testflight.env, mode 600). None of them is committed.
#
# ─── USAGE ────────────────────────────────────────────────────────────────────────────────────
#   scripts/testflight-release.sh                # build + upload with a timestamp build number
#   scripts/testflight-release.sh --no-upload    # build + validate only, skip the upload
#   BUILD_NUMBER=42 scripts/testflight-release.sh # force a specific build number
#
# Env (required unless marked):
#   ASC_KEY_ID      App Store Connect API key id
#   ASC_ISSUER_ID   App Store Connect API issuer id
#   TEAM_ID         Apple Developer team id
#   P8_PATH         path to the API key .p8
#   PROFILE_NAME    App Store provisioning profile name   (optional, default "Overseer App Store")
#   IOS_BUNDLE_ID   bundle id                             (optional, default phone/app.config.ts's)
#   BUILD_NUMBER    CFBundleVersion to stamp              (optional, default date +%Y%m%d%H%M)
#   TESTFLIGHT_ENV  env file to read first                (optional)
#
# Nothing persists: the key is read through a private folder inside the work directory
# (API_PRIVATE_KEYS_DIR), never copied into the home folder, and the work directory is removed
# on exit (with --no-upload only the .ipa's folder stays, for inspection).
#
set -euo pipefail
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

env_file="${TESTFLIGHT_ENV:-$HOME/.config/overseer-release/testflight.env}"
# shellcheck disable=SC1090
if [ -f "$env_file" ]; then . "$env_file"; fi
missing=()
for v in ASC_KEY_ID ASC_ISSUER_ID TEAM_ID P8_PATH; do [ -n "${!v:-}" ] || missing+=("$v"); done
if [ ${#missing[@]} -ne 0 ]; then
  echo "error: set ${missing[*]} (in the environment or $env_file); see the header of this script" >&2
  exit 1
fi
PROFILE_NAME="${PROFILE_NAME:-Overseer App Store}"
BUILD_NUMBER="${BUILD_NUMBER:-$(date +%Y%m%d%H%M)}"
UPLOAD=1
[ "${1:-}" = "--no-upload" ] && UPLOAD=0

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
phone="$repo_root/phone"
[ -d "$phone" ] || { echo "error: $phone not found (run from a checkout that has the phone app)"; exit 1; }
[ -f "$P8_PATH" ] || { echo "error: no API key at P8_PATH"; exit 1; }
BUNDLE_ID="${IOS_BUNDLE_ID:-$(sed -n "s/^const IDENTIFIER = '\(.*\)';/\1/p" "$phone/app.config.ts")}"
[ -n "$BUNDLE_ID" ] || { echo "error: no bundle id (set IOS_BUNDLE_ID)"; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/overseer-testflight.XXXXXX")"
cleanup() { rm -rf "$work/private_keys" "$work/Overseer.xcarchive"; if [ "$UPLOAD" = 1 ]; then rm -rf "$work"; fi; }
trap cleanup EXIT
archive="$work/Overseer.xcarchive"
export_dir="$work/export"
# altool and xcodebuild read the key from here; nothing is copied into the home folder.
mkdir -m 700 "$work/private_keys"
key_file="$work/private_keys/AuthKey_$ASC_KEY_ID.p8"
cp "$P8_PATH" "$key_file"
chmod 600 "$key_file"
export API_PRIVATE_KEYS_DIR="$work/private_keys"
echo "▸ phone:        $phone"
echo "▸ build number: $BUILD_NUMBER"
echo "▸ work dir:     $work"

cd "$phone"
echo "▸ installing deps…";        npm install --no-audit --no-fund >/dev/null
echo "▸ generating brand assets…"; node scripts/gen-assets.mjs >/dev/null
echo "▸ expo prebuild (ios)…";     OVERSEER_BUILD_NUMBER="$BUILD_NUMBER" npx expo prebuild -p ios --clean >/dev/null
# phone/app.config.ts takes the build number from OVERSEER_BUILD_NUMBER; prebuild writes it into
# Info.plist, where CURRENT_PROJECT_VERSION alone would not reach.
stamped=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" ios/Overseer/Info.plist)
[ "$stamped" = "$BUILD_NUMBER" ] || { echo "✗ Info.plist has build $stamped, not $BUILD_NUMBER" >&2; exit 1; }

echo "▸ archiving (signed)…"
xcodebuild -workspace ios/Overseer.xcworkspace -scheme Overseer -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -archivePath "$archive" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$key_file" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
  DEVELOPMENT_TEAM="$TEAM_ID" CODE_SIGN_STYLE=Automatic \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  archive

cat > "$work/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key><dict>
    <key>$BUNDLE_ID</key><string>$PROFILE_NAME</string>
  </dict>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST

echo "▸ exporting .ipa (manual distribution signing)…"
xcodebuild -exportArchive -archivePath "$archive" -exportPath "$export_dir" \
  -exportOptionsPlist "$work/ExportOptions.plist"

ipa="$(ls "$export_dir"/*.ipa | head -1)"
echo "▸ validating…"
xcrun altool --validate-app -f "$ipa" -t ios --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"

if [ "$UPLOAD" = "1" ]; then
  echo "▸ uploading to TestFlight…"
  xcrun altool --upload-app -f "$ipa" -t ios --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
  echo "✓ uploaded build $BUILD_NUMBER — it will process, then auto-distribute to the internal group."
else
  echo "✓ built + validated (upload skipped): $ipa (kept; remove $work when done)"
fi
