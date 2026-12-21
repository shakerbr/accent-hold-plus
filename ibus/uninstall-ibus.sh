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
  RESTORED="$(python3 -c '
import ast, sys
src = ast.literal_eval(sys.argv[1])
out = [("xkb", v[len("accent-hold-plus:"):]) if k == "ibus" and v.startswith("accent-hold-plus:") else (k, v) for k, v in src]
print(repr(out))
' "$CURRENT")"
  gsettings set org.gnome.desktop.input-sources sources "$RESTORED"
  echo "Restored input sources: $RESTORED"
fi

rm -f "$COMPONENT" "$DROPIN"
rm -rf "$DEST"
systemctl --user daemon-reload
systemctl --user restart "$UNIT"
echo "Removed Accent Hold Plus IBus engine cleanly."
