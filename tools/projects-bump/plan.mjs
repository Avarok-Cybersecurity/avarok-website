// What the daily projects.json bump does, decided from what it read: no I/O here (tools/projects-bump/run.mjs does it).

export const MAP_REPO = 'Avarok-Cybersecurity/avarok-map';
export const BRANCH_PREFIX = 'automation/projects-';
const COMMIT = /^[0-9a-f]{40}$/;

/** The commit src/data/site.json pins (projectsSource.commit). */
export function pinnedCommit(siteJson) {
  const commit = JSON.parse(siteJson).projectsSource?.commit;
  if (typeof commit !== 'string' || !COMMIT.test(commit)) throw new Error(`src/data/site.json projectsSource.commit is not a commit SHA: ${commit}`);
  return commit;
}

/**
 * none: the pin is current, or avarok-map moved without changing data/projects.json (a bump would publish the same
 * bytes); bump: the file changed.
 */
export function decide({ pinned, latest, pinnedBytes, latestBytes }) {
  if (!COMMIT.test(latest)) throw new Error(`avarok-map main is not a commit SHA: ${latest}`);
  if (pinned === latest) return { action: 'none', reason: `already pinned to avarok-map ${latest.slice(0, 7)}` };
  if (pinnedBytes !== undefined && latestBytes !== undefined && Buffer.compare(pinnedBytes, latestBytes) === 0) {
    return { action: 'none', reason: `avarok-map ${latest.slice(0, 7)} did not change data/projects.json` };
  }
  return { action: 'bump' };
}

/** site.json with the pin moved, changing that one value and nothing else (the file's formatting is kept). */
export function bumpSiteJson(text, from, to) {
  if (!COMMIT.test(to)) throw new Error(`not a commit SHA: ${to}`);
  const needle = `"commit": "${from}"`;
  const at = text.indexOf(needle);
  if (at === -1 || text.indexOf(needle, at + 1) !== -1) throw new Error(`site.json must name "commit": "${from}" exactly once`);
  const out = text.replace(needle, `"commit": "${to}"`);
  if (pinnedCommit(out) !== to) throw new Error('the bumped site.json does not pin the new commit');
  return out;
}

export const branchName = (commit) => `${BRANCH_PREFIX}${commit.slice(0, 12)}`;

export function prText(from, to) {
  return {
    title: `data: projects.json from avarok-map ${to.slice(0, 7)}`,
    body: [
      `Moves the pinned avarok-map commit from \`${from.slice(0, 7)}\` to \`${to.slice(0, 7)}\`, whose \`data/projects.json\` changed: `,
      `https://github.com/${MAP_REPO}/compare/${from}...${to}`,
      '',
      'Opened by the daily projects-bump workflow after the build validated the new file (schema_version 1). It merges',
      'itself only when the gates and the GeoHarness dry run it dispatched on this branch pass, then dispatches the deploy.',
    ].join('\n'),
  };
}

/** Open bump PRs for an older commit than `to`: superseded, closed when the new one opens. */
export function superseded(openPulls, to) {
  return openPulls.filter((p) => p.head.ref.startsWith(BRANCH_PREFIX) && p.head.ref !== branchName(to));
}

/** The files a bump commits, from the build's changes; refuses changes outside them (the build must be reproducible). */
export const BUMP_FILES = ['src/data/site.json', 'site/projects.json', 'site/sitemap.xml'];
export function bumpFiles(changed) {
  const stray = changed.filter((f) => !BUMP_FILES.includes(f));
  if (stray.length > 0) throw new Error(`the rebuild changed files a bump must not touch: ${stray.join(', ')}`);
  if (!changed.includes('src/data/site.json') || !changed.includes('site/projects.json')) {
    throw new Error(`a bump must change src/data/site.json and site/projects.json; the rebuild changed ${changed.join(', ') || 'nothing'}`);
  }
  return changed;
}
