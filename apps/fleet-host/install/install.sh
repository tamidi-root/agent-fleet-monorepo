#!/bin/sh
# fleet-host installer for Linux and macOS (docs/computer-registration.md §6).
#
#   curl -fsSL __FLEET_HOST_BASE_URL__/install.sh | sudo sh
#   curl -fsSL __FLEET_HOST_BASE_URL__/install.sh | sudo sh -s -- --force               reinstall the latest release
#   curl -fsSL __FLEET_HOST_BASE_URL__/install.sh | sudo sh -s -- --uninstall [--force]
#
# Installs only the binary (and, on Linux, the systemd unit template). It never touches registrations:
# computers are added with `sudo fleet-host register --token …`. Plain POSIX sh: no bash needed.
set -eu

BASE_URL="__FLEET_HOST_BASE_URL__"
# ECDSA P-256 key that signs each release's SHA256SUMS (filled in when the release is published)
PUBLIC_KEY="__FLEET_HOST_PUBLIC_KEY_PEM__"

BIN_DIR="/usr/local/bin"
BIN="$BIN_DIR/fleet-host"
UNIT_TEMPLATE="/etc/systemd/system/fleet-host@.service"

say() { printf '%s\n' "$*"; }
die() {
    printf 'fleet-host install: %s\n' "$*" >&2
    exit 1
}
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required; install it and run this again"; }

force=0
uninstall=0
for arg in "$@"; do
    case "$arg" in
    --force) force=1 ;;
    --uninstall) uninstall=1 ;;
    *) die "unknown option: $arg" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || die "run it as root: curl -fsSL $BASE_URL/install.sh | sudo sh"

case "$(uname -s)" in
Linux)
    os=linux
    state_root="/var/lib/fleet-host"
    ;;
Darwin)
    os=darwin
    state_root="/Library/Application Support/fleet-host"
    ;;
*) die "this installer is for Linux and macOS; on Windows run in PowerShell as Administrator: irm $BASE_URL/install.ps1 | iex" ;;
esac

case "$(uname -m)" in
x86_64 | amd64) arch=x64 ;;
arm64 | aarch64) arch=arm64 ;;
*) die "unsupported CPU: $(uname -m) (x64 and arm64 only)" ;;
esac
# a shell running under Rosetta on Apple silicon still gets the native binary
if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64
fi

# computers registered on this machine
computers() {
    [ -d "$state_root" ] || return 0
    for dir in "$state_root"/*; do
        [ -d "$dir" ] && basename "$dir"
    done
    return 0
}

restart_services() {
    if [ "$os" = linux ] && command -v systemctl >/dev/null 2>&1; then
        for unit in $(systemctl list-units 'fleet-host@*' --plain --no-legend --state=running 2>/dev/null | awk '{print $1}'); do
            systemctl restart "$unit" || true
        done
    elif [ "$os" = darwin ]; then
        for plist in /Library/LaunchDaemons/com.tamidi.fleet-host.*.plist; do
            [ -f "$plist" ] || continue
            launchctl kickstart -k "system/$(basename "$plist" .plist)" >/dev/null 2>&1 || true
        done
    fi
}

# --- uninstall ---------------------------------------------------------------------------------------------
if [ "$uninstall" -eq 1 ]; then
    registered="$(computers)"
    if [ -n "$registered" ]; then
        [ "$force" -eq 1 ] || die "computers are still registered on this machine: $(echo "$registered" | tr '\n' ' ')
Remove each one first (sudo fleet-host unregister <name>), or run with --uninstall --force."
        [ -x "$BIN" ] || die "fleet-host is missing, so the computers can't be removed. Reinstall it first."
        # unregister refuses a computer an agent is using: take it back in the console first
        for name in $registered; do
            "$BIN" unregister "$name" || die "$name was not removed; nothing was uninstalled"
        done
    fi
    rm -f "$BIN"
    if [ "$os" = linux ] && [ -f "$UNIT_TEMPLATE" ]; then
        rm -f "$UNIT_TEMPLATE"
        systemctl daemon-reload >/dev/null 2>&1 || true
    fi
    rmdir "$state_root" 2>/dev/null || true
    say "✓ fleet-host uninstalled"
    exit 0
fi

# --- install -----------------------------------------------------------------------------------------------
if [ "$force" -eq 0 ] && [ -x "$BIN" ] && installed="$("$BIN" --version 2>/dev/null)"; then
    say "fleet-host $installed is already installed at $BIN, skipping."
    say "To reinstall: curl -fsSL $BASE_URL/install.sh | sudo sh -s -- --force"
    exit 0
fi

need curl
need openssl
need gzip

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

version="$(curl -fsSL "$BASE_URL/fleet-host/latest-$os" | tr -d '[:space:]')"
[ -n "$version" ] || die "could not read the latest $os version from $BASE_URL"
file="fleet-host-$os-$arch.gz"
release="$BASE_URL/fleet-host/$version"

say "Downloading fleet-host $version ($os-$arch)…"
curl -fsSL -o "$tmp/SHA256SUMS" "$release/SHA256SUMS"
curl -fsSL -o "$tmp/SHA256SUMS.sig" "$release/SHA256SUMS.sig"
curl -fSL --progress-bar -o "$tmp/$file" "$release/$file"

# the checksums are signed by the release key; the binary must match its checksum
printf '%s\n' "$PUBLIC_KEY" >"$tmp/release-key.pem"
openssl dgst -sha256 -verify "$tmp/release-key.pem" -signature "$tmp/SHA256SUMS.sig" "$tmp/SHA256SUMS" >/dev/null 2>&1 ||
    die "the release signature does not match; nothing was installed"
expected="$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")"
actual="$(openssl dgst -sha256 "$tmp/$file" | awk '{ print $NF }')"
[ -n "$expected" ] && [ "$expected" = "$actual" ] || die "the download does not match its checksum; nothing was installed"

gzip -dc "$tmp/$file" >"$tmp/fleet-host"
chmod 755 "$tmp/fleet-host"
"$tmp/fleet-host" --version >/dev/null 2>&1 || die "the downloaded binary does not run on this machine"

# a rename in the same directory: the old binary keeps working until the new one is in place
mkdir -p "$BIN_DIR"
mv -f "$tmp/fleet-host" "$BIN_DIR/.fleet-host.new"
mv -f "$BIN_DIR/.fleet-host.new" "$BIN"
[ "$os" = darwin ] && xattr -d com.apple.quarantine "$BIN" >/dev/null 2>&1 || true

if [ "$os" = linux ]; then
    command -v systemctl >/dev/null 2>&1 || say "! systemd was not found: fleet-host needs systemd to keep computers running"
    cat >"$UNIT_TEMPLATE" <<'UNIT'
[Unit]
Description=fleet-host computer %i
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/fleet-host run %i
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload >/dev/null 2>&1 || true
fi

# computers already registered pick up the new binary
[ -n "$(computers)" ] && restart_services

say "✓ fleet-host $version installed at $BIN"
say "Next: sudo fleet-host register --token <token>   (Settings → Computers → Add computer)"
