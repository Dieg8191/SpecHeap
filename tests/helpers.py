"""Shortcuts shared by the tests."""

from __future__ import annotations

from typing import Any

from specheap.core.models import Actor, Item, Status, VerificationResult
from specheap.core.service import Service


def approve_check(svc: Service, ver_id: str) -> None:
    """Take a verification through review, whatever state it is in."""
    human = Service(svc._storage, Actor.HUMAN)  # noqa: SLF001
    status = human.get_item(ver_id).status
    if status is Status.DRAFT:
        human.propose_item(ver_id)
    if status is not Status.APPROVED:
        human.approve_item(ver_id)


def run_check(svc: Service, ver_id: str, result: VerificationResult, **details: Any) -> Item:
    """Approve a verification if needed and report a result on it as ``svc``."""
    approve_check(svc, ver_id)
    if result in (VerificationResult.FAIL, VerificationResult.BLOCKED):
        details.setdefault("evidence", "observed")
    return svc.report_verification(ver_id, result, **details)
