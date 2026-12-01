# Capacitor 8 需要 Java 21；只影响当前构建进程。
export JAVA_HOME="${DH_JAVA_HOME:-${JAVA_HOME:-/opt/homebrew/opt/openjdk@21}}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
