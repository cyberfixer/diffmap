// diffmap: root build for Signal-Android's JVM-only modules (see index.sh). The same plugins and
// classpath as Signal's own root build, so that its verification-metadata.xml still checks them.
buildscript {
  // The versions Signal's own build resolves (and its verification-metadata.xml lists).
  configurations.classpath {
    resolutionStrategy {
      force("com.google.guava:guava:33.4.8-jre", "org.checkerframework:checker-qual:3.43.0", "org.jetbrains.kotlin:kotlin-serialization:2.2.20")
    }
  }
  repositories { mavenCentral() }
  dependencies {
    classpath("com.squareup.wire:wire-gradle-plugin:6.4.5") {
      exclude(group = "com.squareup.wire", module = "wire-swift-generator")
      exclude(group = "com.squareup.wire", module = "wire-grpc-client")
      exclude(group = "com.squareup.wire", module = "wire-grpc-jvm")
      exclude(group = "com.squareup.wire", module = "wire-grpc-server-generator")
      exclude(group = "io.outfoxx", module = "swiftpoet")
    }
    classpath(files("$rootDir/wire-handler/wire-handler-1.0.0.jar"))
  }
}
plugins {
  alias(libs.plugins.jetbrains.kotlin.jvm) apply false
  alias(libs.plugins.kotlinx.serialization) apply false
}

// The semanticdb-javac jar, from a local file (index.sh fetches it): -PsemanticdbJavac=<path>
val semanticdbJavac = providers.gradleProperty("semanticdbJavac").get()
subprojects {
  if (buildFile.name != "diffmap-index.gradle.kts") return@subprojects
  val target = layout.buildDirectory.dir("semanticdb-targetroot").get().asFile.absolutePath
  val source = rootDir.absolutePath
  // Java: SemanticDB while Gradle compiles.
  tasks.withType<JavaCompile>().configureEach {
    options.annotationProcessorPath = (options.annotationProcessorPath ?: files()) + files(semanticdbJavac)
    options.compilerArgs.add("-Xplugin:semanticdb -sourceroot:$source -targetroot:$target")
    options.isFork = true
    options.forkOptions.jvmArgs = listOf("api", "code", "comp", "file", "main", "model", "parser", "processing", "tree", "util")
      .map { "--add-exports=jdk.compiler/com.sun.tools.javac.$it=ALL-UNNAMED" }
  }
  // Kotlin: index.sh runs kotlinc itself (the plugin does not run in Signal's Kotlin version),
  // with each source set's sources and classpath, written here.
  afterEvaluate {
    tasks.register("diffmapSourceSets") {
      dependsOn("classes", "testClasses")
      doLast {
        val out = StringBuilder()
        for (set in project.extensions.getByType<SourceSetContainer>()) {
          val kotlinDirs = (set.extensions.findByName("kotlin") as? SourceDirectorySet)?.srcDirs ?: emptySet()
          val dirs = (kotlinDirs + set.java.srcDirs).filter { it.exists() }.distinct()
          out.append("${project.path}\t${set.name}\t${dirs.joinToString(":")}\t${(set.compileClasspath + set.output.classesDirs).files.joinToString(":")}\n")
        }
        layout.buildDirectory.file("diffmap-sourcesets.tsv").get().asFile.writeText(out.toString())
      }
    }
  }
}
