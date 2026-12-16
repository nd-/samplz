# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub: on the repository's
**Security** tab, **Report a vulnerability** ([direct link](https://github.com/nd-/samplz/security/advisories/new)). Say what you found, how
to reproduce it, and the version of samplz and of the system.

You will get an answer within a week. A fix is published as a new version, which samplz offers
by itself, and the report is credited in the changelog unless you prefer otherwise.

## Supported versions

Only the latest release is fixed.

## What the packages are signed with

- Updates are checked by samplz against a key built into the app: an update that is not signed
  with it is refused.  
- The Mac's app is signed with an Apple Developer ID and notarized.  
- The .rpm is signed with the OpenPGP key published at <https://samplz.app/samplz.asc>.  
- The Windows installer is not signed yet.
