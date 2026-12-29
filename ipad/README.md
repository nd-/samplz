# samplz on iPad: a prototype

Not an app to install: it answers one question. Does iPadOS let samplz choose a folder, scan
it, play its samples, and find the folder again at the next launch? It uses samplz's library
as it is, under a small SwiftUI page. samplz's own interface is not in it.

## Building

On a Mac, with Xcode and its iOS platform:

```sh
# Once: the iOS platform (several GB) and Rust's targets
xcodebuild -downloadPlatform iOS
rustup target add aarch64-apple-ios aarch64-apple-ios-sim

# For the simulator, from the repository's root
xcodebuild -project ipad/SamplzProto.xcodeproj -target SamplzProto \
  -sdk iphonesimulator SYMROOT="$PWD/ipad/build" OBJROOT="$PWD/ipad/build/obj" build

# Into the simulator, once an iPad is started in it
xcrun simctl install booted ipad/build/Debug-iphonesimulator/SamplzProto.app
xcrun simctl launch booted app.samplz.proto
```

For a real iPad (iPadOS 17 or later, its developer mode on): open `SamplzProto.xcodeproj` in
Xcode, choose your team in Signing & Capabilities (another bundle identifier if Xcode refuses
this one), choose the iPad and press Run.

## What was tried

In the simulator (iPad A16, iOS 27.3), on 2026-12-29:

| Tried | Result |
|---|---|
| A folder of "On My iPad" chosen and scanned: WAV, AIFF, FLAC, MP3 | works |
| Its samples played | no error, the audio output starts; not listened to |
| The app started again, the iPad restarted | folder found again |
| The folder renamed between two launches | folder found again, the database follows |
| The folder deleted | "Not found again", its samples stay in the database |
| The folder deleted, then made again under the same name | **not found again**: it must be chosen again |

The simulator does not restrict access to files as an iPad does, so none of this proves that a
real iPad gives the access back.

## Still to try, on a real iPad

Reading the Log section each time:

- a folder in "On My iPad", one on a USB-C disk, one in iCloud Drive: Add folder, then tap a
  sample;
- the app closed from the app switcher, then opened again: "Found again"?
- the same after restarting the iPad;
- the disk unplugged at launch, then plugged in and the app started again;
- a folder renamed in Files between two launches.
