#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"
DIST_DIR="$SCRIPT_DIR/dist"
APK_OUT="$DIST_DIR/aether-observatory.apk"

ANDROID_JAR="/usr/lib/android-sdk/platforms/android-23/android.jar"
BUILD_TOOLS="/usr/lib/android-sdk/build-tools/29.0.3"
AAPT2="$BUILD_TOOLS/aapt2"
AAPT="$BUILD_TOOLS/aapt"
DX="$BUILD_TOOLS/dx"
ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner"

KEYSTORE="$SCRIPT_DIR/aether.keystore"
KEY_ALIAS="aether"
STORE_PASS="aetherdream"
KEY_PASS="aetherdream"

for bin in "$AAPT2" "$AAPT" "$DX" "$ZIPALIGN" "$APKSIGNER"; do
    if [[ ! -x "$bin" ]]; then
        echo "ERROR: Required build tool not found or not executable: $bin" >&2
        exit 1
    fi
done

if [[ ! -f "$ANDROID_JAR" ]]; then
    echo "ERROR: Android platform JAR not found: $ANDROID_JAR" >&2
    exit 1
fi

# 1. Ensure visual assets exist
if [[ ! -f "$SCRIPT_DIR/res/drawable/tv_banner.png" || ! -f "$SCRIPT_DIR/res/drawable/app_icon.png" ]]; then
    echo "==> Generating banner & icon artwork..."
    python3 "$SCRIPT_DIR/generate_assets.py"
fi

# 2. Ensure local signing keystore exists
if [[ ! -f "$KEYSTORE" ]]; then
    echo "==> Generating local signing keystore ($KEYSTORE)..."
    keytool -genkeypair \
        -keystore "$KEYSTORE" \
        -storetype PKCS12 \
        -alias "$KEY_ALIAS" \
        -keyalg RSA \
        -keysize 2048 \
        -validity 10000 \
        -storepass "$STORE_PASS" \
        -keypass "$KEY_PASS" \
        -dname "CN=Aether Observatory, OU=FireTV, O=Carlos, L=San Francisco, ST=CA, C=US"
fi

# 3. Clean and prepare build workspace
rm -rf "$BUILD_DIR"
mkdir -p \
    "$BUILD_DIR/compiled_res" \
    "$BUILD_DIR/gen" \
    "$BUILD_DIR/classes" \
    "$BUILD_DIR/dex" \
    "$BUILD_DIR/apk" \
    "$DIST_DIR"

# 4. Compile resources with aapt2
echo "==> Compiling Android resources..."
"$AAPT2" compile \
    --dir "$SCRIPT_DIR/res" \
    -o "$BUILD_DIR/compiled_res/resources.zip"

# 5. Link resources & AndroidManifest.xml with aapt2
echo "==> Linking resources & manifest..."
"$AAPT2" link \
    -o "$BUILD_DIR/apk/unaligned.apk" \
    -I "$ANDROID_JAR" \
    --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
    --java "$BUILD_DIR/gen" \
    --min-sdk-version 23 \
    --target-sdk-version 28 \
    --version-code 1 \
    --version-name 1.0 \
    --auto-add-overlay \
    "$BUILD_DIR/compiled_res/resources.zip"

# 6. Compile Java sources to Java 8 bytecode (version 52 for dx)
echo "==> Compiling Java sources..."
mapfile -t JAVA_FILES < <(find "$SCRIPT_DIR/src" "$BUILD_DIR/gen" -type f -name '*.java' | sort)
if [[ ${#JAVA_FILES[@]} -eq 0 ]]; then
    echo "ERROR: No Java source files found" >&2
    exit 1
fi

javac \
    -source 8 \
    -target 8 \
    -Xlint:-options \
    -encoding UTF-8 \
    -bootclasspath "$ANDROID_JAR" \
    -classpath "$ANDROID_JAR" \
    -d "$BUILD_DIR/classes" \
    "${JAVA_FILES[@]}"

# 7. Convert Java 8 classfiles to Dalvik DEX
echo "==> Converting classes to classes.dex..."
"$DX" --dex --output="$BUILD_DIR/dex/classes.dex" "$BUILD_DIR/classes"

# 8. Insert classes.dex into the APK
echo "==> Packaging classes.dex into APK..."
(
    cd "$BUILD_DIR/dex"
    "$AAPT" add "$BUILD_DIR/apk/unaligned.apk" classes.dex
)

# 9. Align APK on 4-byte boundaries
echo "==> Aligning APK..."
"$ZIPALIGN" -f -p 4 "$BUILD_DIR/apk/unaligned.apk" "$BUILD_DIR/apk/aligned.apk"

# 10. Sign APK (v1 + v2 + v3)
echo "==> Signing APK..."
rm -f "$APK_OUT" "$APK_OUT.idsig"
"$APKSIGNER" sign \
    --ks "$KEYSTORE" \
    --ks-key-alias "$KEY_ALIAS" \
    --ks-pass "pass:$STORE_PASS" \
    --key-pass "pass:$KEY_PASS" \
    --v1-signing-enabled true \
    --v2-signing-enabled true \
    --v3-signing-enabled true \
    --v4-signing-enabled false \
    --out "$APK_OUT" \
    "$BUILD_DIR/apk/aligned.apk"

# 11. Verify APK signature
echo "==> Verifying APK signature..."
"$APKSIGNER" verify --verbose "$APK_OUT"

echo "==> Build succeeded: $APK_OUT ($(du -h "$APK_OUT" | cut -f1))"
