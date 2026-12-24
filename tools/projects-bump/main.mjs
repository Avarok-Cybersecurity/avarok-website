#!/usr/bin/env node
// CI entry of the daily projects.json bump (.github/workflows/projects-bump.yml). Needs GITHUB_TOKEN
// (contents, pull-requests and actions: write) and GITHUB_REPOSITORY; run from the repository root.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { MAP_REPO } from './plan.mjs';
import { bump } from './run.mjs';

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');

async function request(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${url} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}
const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };

const io = {
  async mapHead() {
    return (await (await request(`https://api.github.com/repos/${MAP_REPO}/commits/main`, { headers })).json()).sha;
  },
  async mapFile(commit) {
    return Buffer.from(await (await request(`https://raw.githubusercontent.com/${MAP_REPO}/${commit}/data/projects.json`)).arrayBuffer());
  },
  readFile: (path) => readFileSync(path),
  writeFile: (path, text) => writeFileSync(path, text),
  build: () => execFileSync('python3', ['tools/build.py'], { stdio: 'inherit' }),
  changedFiles: () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
    .split('\n').filter((l) => l !== '').map((l) => l.slice(3)),
  async api(method, path, body) {
    const res = await request(`https://api.github.com/repos/${repo}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return text === '' ? {} : JSON.parse(text);
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (line) => process.stdout.write(`${line}\n`),
};

process.stdout.write(`result: ${await bump(io)}\n`);
