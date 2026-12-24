#!/bin/sh
set -euo pipefail

# Apple Xcode Cloud post-clone hook for `hum` (`apps/ios/`).
# Runs after cloning the repository and before Xcode Cloud builds/archives:
#   1. Writes gitignored `Config/Signing.local.xcconfig` from Xcode Cloud env vars (when set)
#   2. Installs `xcodegen` via Homebrew and regenerates `Hum.xcodeproj` from `project.yml`
#      so every Swift file authored on Windows is included automatically.

IOS_DIR="${CI_PRIMARY_REPOSITORY_PATH}/apps/ios"
cd "${IOS_DIR}"

TEAM_ID="${HUM_DEVELOPMENT_TEAM:-${APPLE_TEAM_ID:-}}"
BUNDLE_ID="${HUM_PRODUCT_BUNDLE_IDENTIFIER:-${HUM_BUNDLE_ID:-}}"
SERVER_URL="${HUM_DEFAULT_SERVER_URL:-https://gavins-pc.tail892ada.ts.net:4173}"
# Escape `//` in xcconfig URLs so Xcode does not treat it as a line comment.
ESCAPED_URL="$(printf '%s' "${SERVER_URL}" | sed 's|//|/$()/|g')"

if [ -n "${TEAM_ID}" ] || [ -n "${BUNDLE_ID}" ]; then
  {
    echo "// Generated at build time by Xcode Cloud ci_post_clone.sh"
    [ -n "${TEAM_ID}" ] && echo "HUM_DEVELOPMENT_TEAM = ${TEAM_ID}"
    [ -n "${BUNDLE_ID}" ] && echo "HUM_PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID}"
    echo "HUM_CODE_SIGN_STYLE = Automatic"
    echo "HUM_DEFAULT_SERVER_URL = ${ESCAPED_URL}"
  } > "${IOS_DIR}/Config/Signing.local.xcconfig"
  echo "Configured Config/Signing.local.xcconfig for Xcode Cloud."
fi

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "Installing xcodegen via Homebrew..."
  brew install xcodegen
fi

echo "Generating Hum.xcodeproj via xcodegen..."
xcodegen generate --spec "${IOS_DIR}/project.yml" --project "${IOS_DIR}"
echo "Hum.xcodeproj generated successfully."
