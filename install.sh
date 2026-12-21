#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
UUID="accent-hold-plus@shakerbr"
UPSTREAM="accent-hold@griffit.gmail.com"

make schemas pack
if gnome-extensions info "$UPSTREAM" >/dev/null 2>&1; then
  gnome-extensions disable "$UPSTREAM" 2>/dev/null || true
  echo "Disabled upstream $UPSTREAM to avoid duplicate IBus hooks / Super+E binding."
fi
gnome-extensions install --force "${UUID}.shell-extension.zip"
echo "Installed ${UUID}. On Wayland, log out and back in if this is a first install, then run:"
echo "  gnome-extensions enable ${UUID}"
