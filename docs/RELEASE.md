# Bisonstechs POS — desktop release workflow

## Push to main (automatic)

On every push to `main` / `master`, [`.github/workflows/publish-desktop.yml`](../.github/workflows/publish-desktop.yml):

1. If `v{package.json version}` already exists, bumps the patch version and commits `[skip release]`.
2. Builds Windows x64 on `windows-latest`, then macOS Apple Silicon and Intel on **one** `macos-latest` runner so GitHub capacity limits do not cancel a second Mac job.
3. Publishes a **GitHub Release** (`vX.Y.Z`) with versioned files plus stable names:
   - `Bisonstechs-POS-mac-arm64.dmg`
   - `Bisonstechs-POS-mac-x64.dmg`
   - `Bisonstechs-POS-win-x64.exe`

The ERP web app reads GitHub **latest**, so the new build shows up on `/pos` and `/download/pos` after the release finishes. You do not need to bump `NEXT_PUBLIC_POS_DESKTOP_VERSION` or the pinned download URLs for each ship.

`CSC_IDENTITY_AUTO_DISCOVERY=false` so CI does not require code-signing certificates. Installers may show OS security prompts until signed/notarized.

### Do not build Windows NSIS on Apple Silicon macOS

`npm run build:win` on macOS can fail with `makensis` spawn error `-86`. Use the Windows runner workflow instead.

## Pull request builds

[`.github/workflows/build-desktop.yml`](../.github/workflows/build-desktop.yml) still builds unsigned installers on PRs and uploads them as **GitHub Actions artifacts** (not a GitHub Release).

## Manual tag release

1. Bump `version` in `package.json` (e.g. `1.0.1`) to a version that is not tagged yet.
2. Commit and push.
3. Create and push a matching tag: `git tag v1.0.1 && git push origin v1.0.1`.

[`.github/workflows/release-desktop.yml`](../.github/workflows/release-desktop.yml) builds all three installers and publishes a **GitHub Release**. The tag **must** match `package.json` (without the `v` prefix).

Prefer the automatic `main` push flow unless you need a specific version number.

## Optional signing secrets (GitHub → Settings → Secrets)

| Secret | Purpose |
|--------|---------|
| `CSC_LINK` | Base64-encoded `.p12` (Windows and/or macOS signing) |
| `CSC_KEY_PASSWORD` | Password for `CSC_LINK` |
| `APPLE_ID` | Apple ID for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

When secrets are configured, you may set `CSC_IDENTITY_AUTO_DISCOVERY=true` in the release workflow for signed builds. Notarization still requires Apple credentials and `electron-builder` notarize configuration (not enabled in this repo by default).

## Local builds

```bash
npm ci
npm run build:mac        # local Mac (may produce universal or arch-specific per machine)
npm run build:mac:arm64
npm run build:mac:x64
npm run build:win        # use on Windows only (x64 NSIS)
```

Output directory: `dist-electron/`.

## Web app download page

ERP POS reads the latest GitHub Release. Optional env:

```env
NEXT_PUBLIC_POS_DESKTOP_GITHUB_REPO=arshad-dev57/accounting-desktop
```

User-facing pages: `/pos` and `/download/pos`. Download buttons go through `/api/download/pos?platform=mac|macIntel|win`.
