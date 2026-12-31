#!/usr/bin/env bash
# Zero-sudo installer for the Accent Hold Plus universal IBus engine.
# Enables hold/PowerToys activation in ALL IBus apps (Files, Extension Manager,
# Carrot Notes / XWayland, Qt 5, Firefox, terminals, etc.) with ZERO input-group access.
# Prefers the native Rust engine (runtime .so FFI, offline-first cargo build) and
# falls back cleanly to the zero-build Python engine when cargo is unavailable.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/accent-hold-plus/ibus"
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/accent-hold-plus"
COMPONENT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/ibus/component"
COMPONENT="$COMPONENT_DIR/accent-hold-plus.xml"
UNIT="org.freedesktop.IBus.session.GNOME.service"
DROPIN="$HOME/.config/systemd/user/${UNIT}.d/accent-hold-plus.conf"

if [[ $EUID -eq 0 ]]; then
  echo "Run as your regular user, not sudo." >&2
  exit 1
fi

mkdir -p "$DEST" "$STATE_DIR" "$COMPONENT_DIR" "$(dirname "$DROPIN")"

# Always install the zero-build Python fallback alongside the selected engine.
install -m 0755 "$HERE/engine.py" "$DEST/engine.py"
install -m 0644 "$HERE/holdcore.py" "$DEST/holdcore.py"

ENGINE_KIND="python"
if command -v cargo >/dev/null 2>&1; then
  echo "Building native Rust IBus engine (release)…"
  if (cd "$REPO/ibus/rust-engine" && (cargo build --release --offline 2>/dev/null || cargo build --release)); then
    install -m 0755 "$REPO/ibus/rust-engine/target/release/accent-hold-plus-ibus" "$DEST/accent-hold-plus-ibus"
    ENGINE_KIND="rust"
  else
    echo "WARNING: Rust engine build failed; falling back to engine.py" >&2
  fi
else
  echo "cargo not found; installing Python fallback engine.py"
fi

if [[ "$ENGINE_KIND" == "rust" ]]; then
  "$DEST/accent-hold-plus-ibus" --component > "$COMPONENT.tmp"
  mv "$COMPONENT.tmp" "$COMPONENT"
  echo "Wrote IBus component (Rust engine): $COMPONENT"
else
  python3 -c 'import gi; gi.require_version("IBus", "1.0")' 2>/dev/null \
    || { echo "Missing bindings: sudo apt install python3-gi gir1.2-ibus-1.0" >&2; exit 1; }
  python3 "$DEST/engine.py" --component > "$COMPONENT.tmp"
  mv "$COMPONENT.tmp" "$COMPONENT"
  echo "Wrote IBus component (Python fallback): $COMPONENT"
fi

SYSTEM_DIR="/usr/share/ibus/component"
printf '[Service]\nEnvironment=IBUS_COMPONENT_PATH=%s:%s\n' "$COMPONENT_DIR" "$SYSTEM_DIR" > "$DROPIN"
echo "Wrote systemd drop-in: $DROPIN"

systemctl --user daemon-reload
IBUS_COMPONENT_PATH="$COMPONENT_DIR:$SYSTEM_DIR" ibus write-cache
systemctl --user restart "$UNIT"
for _ in $(seq 20); do
  ibus list-engine 2>/dev/null | grep -q 'accent-hold-plus:' && break
  sleep 0.4
done
if ibus list-engine 2>/dev/null | grep -q 'accent-hold-plus:'; then
  echo "Verified: IBus registered accent-hold-plus engine(s):"
  ibus list-engine 2>/dev/null | grep -E 'accent-hold-plus:' || true
  if gnome-extensions info accent-hold-plus@shakerbr 2>/dev/null | grep -q 'State: ACTIVE'; then
    ibus engine accent-hold-plus:universal >/dev/null 2>&1 || true
    echo "Active IBus engine: $(ibus engine 2>/dev/null || echo unknown)"
  fi
  # Restarting ibus-daemon terminates ibus-x11 (started once by Xwayland-session.d);
  # bring it back detached so XIM clients (xterm, Tk, Java/Swing, Wine) keep working too.
  if [[ -n "${DISPLAY:-}" && -x /usr/libexec/ibus-x11 ]] && ! pgrep -u "$USER" -x ibus-x11 >/dev/null 2>&1; then
    if command -v systemd-run >/dev/null 2>&1; then
      systemd-run --user --quiet --collect --no-block /usr/libexec/ibus-x11 >/dev/null 2>&1 || true
    else
      setsid -f /usr/libexec/ibus-x11 >/dev/null 2>&1 </dev/null || true
    fi
  fi
else
  echo "WARNING: IBus does not list accent-hold-plus yet; log out and back in once." >&2
fi

echo "Done! Accent Hold Plus universal IBus engine installed ($ENGINE_KIND, zero sudo, no input group, no uinput)."
