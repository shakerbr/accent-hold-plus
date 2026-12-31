#!/usr/bin/env bash
# Cleanly uninstall the Accent Hold Plus universal IBus engine and restore input sources.
set -euo pipefail

DEST="${XDG_DATA_HOME:-$HOME/.local/share}/accent-hold-plus"
COMPONENT="${XDG_DATA_HOME:-$HOME/.local/share}/ibus/component/accent-hold-plus.xml"
UNIT="org.freedesktop.IBus.session.GNOME.service"
DROPIN="$HOME/.config/systemd/user/${UNIT}.d/accent-hold-plus.conf"

if [[ -f "$DEST/backup-sources.txt" ]]; then
  ORIGINAL="$(cat "$DEST/backup-sources.txt")"
  gsettings set org.gnome.desktop.input-sources sources "$ORIGINAL"
  echo "Restored input sources: $ORIGINAL"
else
  CURRENT="$(gsettings get org.gnome.desktop.input-sources sources)"
  HAS_ACCENT="$(python3 -c '
import ast, sys
src = ast.literal_eval(sys.argv[1])
print("1" if any(k == "ibus" and v.startswith("accent-hold-plus:") for k, v in src) else "0")
' "$CURRENT")"
  if [[ "$HAS_ACCENT" == "1" ]]; then
    RESTORED="$(python3 -c '
import ast, sys
src = ast.literal_eval(sys.argv[1])
out = [("xkb", v[len("accent-hold-plus:"):]) if k == "ibus" and v.startswith("accent-hold-plus:") else (k, v) for k, v in src]
print(repr(out))
' "$CURRENT")"
    gsettings set org.gnome.desktop.input-sources sources "$RESTORED"
    echo "Restored input sources: $RESTORED"
  else
    echo "Input sources already native; left untouched."
  fi
fi

rm -f "$COMPONENT" "$COMPONENT".tmp.* "$DROPIN"
# Remove only our tagged Wayland->X11 IBus bus bridge files (never touch native X11 files).
BUS_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/ibus/bus"
if [[ -d "$BUS_DIR" ]]; then
  for f in "$BUS_DIR"/*-unix-[0-9]*; do
    [[ -f "$f" && ! -L "$f" ]] || continue
    if [[ "$(head -n 1 "$f" 2>/dev/null)" == "# accent-hold-plus-x11-bridge" ]]; then
      rm -f "$f"
    fi
  done
fi
rm -rf "$DEST"
systemctl --user daemon-reload
if command -v ibus >/dev/null 2>&1; then
  ibus write-cache >/dev/null 2>&1 || true
fi
systemctl --user restart "$UNIT"
echo "Removed Accent Hold Plus IBus engine cleanly."
