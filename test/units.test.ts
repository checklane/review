import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { hunks } from "../src/diff.ts";
import { matchAny } from "../src/glob.ts";
import { cost, modelNamed } from "../src/models.ts";
import { snapshot, unpack } from "../src/snapshot.ts";
import type { GitHub } from "../src/github.ts";
import { tarball } from "./fake.ts";

test("patterns mean what they mean in review.yml", () => {
  assert.ok(matchAny(["**/*.lock"], "a/b/yarn.lock"));
  assert.ok(matchAny(["**/*.lock"], "yarn.lock"));
  assert.ok(matchAny(["api"], "api/x/y.go"));
  assert.ok(!matchAny(["api"], "apis/y.go"));
  assert.ok(!matchAny(["api/*"], "api/x/y.go"));
  assert.ok(matchAny(["**/generated/**"], "src/generated/a.ts"));
  assert.ok(matchAny(["file?.ts"], "file1.ts"));
});

test("only lines the diff shows take a comment", () => {
  const found = hunks("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -10 +10,2 @@\n x\n+y");
  assert.deepEqual(found.map((lines) => [...lines]), [[1, 2], [10, 11]]);
});

test("models and prices", () => {
  assert.equal(modelNamed("opus-5.5")!.id, "claude-opus-5-5");
  assert.equal(modelNamed("claude-sonnet-5-6")!.id, "claude-sonnet-5-6");
  assert.equal(modelNamed("gpt-6.2-sol"), undefined);
  assert.equal(modelNamed("opus-9")!.known, undefined);
  const million = { input_tokens: 1_000_000, output_tokens: 1_000_000 };
  assert.equal(cost("claude-sonnet-5-6", million), 12);
  assert.equal(cost("claude-haiku-5-5", { input_tokens: 100_000 }), 0.01);
  assert.equal(cost("claude-haiku-5-5", { input_tokens: 200_000 }), 0.1);
});

test("the tarball is read without links, binaries or large files", async () => {
  const archive = await tarball({
    "a.txt": { content: "hello" },
    "link": { link: "/etc/passwd" },
    "bin": { content: Buffer.from([1, 0, 2]) },
    "big": { content: "x".repeat(200) },
  });
  const files = await unpack(Readable.from([archive]), { file: 100, total: 1000 });
  assert.deepEqual([...files], [["a.txt", "hello"]]);
});

test("a repository too large to hold is read a file at a time", async () => {
  const archive = await tarball({ "a.txt": { content: "x".repeat(50) }, "b.txt": { content: "y".repeat(50) } });
  const github = {
    tarball: async () => new Response(new Uint8Array(archive)).body!,
    tree: async () => ["a.txt", "b.txt"],
    file: async () => "from the API",
  } as unknown as GitHub;
  const held = await snapshot(github, "sha", { file: 100, total: 60 });
  assert.equal(held.files, undefined);
  assert.equal(await held.read("a.txt"), "from the API");
  assert.equal(await held.read("../secret"), undefined);
});
