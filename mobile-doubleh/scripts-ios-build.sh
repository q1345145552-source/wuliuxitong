#!/bin/sh
# Keep Xcode/SPM caches inside the project, including in a restricted build environment.
set -eu
cd "$(dirname "$0")"
mkdir -p ios/build/user ios/build/ModuleCache
export CFFIXED_USER_HOME="$PWD/ios/build/user"
export SWIFTPM_MODULECACHE_OVERRIDE="$PWD/ios/build/ModuleCache"
exec xcodebuild -IDEPackageSupportDisableManifestSandbox=YES \
  -project ios/App/App.xcodeproj -scheme App -configuration "${1:-Debug}" \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ios/build -clonedSourcePackagesDirPath ios/build/spm \
  -packageCachePath "$PWD/ios/build/PackageCache" CODE_SIGNING_ALLOWED=NO build
