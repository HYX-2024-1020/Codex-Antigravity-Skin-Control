#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$root/dist/macos}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
stage="$(mktemp -d "$out/.skin-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
version="$(plutil -extract version raw "$root/antigravity/plugin/plugin.json")"
macos_target="13.0"

for arch in arm64 x86_64; do
    xcrun swiftc -O -target "$arch-apple-macosx$macos_target" \
        "$root/macos/SkinControl.swift" "$root/macos/HostLaunch.swift" -o "$stage/SkinControl-$arch"
done
xcrun lipo -create "$stage/SkinControl-arm64" "$stage/SkinControl-x86_64" -output "$stage/SkinControl"

build_icon() {
    local source="$1" output="$2"
    local icons="$stage/SkinControl.iconset"
    mkdir -p "$icons"
    local size
    for size in 16 32 128 256 512; do
        sips -s format png -z "$size" "$size" "$source" --out "$icons/icon_${size}x${size}.png" >/dev/null
        sips -s format png -z "$((size * 2))" "$((size * 2))" "$source" --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
    done
    iconutil -c icns "$icons" -o "$output"
}

build_app() {
    local target="$1" name="$2"
    local app="$stage/$target/$name.app"
    local bundle_id="com.hyxs.skin-control.$target"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
    cp "$stage/SkinControl" "$app/Contents/MacOS/SkinControl"
    cp "$root/LICENSE" "$app/Contents/Resources/LICENSE"
    cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDisplayName</key><string>$name</string>
    <key>CFBundleName</key><string>$name</string>
    <key>CFBundleExecutable</key><string>SkinControl</string>
    <key>CFBundleIconFile</key><string>SkinControl.icns</string>
    <key>CFBundleIdentifier</key><string>$bundle_id</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>$version</string>
    <key>CFBundleVersion</key><string>$version</string>
    <key>LSMinimumSystemVersion</key><string>$macos_target</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
    <key>SkinTarget</key><string>$target</string>
</dict>
</plist>
PLIST
    local icon="$root/antigravity/launcher/SkinPanel-v2.ico"
    if [[ "$target" == codex ]]; then icon="$root/codex/assets/app.ico"; fi
    build_icon "$icon" "$app/Contents/Resources/SkinControl.icns"
    if [[ "$target" == codex ]]; then
        cp "$root/macos/codex-wallpaper.mjs" "$root/codex/assets/halloween-manor-final.png" "$app/Contents/Resources/"
        cp "$root/codex/LICENSE" "$app/Contents/Resources/LICENSE-CODEX"
    else
        ditto "$root/antigravity/plugin" "$app/Contents/Resources/plugin"
    fi
    local identity="${MACOS_CODESIGN_IDENTITY:--}"
    if [[ "$identity" == "-" ]]; then
        codesign --force --sign - "$app"
    else
        codesign --force --options runtime --timestamp --sign "$identity" "$app"
    fi
    codesign --verify --strict "$app"
}

build_app codex "Codex 皮肤控制台"
build_app antigravity "Antigravity 皮肤控制台"
ditto -c -k --sequesterRsrc "$stage/codex" "$stage/CodexSkin-mac-universal.zip"
ditto -c -k --sequesterRsrc "$stage/antigravity" "$stage/AntigravitySkin-mac-universal.zip"
(
    cd "$stage"
    shasum -a 256 CodexSkin-mac-universal.zip AntigravitySkin-mac-universal.zip > SHA256SUMS-macos.txt
)
for file in "$stage"/*.zip "$stage/SHA256SUMS-macos.txt"; do mv -f "$file" "$out/"; done
printf 'macOS 安装包已生成：%s\n' "$out"
