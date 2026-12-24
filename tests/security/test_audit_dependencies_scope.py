from __future__ import annotations

import datetime as dt
import json

import pytest
from scripts.security.audit_dependencies import (
    AuditError,
    cargo_config,
    lock_packages,
    read_policy,
)


def _exception(lockfile: str, package: str, expires: str) -> dict:
    advisory = (
        "RUSTSEC-2026-0001"
        if lockfile.endswith("Cargo.lock")
        else "GHSA-aaaa-bbbb-cccc"
    )
    return {
        "lockfile": lockfile,
        "package": package,
        "version": "1.0.0",
        "advisories": [advisory],
        "reason": (
            "A narrowly scoped temporary exception with a documented review rationale."
        ),
        "upstream": "https://example.com/advisory",
        "expires": expires,
    }


def _write_policy(tmp_path, entries: list[dict]):
    path = tmp_path / "policy.json"
    policy = {"schema": 1, "exceptions": entries}
    path.write_text(json.dumps(policy), encoding="utf-8")
    return path


def test_expiry_in_another_lockfile_does_not_block_current_audit(tmp_path):
    policy = _write_policy(
        tmp_path,
        [
            _exception("rust/Cargo.lock", "pin-utils", "2026-12-23"),
            _exception("uv.lock", "example-python-package", "2027-01-15"),
        ],
    )

    entries = read_policy(policy, today=dt.date(2026, 12, 24), scope="uv.lock")

    assert len(entries) == 2


def test_expired_exception_for_audited_lockfile_still_fails_closed(tmp_path):
    policy = _write_policy(
        tmp_path,
        [_exception("rust/Cargo.lock", "pin-utils", "2026-12-23")],
    )

    with pytest.raises(AuditError, match="Exception expired"):
        read_policy(policy, today=dt.date(2026, 12, 24), scope="rust/Cargo.lock")


def test_default_policy_validation_remains_global_and_strict(tmp_path):
    policy = _write_policy(
        tmp_path,
        [_exception("rust/Cargo.lock", "pin-utils", "2026-12-23")],
    )

    with pytest.raises(AuditError, match="Exception expired"):
        read_policy(policy, today=dt.date(2026, 12, 24))


@pytest.mark.parametrize(
    ("name", "version", "revision"),
    [
        (
            "tauri-plugin-notification",
            "2.8.1",
            "b5658b33da66493972e5430d80817897aaaa5079",
        ),
        (
            "tauri-plugin-single-instance",
            "2.5.5",
            "f88a7fdae2e6467803a5ac7fd5cc58f066b4eb58",
        ),
    ],
)
def test_exact_reviewed_tauri_git_revisions_are_allowed(
    tmp_path, name, version, revision
):
    source = (
        "git+https://github.com/owenpkent/plugins-workspace"
        f"?rev={revision}#{revision}"
    )
    lockfile = tmp_path / "Cargo.lock"
    lockfile.write_text(
        f'[[package]]\nname = "{name}"\nversion = "{version}"\n'
        f'source = "{source}"\n',
        encoding="utf-8",
    )

    packages = lock_packages(lockfile, "frontend/src-tauri/Cargo.lock")

    assert packages == [{"name": name, "version": version}]


def test_unreviewed_git_source_is_rejected(tmp_path):
    lockfile = tmp_path / "Cargo.lock"
    lockfile.write_text(
        '[[package]]\nname = "tauri-plugin-notification"\n'
        'version = "2.8.1"\n'
        'source = "git+https://example.com/unreviewed?rev=abc#abc"\n',
        encoding="utf-8",
    )

    with pytest.raises(AuditError, match="Unreviewed Rust package source"):
        lock_packages(lockfile, "frontend/src-tauri/Cargo.lock")


def test_editable_python_workspace_package_without_version_is_skipped(tmp_path):
    lockfile = tmp_path / "uv.lock"
    lockfile.write_text(
        '[[package]]\nname = "openjarvis"\nsource = { editable = "." }\n\n'
        '[[package]]\nname = "example"\nversion = "1.0.0"\n'
        'source = { registry = "https://pypi.org/simple" }\n',
        encoding="utf-8",
    )

    packages = lock_packages(lockfile, "uv.lock")

    assert packages == [{"name": "example", "version": "1.0.0"}]


def test_cargo_deny_allows_only_the_reviewed_upstream_git_host():
    config = cargo_config([])

    assert 'unknown-git = "deny"' in config
    assert 'allow-git = ["https://github.com/owenpkent/plugins-workspace"]' in config
