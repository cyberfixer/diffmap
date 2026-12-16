#!/usr/bin/env bash
# A compiler-made SCIP index of Signal-Android's JVM-only modules, to check diffmap's Java and
# Kotlin name matching against (scripts/measure-accuracy.ts):
#
#   scripts/signal-android-index/index.sh <Signal-Android checkout> [out.scip]
#   npx vite-node scripts/measure-accuracy.ts <Signal-Android checkout> --scip out.scip --by-site
#
# The modules: core/util-jvm, core/serialization, core/network, lib/libsignal-service and
# lib/network (about 670 files). The rest of the app needs the Android SDK.
#
# How: Signal's settings.gradle.kts and build.gradle.kts are swapped for the two files next to
# this script (Signal's own are put back at the end), each module gets a build file with only its
# plugins, wire config and dependencies (Signal's ktlint, publishing and Android build logic left
# out), and Gradle compiles them, Java with the semanticdb-javac plugin. Signal's dependency
# verification stays on. Kotlin is then compiled again by kotlinc $KOTLINC_VERSION with the
# semanticdb-kotlinc plugin, which does not run in the Kotlin version Signal builds with.
# scip-java turns the SemanticDB files into one index.
#
# Needs: a JDK 21, python3, and these hosts: services.gradle.org, repo1.maven.org,
# plugins.gradle.org, github.com (coursier) and build-artifacts.signal.org (libsignal-client).
set -euo pipefail

SIGNAL=$(cd "${1:?usage: index.sh <Signal-Android checkout> [out.scip]}" && pwd)
OUT=$(realpath -m "${2:-signal-jvm.scip}")
HERE=$(cd "$(dirname "$0")" && pwd)
TOOLS=${DIFFMAP_INDEX_TOOLS:-$HOME/.cache/diffmap-index}
KOTLINC_VERSION=2.2.0
SEMANTICDB_KOTLINC=0.6.0
SCIP_JAVA=0.12.3
MODULES="core/util-jvm core/serialization core/network lib/libsignal-service lib/network"

# ── tools ──
mkdir -p "$TOOLS"
CS=$TOOLS/coursier
if [ ! -x "$CS" ]; then
  # The JVM launcher (not the native one), so that the JVM's proxy and certificate settings apply.
  curl -sSfL -o "$CS" https://github.com/coursier/coursier/releases/latest/download/coursier
  chmod +x "$CS"
fi
fetch() { "$CS" fetch -q "$@" 2>/dev/null; }
SDB_JAVAC=$(fetch --intransitive "com.sourcegraph:semanticdb-javac:$SCIP_JAVA")
SDB_KOTLINC=$(fetch --intransitive "com.sourcegraph:semanticdb-kotlinc:$SEMANTICDB_KOTLINC")
KOTLINC_CP=$(fetch "org.jetbrains.kotlin:kotlin-compiler-embeddable:$KOTLINC_VERSION" | tr '\n' ':')
KOTLIN_SERIALIZATION=$(fetch --intransitive "org.jetbrains.kotlin:kotlin-serialization-compiler-plugin-embeddable:$KOTLINC_VERSION")
SCIP_JAVA_CP=$(fetch "com.sourcegraph:scip-java_2.13:$SCIP_JAVA" | tr '\n' ':')

# ── the trimmed build, put back on exit ──
cd "$SIGNAL"
if [ -e settings.gradle.kts.diffmap-orig ] || [ -e build.gradle.kts.diffmap-orig ]; then
  echo "A run left Signal's own build files as *.diffmap-orig: put them back first." >&2
  exit 1
fi
for f in settings.gradle.kts build.gradle.kts; do cp "$f" "$f.diffmap-orig"; done
restore() {
  cd "$SIGNAL"
  for f in settings.gradle.kts build.gradle.kts; do [ -f "$f.diffmap-orig" ] && mv "$f.diffmap-orig" "$f"; done
  for m in $MODULES; do rm -f "$m/diffmap-index.gradle.kts"; done
}
trap restore EXIT
cp "$HERE/settings.gradle.kts" "$HERE/build.gradle.kts" .

python3 - $MODULES <<'EOF'
import re, sys
# Plugins that compile code; the rest (ktlint, idea, publishing, signing) are left out.
KEEP = ("java-library", "org.jetbrains.kotlin.jvm", "java-test-fixtures", "com.squareup.wire", "libs.plugins.kotlinx.serialization")
def block(src, name):
    m = re.search(r"^" + name + r" \{", src, re.M)
    if not m:
        return ""
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i] + "\n"
for module in sys.argv[1:]:
    src = open(f"{module}/build.gradle.kts").read()
    plugins = [l for l in block(src, "plugins").splitlines()[1:-1] if any(k in l for k in KEEP)]
    out = "plugins {\n" + "\n".join(plugins) + "\n}\n"
    out += "java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\n"
    out += block(src, "wire") + block(src, "dependencies")
    open(f"{module}/diffmap-index.gradle.kts", "w").write(out)
EOF

for m in $MODULES; do rm -rf "${m:?}/build/semanticdb-targetroot"; done
./gradlew --no-daemon -q --no-configuration-cache --rerun-tasks -PsemanticdbJavac="$SDB_JAVAC" diffmapSourceSets 2>&1 | grep -v -E '^(w: |Note: )' || true

# ── Kotlin, one source set at a time ──
for m in $MODULES; do
  dir=$SIGNAL/$m
  # (Not `read` with IFS=tab: bash runs empty fields together.)
  while IFS= read -r row; do
    project=$(cut -f1 <<<"$row"); set=$(cut -f2 <<<"$row"); sources=$(cut -f3 <<<"$row"); classpath=$(cut -f4 <<<"$row")
    # Java alone is already done (Gradle).
    # shellcheck disable=SC2046
    [ -n "$sources" ] && [ -n "$(find $(tr ':' ' ' <<<"$sources") -name '*.kt' -print -quit)" ] || continue
    echo "kotlinc $project $set"
    out=$(mktemp -d)
    # shellcheck disable=SC2046
    java -Xmx4g -cp "$KOTLINC_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
      -no-stdlib -no-reflect -jvm-target 21 -Xjdk-release=21 -nowarn -Xjvm-default=all \
      -cp "$classpath" -d "$out" -Xfriend-paths="$dir/build/classes/kotlin/main" \
      -Xplugin="$KOTLIN_SERIALIZATION" -Xplugin="$SDB_KOTLINC" \
      -P "plugin:semanticdb-kotlinc:sourceroot=$SIGNAL" \
      -P "plugin:semanticdb-kotlinc:targetroot=$dir/build/semanticdb-targetroot" \
      $(echo "$sources" | tr ':' ' ') 2>&1 | grep -E '^(error|exception):|: error:' || true
    rm -rf "${out:?}"
  done < "$dir/build/diffmap-sourcesets.tsv"
done

# ── one index ──
roots=()
for m in $MODULES; do roots+=("$SIGNAL/$m/build/semanticdb-targetroot"); done
java -cp "$SCIP_JAVA_CP" com.sourcegraph.scip_java.ScipJava index-semanticdb --output="$OUT" "${roots[@]}" 2>&1 | grep -v 'Generating SCIP' || true

# Source files of the modules with SemanticDB (Wire's generated code has it too, not counted).
total=0; made=0
for m in $MODULES; do
  while IFS= read -r f; do
    total=$((total + 1))
    [ -f "$m/build/semanticdb-targetroot/META-INF/semanticdb/$f.semanticdb" ] && made=$((made + 1))
  done < <(find "$m/src" -name '*.kt' -o -name '*.java')
done
echo "$OUT: $made of $total source files"
