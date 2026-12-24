"""projects.json: avarok-map's public list of projects, served at /projects.json.

avarok-map (src/data/site.json, "projectsSource") is the one source: the build fetches data/projects.json from
a pinned commit and serves its bytes as they are, after checking them. The site keeps no list of its own.
Pure: bytes in, checked bytes and the as-of date out.
"""
import json
import re

SCHEMA_VERSION = 1
COMMIT = re.compile(r"^[0-9a-f]{40}$")
REPO = re.compile(r"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PROJECT_KEYS = {"id", "name", "category", "headline", "description", "site", "repo", "packages", "status", "latest_release"}
NULLABLE = {"description", "site", "repo", "latest_release"}


def source_url(source: dict) -> str:
    """The raw URL of the pinned file; refuses anything but a repository, a full commit SHA and a data/ path."""
    repo, commit, path = source["repo"], source["commit"], source["path"]
    if not REPO.match(repo) or not COMMIT.match(commit) or not re.match(r"^data/[a-z0-9-]+\.json$", path):
        raise ValueError(f"projectsSource must name a repository, a 40-character commit and a data/*.json path: {source}")
    return f"https://raw.githubusercontent.com/{repo}/{commit}/{path}"


def live_stats(raw: bytes) -> str | None:
    """The live-stats site the listing names (top-level live_stats, additive in schema 1). avarok-map writes null until
    the site answers; a listing without the key is refused, so a stale pin cannot hide the link silently."""
    doc = json.loads(raw)
    if "live_stats" not in doc:
        raise ValueError("projects.json has no live_stats (null or an https URL): pin an avarok-map commit that writes it")
    url = doc["live_stats"]
    if url is not None and (not isinstance(url, str) or not re.match(r"^https://[^\s\"<>]+$", url)):
        raise ValueError(f"projects.json live_stats must be an https URL: {url!r}")
    return url


def check(raw: bytes) -> str:
    """The as-of date of a valid projects.json; raises naming the first problem otherwise."""
    doc = json.loads(raw)
    if doc.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"projects.json schema_version is {doc.get('schema_version')!r}, this build reads {SCHEMA_VERSION}")
    if not isinstance(doc.get("as_of"), str) or not DATE.match(doc["as_of"]):
        raise ValueError("projects.json as_of is not a YYYY-MM-DD date")
    projects = doc.get("projects")
    if not isinstance(projects, list) or not projects:
        raise ValueError("projects.json has no projects")
    for p in projects:
        missing = PROJECT_KEYS - p.keys()
        if missing:
            raise ValueError(f"project {p.get('id')!r} lacks {sorted(missing)}")
        for k in PROJECT_KEYS - NULLABLE - {"packages"}:
            if not isinstance(p[k], str) or not p[k]:
                raise ValueError(f"project {p.get('id')!r}: {k} must be a non-empty string")
        for k in ("site", "repo"):
            if p[k] is not None and not str(p[k]).startswith("https://"):
                raise ValueError(f"project {p['id']!r}: {k} must be an https URL or null")
        if not isinstance(p["packages"], list):
            raise ValueError(f"project {p['id']!r}: packages must be a list")
    return doc["as_of"]
