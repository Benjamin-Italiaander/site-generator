#!/usr/bin/env bash
# pdf/setup.sh — install what make_pdfs.mjs needs (once per computer).
#
#   pdf/setup.sh               npm packages + the headless Chrome of Puppeteer
#   pdf/setup.sh --apparmor    also let that Chrome use its sandbox on Ubuntu
#                              (asks for your sudo password)
#
# Ubuntu 23.10+ blocks the "unprivileged user namespaces" that Chrome's sandbox
# needs, unless an AppArmor profile allows it for that program. Without it
# make_pdfs.mjs still works, but runs Chrome without its sandbox (only this
# site's own files are loaded then). With --apparmor this script adds the
# profile /etc/apparmor.d/tlnd-pdf-chrome for Puppeteer's Chrome only, as
# described in https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

echo "== npm packages (puppeteer, katex)"
npm ci --no-audit --no-fund --ignore-scripts

echo "== headless Chrome for Puppeteer"
CACHE="${PUPPETEER_CACHE_DIR:-$HOME/.cache/puppeteer}"
VERSION="$(node -e 'import("puppeteer").then(m => console.log(m.PUPPETEER_REVISIONS["chrome-headless-shell"]))')"
DIR="$CACHE/chrome-headless-shell/linux-$VERSION"
EXE="$DIR/chrome-headless-shell-linux64/chrome-headless-shell"
if [ -x "$EXE" ]; then
    echo "   already installed: $EXE"
else
    # Puppeteer's own installer sometimes leaves a half-unpacked folder behind;
    # download the official Chrome for Testing build and unpack it ourselves.
    rm -rf "$DIR"; mkdir -p "$DIR"
    url="https://storage.googleapis.com/chrome-for-testing-public/$VERSION/linux64/chrome-headless-shell-linux64.zip"
    echo "   downloading $url"
    curl -fsSL "$url" -o "$DIR/shell.zip"
    unzip -q "$DIR/shell.zip" -d "$DIR" && rm "$DIR/shell.zip"
    echo "   installed: $EXE"
fi

PROFILE=/etc/apparmor.d/tlnd-pdf-chrome
RULE="abi <abi/4.0>,
include <tunables/global>

# Lets Puppeteer's headless Chrome (site-builder/pdf) use its sandbox.
profile tlnd-pdf-chrome $CACHE/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell flags=(unconfined) {
  userns,
  include if exists <local/tlnd-pdf-chrome>
}"
if [ "${1:-}" = "--apparmor" ]; then
    echo "== AppArmor profile $PROFILE (sudo)"
    printf '%s\n' "$RULE" | sudo tee "$PROFILE" >/dev/null
    sudo apparmor_parser -r "$PROFILE"
    echo "   done"
elif [ -d /etc/apparmor.d ] && [ ! -e "$PROFILE" ]; then
    echo
    echo "Optional: let Chrome use its sandbox (Ubuntu): run  pdf/setup.sh --apparmor"
fi

echo "== test"
node -e '
import("puppeteer").then(async ({ default: p }) => {
  try { const b = await p.launch({ headless: "shell" }); console.log("   Chrome " + await b.version() + ", with sandbox"); await b.close(); }
  catch (e) { console.log("   Chrome starts only without its sandbox (see --apparmor above)"); }
});'
