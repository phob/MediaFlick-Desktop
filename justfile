set dotenv-load := true
set windows-shell := ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoLogo", "-ExecutionPolicy", "Bypass", "-Command"]

# Keep the reusable CEF and Cargo build caches outside the checkout so worktrees share them.
cache_root := if os() == "windows" { env_var_or_default("LOCALAPPDATA", home_directory()) / "MediaFlick" / "cache" } else { env_var_or_default("XDG_CACHE_HOME", home_directory() / ".cache") / "mediaflick" }
cmake_launcher := if os() == "windows" { "" } else { shell("command -v sccache || true") }
export CEF_PATH := env_var_or_default("CEF_PATH", cache_root / "cef")
export CARGO_TARGET_DIR := env_var_or_default("CARGO_TARGET_DIR", cache_root / "cargo-target")
export CMAKE_C_COMPILER_LAUNCHER := env_var_or_default("CMAKE_C_COMPILER_LAUNCHER", cmake_launcher)
export CMAKE_CXX_COMPILER_LAUNCHER := env_var_or_default("CMAKE_CXX_COMPILER_LAUNCHER", cmake_launcher)

# List recipes
[private]
list:
    @just --list --unsorted

# Remove build output, packages, and installed UI dependencies. Keeps local
# configuration such as .env and the reusable CEF/libmpv caches outside the checkout.
[group('maintenance')]
[windows]
clean:
    foreach ($path in @('build', 'target', 'dist', 'release', 'TestResults', 'ui/node_modules', 'ui/dist', 'plugin/bin', '.bacon-locations')) { if (Test-Path $path) { Remove-Item -Recurse -Force $path } }
    foreach ($dir in @(Get-ChildItem plugin -Directory -Recurse -Include bin, obj)) { if (Test-Path $dir.FullName) { Remove-Item -Recurse -Force $dir.FullName } }
    foreach ($dir in @(Get-ChildItem -Directory -Recurse -Filter __pycache__)) { if (Test-Path $dir.FullName) { Remove-Item -Recurse -Force $dir.FullName } }

# Remove build output, packages, and installed UI dependencies. Keeps local
# configuration such as .env and the reusable CEF/libmpv caches outside the checkout.
[group('maintenance')]
[unix]
clean:
    rm -rf build target dist release TestResults ui/node_modules ui/dist plugin/bin .bacon-locations
    find plugin -type d \( -name bin -o -name obj \) -prune -exec rm -rf {} +
    find . -path ./.git -prune -o -type d -name __pycache__ -prune -exec rm -rf {} +

# Remove stale CEF versions, legacy cache folders, and extracted archives from CEF_PATH
[group('maintenance')]
prune-cef *args:
    node scripts/prune-cef-cache.mjs {{args}}

# Build the UI bundle into ui/dist (cargo build does this too, via build.rs)
[group('build')]
ui:
    pnpm --dir ui install --frozen-lockfile
    pnpm --dir ui build

# Build the server-side MediaFlick Companion plugin
[group('build')]
plugin:
    dotnet publish plugin/src/Jellyfin.Plugin.MediaFlick/Jellyfin.Plugin.MediaFlick.csproj --configuration Release --output plugin/bin/Release/publish

# Run the companion plugin unit tests
[group('test')]
plugin-test:
    dotnet test --project plugin/tests/Jellyfin.Plugin.MediaFlick.Tests/Jellyfin.Plugin.MediaFlick.Tests.csproj --configuration Release
    python3 -m unittest discover -s plugin -p 'test_*.py'

# Check that this Companion still gives every answer a published one gave (Linux; about 30 s)
[group('test')]
[linux]
companion-answers:
    python3 scripts/e2e/record-companion.py --build

# Run real apps against real Companions: `--side desktop`, `--side companion`, or one pair (Linux). Report: build/e2e/companion-compatibility
[group('test')]
[linux]
companion-compatibility *args: build
    python3 scripts/e2e/companion-compatibility.py {{args}}

# Load the packaged plugin into real Jellyfin servers (default: minimum and newest minor; Linux only)
[group('test')]
plugin-e2e *versions:
    python3 scripts/e2e/companion-jellyfin.py {{versions}}

# Prove the update from 0.1.6 and the way back against real 0.1.6, local Jellyfin servers and your own server (Linux; `just linux-appimage` first). Report: build/e2e/upgrade-0-1-6
[group('test')]
[linux]
upgrade-e2e *args: build
    node scripts/e2e/upgrade-0-1-6.mjs {{args}}

# Prove the update from 0.2.0 (the first release with a library.db), the way back and forward again, on a profile the released 0.2.0 left (Linux). Report: build/e2e/upgrade-0-2-0
[group('test')]
[linux]
upgrade-e2e-0-2-0 *args: build
    node scripts/e2e/upgrade-0-2-0.mjs {{args}}

# Prove the update from 0.2.3 (schema 25 -> 26, whats_new_version, and safe refusal on downgrade) against the released 0.2.3 binary. Report: build/e2e/upgrade-0-2-3
[group('test')]
upgrade-e2e-0-2-3 *args: build
    node scripts/e2e/upgrade-0-2-3.mjs {{args}}

# Deploy the plugin to the configured Jellyfin development host and restart it
[group('run')]
plugin-deploy: plugin
    ssh pho@archlinux 'mkdir -p /opt/jellyfin/library/data/plugins/MediaFlick'
    scp plugin/bin/Release/publish/* pho@archlinux:/opt/jellyfin/library/data/plugins/MediaFlick/
    ssh pho@archlinux 'docker restart jellyfin'

# Run the Vite dev server against the UI bundle
[group('run')]
ui-dev:
    pnpm --dir ui dev

# Capture website media from the staged app using the local PD/CC-BY showcase stack (`showcase` or `demo`)
[group('website')]
website-capture profile="showcase" *scenes:
    node scripts/website/capture.mjs {{profile}} {{scenes}}

# Generate verified showcase media and capture every website screen inside an isolated Linux Xvfb session
[group('website')]
[linux]
website-showcase *scenes:
    node scripts/website/showcase-media.mjs
    python3 scripts/website/showcase-server.py --run bash .claude/skills/verify-mediaflick/scripts/isolate-linux.sh node scripts/website/capture.mjs showcase {{scenes}}

# Encode captured media into website/public/media
[group('website')]
website-encode:
    node scripts/website/encode.mjs

# Check the website in headless Chrome with its production CSP (`--all` includes an unchanged intro)
[group('website')]
website-check *args:
    node scripts/website/check-site.mjs {{args}}

# Format the Rust crate
[group('lint')]
fmt:
    cargo fmt --all

# Check formatting
[group('lint')]
fmt-check:
    cargo fmt --all -- --check

# Run Rust tests
[group('test')]
test:
    node scripts/cargo-lock.mjs -- cargo test --all-targets

# Regenerate ui/src/lib/api/wire.gen.ts and ui/src/lib/api/wire/ from the Rust wire types
[group('build')]
[unix]
wire-types:
    MEDIAFLICK_WRITE_WIRE_TYPES=1 node scripts/cargo-lock.mjs -- cargo test --bin mediaflick-desktop wire::typescript::generated_typescript_is_current -- --nocapture

# Regenerate ui/src/lib/api/wire.gen.ts and ui/src/lib/api/wire/ from the Rust wire types
[group('build')]
[windows]
wire-types:
    $env:MEDIAFLICK_WRITE_WIRE_TYPES = '1'; node scripts/cargo-lock.mjs -- cargo test --bin mediaflick-desktop wire::typescript::generated_typescript_is_current -- --nocapture

# Regenerate the Rust, C# and TypeScript code made from companion/features.json
[group('build')]
companion-features: && wire-types
    python3 scripts/ci/companion_features.py generate

# Run clippy
[group('lint')]
clippy:
    node scripts/cargo-lock.mjs -- cargo clippy --all-targets -- -D warnings

# Run every deterministic Rust quality check
[group('lint')]
rust-quality: fmt-check clippy

# Clippy for another OS from this one. `cef/dox` skips the CEF download and
# wrapper build; the stub compiler satisfies ring and bundled SQLite, since
# clippy type-checks Rust and never links.
[group('lint')]
[unix]
clippy-target target:
    #!/usr/bin/env bash
    set -euo pipefail
    unset CMAKE_C_COMPILER_LAUNCHER CMAKE_CXX_COMPILER_LAUNCHER
    stub="$PWD/scripts/ci/cross-stub"
    triple="{{replace(target, "-", "_")}}"
    case "{{target}}" in
      *-windows-msvc) export "CC_$triple=$stub/clang-cl" "AR_$triple=$stub/llvm-lib" ;;
      *) export "CC_$triple=$stub/clang" "AR_$triple=$stub/ar" ;;
    esac
    MEDIAFLICK_DESKTOP_SKIP_UI_BUILD="${MEDIAFLICK_DESKTOP_SKIP_UI_BUILD:-1}" \
      RUSTC_WRAPPER="" \
      node scripts/cargo-lock.mjs -- cargo clippy --locked --all-targets --target {{target}} --features cef/dox -- -D warnings

# Every check CI runs on a PR, cheapest first. A PR label maps to an env var:
# `no-changelog` to MEDIAFLICK_NO_CHANGELOG=1.
[group('lint')]
[unix]
check-pr base="origin/main": fmt-check ui
    actionlint
    python3 scripts/ci/check_changelog_fragment.py {{base}}
    python3 scripts/ci/check_file_size.py {{base}}
    python3 scripts/ci/check_comments.py {{base}}
    python3 scripts/ci/companion_features.py check {{base}}
    python3 scripts/ci/check_feature_map.py
    python3 scripts/ci/check_ui_ratchet.py {{base}}
    python3 -m unittest discover -s scripts/ci -p 'test_*.py'
    python3 -m unittest discover -s scripts/e2e -p 'test_*.py'
    python3 -m unittest discover -s scripts -p 'test_prepare_release.py'
    node --test scripts/cargo-lock.test.mjs scripts/prune-cef-cache.test.mjs scripts/website/cdp.test.mjs scripts/website/intro-changes.test.mjs
    python3 scripts/prepare-release.py --transition {{base}}
    shellcheck distribution/libmpv/linux/build.sh distribution/linux/build-appimage.sh
    python3 -m unittest discover -s distribution/libmpv/linux -p 'test_*.py'
    pnpm --dir ui lint
    pnpm --dir ui knip
    pnpm --dir ui test
    python3 scripts/ci/check_clones.py
    git diff --exit-code ui/pnpm-lock.yaml
    just plugin-test plugin
    just clippy-target x86_64-pc-windows-msvc
    just clippy-target aarch64-apple-darwin
    MEDIAFLICK_DESKTOP_SKIP_UI_BUILD=1 node scripts/cargo-lock.mjs -- cargo clippy --locked --all-targets -- -D warnings
    MEDIAFLICK_DESKTOP_SKIP_UI_BUILD=1 node scripts/cargo-lock.mjs -- cargo test --locked --all-targets
    MEDIAFLICK_DESKTOP_SKIP_UI_BUILD=1 node scripts/cargo-lock.mjs -- cargo test --locked --bin mediaflick-desktop -- --list | grep -Fx 'shell::cef::api::wire::untyped_count::untyped_responses_only_shrink: test'
    MEDIAFLICK_DESKTOP_SKIP_UI_BUILD=1 node scripts/cargo-lock.mjs -- cargo build --locked --bin mediaflick-desktop

# Continuously run the configured Rust quality job
[group('lint')]
rust-watch:
    bacon

# Build the bundled Windows libmpv runtime through WSL
[group('build')]
[windows]
libmpv:
    wsl.exe --cd '{{justfile_directory()}}' -- bash distribution/libmpv/windows/build-wsl.sh

# Build the bundled Linux libmpv runtime and corresponding sources
[group('build')]
[linux]
libmpv:
    bash distribution/libmpv/linux/build.sh

# Rebuild the comic reader's libarchive.wasm and check it matches the committed copy ("update" replaces it)
[group('build')]
[linux]
libarchive-wasm mode="check":
    bash distribution/libarchive-wasm/build.sh {{mode}}

# Build and stage the app into ./build
[group('build')]
build:
    node scripts/stage-app.mjs

# Build and stage a release app into ./build
[group('build')]
release:
    node scripts/stage-app.mjs --release

# Build and stage a non-debug app into ./build
[group('build')]
non-debug: release

# Stop the interactive app that owns the config-wide single-instance gate.
[private]
[windows]
stop-running-app:
    $running = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'mediaflick-desktop.exe' -and $_.CommandLine -and $_.CommandLine -notmatch '--type=' }); foreach ($entry in $running) { $process = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue; if (-not $process) { continue }; if ($process.MainWindowHandle -ne 0) { $null = $process.CloseMainWindow(); $null = $process.WaitForExit(5000) }; if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force } }

# Stop the interactive app that owns the config-wide single-instance gate.
[private]
[unix]
stop-running-app:
    pkill -TERM -f '(^|/)[m]ediaflick-desktop([[:space:]]|$)' 2>/dev/null || true
    pkill -TERM -f 'input-ipc-server=/tmp/[m]ediaflick-desktop-' 2>/dev/null || true
    sleep 1
    pkill -KILL -f '(^|/)[m]ediaflick-desktop([[:space:]]|$)' 2>/dev/null || true
    pkill -KILL -f 'input-ipc-server=/tmp/[m]ediaflick-desktop-' 2>/dev/null || true

# Restart the staged development app so the single-instance gate can never
# leave `just run` showing the UI embedded in an older process.
[group('run')]
[windows]
run *args: stop-running-app build
    & 'build/mediaflick-desktop.exe' {{args}}

# Run the staged app. Example: just run --url http://localhost:8096
[group('run')]
[unix]
run *args: stop-running-app build
    cef_lib="$PWD/build/libcef.so"; export LD_LIBRARY_PATH="$PWD/build${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; if [ -f "$cef_lib" ]; then export MEDIAFLICK_DESKTOP_CEF_PRELOAD="$cef_lib"; export LD_PRELOAD="$cef_lib${LD_PRELOAD:+ $LD_PRELOAD}"; fi; build/mediaflick-desktop {{args}}

# Run a non-debug staged app. Example: just run-non-debug --url http://localhost:8096
[group('run')]
[windows]
run-non-debug *args: stop-running-app non-debug
    & 'build/mediaflick-desktop.exe' {{args}}

# Run a non-debug staged app. Example: just run-non-debug --url http://localhost:8096
[group('run')]
[unix]
run-non-debug *args: stop-running-app non-debug
    cef_lib="$PWD/build/libcef.so"; export LD_LIBRARY_PATH="$PWD/build${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; if [ -f "$cef_lib" ]; then export MEDIAFLICK_DESKTOP_CEF_PRELOAD="$cef_lib"; export LD_PRELOAD="$cef_lib${LD_PRELOAD:+ $LD_PRELOAD}"; fi; build/mediaflick-desktop {{args}}

# See .claude/skills/verify-mediaflick/SKILL.md. Example: just verify application-settings
# Drive the staged app on a private desktop with a disposable profile; evidence in build/verify/<run-id>
[group('test')]
[windows]
verify drive *args: build
    & "$PSHOME/pwsh.exe" -NoLogo -NoProfile -File .claude/skills/verify-mediaflick/scripts/isolate-windows.ps1 node .claude/skills/verify-mediaflick/scripts/session.mjs {{drive}} {{args}}

# See .claude/skills/verify-mediaflick/SKILL.md. Example: just verify application-settings
# Drive the staged app on a private Xvfb display with a disposable profile; evidence in build/verify/<run-id>
[group('test')]
[linux]
verify drive *args: build
    node scripts/cargo-lock.mjs -- cargo build --example verify-wm-close
    bash .claude/skills/verify-mediaflick/scripts/isolate-linux.sh node .claude/skills/verify-mediaflick/scripts/session.mjs {{drive}} {{args}}

# See .claude/skills/verify-mediaflick/SKILL.md. Example: just verify-login https://jellyfin.example.com
# Sign in with Quick Connect (you approve the code) and cache the session for `just verify <drive> --account SERVER`
[group('test')]
[windows]
verify-login server *args: build
    & "$PSHOME/pwsh.exe" -NoLogo -NoProfile -File .claude/skills/verify-mediaflick/scripts/isolate-windows.ps1 node .claude/skills/verify-mediaflick/scripts/session.mjs login --login {{quote(server)}} --timeout 660 {{args}}

# See .claude/skills/verify-mediaflick/SKILL.md. Example: just verify-login https://jellyfin.example.com
# Sign in with Quick Connect (you approve the code) and cache the session for `just verify <drive> --account SERVER`
[group('test')]
[linux]
verify-login server *args: build
    bash .claude/skills/verify-mediaflick/scripts/isolate-linux.sh node .claude/skills/verify-mediaflick/scripts/session.mjs login --login {{quote(server)}} --timeout 660 {{args}}

# Read-only preflight for `just verify`: build staleness, prerequisites, leftovers, last result
[group('test')]
verify-doctor:
    node .claude/skills/verify-mediaflick/scripts/doctor.mjs

# Stop processes and remove profiles left behind by interrupted `just verify` runs (never evidence)
[group('test')]
verify-cleanup:
    node .claude/skills/verify-mediaflick/scripts/cleanup.mjs

# Run the external mpv binary that will be wired into playback later
[group('run')]
[windows]
run-mpv *args:
    $mpv = if ($env:MEDIAFLICK_DESKTOP_MPV_PATH) { $env:MEDIAFLICK_DESKTOP_MPV_PATH } else { 'mpv' }; & $mpv {{args}}

# Run the external mpv binary that will be wired into playback later
[group('run')]
[unix]
run-mpv *args:
    "${MEDIAFLICK_DESKTOP_MPV_PATH:-mpv}" {{args}}

# Stage a Windows release payload with CEF under ./dist/windows/MediaFlickDesktop
[group('package')]
[windows]
windows-dist: release
    & './distribution/windows/stage-release.ps1'

# Build a per-user Windows setup.exe from the staged release payload
[group('package')]
[windows]
windows-installer: windows-dist
    & './distribution/windows/build-installer.ps1'

# Build a Linux AppImage with CEF and the dedicated Linux libmpv runtime
[group('package')]
[linux]
linux-appimage: libmpv release
    bash ./distribution/linux/build-appimage.sh

# Build a macOS DMG containing a signed .app bundle and CEF framework
[group('package')]
[macos]
macos-dmg: release
    bash ./distribution/macos/build-dmg.sh
