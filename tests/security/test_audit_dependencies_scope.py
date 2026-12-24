from __future__ import annotations

import datetime as dt
import json

import pytest

from scripts.security.audit_dependencies import AuditError, read_policy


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

    entries = read_policy(
        policy, today=dt.date(2026, 12, 24), scope="uv.lock"
    )

    assert len(entries) == 2


def test_expired_exception_for_audited_lockfile_still_fails_closed(tmp_path):
    policy = _write_policy(
        tmp_path,
        [_exception("rust/Cargo.lock", "pin-utils", "2026-12-23")],
    )

    with pytest.raises(AuditError, match="Exception expired"):
        read_policy(
            policy, today=dt.date(2026, 12, 24), scope="rust/Cargo.lock"
        )


def test_default_policy_validation_remains_global_and_strict(tmp_path):
    policy = _write_policy(
        tmp_path,
        [_exception("rust/Cargo.lock", "pin-utils", "2026-12-23")],
    )

    with pytest.raises(AuditError, match="Exception expired"):
        read_policy(policy, today=dt.date(2026, 12, 24))
