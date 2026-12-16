import { describe, it, expect, beforeAll } from "vitest";
import { TreeSitterEngine } from "../src/infrastructure/parsers/tree-sitter/engine.js";
import { TreeSitterCallGraph } from "../src/infrastructure/parsers/tree-sitter/tree-sitter-call-graph.js";
import { BuildUnits } from "../src/infrastructure/parsers/tree-sitter/build-units.js";

// Java and Kotlin name matching, with the shapes of Signal-Android's code (roadmap 55).

let graph: TreeSitterCallGraph;
beforeAll(async () => {
  graph = new TreeSitterCallGraph(await TreeSitterEngine.load());
});

const asFiles = (files: Record<string, string>) => Object.entries(files).map(([path, source]) => ({ path, source }));

/** Callers of `target`, as "caller id". */
function callersOf(files: Record<string, string>, target: string, kind = "calls"): string[] {
  const r = graph.build({ files: asFiles(files), changedIds: [target], removed: [], depth: 1 });
  return r.edges.filter((e) => e.to === target && e.kind === kind).map((e) => e.from).sort();
}

describe("Gradle modules and source sets (R1, R2)", () => {
  const build = (deps: string) => `plugins {\n  id("java-library")\n}\n\ndependencies {\n${deps}}\n`;
  const repo = {
    "settings.gradle.kts": 'include(":app")\ninclude(":core:util")\ninclude(":core:base")\ninclude(":lib:media")\n',
    "app/build.gradle.kts": build('  implementation(project(":core:util"))\n  testImplementation(testFixtures(project(":core:util")))\n'),
    "core/util/build.gradle.kts": build('  api(project(":core:base"))\n'),
    "core/base/build.gradle.kts": build(""),
    "lib/media/build.gradle.kts": build(""),
  };

  it("a file reaches its module and what its build file names, with what those expose by api()", () => {
    const units = new BuildUnits(asFiles(repo));
    const app = "app/src/main/java/org/app/Main.kt";
    expect(units.canReach(app, "app/src/main/java/org/app/Other.kt")).toBe(true);
    expect(units.canReach(app, "core/util/src/main/java/org/util/Util.kt")).toBe(true);
    expect(units.canReach(app, "core/base/src/main/java/org/base/Base.kt")).toBe(true); // api() of core:util
    expect(units.canReach(app, "lib/media/src/main/java/org/media/Media.kt")).toBe(false);
    expect(units.canReach("core/util/src/main/java/org/util/Util.kt", "app/src/main/java/org/app/Main.kt")).toBe(false);
  });

  it("test code only from test code; another module's only through testFixtures", () => {
    const units = new BuildUnits(asFiles(repo));
    expect(units.canReach("app/src/main/java/A.kt", "app/src/test/java/ATest.kt")).toBe(false);
    expect(units.canReach("app/src/test/java/ATest.kt", "app/src/main/java/A.kt")).toBe(true);
    expect(units.canReach("app/src/test/java/ATest.kt", "core/util/src/testFixtures/java/Fake.kt")).toBe(true);
    expect(units.canReach("app/src/test/java/ATest.kt", "core/util/src/test/java/UtilTest.kt")).toBe(false);
    expect(units.canReach("app/src/main/java/A.kt", "core/util/src/testFixtures/java/Fake.kt")).toBe(false);
  });

  it("Gradle's scripts and the app's code do not reach each other", () => {
    const units = new BuildUnits(asFiles(repo));
    expect(units.canReach("app/build.gradle.kts", "core/util/src/main/java/Util.kt")).toBe(false);
    expect(units.canReach("app/src/main/java/A.kt", "app/build.gradle.kts")).toBe(false);
  });

  it("without build files, everything is reached as before", () => {
    const units = new BuildUnits(asFiles({ "a/src/test/java/T.kt": "", "a/src/main/java/A.kt": "" }));
    expect(units.canReach("a/src/main/java/A.kt", "a/src/test/java/T.kt")).toBe(true);
  });

  it("a call is not linked to a test's method, nor to a module the caller does not depend on", () => {
    const files = {
      ...repo,
      "app/src/main/java/org/app/Sender.java": "class Sender {\n  void send() {\n    payload.decode(1);\n    Clip.copy();\n  }\n}\n",
      "core/util/src/test/java/org/util/TestMessage.java": "class TestMessage {\n  void decode(int x) {}\n}\n",
      "lib/media/src/main/java/org/media/Clip.java": "class Clip {\n  static void copy() {}\n}\n",
    };
    expect(callersOf(files, "core/util/src/test/java/org/util/TestMessage.java#TestMessage.decode")).toEqual([]);
    expect(callersOf(files, "lib/media/src/main/java/org/media/Clip.java#Clip.copy")).toEqual([]);
  });

  it("...but one it depends on, and its own tests from its tests, are", () => {
    const files = {
      ...repo,
      "app/src/main/java/org/app/Sender.java": "class Sender {\n  void send() {\n    Util.decode(1);\n  }\n}\n",
      "core/util/src/main/java/org/util/Util.java": "class Util {\n  static void decode(int x) {}\n}\n",
      "app/src/test/java/org/app/SenderTest.java": "class SenderTest {\n  void sends() {\n    new Sender().send();\n  }\n}\n",
    };
    expect(callersOf(files, "core/util/src/main/java/org/util/Util.java#Util.decode")).toEqual(["app/src/main/java/org/app/Sender.java#Sender.send"]);
    expect(callersOf(files, "app/src/main/java/org/app/Sender.java#Sender.send")).toEqual(["app/src/test/java/org/app/SenderTest.java#SenderTest.sends"]);
  });
});
