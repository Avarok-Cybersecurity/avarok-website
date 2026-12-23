// @ts-check
// Which refusals of a real browser navigation are a bot wall in front of a live host rather than a dead
// link. Shared by e2e/links.spec.ts and its unit test (tests/unit/walls.test.mjs).

// LinkedIn answers real browser navigations from datacenter IPs such as GitHub's runners with 999
// (its own bot-wall status) or 429, run to run, so from CI a live profile and a dead one look alike.
const LINKEDIN_WALL_STATUSES = new Set([429, 999]);

// Medium (medium.com and the blogs it serves on custom domains) puts Cloudflare in front and, run to run,
// answers scripted clients and CI browsers alike with 403: Cloudflare's "Attention Required" block page, or a
// challenge (`cf-mitigated: challenge`, "Just a moment..."). 2026-12-23: medium.com, blog.avarok.net and
// blog.thomaspbraun.com all did, to a runner's browser and to curl from a desktop. Either answer comes from
// Cloudflare in front of a live host; a dead Medium blog answers Medium's own 404 instead.
export const MEDIUM_HOSTS = new Set(['medium.com', 'blog.avarok.net', 'blog.thomaspbraun.com']);
const CLOUDFLARE_TITLES = new Set(['Attention Required! | Cloudflare', 'Just a moment...']);

/**
 * True when a refused browser navigation is a known bot wall. Anything else, from any host, is a failure.
 * @param {{ url: string, status: number | undefined, title: string, mitigated: string | undefined }} answer
 * @returns {boolean}
 */
export function isWalled({ url, status, title, mitigated }) {
  const host = new URL(url).hostname;
  if (status !== undefined && LINKEDIN_WALL_STATUSES.has(status) && host.endsWith('linkedin.com')) return true;
  return status === 403 && MEDIUM_HOSTS.has(host) && (mitigated === 'challenge' || CLOUDFLARE_TITLES.has(title));
}
