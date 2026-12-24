// The daily projects.json bump against a stand-in GitHub and checkout: what it decides, writes and merges.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { branchName, bumpFiles, bumpSiteJson, decide, pinnedCommit } from "../../tools/projects-bump/plan.mjs";
import { bump } from "../../tools/projects-bump/run.mjs";
import { ROOT } from "./built.mjs";

const SITE_JSON = readFileSync(path.join(ROOT, "src/data/site.json"), "utf8");
const PINNED = pinnedCommit(SITE_JSON);
const LATEST = "b".repeat(40);
const OLD = Buffer.from('{"schema_version":1,"as_of":"2026-12-24"}');
const NEW = Buffer.from('{"schema_version":1,"as_of":"2026-12-25"}');
const FAST = { pollMs: 1, findMs: 3, runMs: 3 };

/** A checkout and a GitHub that answer like the real ones; `calls` records every API request. */
function world({ head = LATEST, files = { [PINNED]: OLD, [LATEST]: NEW }, open = [], runConclusion = "success", changed, buildFails = false, staleBranch = false } = {}) {
  const fs = { "src/data/site.json": Buffer.from(SITE_JSON), "site/projects.json": OLD, "site/sitemap.xml": Buffer.from("<urlset/>") };
  const calls = [];
  const io = {
    mapHead: async () => head,
    mapFile: async (c) => files[c],
    readFile: (p) => fs[p],
    writeFile: (p, t) => { fs[p] = Buffer.from(t); },
    build: () => { if (buildFails) throw new Error("projects.json schema_version is 2, this build reads 1"); fs["site/projects.json"] = NEW; },
    changedFiles: () => changed ?? ["src/data/site.json", "site/projects.json", "site/sitemap.xml"],
    sleep: async () => {},
    log: () => {},
    async api(method, p, body) {
      calls.push(`${method} ${p}`);
      if (p.startsWith("/pulls?state=open")) return open;
      if (p.startsWith("/git/matching-refs/heads/")) return staleBranch ? [{ ref: `refs/heads/${p.slice("/git/matching-refs/heads/".length)}` }] : [];
      if (p === "/git/ref/heads/main") return { object: { sha: "m".repeat(40) } };
      if (p.startsWith("/git/commits/")) return { tree: { sha: "t0" } };
      if (p === "/git/blobs") return { sha: `blob-${calls.length}` };
      if (p === "/git/trees") return { sha: "t1" };
      if (p === "/git/commits") { assert.deepEqual(body.parents, ["m".repeat(40)]); return { sha: "c".repeat(40) }; }
      if (p === "/pulls" && method === "POST") return { number: 30 };
      if (p.includes("/runs?")) return { workflow_runs: [{ id: 7, head_sha: "c".repeat(40), html_url: "https://run/7" }] };
      if (p === "/actions/runs/7") return { status: "completed", conclusion: runConclusion };
      return {};
    },
  };
  return { io, calls, fs };
}

test("plan: the pin moves only when data/projects.json changed", () => {
  assert.equal(decide({ pinned: PINNED, latest: PINNED }).action, "none");
  assert.equal(decide({ pinned: PINNED, latest: LATEST, pinnedBytes: OLD, latestBytes: Buffer.from(OLD) }).action, "none");
  assert.equal(decide({ pinned: PINNED, latest: LATEST, pinnedBytes: OLD, latestBytes: NEW }).action, "bump");
  assert.throws(() => decide({ pinned: PINNED, latest: "main" }), /not a commit SHA/);
});

test("plan: the bump changes the one commit value and keeps the file's formatting", () => {
  const out = bumpSiteJson(SITE_JSON, PINNED, LATEST);
  assert.equal(pinnedCommit(out), LATEST);
  assert.equal(out.replace(LATEST, PINNED), SITE_JSON);
  assert.throws(() => bumpSiteJson(SITE_JSON, "f".repeat(40), LATEST), /exactly once/);
  assert.throws(() => bumpFiles(["src/data/site.json", "site/projects.json", "site/index.html"]), /must not touch: site\/index.html/);
  assert.throws(() => bumpFiles(["site/sitemap.xml"]), /must change src\/data\/site.json and site\/projects.json/);
});

test("nothing happens when the pin is current or the file did not change", async () => {
  for (const w of [world({ head: PINNED }), world({ files: { [PINNED]: OLD, [LATEST]: Buffer.from(OLD) } })]) {
    assert.equal(await bump(w.io, FAST), "none");
    assert.deepEqual(w.calls, []);
  }
});

test("a changed file is committed through the Git Data API, opened as a PR, gated by a dispatched run, merged, then deployed", async () => {
  const w = world({ open: [{ number: 29, head: { ref: branchName("a".repeat(40)) } }, { number: 12, head: { ref: "feature/x" } }] });
  assert.equal(await bump(w.io, FAST), "merged");
  assert.equal(pinnedCommit(w.fs["src/data/site.json"].toString()), LATEST);
  const writes = w.calls.filter((c) => !c.startsWith("GET"));
  assert.deepEqual(writes, [
    "POST /git/blobs", "POST /git/blobs", "POST /git/blobs", "POST /git/trees", "POST /git/commits", "POST /git/refs", "POST /pulls",
    "POST /issues/29/comments", "PATCH /pulls/29",
    "POST /actions/workflows/deploy.yml/dispatches", "PUT /pulls/30/merge", "POST /actions/workflows/deploy.yml/dispatches",
  ]);
  assert.ok(!w.calls.some((c) => c.includes("/pulls/12")), "an unrelated PR is left alone");
});

test("red gates leave the PR open with a comment, never merged or deployed (negative control)", async () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const w = world({ runConclusion: conclusion });
    assert.equal(await bump(w.io, FAST), "left-open");
    assert.ok(w.calls.includes("POST /issues/30/comments"));
    assert.ok(!w.calls.some((c) => c.startsWith("PUT /pulls/30/merge")));
    assert.equal(w.calls.filter((c) => c.endsWith("/dispatches")).length, 1, "only the branch run was dispatched");
  }
});

test("a file the build refuses (schema_version 2) opens no PR", async () => {
  const w = world({ buildFails: true });
  await assert.rejects(bump(w.io, FAST), /schema_version is 2/);
  assert.ok(!w.calls.some((c) => !c.startsWith("GET")), "no write reached GitHub");
});

test("a rebuild that touches other files opens no PR", async () => {
  const w = world({ changed: ["src/data/site.json", "site/projects.json", "site/about/index.html"] });
  await assert.rejects(bump(w.io, FAST), /must not touch/);
  assert.ok(!w.calls.some((c) => !c.startsWith("GET")));
});

test("a branch left by a run that failed before opening its PR is replaced, not refused", async () => {
  const w = world({ staleBranch: true });
  assert.equal(await bump(w.io, FAST), "merged");
  const writes = w.calls.filter((c) => !c.startsWith("GET"));
  assert.deepEqual(writes.slice(5, 7), [`DELETE /git/refs/heads/${branchName(LATEST)}`, "POST /git/refs"]);
  assert.ok(!world().calls.some((c) => c.startsWith("DELETE")));
});

test("a bump already open for this commit is not opened twice", async () => {
  const w = world({ open: [{ number: 31, head: { ref: branchName(LATEST) } }] });
  assert.equal(await bump(w.io, FAST), "none");
  assert.deepEqual(w.calls, ["GET /pulls?state=open&per_page=100"]);
});

test("the workflows are wired: the bump runs daily after the collection, and deploy.yml accepts its dispatches", () => {
  const bumpYml = readFileSync(path.join(ROOT, ".github/workflows/projects-bump.yml"), "utf8");
  assert.match(bumpYml, /cron: '47 6 \* \* \*'/);
  assert.match(bumpYml, /contents: write\n\s+pull-requests: write\n\s+actions: write/);
  assert.match(bumpYml, /run: node tools\/projects-bump\/main\.mjs/);
  const deploy = readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^  workflow_dispatch:$/m);
  assert.match(deploy, /if: github\.event_name == 'pull_request' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref != 'refs\/heads\/main'\)/);
  assert.equal(deploy.match(/if: \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\) && github\.ref == 'refs\/heads\/main'/g)?.length, 2);
});
