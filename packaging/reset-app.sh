#!/bin/bash
# Moves samplz's own data to the trash, so that the app starts as on a fresh
# install: the database, the window's state, the page's web storage and the
# caches. Audio files, the repository and signing keys are never touched.
#
#   reset-app.sh            list what would go, change nothing
#   reset-app.sh --apply    move it to the trash
set -euo pipefail

apply=false
[ "${1:-}" = "--apply" ] && apply=true

# Both names: the installed app's identifier, and the binary `cargo run` starts.
names=(fr.dataetic.samplz samplz-app)

case "$(uname -s)" in
    Darwin)
        lib="$HOME/Library"
        candidates=("$lib/Application Support/samplz")
        for n in "${names[@]}"; do
            candidates+=("$lib/Application Support/$n" "$lib/Caches/$n" "$lib/WebKit/$n"
                "$lib/HTTPStorages/$n" "$lib/Preferences/$n.plist"
                "$lib/Saved Application State/$n.savedState")
        done
        candidates+=("$lib/Caches/samplz")
        ;;
    Linux)
        data="${XDG_DATA_HOME:-$HOME/.local/share}"
        config="${XDG_CONFIG_HOME:-$HOME/.config}"
        cache="${XDG_CACHE_HOME:-$HOME/.cache}"
        candidates=("$data/samplz" "$cache/samplz")
        for n in "${names[@]}"; do
            candidates+=("$data/$n" "$config/$n" "$cache/$n")
        done
        ;;
    *)
        echo "Only macOS and Linux are handled." >&2
        exit 1
        ;;
esac

# A database chosen with SAMPLZ_DB goes too, with its journal files.
if [ -n "${SAMPLZ_DB:-}" ]; then
    candidates+=("$SAMPLZ_DB" "$SAMPLZ_DB-wal" "$SAMPLZ_DB-shm")
fi

# Refuses while samplz runs: it would write its state back on closing.
if pgrep -x samplz-app >/dev/null || pgrep -x samplz >/dev/null; then
    echo "samplz is running: close it first." >&2
    exit 1
fi

found=()
for p in "${candidates[@]}"; do
    [ -e "$p" ] && found+=("$p")
done

if [ ${#found[@]} -eq 0 ]; then
    echo "Nothing to reset: samplz has no data here."
    exit 0
fi

stamp=$(date +%Y%m%d-%H%M%S)
for p in "${found[@]}"; do
    size=$(du -sh "$p" 2>/dev/null | cut -f1)
    if ! $apply; then
        echo "would go: $p ($size)"
        continue
    fi
    if [ "$(uname -s)" = Darwin ]; then
        # The parent's name keeps apart the folders of the same name.
        parent=$(basename "$(dirname "$p")" | tr ' ' '-')
        mv "$p" "$HOME/.Trash/samplz-reset-$stamp-$parent-$(basename "$p")"
    else
        gio trash "$p"
    fi
    echo "trashed: $p ($size)"
done
$apply || echo "Nothing changed. Run with --apply to move these to the trash."
