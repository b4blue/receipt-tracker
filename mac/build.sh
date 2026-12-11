#!/bin/zsh
# Builds "Receipt Stats.app" into mac/build. Pass --install to copy it into ~/Applications.
# Needs only the Command Line Tools (swiftc), not Xcode.
set -euo pipefail
cd "$(dirname "$0")"

APP="build/Receipt Stats.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -swift-version 5 -O macos/main.swift -o "$APP/Contents/MacOS/ReceiptStats"
cp macos/Info.plist "$APP/Contents/Info.plist"
# The page, without the browser-preview sample data.
mkdir -p "$APP/Contents/Resources/web"
cp web/index.html web/styles.css web/stats.js web/app.js "$APP/Contents/Resources/web/"

if [[ ! -f build/AppIcon.icns ]]; then
  swift macos/make_icon.swift build/AppIcon.iconset
  iconutil -c icns build/AppIcon.iconset -o build/AppIcon.icns
fi
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"

codesign --force --sign - "$APP" >/dev/null 2>&1 || true
echo "Built $APP"

if [[ "${1:-}" == "--install" ]]; then
  mkdir -p ~/Applications
  rm -rf ~/Applications/"Receipt Stats.app"
  cp -R "$APP" ~/Applications/
  echo "Installed to ~/Applications/Receipt Stats.app"
fi
