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

describe("a plain x() in a class (R3)", () => {
  it("an overload calling another is the class's own, not a same-named method of a sibling class", () => {
    const src = [
      "class ServiceId {",
      "  class ACI {",
      "    companion object {",
      "      fun parseOrNull(raw: String?): ACI? = null",
      "      fun parseOrNull(bytes: ByteArray?): ACI? = parseOrNull(String(bytes!!))",
      "    }",
      "  }",
      "  class PNI {",
      "    companion object {",
      "      fun parseOrNull(raw: String?): PNI? = null",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n");
    expect(callersOf({ "ServiceId.kt": src }, "ServiceId.kt#ServiceId.PNI.parseOrNull")).toEqual([]);
  });

  it("a nested class reaches its enclosing class's method, when its own takes other arguments", () => {
    const src = [
      "object E164Util {",
      "  fun isValidShortNumber(region: String, input: String): Boolean = true",
      "  class Formatter {",
      "    fun isValidShortNumber(input: String): Boolean = isValidShortNumber(\"US\", input)",
      "  }",
      "}",
      "",
    ].join("\n");
    expect(callersOf({ "E164Util.kt": src }, "E164Util.kt#E164Util.isValidShortNumber")).toEqual(["E164Util.kt#E164Util.Formatter.isValidShortNumber"]);
  });

  it("Java: a class built on a library class calls the library's method, not another class's", () => {
    const files = {
      "app/ThumbnailView.java": "class ThumbnailView extends FrameLayout {\n  void show() {\n    setImageResource(1);\n    getContext();\n  }\n}\n",
      "app/ItemThumbnail.java": "class ItemThumbnail extends FrameLayout {\n  void setImageResource(int id) {}\n}\n",
      "app/CallContext.java": "class CallContext {\n  Object getContext() { return null; }\n}\n",
    };
    expect(callersOf(files, "app/ItemThumbnail.java#ItemThumbnail.setImageResource")).toEqual([]);
    expect(callersOf(files, "app/CallContext.java#CallContext.getContext")).toEqual([]);
  });

  it("...and this.x() the same", () => {
    const files = {
      "app/AudioView.java": "class AudioView extends FrameLayout {\n  void show() {\n    this.setClickable(true);\n  }\n}\n",
      "app/BorderlessImageView.java": "class BorderlessImageView extends ImageView {\n  public void setClickable(boolean on) {}\n}\n",
    };
    expect(callersOf(files, "app/BorderlessImageView.java#BorderlessImageView.setClickable")).toEqual([]);
  });

  it("super.x() in an override is the parent's x, not the override itself", () => {
    const files = {
      "io/DigestingOutputStream.java": "class DigestingOutputStream extends FilterOutputStream {\n  public void write(byte[] b) {}\n}\n",
      "io/ProfileCipherOutputStream.java": "class ProfileCipherOutputStream extends DigestingOutputStream {\n  public void write(byte[] b) {\n    super.write(b);\n  }\n}\n",
    };
    expect(callersOf(files, "io/DigestingOutputStream.java#DigestingOutputStream.write")).toEqual(["io/ProfileCipherOutputStream.java#ProfileCipherOutputStream.write"]);
  });

  it("a parent's method in the repo, a Java static import, a Kotlin import of an object's member", () => {
    const files = {
      "app/Base.java": "class Base {\n  void track() {}\n}\n",
      "app/Screen.java": "import static util.Checks.require;\n\nclass Screen extends Base {\n  void open() {\n    track();\n    require(true);\n  }\n}\n",
      "util/Checks.java": "class Checks {\n  static void require(boolean b) {}\n}\n",
      "other/Rules.java": "class Rules {\n  static void require(boolean b) {}\n}\n",
      "test/UsernameTest.kt": "import names.UsernameUtil.checkNickname\n\nclass UsernameTest {\n  fun short() {\n    checkNickname(\"a\")\n  }\n}\n",
      "names/UsernameUtil.kt": "object UsernameUtil {\n  fun checkNickname(s: String): Int = 0\n}\n",
    };
    expect(callersOf(files, "app/Base.java#Base.track")).toEqual(["app/Screen.java#Screen.open"]);
    expect(callersOf(files, "util/Checks.java#Checks.require")).toEqual(["app/Screen.java#Screen.open"]);
    expect(callersOf(files, "other/Rules.java#Rules.require")).toEqual([]);
    expect(callersOf(files, "names/UsernameUtil.kt#UsernameUtil.checkNickname")).toEqual(["test/UsernameTest.kt#UsernameTest.short"]);
  });

  it("Kotlin: in an extension function, a plain call is the extended type's; a local function is the caller's", () => {
    const files = {
      "net/WebsocketResponse.java": "class WebsocketResponse {\n  String getHeader(String name) { return null; }\n}\n",
      "net/Other.java": "class Other {\n  String getHeader(String name) { return null; }\n}\n",
      "net/Ext.kt": "fun WebsocketResponse.retryAfter(): Long? {\n  val raw = getHeader(\"retry-after\") ?: return null\n  return raw.toLongOrNull()\n}\n",
      "net/Conn.kt": "class Conn {\n  fun read() {\n    fun couldGet(): Boolean = true\n    while (couldGet()) {}\n  }\n  fun couldGet(): Boolean = false\n}\n",
    };
    expect(callersOf(files, "net/WebsocketResponse.java#WebsocketResponse.getHeader")).toEqual(["net/Ext.kt#retryAfter"]);
    expect(callersOf(files, "net/Other.java#Other.getHeader")).toEqual([]);
    expect(callersOf(files, "net/Conn.kt#Conn.read.couldGet")).toEqual(["net/Conn.kt#Conn.read"]);
    expect(callersOf(files, "net/Conn.kt#Conn.couldGet")).toEqual([]);
  });
});

describe("calls into removed code (D1)", () => {
  /** Callers flagged as calling `removed` (a symbol the diff removed; it is no longer in the files). */
  function brokenBy(files: Record<string, string>, removed: string): string[] {
    const name = removed.slice(removed.indexOf("#") + 1);
    const r = graph.build({ files: asFiles(files), changedIds: [], removed: [{ id: removed, name }], depth: 1 });
    return r.edges.filter((e) => e.to === removed && e.kind === "calls-removed").map((e) => e.from).sort();
  }

  it("a method removed while another class keeps one of that name: its callers, by the receiver's type", () => {
    const files = {
      "app/UserRepo.java": "class UserRepo {\n}\n",
      "app/Cache.java": "class Cache {\n  void delete(int id) {}\n}\n",
      "app/Svc.java": "class Svc {\n  private UserRepo repo;\n  private Cache cache;\n  void a() { repo.delete(1); }\n  void b() { cache.delete(1); }\n}\n",
    };
    expect(brokenBy(files, "app/UserRepo.java#UserRepo.delete")).toEqual(["app/Svc.java#Svc.a"]);
  });

  it("...and a plain call in its own class or a subclass", () => {
    const files = {
      "app/Store.kt": "open class Store {\n  fun load() { clear() }\n}\n",
      "app/DiskStore.kt": "class DiskStore : Store() {\n  fun reset() { clear() }\n}\n",
      "app/Other.kt": "class Other {\n  fun clear() {}\n  fun run() { clear() }\n}\n",
    };
    expect(brokenBy(files, "app/Store.kt#Store.clear")).toEqual(["app/DiskStore.kt#DiskStore.reset", "app/Store.kt#Store.load"]);
  });

  it("not a call on a library type, even when nothing of that name is left", () => {
    const files = {
      "app/Box.java": "class Box {\n}\n",
      "app/Use.java": "import java.util.List;\n\nclass Use {\n  void a(List<String> items) { items.add(\"x\"); }\n}\n",
    };
    expect(brokenBy(files, "app/Box.java#Box.add")).toEqual([]);
  });

  it("not when removed methods of two classes of one name could be meant", () => {
    const files = {
      "a/Order.java": "class Order {\n  static class Builder {}\n}\n",
      "b/Invoice.java": "class Invoice {\n  static class Builder {}\n}\n",
      "c/Use.java": "class Use {\n  void a(Builder b) { b.build(); }\n}\n",
    };
    const name = (id: string) => id.slice(id.indexOf("#") + 1);
    const removed = ["a/Order.java#Order.Builder.build", "b/Invoice.java#Invoice.Builder.build"];
    const r = graph.build({ files: asFiles(files), changedIds: [], removed: removed.map((id) => ({ id, name: name(id) })), depth: 1 });
    expect(r.edges.filter((e) => e.kind === "calls-removed")).toEqual([]);
  });
});
