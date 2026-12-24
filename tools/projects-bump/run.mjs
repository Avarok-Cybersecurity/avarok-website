// The daily projects.json bump, end to end. Every effect goes through `io`, so the tests run it against stand-ins.
//
//   io.mapHead()                      avarok-map's main commit
//   io.mapFile(commit)                its data/projects.json at that commit (bytes)
//   io.readFile(path) / writeFile     the checkout
//   io.build()                        python3 tools/build.py (fetches the pinned file and checks it)
//   io.changedFiles()                 paths the rebuild changed (git status)
//   io.api(method, path, body)        this repository's GitHub REST API (GITHUB_TOKEN)
//   io.sleep(ms), io.log(line)
import { branchName, bumpFiles, bumpSiteJson, decide, pinnedCommit, prText, superseded } from './plan.mjs';

const SITE_JSON = 'src/data/site.json';
const WORKFLOW = 'deploy.yml';
export const WAIT = { pollMs: 30_000, findMs: 5 * 60_000, runMs: 60 * 60_000 };

/** Commits `files` on a new branch from `base` through the Git Data API, so GitHub signs the commit. */
async function commitOnBranch(io, { base, branch, files, message }) {
  const parent = await io.api('GET', `/git/commits/${base}`);
  const tree = [];
  for (const path of files) {
    const blob = await io.api('POST', '/git/blobs', { content: io.readFile(path).toString('base64'), encoding: 'base64' });
    tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await io.api('POST', '/git/trees', { base_tree: parent.tree.sha, tree });
  const commit = await io.api('POST', '/git/commits', { message, tree: newTree.sha, parents: [base] });
  // A run that failed after this point left the branch without a PR (no open PR names it, or bump() stopped above).
  const stale = await io.api('GET', `/git/matching-refs/heads/${branch}`);
  if (stale.some((r) => r.ref === `refs/heads/${branch}`)) await io.api('DELETE', `/git/refs/heads/${branch}`);
  await io.api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  return commit.sha;
}

/** Dispatches deploy.yml on `ref` and returns the run GitHub started for it (found by its head commit). */
async function dispatchRun(io, ref, headSha, wait) {
  await io.api('POST', `/actions/workflows/${WORKFLOW}/dispatches`, { ref });
  for (let waited = 0; waited <= wait.findMs; waited += wait.pollMs) {
    const { workflow_runs: runs } = await io.api('GET', `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&branch=${encodeURIComponent(ref)}&per_page=20`);
    const run = runs.find((r) => r.head_sha === headSha);
    if (run !== undefined) return run;
    await io.sleep(wait.pollMs);
  }
  throw new Error(`no ${WORKFLOW} run started for ${ref} at ${headSha.slice(0, 7)} within ${wait.findMs / 1000}s`);
}

async function conclusion(io, runId, wait) {
  for (let waited = 0; waited <= wait.runMs; waited += wait.pollMs) {
    const run = await io.api('GET', `/actions/runs/${runId}`);
    if (run.status === 'completed') return run.conclusion;
    await io.sleep(wait.pollMs);
  }
  return 'timed_out';
}

/** Returns what it did: 'none', 'merged', or 'left-open' (the gates did not pass; the PR stays for a person). */
export async function bump(io, wait = WAIT) {
  const siteJson = io.readFile(SITE_JSON).toString('utf8');
  const pinned = pinnedCommit(siteJson);
  const latest = await io.mapHead();
  const first = decide({ pinned, latest });
  if (first.action === 'none') { io.log(first.reason); return 'none'; }
  const decision = decide({ pinned, latest, pinnedBytes: await io.mapFile(pinned), latestBytes: await io.mapFile(latest) });
  if (decision.action === 'none') { io.log(decision.reason); return 'none'; }

  const branch = branchName(latest);
  const open = await io.api('GET', '/pulls?state=open&per_page=100');
  if (open.some((p) => p.head.ref === branch)) { io.log(`a PR for ${branch} is already open`); return 'none'; }

  io.writeFile(SITE_JSON, bumpSiteJson(siteJson, pinned, latest));
  io.build();
  const files = bumpFiles(io.changedFiles());
  const base = (await io.api('GET', '/git/ref/heads/main')).object.sha;
  const { title, body } = prText(pinned, latest);
  const head = await commitOnBranch(io, { base, branch, files, message: title });
  const pr = await io.api('POST', '/pulls', { title, body, head: branch, base: 'main' });
  io.log(`opened #${pr.number} (${files.join(', ')})`);
  for (const old of superseded(open, latest)) {
    await io.api('POST', `/issues/${old.number}/comments`, { body: `Superseded by #${pr.number}.` });
    await io.api('PATCH', `/pulls/${old.number}`, { state: 'closed' });
  }

  // A PR opened with GITHUB_TOKEN starts no workflow, so the gates are dispatched on its branch and awaited here.
  const run = await dispatchRun(io, branch, head, wait);
  const result = await conclusion(io, run.id, wait);
  if (result !== 'success') {
    await io.api('POST', `/issues/${pr.number}/comments`, { body: `The gates on this branch ended "${result}": ${run.html_url}. Not merged.` });
    io.log(`gates ${result}: #${pr.number} left open`);
    return 'left-open';
  }
  await io.api('PUT', `/pulls/${pr.number}/merge`, { merge_method: 'squash', sha: head });
  // The merge is a GITHUB_TOKEN push too, which starts no workflow: dispatch the deploy on main.
  await io.api('POST', `/actions/workflows/${WORKFLOW}/dispatches`, { ref: 'main' });
  io.log(`merged #${pr.number} after ${run.html_url}; deploy dispatched on main`);
  return 'merged';
}
