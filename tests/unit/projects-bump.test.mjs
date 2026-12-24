// The daily projects.json bump against a stand-in GitHub and checkout: what it decides, writes and fast-forwards.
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

const MAIN = "m".repeat(40);
const HEAD = "c".repeat(40);

/**
 * A checkout and a GitHub that answer like the real ones; `calls` records every API request and `gh.main` is main's
 * commit. A PATCH of main with force false is refused (422) unless main is still the commit the bump was built on,
 * as GitHub refuses a non-fast-forward update.
 */
function world({ head = LATEST, files = { [PINNED]: OLD, [LATEST]: NEW }, runConclusion = "success", changed, buildFails = false, leftover = [], mainMoves = false } = {}) {
  const fs = { "src/data/site.json": Buffer.from(SITE_JSON), "site/projects.json": OLD, "site/sitemap.xml": Buffer.from("<urlset/>") };
  const calls = [];
  const gh = { main: MAIN };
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
      if (p === "/git/matching-refs/heads/automation/projects-") return leftover.map((b) => ({ ref: `refs/heads/${b}` }));
      if (p === "/git/ref/heads/main") return { object: { sha: gh.main } };
      if (p.startsWith("/git/commits/")) return { tree: { sha: "t0" } };
      if (p === "/git/blobs") return { sha: `blob-${calls.length}` };
      if (p === "/git/trees") return { sha: "t1" };
      if (p === "/git/commits") { assert.deepEqual(body.parents, [MAIN]); return { sha: HEAD }; }
      if (p.includes("/runs?")) {
        if (mainMoves) gh.main = "n".repeat(40);
        return { workflow_runs: [{ id: 7, head_sha: HEAD, html_url: "https://run/7" }] };
      }
      if (p === "/actions/runs/7") return { status: "completed", conclusion: runConclusion };
      if (method === "PATCH" && p === "/git/refs/heads/main") {
        assert.equal(body.force, false);
        if (gh.main !== MAIN) throw new Error("PATCH /git/refs/heads/main -> 422 Update is not a fast forward");
        gh.main = body.sha;
      }
      return {};
    },
  };
  return { io, calls, fs, gh };
}

const writes = (w) => w.calls.filter((c) => !c.startsWith("GET"));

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
  // the open-source page renders projects.json's live_stats, so a listing change may change it
  assert.deepEqual(bumpFiles(["src/data/site.json", "site/projects.json", "site/open-source/index.html"]), ["src/data/site.json", "site/projects.json", "site/open-source/index.html"]);
  assert.throws(() => bumpFiles(["site/sitemap.xml"]), /must change src\/data\/site.json and site\/projects.json/);
});

test("nothing happens when the pin is current or the file did not change", async () => {
  for (const w of [world({ head: PINNED }), world({ files: { [PINNED]: OLD, [LATEST]: Buffer.from(OLD) } })]) {
    assert.equal(await bump(w.io, FAST), "none");
    assert.deepEqual(w.calls, []);
  }
});

test("a changed file is committed on a bump branch, gated by a dispatched run, fast-forwarded onto main, then deployed", async () => {
  const w = world();
  assert.equal(await bump(w.io, FAST), "fast-forwarded");
  assert.equal(pinnedCommit(w.fs["src/data/site.json"].toString()), LATEST);
  assert.equal(w.gh.main, HEAD);
  assert.deepEqual(writes(w), [
    "POST /git/blobs", "POST /git/blobs", "POST /git/blobs", "POST /git/trees", "POST /git/commits", "POST /git/refs",
    "POST /actions/workflows/deploy.yml/dispatches", "PATCH /git/refs/heads/main",
    `DELETE /git/refs/heads/${branchName(LATEST)}`, "POST /actions/workflows/deploy.yml/dispatches",
  ]);
  assert.ok(!w.calls.some((c) => c.includes("/pulls")), "no pull request is involved");
});

test("red gates never move main: the run fails, the branch stays, nothing is deployed (negative control)", async () => {
  for (const conclusion of ["failure", "cancelled", "timed_out"]) {
    const w = world({ runConclusion: conclusion });
    await assert.rejects(bump(w.io, FAST), new RegExp(`ended "${conclusion}".*main was not moved`));
    assert.equal(w.gh.main, MAIN);
    assert.ok(!w.calls.some((c) => c.startsWith("PATCH")), "main's ref was never written");
    assert.ok(!w.calls.some((c) => c.startsWith("DELETE")), "the branch is kept for a person");
    assert.equal(w.calls.filter((c) => c.endsWith("/dispatches")).length, 1, "only the branch run was dispatched");
  }
});

test("main moving while the gates ran makes GitHub refuse the fast-forward, and nothing is deployed", async () => {
  const w = world({ mainMoves: true });
  await assert.rejects(bump(w.io, FAST), /not a fast forward/);
  assert.equal(w.gh.main, "n".repeat(40));
  assert.equal(w.calls.filter((c) => c.endsWith("/dispatches")).length, 1);
});

test("a file the build refuses (schema_version 2) writes nothing to GitHub", async () => {
  const w = world({ buildFails: true });
  await assert.rejects(bump(w.io, FAST), /schema_version is 2/);
  assert.deepEqual(writes(w), []);
});

test("a rebuild that touches other files writes nothing to GitHub", async () => {
  const w = world({ changed: ["src/data/site.json", "site/projects.json", "site/about/index.html"] });
  await assert.rejects(bump(w.io, FAST), /must not touch/);
  assert.deepEqual(writes(w), []);
});

test("bump branches older runs left (this commit's or an older one's) are deleted before the new one is made", async () => {
  const old = branchName("a".repeat(40));
  const w = world({ leftover: [old, branchName(LATEST)] });
  assert.equal(await bump(w.io, FAST), "fast-forwarded");
  assert.deepEqual(writes(w).slice(0, 2), [`DELETE /git/refs/heads/${old}`, `DELETE /git/refs/heads/${branchName(LATEST)}`]);
  assert.equal(writes(w)[7], "POST /git/refs");
});

test("the workflows are wired: the bump runs daily after the collection, and deploy.yml accepts its dispatches", () => {
  const bumpYml = readFileSync(path.join(ROOT, ".github/workflows/projects-bump.yml"), "utf8");
  assert.match(bumpYml, /cron: '47 6 \* \* \*'/);
  assert.match(bumpYml, /permissions:\n\s+contents: write\n\s+actions: write\n/);
  assert.doesNotMatch(bumpYml, /pull-requests: write/);
  assert.match(bumpYml, /run: node tools\/projects-bump\/main\.mjs/);
  const deploy = readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^  workflow_dispatch:$/m);
  assert.match(deploy, /if: github\.event_name == 'pull_request' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref != 'refs\/heads\/main'\)/);
  assert.equal(deploy.match(/if: \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\) && github\.ref == 'refs\/heads\/main'/g)?.length, 2);
});
