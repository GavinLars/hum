#!/bin/sh
set -euo pipefail

# Verify that the approved CarPlay Audio entitlement is embedded in archived builds.
if [ "${CI_XCODEBUILD_ACTION:-}" = "archive" ] && [ -n "${CI_ARCHIVE_PATH:-}" ]; then
  APP_PATH="${CI_ARCHIVE_PATH}/Products/Applications/Hum.app"
  if [ -d "${APP_PATH}" ]; then
    ENTITLEMENTS="$(codesign -d --entitlements :- "${APP_PATH}" 2>/dev/null || true)"
    echo "Archived Hum.app entitlements:"
    echo "${ENTITLEMENTS}"
    if ! printf '%s' "${ENTITLEMENTS}" | grep -q "com.apple.developer.carplay-audio"; then
      echo "ERROR: com.apple.developer.carplay-audio is missing from archived Hum.app!"
      echo "Verify that 'CarPlay Audio App' is checked under Additional Capabilities on your App ID."
      exit 1
    fi
    echo "Verified com.apple.developer.carplay-audio entitlement in archived Hum.app."
  fi
fi
