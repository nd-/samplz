#!/usr/bin/env bash
# Builds the ffmpeg bundled with the app, as `samplz-ffmpeg`: a static
# program, audio only, under the LGPL (no `--enable-gpl`, no nonfree part),
# with LAME (LGPL) for MP3 and libvorbis (BSD) for OGG.
#
#   packaging/build-ffmpeg.sh
#   packaging/build-ffmpeg.sh windows
#
# On a Mac, one for Apple silicon and one for Intel, joined by `lipo` into
# `src-tauri/binaries/samplz-ffmpeg-universal-apple-darwin`; on Linux, one for
# the machine, `src-tauri/binaries/samplz-ffmpeg-<its target>`: the names
# Tauri looks for (`externalBin` of `src-tauri/tauri.bundle.json`). With
# `windows`, on Linux, Windows' with MinGW-w64, named after the target Tauri
# builds there (`samplz-ffmpeg-x86_64-pc-windows-msvc.exe`): built on Windows,
# ffmpeg's configure takes several times as long. The licences go to
# `src-tauri/binaries/licenses/`, bundled with it.
#
# Needs a C compiler, make and pkg-config (`brew install pkgconf` on a Mac,
# `build-essential pkg-config` on Debian or Ubuntu, `gcc make pkgconf` on
# Fedora), and for Windows MinGW-w64 (`mingw-w64` on Debian or Ubuntu,
# `mingw64-gcc` on Fedora). The work is done under `target/ffmpeg/`, the
# sources downloaded once and checked against the hashes below; in a clone
# whose path has no space, which libtool does not cope with.
set -euo pipefail

WINDOWS=${1:-}
if [ -n "$WINDOWS" ] && [ "$WINDOWS" != windows ]; then
  echo "usage: $0 [windows]" >&2
  exit 1
fi
MINGW=x86_64-w64-mingw32
EXE=${WINDOWS:+.exe}

FFMPEG=ffmpeg-9.1
OGG=libogg-1.3.6
VORBIS=libvorbis-1.3.7
LAME=lame-3.100

SOURCES=(
  "https://ffmpeg.org/releases/$FFMPEG.tar.xz 1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433"
  "https://downloads.xiph.org/releases/ogg/$OGG.tar.xz 5c8253428e181840cd20d41f3ca16557a9cc04bad4a3d04cce84808677fa1061"
  "https://downloads.xiph.org/releases/vorbis/$VORBIS.tar.xz b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b"
  "https://downloads.sourceforge.net/project/lame/lame/3.100/$LAME.tar.gz ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"
)

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK="$ROOT/target/ffmpeg"
OUT="$ROOT/src-tauri/binaries"
mkdir -p "$WORK/downloads" "$OUT/licenses"

if [ "$(uname)" = Darwin ]; then
  JOBS=$(sysctl -n hw.ncpu)
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  JOBS=$(nproc)
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
fi

for source in "${SOURCES[@]}"; do
  read -r url hash <<<"$source"
  file="$WORK/downloads/$(basename "$url")"
  [ -f "$file" ] || curl --fail --location --silent --show-error -o "$file" "$url"
  if [ "$(sha256 "$file")" != "$hash" ]; then
    echo "$file is not the file expected (sha256 differs): removed" >&2
    rm "$file"
    exit 1
  fi
done

# The components ffmpeg needs for what samplz asks of it (src/convert.rs):
# reading every format samplz lists, writing WAV, AIFF, FLAC, MP3 and OGG,
# mixing down to mono, cutting a region. Nothing else.
COMPONENTS=(
  --disable-everything
  --enable-protocol=file,pipe
  --enable-demuxer=wav,w64,aiff,flac,mp3,ogg,mov,caf
  --enable-decoder='pcm_*,adpcm_*,flac,alac,mp3*,vorbis,opus,aac*'
  --enable-parser=flac,mpegaudio,vorbis,opus,aac
  --enable-encoder=pcm_s16le,pcm_s24le,pcm_s16be,pcm_s24be,flac,libmp3lame,libvorbis
  --enable-muxer=wav,aiff,flac,mp3,ogg
  --enable-filter=abuffer,abuffersink,aformat,aresample,anull,atrim,pan
  --enable-swresample
  --disable-avdevice --disable-swscale
  --disable-doc --disable-network --disable-autodetect
  --disable-ffplay --disable-ffprobe
  --enable-libmp3lame --enable-libvorbis
  --enable-static --disable-shared
)

# One build for one processor: the libraries, then ffmpeg linked to them.
# `$1` the processor (arm64, x86_64), `$2` the compiler's flags for it, `$3`
# the folder under $WORK, the processor's name by default.
build() {
  local arch=$1 flags=$2
  local dir="$WORK/${3:-$arch}" prefix="$WORK/${3:-$arch}/prefix"
  local host=()
  # autotools spell Apple silicon aarch64; ffmpeg takes either.
  if [ "$(uname)" = Darwin ]; then host=(--host="${arch/arm64/aarch64}-apple-darwin"); fi
  if [ -n "$WINDOWS" ]; then host=(--host="$MINGW"); fi
  rm -rf "$dir"
  mkdir -p "$dir"
  for name in "$OGG" "$VORBIS" "$LAME"; do
    tar -xf "$WORK/downloads/$name".tar.* -C "$dir"
  done
  tar -xf "$WORK/downloads/$FFMPEG.tar.xz" -C "$dir"

  # libvorbis 1.3.7 asks Apple's linker for an option it no longer takes
  # (as Homebrew does, it is taken out).
  sed -i.orig 's/ -force_cpusubtype_ALL//g' "$dir/$VORBIS/configure"

  export CFLAGS="$flags -O2" LDFLAGS="$flags"
  export PKG_CONFIG_PATH="$prefix/lib/pkgconfig" PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
  # Cross-compiling, configure takes `$MINGW-pkg-config` when there is one,
  # which looks in MinGW's folders only, not in $prefix.
  export PKG_CONFIG=pkg-config
  for name in "$OGG" "$VORBIS"; do
    (cd "$dir/$name" && ./configure --prefix="$prefix" "${host[@]}" \
      --disable-shared --enable-static --with-pic >/dev/null && make -j"$JOBS" install >/dev/null)
  done
  (cd "$dir/$LAME" && ./configure --prefix="$prefix" "${host[@]}" \
    --disable-shared --enable-static --with-pic --disable-frontend \
    --disable-decoder >/dev/null && make -j"$JOBS" install >/dev/null)

  local cross=()
  if [ "$(uname)" = Darwin ]; then
    cross=(--arch="$arch" --target-os=darwin --enable-cross-compile --cc="clang $flags")
  fi
  if [ -n "$WINDOWS" ]; then
    cross=(--arch="$arch" --target-os=mingw32 --enable-cross-compile --cross-prefix="$MINGW-"
      --pkg-config=pkg-config)
  fi
  (cd "$dir/$FFMPEG" && ./configure --prefix="$prefix" "${cross[@]}" \
    --extra-cflags="-I$prefix/include $flags" --extra-ldflags="-L$prefix/lib $flags" \
    --pkg-config-flags=--static --disable-x86asm "${COMPONENTS[@]}" >/dev/null \
    && make -j"$JOBS" "ffmpeg$EXE" >/dev/null)
  unset CFLAGS LDFLAGS PKG_CONFIG
  BUILT="$dir/$FFMPEG/ffmpeg$EXE"
}

if [ -n "$WINDOWS" ]; then
  # Static, MinGW's own libraries included: the program needs no DLL but
  # Windows' own.
  build x86_64 "-static" windows-x86_64
  "$MINGW-strip" "$BUILT"
  cp "$BUILT" "$OUT/samplz-ffmpeg-x86_64-pc-windows-msvc.exe"
elif [ "$(uname)" = Darwin ]; then
  # 11.0: the oldest macOS Apple silicon runs, Tauri asking 10.13 at least.
  build arm64 "-arch arm64 -mmacosx-version-min=11.0"
  arm=$BUILT
  build x86_64 "-arch x86_64 -mmacosx-version-min=11.0"
  intel=$BUILT
  lipo -create "$arm" "$intel" -output "$OUT/samplz-ffmpeg-universal-apple-darwin"
  # Tauri copies the one of the target built: each of them is looked for too.
  cp "$arm" "$OUT/samplz-ffmpeg-aarch64-apple-darwin"
  cp "$intel" "$OUT/samplz-ffmpeg-x86_64-apple-darwin"
else
  build "$(uname -m)" ""
  strip "$BUILT"
  cp "$BUILT" "$OUT/samplz-ffmpeg-$(rustc -vV | sed -n 's/^host: //p')"
fi

# The licences, bundled with the program: the LGPL of ffmpeg and LAME, the
# BSD notices of libogg and libvorbis, which ask to be kept with a binary.
dir="$WORK/$(ls "$WORK" | grep -v downloads | head -1)"
cp "$dir/$FFMPEG/COPYING.LGPLv2.1" "$OUT/licenses/ffmpeg-LGPL-2.1.txt"
cp "$dir/$LAME/COPYING" "$OUT/licenses/lame-LGPL.txt"
cp "$dir/$OGG/COPYING" "$OUT/licenses/libogg-BSD.txt"
cp "$dir/$VORBIS/COPYING" "$OUT/licenses/libvorbis-BSD.txt"
cat >"$OUT/licenses/README.txt" <<EOF
samplz-ffmpeg is FFmpeg ($FFMPEG, https://ffmpeg.org), built as a separate
program, audio only, under the GNU LGPL 2.1 or later, with LAME ($LAME,
LGPL, https://lame.sourceforge.io) and libvorbis ($VORBIS) and libogg
($OGG), BSD licensed (https://xiph.org). samplz runs it, it is not linked
with samplz.

Their sources, unchanged:
$(for source in "${SOURCES[@]}"; do echo "  ${source%% *}"; done)
and the script that builds them, packaging/build-ffmpeg.sh, in samplz's
repository: https://github.com/nd-/samplz
EOF
ls -la "$OUT"
