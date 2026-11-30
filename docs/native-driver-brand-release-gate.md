# Native Driver brand release gate

The web brand release is already merged. The native logo source was merged in
PR #668 before a native SDK build was demonstrated. Do not publish a mobile
release based only on the web Quality Gates.

The Native Driver Validation workflow verifies the Android debug APK and unit
tests, the Flutter lockfile, the bundled logo and empty login fields, and a
Flutter debug APK. Flutter 3.44.0 is pinned to its official commit because its
flutter_test constraints match the committed lockfile. These jobs use no
production credentials, release signing or production deployment.

Before a mobile release, require successful jobs on the exact release commit,
review launcher and splash visuals on Android API 24 and 35 (Flutter on
supported API levels), review the Flutter web favicon and installed PWA,
verify offline startup and existing login behavior with fixture accounts, and
confirm the signed APK version and distribution separately. Debug compilation
does not constitute release approval. The GitHub workflow is not a required
branch protection check until repository settings explicitly enforce it.

## Device QA artifacts

Successful debug builds retain the Android and Flutter APKs as separate GitHub
Actions artifacts for seven days, named with the exact workflow commit SHA.
Download only from a trusted run of Native Driver Validation on the intended
commit. Use a dedicated test tablet, never an active revenue-generating player.
These APKs use debug signing and are not approved production releases. The
Flutter job also compiles the web app and checks that the new splash logo and
favicon are present in the generated output. No release or deployment is made.
