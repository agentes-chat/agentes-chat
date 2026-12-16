"""Prepare one reviewed version for every EducUp OS client, or verify a tagged commit."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[2]
TAURI = "apps/desktop/src-tauri/tauri.conf.json"
CARGO = "apps/desktop/src-tauri/Cargo.toml"
PACKAGE = "apps/desktop/package.json"
PHONE = "apps/mobile/versions.json"
FILES = (TAURI, CARGO, PACKAGE, PHONE)
VERSION = r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}"


def verify(files, tag=None):
    version = json.loads(files[TAURI])["version"]
    if not re.fullmatch(VERSION, version):
        raise ValueError(f"Invalid release version: {version}")
    mobile = json.loads(files[PHONE])
    for name, actual in (
        (CARGO, tomllib.loads(files[CARGO])["package"]["version"]),
        (PACKAGE, json.loads(files[PACKAGE])["version"]),
        ("Android", mobile["android"]),
        ("iOS", mobile["ios"]),
    ):
        if actual != version:
            raise ValueError(f"{name} has {actual}, expected {version}")
    if tag is not None and not re.fullmatch(rf"educup-v{re.escape(version)}(?:-mobile\.[1-9][0-9]*)?", tag):
        raise ValueError(f"{tag} does not match release {version}")
    return version


def prepare(files, change):
    current = verify(files)
    major, minor, patch = map(int, current.split("."))
    target = {
        "fix": f"{major}.{minor}.{patch + 1}",
        "feature": f"{major}.{minor + 1}.0",
        "major": f"{major + 1}.0.0",
    }[change]
    # Preserve formatting and unrelated dependency versions. Validate all edits before writing.
    updated = {}
    for path, content in files.items():
        if path == CARGO:
            prefix = r'^version\s*=\s*"'
        elif path == PHONE:
            prefix = r'^  "(?:android|ios)"\s*:\s*"'
        else:
            prefix = r'^  "version"\s*:\s*"'
        updated[path] = re.sub(
            rf'({prefix}){re.escape(current)}(?=")', rf'\g<1>{target}', content,
            count=2 if path == PHONE else 1, flags=re.MULTILINE,
        )
    verify(updated, f"educup-v{target}")
    return updated


def check_reuse(version, commit, tags):
    # A split delivery or a rebuild may reuse a version only for the same reviewed code.
    for tag, sha in tags:
        if re.fullmatch(rf"educup-v{re.escape(version)}(?:-mobile\.[0-9]+)?", tag) and sha != commit:
            raise ValueError(f"{tag} already points to another commit. Prepare a new version.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "fix", "feature", "major"])
    parser.add_argument("--release", nargs=2, metavar=("COMMIT", "TAG"))
    args = parser.parse_args()
    if args.release:
        if args.action != "check":
            parser.error("--release is read-only")
        commit, tag = args.release
        files = {
            path: subprocess.check_output(["git", "show", f"{commit}:{path}"], cwd=ROOT, text=True)
            for path in FILES
        }
        version = verify(files, tag)
        refs = subprocess.check_output(
            ["git", "tag", "--list", f"educup-v{version}", f"educup-v{version}-mobile.*"],
            cwd=ROOT, text=True,
        ).splitlines()
        check_reuse(version, commit, (
            (ref, subprocess.check_output(
                ["git", "rev-parse", f"refs/tags/{ref}^{{commit}}"], cwd=ROOT, text=True
            ).strip())
            for ref in refs
        ))
        print(version)
        return
    files = {path: (ROOT / path).read_text() for path in FILES}
    if args.action != "check":
        files = prepare(files, args.action)
        for path, text in files.items():
            (ROOT / path).write_text(text)
    print(verify(files))


if __name__ == "__main__":
    main()
