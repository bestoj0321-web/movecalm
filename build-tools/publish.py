#!/usr/bin/env python3
"""Stage each reference vendor as a self-contained site for its own static host.

Stage 2 of the project publishes the three vendors on three different origins, so each one
is copied out of vendors/ into dist/<id>/ with the two files a host needs for CORS, and
zipped for a host that takes an upload instead of a git repository.

  dist/<id>/_headers     Netlify and Cloudflare Pages: every file is readable cross-origin
  dist/<id>/vercel.json  Vercel: the same header, declared per path
  dist/<id>.zip          the same folder, for a drag-and-drop upload

Usage: python3 build-tools/publish.py
"""
from __future__ import annotations

import json
import pathlib
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
VENDORS = ["apexmovers", "brightnest", "safehaul"]

HEADERS = """# Served by a static host for the MoveCalm bundle. Every public file is readable from any
# origin: the caller tab on another host fetches agent-manifest.json, the network JSON, the
# rate cards and the calculator, and a judge can read them with curl.
/*
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Methods: GET, HEAD, OPTIONS
  Access-Control-Allow-Headers: *
  Access-Control-Expose-Headers: Access-Control-Allow-Origin
  X-Content-Type-Options: nosniff
"""

VERCEL = {
    "headers": [
        {
            "source": "/(.*)",
            "headers": [
                {"key": "Access-Control-Allow-Origin", "value": "*"},
                {"key": "Access-Control-Allow-Methods", "value": "GET, HEAD, OPTIONS"},
                {"key": "Access-Control-Allow-Headers", "value": "*"},
                {"key": "Access-Control-Expose-Headers", "value": "Access-Control-Allow-Origin"},
                {"key": "X-Content-Type-Options", "value": "nosniff"},
            ],
        }
    ]
}



def stage(vendor: str) -> pathlib.Path:
    source = ROOT / "vendors" / vendor
    target = DIST / vendor
    if not source.is_dir():
        raise SystemExit(f"missing {source}; run build-tools/vendorize.py first")
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(source, target)
    (target / "_headers").write_text(HEADERS)
    (target / "vercel.json").write_text(json.dumps(VERCEL, indent=2) + "\n")
    archive = shutil.make_archive(str(DIST / vendor), "zip", target)
    print(f"staged {target.relative_to(ROOT)} ({sum(1 for _ in target.rglob('*') if _.is_file())} files) -> {pathlib.Path(archive).name}")
    return target


def main() -> None:
    DIST.mkdir(exist_ok=True)
    for vendor in VENDORS:
        stage(vendor)


if __name__ == "__main__":
    main()
