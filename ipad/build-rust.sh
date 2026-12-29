#!/bin/sh
# Run by Xcode: builds the Rust library for the device or the simulator.
set -eu
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
case "$PLATFORM_NAME" in
  iphoneos) target=aarch64-apple-ios ;;
  iphonesimulator) target=aarch64-apple-ios-sim ;;
  *) echo "error: unknown platform $PLATFORM_NAME"; exit 1 ;;
esac
cd "$PROJECT_DIR/rust"
# With Xcode's own files, whatever target folder ~/.cargo/config.toml names.
export CARGO_TARGET_DIR="$OBJROOT/rust"
# Xcode's SDKROOT is the iPad's: the build scripts, run on the Mac, need the Mac's.
env -u SDKROOT cargo build --lib --target "$target"
mkdir -p "$BUILT_PRODUCTS_DIR"
cp "$CARGO_TARGET_DIR/$target/debug/libsamplz_proto.a" "$BUILT_PRODUCTS_DIR/"
