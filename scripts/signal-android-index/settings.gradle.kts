// diffmap: Signal-Android's JVM-only modules, built without the Android toolchain so that their
// SemanticDB can be made (see index.sh). Replaces Signal's settings.gradle.kts while index.sh runs.
pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement {
  repositories {
    mavenCentral()
    // libsignal-client: newer versions than Maven Central has.
    maven {
      url = uri("https://build-artifacts.signal.org/libraries/maven/")
      content { includeGroupByRegex("org\\.signal.*") }
    }
  }
  versionCatalogs { create("testLibs") { from(files("gradle/test-libs.versions.toml")) } }
}
rootProject.name = "SignalJvm"
val modules = listOf(":core:util-jvm", ":core:serialization", ":core:network", ":lib:libsignal-service", ":lib:network")
modules.forEach { include(it) }
modules.forEach { project(it).buildFileName = "diffmap-index.gradle.kts" }
