#!/usr/bin/env bash
# Compresses an AppImage's files with gzip in place of zstd, keeping its
# runtime: AppImageLauncher 2.x, still installed by many, reads only gzip
# and xz, and fails to add a zstd AppImage to the menu ("Failed to register
# AppImage in system via libappimage"). Tauri's bundler cannot do it itself:
# the mksquashfs of its appimagetool knows zstd only.
#
#   packaging/appimage-gzip.sh <file.AppImage>
#
# The file is replaced. Its updater signature, made before, no longer
# matches: sign it again after (see .github/workflows/release.yml).
# Needs python3 and squashfs-tools.
set -euo pipefail

appimage="$1"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# The files start where the runtime's ELF ends: after its section headers.
offset="$(python3 - "$appimage" <<'EOF'
import struct, sys
head = open(sys.argv[1], "rb").read(64)
section_headers, = struct.unpack_from("<Q", head, 0x28)
entry_size, count = struct.unpack_from("<HH", head, 0x3A)
print(section_headers + entry_size * count)
EOF
)"

head -c "$offset" "$appimage" > "$work/runtime"
unsquashfs -no-xattrs -o "$offset" -d "$work/root" "$appimage" > /dev/null
mksquashfs "$work/root" "$work/files" -comp gzip -root-owned -noappend -no-xattrs > /dev/null
cat "$work/runtime" "$work/files" > "$work/gzip.AppImage"
chmod 755 "$work/gzip.AppImage"
mv "$work/gzip.AppImage" "$appimage"
