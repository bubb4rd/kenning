# Releasing Kenning

Kenning builds signed macOS universal installers (`.dmg`), Windows installers (`.exe` / `.msi`), signed Tauri updater bundles (`latest.json`), and versioned `.kpack` content packs via [`.github/workflows/release.yml`](../.github/workflows/release.yml).

All releases start as **Draft GitHub Releases** so signatures, notarization, and release notes can be verified before publishing.

---

## 1. One-time secret & signing setup

Never commit private keys, `.p12` certificates, or `.pfx` files to git. Store them in GitHub **Settings → Secrets and variables → Actions**.

### A. Tauri Updater signing key (required for in-app updates)

Generate an Ed25519/minisign keypair once on your machine:

```sh
pnpm tauri signer generate -w ~/.tauri/kenning.key
```

Store:
- Secret `TAURI_SIGNING_PRIVATE_KEY`: full contents of `~/.tauri/kenning.key`
- Secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: password used when generating the key
- Repository Variable (or Secret) `TAURI_UPDATER_PUBKEY`: contents of `~/.tauri/kenning.key.pub`

The release workflow injects `TAURI_UPDATER_PUBKEY` into `plugins.updater.pubkey` at build time and emits signed `.sig` files plus `latest.json` to the GitHub Release.

### B. macOS Developer ID signing & Apple notarization

Requires an Apple Developer Program account ($99/yr) and a **Developer ID Application** certificate exported from Keychain Access as `.p12`.

Encode the `.p12` to base64:

```sh
base64 -i Certificates.p12 | pbcopy
```

Store these repository secrets:
- `APPLE_CERTIFICATE`: base64-encoded `.p12` certificate
- `APPLE_CERTIFICATE_PASSWORD`: password protecting the `.p12`
- `APPLE_SIGNING_IDENTITY`: exact identity string, e.g. `Developer ID Application: Your Name (TEAMID)`

And choose **one** Apple notarization authentication method:

1. **App Store Connect API Key (recommended)**:
   - `APPLE_API_ISSUER`: Issuer UUID
   - `APPLE_API_KEY`: Key ID
   - `APPLE_API_PRIVATE_KEY`: contents of the `.p8` file
2. **Apple ID + App-Specific Password**:
   - `APPLE_ID`: Apple Developer email
   - `APPLE_PASSWORD`: App-Specific Password (from `appleid.apple.com`)
   - `APPLE_TEAM_ID`: 10-character Apple Team ID

Hardened Runtime entitlements live in [`apps/desktop/src-tauri/Entitlements.plist`](../apps/desktop/src-tauri/Entitlements.plist) (enables WKWebView JIT, WASM memory for `sql.js`/`pdfjs-dist`, and outbound network for optional AI/update checks).

### C. Windows code signing (optional scaffolding)

Until a Windows signing certificate is configured, the workflow still builds unsigned NSIS (`.exe`) and MSI (`.msi`) installers. To enable Authenticode signing, configure either:

1. **Standard `.pfx` certificate**:
   - `WINDOWS_CERTIFICATE`: base64-encoded `.pfx`
   - `WINDOWS_CERTIFICATE_PASSWORD`: `.pfx` password
2. **Azure Trusted Signing / HSM / custom tool**:
   - Variable or Secret `WINDOWS_SIGN_COMMAND`: custom sign command template passed to Tauri's `bundle.windows.signCommand` (for example, `signtool sign ... %1`).

---

## 2. Pre-release checklist

1. **Recheck AI provider terms** (per [`docs/product-plan.md`](product-plan.md) §10a) for Claude CLI, Codex CLI, API providers, and ACP.
2. **Verify packs & tests locally**:
   ```sh
   pnpm test
   pnpm typecheck
   pnpm packgen eval packs/secplus-701/pack.json --check-urls --strict
   pnpm packgen eval packs/aplus/pack.json --check-urls --strict
   pnpm packgen eval packs/netplus-009/pack.json --check-urls --strict
   ```
3. **Bump the release version** across `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, and `apps/desktop/src-tauri/Cargo.toml`:
   ```sh
   pnpm release:bump 0.2.0
   cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
   pnpm release:check v0.2.0
   ```

---

## 3. Cut a release

Commit the version bump on `main`, then push a semver tag:

```sh
git commit -am "Release v0.2.0"
git push origin main
git tag v0.2.0
git push origin v0.2.0
```

You can also run an unsigned preview build anytime from **Actions → Release Desktop & Packs → Run workflow** (`publish_draft_release: false`) to test bundling without publishing a release.

---

## 4. Verify & publish the draft release

Before clicking **Publish release** on GitHub:

1. Download `Kenning_<version>_universal.dmg` on a clean Mac (or separate user account) and verify Gatekeeper + notarization:
   ```sh
   xcrun stapler validate Kenning_0.2.0_universal.dmg
   spctl --assess --type execute --verbose=4 /Applications/Kenning.app
   ```
2. Verify `.kpack` checksums:
   ```sh
   shasum -a 256 -c SHA256SUMS.txt
   ```
3. Confirm `latest.json` is attached to the draft release if updater signing is enabled.
4. Edit the draft release notes and click **Publish release**. Installed desktop apps will see the update the next time the user clicks **Settings → AI & privacy → Check for updates**.
