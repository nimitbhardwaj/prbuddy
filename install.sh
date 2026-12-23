#!/bin/sh
# Installs the latest prbuddy release:
#   curl -fsSL https://raw.githubusercontent.com/nimitbhardwaj/prbuddy/master/install.sh | sh
# PRBUDDY_VERSION=v1.2.3 picks a release; PRBUDDY_INSTALL_DIR changes the folder (default ~/.local/bin).
set -eu

fail() {
  echo "prbuddy: $1" >&2
  exit 1
}

# In a function, so a download cut off halfway runs nothing.
main() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "no build for $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "no build for $(uname -m)" ;;
  esac
  file="prbuddy-$os-$arch.tar.gz"
  releases=${PRBUDDY_RELEASES_URL:-https://github.com/nimitbhardwaj/prbuddy/releases}
  if [ -n "${PRBUDDY_VERSION:-}" ]; then url="$releases/download/$PRBUDDY_VERSION"; else url="$releases/latest/download"; fi
  dir=${PRBUDDY_INSTALL_DIR:-$HOME/.local/bin}

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$url/$file" -o "$tmp/$file" || fail "could not download $url/$file"
  curl -fsSL "$url/checksums.txt" -o "$tmp/checksums.txt" || fail "could not download the checksums"
  want=$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/checksums.txt")
  if command -v sha256sum >/dev/null; then got=$(sha256sum "$tmp/$file"); else got=$(shasum -a 256 "$tmp/$file"); fi
  [ -n "$want" ] && [ "$want" = "${got%% *}" ] || fail "checksum mismatch for $file"

  tar -xzf "$tmp/$file" -C "$tmp"
  mkdir -p "$dir"
  install -m 755 "$tmp/prbuddy" "$dir/prbuddy"
  echo "prbuddy $("$dir/prbuddy" --version) installed to $dir/prbuddy"
  case ":$PATH:" in *":$dir:"*) ;; *) echo "Add it to your PATH: export PATH=\"$dir:\$PATH\"" ;; esac
}

main
