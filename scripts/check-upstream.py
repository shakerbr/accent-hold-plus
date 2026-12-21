#!/usr/bin/env python3
"""Check upstream GNOME Extensions (EGO) and GitHub releases against upstream.json.

Exit codes:
  0 = all pinned upstreams are up to date
  1 = at least one upstream has a newer release/version available
  2 = error fetching data
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "upstream.json"


def fetch_json(url: str, github: bool = False) -> dict | list | None:
    headers = {"User-Agent": "accent-hold-plus-upstream-checker"}
    if github:
        headers["Accept"] = "application/vnd.github+json"
        token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
        if token:
            headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError):
        return None


def latest_ego_version(uuid: str, shell_ver: str) -> tuple[int | None, str | None]:
    q = urllib.parse.urlencode({"uuid": uuid})
    data = fetch_json(f"https://extensions.gnome.org/extension-info/?{q}")
    if not isinstance(data, dict):
        return None, None
    vmap = data.get("shell_version_map") or {}
    link = f"https://extensions.gnome.org{data.get('link', '')}"
    if shell_ver in vmap and isinstance(vmap[shell_ver], dict):
        return vmap[shell_ver].get("version"), link
    versions = [e.get("version") for e in vmap.values() if isinstance(e, dict) and isinstance(e.get("version"), int)]
    return (max(versions) if versions else None), link


def latest_github_info(repo: str) -> tuple[str | None, str | None, str]:
    rel = fetch_json(f"https://api.github.com/repos/{repo}/releases/latest", github=True)
    if isinstance(rel, dict) and rel.get("tag_name"):
        return rel["tag_name"], (rel.get("published_at") or "")[:10], rel.get("html_url") or f"https://github.com/{repo}"
    return None, None, f"https://github.com/{repo}"


def check_all() -> list[dict]:
    cfg = json.loads(MANIFEST.read_text(encoding="utf-8"))
    shell_ver = str(cfg.get("shell_version", "51"))
    results = []
    for item in cfg["upstreams"]:
        ego_ver, ego_url = (latest_ego_version(item["uuid"], shell_ver) if item.get("uuid") else (None, None))
        gh_tag, gh_date, gh_url = latest_github_info(item["github"])
        pinned_ego = item.get("pinned_ego_version")
        pinned_tag = item.get("pinned_tag")
        has_update = (
            (pinned_ego is not None and ego_ver is not None and ego_ver > pinned_ego)
            or (pinned_ego is None and pinned_tag is not None and gh_tag is not None and gh_tag.lstrip("v") != pinned_tag.lstrip("v"))
        )
        results.append({
            "id": item["id"],
            "name": item["name"],
            "github": item["github"],
            "pinned": f"v{pinned_ego}" if pinned_ego is not None else (pinned_tag or "—"),
            "latest_ego": f"v{ego_ver}" if ego_ver is not None else "—",
            "ego_url": ego_url,
            "latest_github": gh_tag or "?",
            "latest_github_date": gh_date or "?",
            "github_url": gh_url,
            "update_available": has_update,
        })
    return results


def render_table(results: list[dict]) -> str:
    lines = [f"{'Upstream':<32} {'Pinned':<10} {'Latest EGO':<11} {'Latest GitHub':<20} Status", "-" * 90]
    for r in results:
        status = "UPDATE AVAILABLE" if r["update_available"] else "up to date"
        gh = f"{r['latest_github']} ({r['latest_github_date']})"
        lines.append(f"{r['name']:<32} {r['pinned']:<10} {r['latest_ego']:<11} {gh:<20} {status}")
    return "\n".join(lines)


def render_markdown(results: list[dict]) -> str:
    lines = [
        "## Upstream Version Check",
        "",
        "| Upstream | Pinned | Latest (EGO) | Latest (GitHub) | Status |",
        "| :--- | :---: | :---: | :---: | :---: |",
    ]
    for r in results:
        ego = f"[{r['latest_ego']}]({r['ego_url']})" if r["ego_url"] and r["latest_ego"] != "—" else "—"
        gh = f"[{r['latest_github']}]({r['github_url']}) ({r['latest_github_date']})"
        status = "**Update available**" if r["update_available"] else "Up to date"
        lines.append(f"| {r['name']} | `{r['pinned']}` | {ego} | {gh} | {status} |")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--markdown", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    results = check_all()
    if args.json:
        print(json.dumps(results, indent=2))
    elif args.markdown:
        print(render_markdown(results))
    else:
        print(render_table(results))
    return 1 if any(r["update_available"] for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
