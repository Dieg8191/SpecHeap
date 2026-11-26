"""Rules for test cases: method, permissions, approval, results, rejection and evidence."""

from __future__ import annotations

import pytest

from specheap.core.attachments import (
    MAX_ATTACHMENT_BYTES,
    MAX_ATTACHMENTS,
    NewAttachment,
    clean_name,
    detect_media_type,
)
from specheap.core.errors import (
    ForbiddenForAgentError,
    InvalidTransitionError,
    NotFoundError,
    ValidationFailedError,
)
from specheap.core.models import (
    Actor,
    Item,
    ItemType,
    Status,
    VerificationMethod,
    VerificationResult,
)
from specheap.core.ports import Storage
from specheap.core.service import MAX_EVIDENCE_CHARS, Service
from tests.helpers import approve_check, run_check

PASS = VerificationResult.PASS
FAIL = VerificationResult.FAIL
BLOCKED = VerificationResult.BLOCKED
SKIPPED = VerificationResult.SKIPPED
MANUAL = VerificationMethod.MANUAL
AUTOMATED = VerificationMethod.AUTOMATED

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def chain(human: Service, method: VerificationMethod = AUTOMATED) -> None:
    """EPIC-001 > FEAT-001 > REQ-001 > VER-001, plus an empty REQ-002."""
    human.create_item(ItemType.EPIC, "E")
    human.create_item(ItemType.FEATURE, "F", parent_id="EPIC-001")
    human.create_item(ItemType.REQ, "R", parent_id="FEAT-001")
    human.create_item(ItemType.REQ, "Other", parent_id="FEAT-001")
    human.create_item(ItemType.VERIFICATION, "V", parent_id="REQ-001", method=method)


def implement(human: Service, item_id: str = "REQ-001") -> None:
    human.propose_item(item_id)
    human.approve_item(item_id)
    human.mark_implemented(item_id)


def verified(human: Service, method: VerificationMethod = AUTOMATED) -> None:
    chain(human, method)
    implement(human)
    run_check(human, "VER-001", PASS, evidence="seen", run_ref="run-1")
    assert status(human, "REQ-001") is Status.VERIFIED


def status(svc: Service, item_id: str) -> Status:
    return svc.get_item(item_id).status


def entries(svc: Service, item_id: str, action: str) -> list:
    page = svc.get_activity(item_id=item_id, limit=200)
    return [e for e in page.entries if e.action == action and e.item_id == item_id]


def snapshot(storage: Storage) -> tuple:
    return {i.id: i for i in storage.all()}, storage.log_entries()


# ------------------------------------------------------------------ method


def test_a_verification_must_declare_its_method(human: Service) -> None:
    chain(human)
    with pytest.raises(ValidationFailedError) as exc:
        human.create_item(ItemType.VERIFICATION, "No method", parent_id="REQ-001")
    assert exc.value.details["field"] == "method"
    assert human.get_item("VER-001").method is AUTOMATED


@pytest.mark.parametrize(
    ("item_type", "parent"),
    [(ItemType.EPIC, None), (ItemType.FEATURE, "EPIC-001"), (ItemType.SPEC, "REQ-001")],
)
def test_other_items_have_no_method(
    human: Service, item_type: ItemType, parent: str | None
) -> None:
    chain(human)
    with pytest.raises(ValidationFailedError):
        human.create_item(item_type, "x", parent_id=parent, method=MANUAL)
    revision = human.get_item("REQ-001").revision
    with pytest.raises(ValidationFailedError):
        human.update_item("REQ-001", {"method": "manual"}, revision)


def test_an_unknown_method_is_rejected(human: Service) -> None:
    chain(human)
    with pytest.raises(ValidationFailedError):
        human.update_item("VER-001", {"method": "magic"}, human.get_item("VER-001").revision)


@pytest.mark.parametrize("actor", ["human", "agent"])
def test_changing_the_method_returns_the_test_to_review(
    human: Service, agent: Service, actor: str
) -> None:
    verified(human)
    before = human.get_item("VER-001")
    editor = human if actor == "human" else agent
    after = editor.update_item("VER-001", {"method": "manual"}, before.revision)
    assert after.method is MANUAL and after.revision != before.revision
    assert after.status is Status.PROPOSED and after.result is None
    assert status(human, "REQ-001") is Status.IMPLEMENTED


# ------------------------------------------------------------- permissions


def test_agents_cannot_report_manual_results(
    human: Service, agent: Service, storage: Storage
) -> None:
    chain(human, MANUAL)
    approve_check(human, "VER-001")
    before = snapshot(storage)
    with pytest.raises(ForbiddenForAgentError) as exc:
        agent.report_verification("VER-001", PASS)
    assert exc.value.hint and snapshot(storage) == before
    assert human.report_verification("VER-001", PASS).result is PASS


def test_agents_and_people_report_automated_results(human: Service, agent: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    assert agent.report_verification("VER-001", PASS).result is PASS
    assert human.report_verification("VER-001", SKIPPED).result is SKIPPED


def test_agents_still_write_manual_tests(agent: Service, human: Service) -> None:
    chain(human)
    ver = agent.create_item(ItemType.VERIFICATION, "M", parent_id="REQ-001", method=MANUAL)
    agent.update_item(ver.id, {"body": "Steps"}, ver.revision)
    agent.link_items(ver.id, "REQ-002", "verifies")
    assert agent.propose_item(ver.id).status is Status.PROPOSED


def test_the_permission_is_checked_first(human: Service, agent: Service) -> None:
    chain(human, MANUAL)  # Still a draft, and no explanation either.
    with pytest.raises(ForbiddenForAgentError):
        agent.report_verification("VER-001", FAIL)


def test_switching_to_automated_does_not_bypass_review(human: Service, agent: Service) -> None:
    chain(human, MANUAL)
    approve_check(human, "VER-001")
    agent.update_item("VER-001", {"method": "automated"}, human.get_item("VER-001").revision)
    with pytest.raises(InvalidTransitionError):
        agent.report_verification("VER-001", PASS)


# ----------------------------------------------------------- approval gate


@pytest.mark.parametrize("state", [Status.DRAFT, Status.PROPOSED, Status.STALE])
def test_results_need_an_approved_verification(
    human: Service, storage: Storage, state: Status
) -> None:
    chain(human)
    if state is not Status.DRAFT:
        human.propose_item("VER-001")
    if state is Status.STALE:
        human.approve_item("VER-001")
        implement(human)
        human.update_item("REQ-001", {"title": "x"}, human.get_item("REQ-001").revision)
    assert status(human, "VER-001") is state
    before = snapshot(storage)
    with pytest.raises(InvalidTransitionError) as exc:
        human.report_verification("VER-001", PASS)
    assert exc.value.details["current"] == state.value and snapshot(storage) == before


@pytest.mark.parametrize("result", [None, PASS, FAIL])
def test_unapproved_verifications_block_verified(
    human: Service, storage: Storage, result: VerificationResult | None
) -> None:
    verified(human)
    human.create_item(ItemType.VERIFICATION, "Draft", parent_id="REQ-002", method=AUTOMATED)
    # A result left over from an earlier version, on something nobody approved.
    leftover = storage.get("VER-002")
    leftover.result = result
    storage.save(leftover)
    human.link_items("VER-002", "REQ-001", "verifies")
    assert status(human, "REQ-001") is Status.IMPLEMENTED


def test_approving_a_passing_verification_verifies_the_item(
    human: Service, storage: Storage
) -> None:
    chain(human)
    implement(human)
    leftover = storage.get("VER-001")
    leftover.result = PASS
    leftover.status = Status.PROPOSED
    storage.save(leftover)
    assert status(human, "REQ-001") is Status.IMPLEMENTED
    human.approve_item("VER-001")
    assert status(human, "REQ-001") is Status.VERIFIED


# ----------------------------------------------------------------- blocked


def test_blocked_never_verifies_nor_stales(human: Service) -> None:
    verified(human)
    run_check(human, "VER-001", BLOCKED, evidence="No staging environment.")
    assert status(human, "REQ-001") is Status.IMPLEMENTED
    assert human.list_gaps().failed_verifications == []


# ------------------------------------------------------------- explanation


@pytest.mark.parametrize("actor", ["human", "agent"])
@pytest.mark.parametrize("result", [FAIL, BLOCKED])
@pytest.mark.parametrize("evidence", ["", "  \n "])
def test_rejections_need_an_explanation(
    human: Service,
    agent: Service,
    storage: Storage,
    actor: str,
    result: VerificationResult,
    evidence: str,
) -> None:
    chain(human)
    approve_check(human, "VER-001")
    before = snapshot(storage)
    reporter = human if actor == "human" else agent
    with pytest.raises(ValidationFailedError) as exc:
        reporter.report_verification("VER-001", result, evidence=evidence)
    assert exc.value.details["field"] == "evidence" and snapshot(storage) == before


@pytest.mark.parametrize("result", [PASS, SKIPPED])
def test_other_results_need_no_explanation(human: Service, result: VerificationResult) -> None:
    chain(human)
    approve_check(human, "VER-001")
    assert human.report_verification("VER-001", result).evidence == ""


def test_the_explanation_is_trimmed_bounded_and_logged(human: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    with pytest.raises(ValidationFailedError):
        human.report_verification("VER-001", PASS, evidence="x" * (MAX_EVIDENCE_CHARS + 1))
    item = human.report_verification("VER-001", FAIL, evidence="  broke  ")
    assert item.evidence == "broke"
    assert entries(human, "VER-001", "report_verification")[0].details["evidence"] == "broke"


# ---------------------------------------------------------------- clearing


def assert_cleared(human: Service, cause: str) -> None:
    item = human.get_item("VER-001")
    assert (item.result, item.evidence, item.run_ref) == (None, "", None)
    entry = entries(human, "VER-001", "clear_result")[0]
    assert entry.actor == "system"
    assert entry.details["cause"] == cause
    assert entry.details["previous_result"] == "pass"
    assert entry.details["previous_evidence"] == "seen"
    assert entry.details["previous_run_ref"] == "run-1"


def test_editing_clears_the_result(human: Service) -> None:
    verified(human)
    human.update_item("VER-001", {"body": "New steps"}, human.get_item("VER-001").revision)
    assert_cleared(human, "edit")


def test_moving_clears_the_result(human: Service) -> None:
    verified(human)
    human.move_item("VER-001", "REQ-002", human.get_item("VER-001").revision)
    assert_cleared(human, "move")


def test_an_agent_relink_clears_the_result(human: Service, agent: Service) -> None:
    verified(human)
    agent.link_items("VER-001", "REQ-002", "verifies")
    assert_cleared(human, "relink")


def test_an_upstream_change_clears_the_result(human: Service) -> None:
    verified(human)
    human.update_item("REQ-001", {"title": "Changed"}, human.get_item("REQ-001").revision)
    assert status(human, "VER-001") is Status.STALE
    assert_cleared(human, "stale")


def test_an_edit_clears_a_leftover_result_on_a_proposal(human: Service, storage: Storage) -> None:
    chain(human)
    leftover = storage.get("VER-001")
    leftover.result, leftover.status = PASS, Status.PROPOSED
    storage.save(leftover)
    human.update_item("VER-001", {"title": "x"}, human.get_item("VER-001").revision)
    assert human.get_item("VER-001").result is None


def test_nothing_is_logged_when_there_was_no_result(human: Service) -> None:
    chain(human)
    human.update_item("VER-001", {"title": "x"}, human.get_item("VER-001").revision)
    assert entries(human, "VER-001", "clear_result") == []


def test_a_failure_while_clearing_keeps_the_result(
    human: Service, storage: Storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    verified(human)
    before = snapshot(storage)
    original = storage.save

    def flaky(item: Item) -> None:
        if item.id == "REQ-001":
            raise RuntimeError("boom")
        original(item)

    monkeypatch.setattr(storage, "save", flaky)
    with pytest.raises(RuntimeError):
        human.update_item("VER-001", {"title": "x"}, human.get_item("VER-001").revision)
    assert snapshot(storage) == before


def test_edit_and_move_previews_list_the_results_they_clear(human: Service) -> None:
    verified(human)
    version = human.change_version()
    edit = human.edit_impact("REQ-001")
    assert edit.clears_results == ["VER-001"] and edit.would_become_stale == ["VER-001"]
    move = human.move_impact("VER-001", "REQ-002")
    assert move.clears_results == ["VER-001"]
    assert [(c.id, c.to_status) for c in move.parent_changes] == [("REQ-001", Status.IMPLEMENTED)]
    assert human.change_version() == version and human.get_item("VER-001").result is PASS


# ------------------------------------------------------------- agent links


@pytest.mark.parametrize("operation", ["link", "unlink", "noop"])
@pytest.mark.parametrize("state", [Status.DRAFT, Status.PROPOSED, Status.APPROVED, Status.STALE])
@pytest.mark.parametrize("actor", ["human", "agent"])
def test_only_agent_link_changes_reset_reviewed_tests(
    human: Service, agent: Service, storage: Storage, actor: str, state: Status, operation: str
) -> None:
    chain(human)
    if operation != "link":
        human.link_items("VER-001", "REQ-002", "verifies")
    seeded = storage.get("VER-001")
    seeded.status = state
    seeded.result = PASS if state is Status.APPROVED else None
    storage.save(seeded)
    writer = human if actor == "human" else agent

    if operation == "unlink":
        writer.unlink_items("VER-001", "REQ-002", "verifies")
    else:
        writer.link_items("VER-001", "REQ-002", "verifies")

    reset = actor == "agent" and state in (Status.APPROVED, Status.STALE) and operation != "noop"
    item = human.get_item("VER-001")
    assert item.status is (Status.PROPOSED if reset else state)
    assert item.result is (None if reset else seeded.result)
    if operation != "noop":
        action = "unlink_items" if operation == "unlink" else "link_items"
        details = entries(human, "VER-001", action)[0].details
        assert ("from_status" in details) is reset


def test_a_satisfies_link_by_an_agent_resets_nothing(human: Service, agent: Service) -> None:
    chain(human)
    human.create_item(ItemType.SPEC, "S", parent_id="REQ-001")
    approve_check(human, "VER-001")
    human.propose_item("SPEC-001")
    human.approve_item("SPEC-001")
    agent.link_items("SPEC-001", "REQ-002", "satisfies")
    assert status(human, "SPEC-001") is Status.APPROVED


# ------------------------------------------------------------- attachments


def file(name: str = "shot.png", data: bytes = PNG) -> NewAttachment:
    return NewAttachment(name=name, data=data)


@pytest.mark.parametrize(
    ("data", "media_type"),
    [
        (PNG, "image/png"),
        (b"\xff\xd8\xff\xe0rest", "image/jpeg"),
        (b"GIF89a...", "image/gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"%PDF-1.7\n", "application/pdf"),
        (b"a plain log\n", "text/plain"),
        (b"<svg onload=alert(1)></svg>", "text/plain"),
        (b"<script>alert(1)</script>", "text/plain"),
        (b"MZ\x90\x00\x03", None),
        (b"\xfe\xff\xfa", None),
    ],
)
def test_the_type_comes_from_the_content(data: bytes, media_type: str | None) -> None:
    assert detect_media_type(data) == media_type


def test_names_are_reduced_to_a_clean_base_name() -> None:
    assert clean_name("..\\..\\etc/pass\x00wd\n.txt") == "passwd.txt"
    assert clean_name("///") == "attachment"
    assert len(clean_name("a" * 400 + ".png")) == 200


def test_evidence_is_stored_listed_and_logged(human: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    human.report_verification(
        "VER-001", FAIL, evidence="see files", attachments=[file("../a.txt", PNG)]
    )
    (stored,) = human.attachments_for("VER-001")
    assert (stored.name, stored.media_type, stored.actor) == ("a.txt", "image/png", "human")
    assert human.get_attachment(stored.id)[1] == PNG
    entry = entries(human, "VER-001", "report_verification")[0]
    assert [a.id for a in entry.attachments] == [stored.id]

    # Evidence survives a later run and an edit.
    human.report_verification("VER-001", PASS)
    human.update_item("VER-001", {"title": "x"}, human.get_item("VER-001").revision)
    assert [a.id for a in human.attachments_for("VER-001")] == [stored.id]
    assert entries(human, "VER-001", "report_verification")[-1].attachments[0].id == stored.id
    with pytest.raises(NotFoundError):
        human.get_attachment("nope")


def test_the_cleared_entry_keeps_the_evidence_files(human: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    human.report_verification("VER-001", PASS, attachments=[file()])
    human.update_item("VER-001", {"title": "x"}, human.get_item("VER-001").revision)
    assert len(entries(human, "VER-001", "clear_result")[0].attachments) == 1


def test_request_changes_takes_evidence(human: Service) -> None:
    chain(human)
    human.propose_item("VER-001")
    human.request_changes("VER-001", "Wrong steps", [file()])
    assert len(entries(human, "VER-001", "request_changes")[0].attachments) == 1


def test_only_verifications_take_files(human: Service) -> None:
    chain(human)
    human.propose_item("REQ-001")
    with pytest.raises(ValidationFailedError):
        human.request_changes("REQ-001", "No", [file()])
    assert status(human, "REQ-001") is Status.PROPOSED


def test_agents_cannot_attach_files(human: Service, agent: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    with pytest.raises(ForbiddenForAgentError):
        agent.report_verification("VER-001", PASS, attachments=[file()])
    assert human.attachments_for("VER-001") == []


def test_the_limits_are_inclusive(human: Service) -> None:
    chain(human)
    approve_check(human, "VER-001")
    largest = b"a" * MAX_ATTACHMENT_BYTES
    files = [file(f"{n}.txt", largest) for n in range(MAX_ATTACHMENTS)]
    human.report_verification("VER-001", PASS, attachments=files)
    assert len(human.attachments_for("VER-001")) == MAX_ATTACHMENTS


@pytest.mark.parametrize(
    "files",
    [
        [NewAttachment(name=f"{n}", data=b"x") for n in range(MAX_ATTACHMENTS + 1)],
        [file("big", b"a" * (MAX_ATTACHMENT_BYTES + 1))],
        [file("empty", b"")],
        [file(), file("program.exe", b"MZ\x00")],
    ],
)
def test_one_bad_file_rejects_the_whole_submission(
    human: Service, storage: Storage, files: list[NewAttachment]
) -> None:
    chain(human)
    approve_check(human, "VER-001")
    before = snapshot(storage)
    with pytest.raises(ValidationFailedError):
        human.report_verification("VER-001", PASS, attachments=files)
    assert snapshot(storage) == before and storage.attachments_for("VER-001") == []


def test_a_failure_after_storing_files_leaves_no_orphan(
    human: Service, storage: Storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    chain(human)
    approve_check(human, "VER-001")
    before = snapshot(storage)

    def boom(item: Item) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(storage, "save", boom)
    with pytest.raises(RuntimeError):
        human.report_verification("VER-001", PASS, attachments=[file()])
    assert snapshot(storage) == before and storage.attachments_for("VER-001") == []


def test_a_readonly_service_reads_evidence(storage: Storage) -> None:
    human = Service(storage, Actor.HUMAN)
    chain(human)
    approve_check(human, "VER-001")
    human.report_verification("VER-001", PASS, attachments=[file()])
    reader = Service(storage, Actor.AGENT, readonly=True)
    (stored,) = reader.attachments_for("VER-001")
    assert reader.get_attachment(stored.id)[1] == PNG
