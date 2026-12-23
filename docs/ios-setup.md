# `hum` Native iOS & CarPlay Setup Guide (`apps/ios/`)

> End-to-end toolchain, signing, CarPlay entitlement, and wireless **TestFlight Internal** deployment guide for Gavin's `NativeClient` setup:
> - **Host PC (`10.0.0.1`)**: Runs the `hum` server + hosts the macOS build VM
> - **Server HTTPS URL**: `https://gavins-pc.tail892ada.ts.net:4173`
> - **Target Device**: **iPhone Air** (iOS 17+, wireless TestFlight Internal — works at home or out of town)
> - **Apple Account Status**: Apple Developer Program (\$99/yr) and `com.apple.developer.carplay-audio` entitlement are **already approved**

---

## 1. Architecture Overview

`apps/ios/` is intentionally decoupled from the Windows `pnpm` workspace so `pnpm check` on Windows stays fast and 100% deterministic:

- **`apps/ios/project.yml`**: XcodeGen manifest that generates `apps/ios/Hum.xcodeproj` on macOS (`.xcodeproj` is gitignored so Swift files authored on Windows never create `.pbxproj` merge conflicts).
- **`apps/ios/Packages/HumKit/`**: Pure SwiftPM package (`iOS 17+` and `macOS 14+`) containing `Codable` domain models matching [docs/glossary.md](glossary.md), `KeychainSessionStore` (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), `HumURLBuilder`, `HumAPIClient`, and fast native `swift test` contract tests.
- **`apps/ios/HumApp/`**: SwiftUI app shell (`iOS 17+`), `Info.plist` (`UIBackgroundModes: [audio]`, multi-scene manifest with `CPTemplateApplicationSceneSessionRoleApplication` -> `CarPlaySceneDelegate`, `ITSAppUsesNonExemptEncryption = false`), and `CarPlay.entitlements` (`com.apple.developer.carplay-audio`).
- **`apps/ios/Config/Signing.local.xcconfig`** *(gitignored)*: Holds your personal Apple Team ID and explicit Bundle ID on the macOS VM without ever committing signing metadata to git.

---

## 2. Apple Developer Portal & CarPlay Entitlement Setup

> **Note**: Your Apple Developer Program membership and `com.apple.developer.carplay-audio` entitlement are already approved. *(If setting up a brand-new Apple Developer account from scratch: enroll in the Apple Developer Program at [developer.apple.com/programs](https://developer.apple.com/programs/) and submit the CarPlay Audio app entitlement request at [developer.apple.com/contact/carplay](https://developer.apple.com/contact/carplay/).)*

Enable the approved CarPlay entitlement on your explicit App ID so Xcode Automatic Signing and TestFlight accept `CarPlay.entitlements`:

1. Sign in to **[developer.apple.com/account](https://developer.apple.com/account)** -> **Certificates, Identifiers & Profiles** -> **Identifiers**.
2. Click **+** -> **App IDs** -> **App** -> **Continue**.
3. Set:
   - **Description**: `hum`
   - **Bundle ID**: **Explicit** — choose your permanent reverse-DNS Bundle ID (for example, `com.gavinhum.ios` or `net.yourname.hum`). Keep this exact value for `HUM_PRODUCT_BUNDLE_IDENTIFIER` below.
4. Click the **Additional Capabilities** tab (next to *Capabilities*) and check **CarPlay Audio App** (`com.apple.developer.carplay-audio`).
5. Click **Continue** -> **Register**.
6. *(Optional — only if using Manual Signing instead of Xcode Automatic Signing)*: Under **Profiles**, create an **iOS App Development** profile and an **App Store Connect** distribution profile bound to that exact App ID (Xcode Automatic Signing creates and refreshes both automatically once the App ID has CarPlay Audio enabled).
7. In **[appstoreconnect.apple.com](https://appstoreconnect.apple.com)** -> **Apps** -> **+** -> **New App**:
   - **Platform**: iOS
   - **Name**: `hum` (or `hum Music` if `hum` is taken on App Store Connect)
   - **Primary Language**: English (U.S.)
   - **Bundle ID**: Select the explicit App ID you just registered
   - **SKU**: e.g. `hum-ios-001`
   - **User Access**: Full Access

---

## 2.5 Zero-Mac Cloud Build & TestFlight (Recommended — GitHub Actions `macos-15`)

You do **not** need a macOS VM to compile, run Swift tests, sign with your approved CarPlay Audio entitlement, or upload builds to TestFlight. The repo includes [`.github/workflows/ios-testflight.yml`](../.github/workflows/ios-testflight.yml), which runs on Apple Silicon `macos-15` runners using Apple Cloud Automatic Signing:

1. Complete **Section 2** above (register your explicit App ID with **CarPlay Audio App** checked, and create the app in App Store Connect).
2. In **[appstoreconnect.apple.com](https://appstoreconnect.apple.com)** -> **Users and Access** -> **Integrations** -> **App Store Connect API** -> **Team Keys**:
   - Click **+** to generate a new key (Role: **Admin** — required for Apple Cloud Managed Distribution Signing), e.g., `hum-github-actions`.
   - Download the `.p8` private key file (shown once) and note the **Key ID** and **Issuer ID**.
3. Base64-encode the `.p8` file on Windows PowerShell:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\AuthKey_XXXXXXXXXX.p8")) | Set-Clipboard
   ```
4. Add these 5 **Repository Secrets** in GitHub (**Settings -> Secrets and variables -> Actions**):
   - `APPLE_TEAM_ID`: Your 10-character Apple Team ID (Developer Portal -> Membership details)
   - `HUM_BUNDLE_ID`: Your explicit App ID with CarPlay Audio enabled (e.g., `com.gavinlars.hum`)
   - `ASC_KEY_ID`: The App Store Connect API Key ID
   - `ASC_ISSUER_ID`: The App Store Connect Issuer ID
   - `ASC_PRIVATE_KEY_BASE64`: The base64-encoded `.p8` contents from Step 3
5. Push to `main`: the **`verify`** job automatically runs `swift test` + `xcodegen generate` + iOS Simulator build.
6. Whenever you want a new TestFlight build on your iPhone Air, open GitHub **Actions -> iOS & CarPlay Build / TestFlight -> Run workflow**, check **`upload_testflight = true`**, and click **Run workflow**. In ~5–8 minutes the build appears in **TestFlight** on your iPhone Air!

---

## 3. macOS VM Setup on `10.0.0.1` (Optional — For Local CarPlay Simulator)

Perform these one-time steps inside the macOS VM hosted on `10.0.0.1`:

### 3.1 Install Xcode & Command Line Tools
1. Install **Xcode 16+** from the Mac App Store (or Apple Developer Downloads) and open it once to accept the license and install the latest **iOS Simulator Runtime** (*Xcode -> Settings -> Components / Platforms -> iOS*).
2. Sign in to your Apple Developer account in **Xcode -> Settings -> Accounts** and note your 10-character **Team ID** (also visible under *Membership details* on developer.apple.com).
3. Verify the active developer directory in Terminal:
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   xcodebuild -version
   swift --version
   ```

### 3.2 Install Homebrew & XcodeGen
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew install xcodegen
xcodegen --version
```

### 3.3 Connect Tailscale & Verify `hum` Server Reachability
Install Tailscale on the macOS VM (or ensure the VM can route to `gavins-pc.tail892ada.ts.net:4173`) and confirm the live Windows `hum` server responds over HTTPS:

```bash
curl -sS https://gavins-pc.tail892ada.ts.net:4173/api/health
```

Expected response:
```json
{"status":"ok","version":"0.1.0","authEnabled":true}
```

### 3.4 Sync the `hum` Repository to the macOS VM
Clone the repository (or pull latest commits) into a local macOS directory — avoid building Xcode DerivedData over a slow network share:

```bash
mkdir -p ~/workspace
git clone <your-hum-git-remote-or-10.0.0.1-repo-path> ~/workspace/hum
cd ~/workspace/hum
```

*(If syncing directly from the Windows host `10.0.0.1` over SSH/SMB, clone into `~/workspace/hum` on the VM's APFS disk and `git pull` before each build so SwiftPM and Xcode run at full local disk speed.)*

---

## 4. Configure Local Signing & Generate `Hum.xcodeproj`

Create your gitignored local signing override from the committed template:

```bash
cd ~/workspace/hum/apps/ios
cp Config/Signing.local.xcconfig.example Config/Signing.local.xcconfig
```

Edit `apps/ios/Config/Signing.local.xcconfig` with your real Apple Team ID and the explicit Bundle ID that has `com.apple.developer.carplay-audio` enabled:

```xcconfig
HUM_DEVELOPMENT_TEAM = ABCDE12345
HUM_PRODUCT_BUNDLE_IDENTIFIER = com.yourdomain.hum
HUM_CODE_SIGN_STYLE = Automatic
HUM_DEFAULT_SERVER_URL = https:/$()/gavins-pc.tail892ada.ts.net:4173
```

> **Tip**: Keep `$()` between the two slashes in `https:/$()/...` — Xcode `.xcconfig` files treat `//` as a line comment.

Generate `Hum.xcodeproj` with XcodeGen:

```bash
cd ~/workspace/hum/apps/ios
xcodegen generate
```

Re-run `xcodegen generate` whenever Swift source files are added/removed on Windows and pulled into the macOS VM.

---

## 5. Run Swift Unit Tests (`HumKit`)

### Fast Native SwiftPM Test Run (No Simulator Required)
`HumKit` supports both `iOS 17+` and `macOS 14+`, so all JSON contract tests, `AudioQualityTier` URL builder tests, Keychain attribute assertions, and `401`/offline/rate-limit tests run in a couple of seconds directly on macOS:

```bash
cd ~/workspace/hum/apps/ios/Packages/HumKit
swift test
```

### Full iOS Simulator Build Verification
```bash
cd ~/workspace/hum/apps/ios
xcodebuild build \
  -project Hum.xcodeproj \
  -scheme Hum \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' \
  CODE_SIGNING_ALLOWED=NO
```

*(Replace `iPhone 16 Pro` with any installed iOS 17+ simulator name from `xcrun simctl list devices available`.)*

---

## 6. Run iPhone Simulator & CarPlay Simulator

1. Open the generated project in Xcode:
   ```bash
   open ~/workspace/hum/apps/ios/Hum.xcodeproj
   ```
2. Select the **`Hum`** scheme and an iPhone Simulator target, then press **`Cmd + R`**.
3. On first launch, verify the Ticket 066 auth flow against your live server:
   - Confirm **Server Address** is pre-filled with `https://gavins-pc.tail892ada.ts.net:4173` and tap **Check** (`Connected to hum server v0.1.0`).
   - Test **Sign In** with your `gavin` admin account (or **Create Account** using an admin-generated `InviteCode`).
   - Confirm you land in the authenticated shell showing your `Profile` badge, live track count, and `FamilyMode` / `Hide Live Recordings` status.
   - Force-quit the app in Simulator (`Cmd + Shift + H`, swipe up) and relaunch — confirm it **resumes directly into your signed-in account** from Keychain without prompting for login again.
   - To test **Offline Mode**: disable Wi-Fi/network on the VM (or toggle Airplane Mode / disconnect Tailscale), cold-launch the app, and confirm it opens in **Offline Mode (Saved Session)** without wiping Keychain.
4. Open the **CarPlay Simulator** window alongside the iPhone Simulator:
   - In Simulator's menu bar, click **I/O -> External Displays -> CarPlay**.
   - `Info.plist` (`UIApplicationSupportsMultipleScenes = true`, `CPTemplateApplicationSceneSessionRoleApplication`, `UIBackgroundModes = [audio]`) and `CarPlay.entitlements` (`com.apple.developer.carplay-audio = true`) are wired to the 4-tab `CarPlaySceneDelegate`.

---

## 7. Wireless TestFlight Internal Deployment to iPhone Air

TestFlight Internal delivers signed builds wirelessly over Wi-Fi/cellular to your **iPhone Air** from anywhere (no USB cable needed, works remotely when out of town).

### One-Time App Store Connect Setup
1. Open **[appstoreconnect.apple.com](https://appstoreconnect.apple.com)** -> **Apps** -> **`hum`** -> **TestFlight**.
2. Under **Internal Testing**, create a group (e.g., `Gavin Devices`), enable **Enable automatic distribution**, and add your Apple ID.
3. Install Apple's free **TestFlight** app on your **iPhone Air** and accept the tester invite.

### Uploading a Build (Xcode Organizer — Simplest)
1. Bump `CURRENT_PROJECT_VERSION` in `apps/ios/project.yml` (each TestFlight upload requires a higher build number) and run `xcodegen generate`.
2. In Xcode, set the destination to **Any iOS Device (arm64)**.
3. Click **Product -> Archive**.
4. When Organizer opens, select the archive -> **Distribute App** -> **App Store Connect** -> **Upload**.
5. Because `ITSAppUsesNonExemptEncryption` is already set to `false` in `HumApp/Info.plist`, App Store Connect skips manual export compliance prompts and pushes the build straight to TestFlight on your **iPhone Air** within ~5–10 minutes.

### Uploading a Build via CLI (Headless / SSH on `10.0.0.1` VM)
```bash
cd ~/workspace/hum/apps/ios
xcodegen generate

xcodebuild archive \
  -project Hum.xcodeproj \
  -scheme Hum \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath build/Hum.xcarchive \
  -allowProvisioningUpdates

# Export and upload directly to App Store Connect (requires an ExportOptions.plist with method=app-store-connect, destination=upload)
xcodebuild -exportArchive \
  -archivePath build/Hum.xcarchive \
  -exportPath build/export \
  -exportOptionsPlist Config/ExportOptions.plist \
  -allowProvisioningUpdates
```

Minimal `Config/ExportOptions.plist` (keep gitignored or local on the VM):
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>destination</key>
	<string>upload</string>
	<key>method</key>
	<string>app-store-connect</string>
	<key>signingStyle</key>
	<string>automatic</string>
	<key>teamID</key>
	<string>YOUR_10_CHAR_TEAM_ID</string>
</dict>
</plist>
```

---

## 8. Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| `Provisioning profile doesn't include the com.apple.developer.carplay-audio entitlement` | Confirm your exact `HUM_PRODUCT_BUNDLE_IDENTIFIER` in `Config/Signing.local.xcconfig` matches the explicit App ID in Developer Portal where **Additional Capabilities -> CarPlay Audio App** is enabled. In Xcode, toggle *Automatically manage signing* off/on to force a fresh profile download. |
| `xcodegen generate` succeeds but `HumDefaultServerURL` shows `https:` only | Make sure `Config/Signing.local.xcconfig` keeps `$()` between the slashes: `https:/$()/gavins-pc.tail892ada.ts.net:4173`. |
| Simulator cannot reach `https://gavins-pc.tail892ada.ts.net:4173` | Verify `curl -sS https://gavins-pc.tail892ada.ts.net:4173/api/health` works from macOS Terminal first. Confirm Tailscale is connected on the macOS VM and the Windows `HumMusicServer` service + `tailscale serve --https=4173` are active. |
| Need to reset saved Keychain session in Simulator | Tap **Sign Out** in the app, or reset the simulator via **Device -> Erase All Content and Settings**. |
| `swift test` fails with missing platform tools | Run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` so `swift` uses full Xcode rather than bare Command Line Tools. |
