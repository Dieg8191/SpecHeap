"""Tests for the Service layer: rules every interface relies on."""

from __future__ import annotations

import pytest

from specheap.core.errors import (
    ForbiddenForAgentError,
    InvalidParentError,
    InvalidTransitionError,
    NotFoundError,
    ReadonlyModeError,
    RevisionConflictError,
    ValidationFailedError,
)
from specheap.core.models import (
    LINK_RULES,
    Actor,
    Item,
    ItemType,
    Status,
    VerificationMethod,
    VerificationResult,
)
from specheap.core.ports import Storage
from specheap.core.service import Service
from tests.helpers import approve_check, run_check


def build_chain(svc: Service) -> dict[str, Item]:
    """Create epic > feature > req > spec and a verification attached to the req."""
    epic = svc.create_item(ItemType.EPIC, "Authentication")
    feat = svc.create_item(ItemType.FEATURE, "Login", parent_id=epic.id)
    req = svc.create_item(ItemType.REQ, "Lock after 3 failures", parent_id=feat.id)
    spec = svc.create_item(ItemType.SPEC, "Counter in session store", parent_id=req.id)
    ver = svc.create_item(
        ItemType.VERIFICATION, "Lockout test", parent_id=req.id, method=VerificationMethod.AUTOMATED
    )
    return {"epic": epic, "feat": feat, "req": req, "spec": spec, "ver": ver}


def approve(human: Service, item_id: str) -> None:
    human.propose_item(item_id)
    human.approve_item(item_id)


def status_of(svc: Service, item_id: str) -> Status:
    return svc.get_item(item_id).status


# --------------------------------------------------------------- creation


def test_create_chain_assigns_sequential_ids_in_draft(human: Service) -> None:
    chain = build_chain(human)
    expected = ["EPIC-001", "FEAT-001", "REQ-001", "SPEC-001", "VER-001"]
    assert [i.id for i in chain.values()] == expected
    assert all(i.status is Status.DRAFT for i in chain.values())
    second = human.create_item(ItemType.REQ, "Another", parent_id="FEAT-001")
    assert second.id == "REQ-002"


def test_create_validates_parent(human: Service) -> None:
    with pytest.raises(InvalidParentError):
        human.create_item(ItemType.REQ, "No parent")
    with pytest.raises(NotFoundError):
        human.create_item(ItemType.FEATURE, "Orphan", parent_id="EPIC-099")
    epic = human.create_item(ItemType.EPIC, "E")
    with pytest.raises(InvalidParentError):
        human.create_item(ItemType.REQ, "Wrong level", parent_id=epic.id)


def test_create_rejects_empty_title(human: Service) -> None:
    with pytest.raises(ValidationFailedError) as exc:
        human.create_item(ItemType.EPIC, "")
    assert exc.value.details["field"] == "title"


# -------------------------------------------------------------- lifecycle


def test_agent_can_propose_but_not_approve(human: Service, agent: Service) -> None:
    req = build_chain(human)["req"]
    agent.propose_item(req.id)
    with pytest.raises(ForbiddenForAgentError):
        agent.approve_item(req.id)
    assert status_of(human, req.id) is Status.PROPOSED
    human.approve_item(req.id)
    assert status_of(human, req.id) is Status.APPROVED


def test_cannot_implement_before_approval(human: Service) -> None:
    req = build_chain(human)["req"]
    with pytest.raises(InvalidTransitionError):
        human.mark_implemented(req.id)


def test_only_reqs_and_specs_can_be_implemented(human: Service) -> None:
    epic = build_chain(human)["epic"]
    with pytest.raises(ValidationFailedError):
        human.mark_implemented(epic.id)


# ------------------------------------------------------------ concurrency


def test_update_with_stale_revision_conflicts(human: Service) -> None:
    req = build_chain(human)["req"]
    human.update_item(req.id, {"title": "Edited by human"}, req.revision)
    with pytest.raises(RevisionConflictError) as exc:
        human.update_item(req.id, {"title": "Edited by agent"}, req.revision)
    assert exc.value.details["current_revision"] != req.revision


def test_update_rejects_unmanaged_fields(human: Service) -> None:
    req = build_chain(human)["req"]
    with pytest.raises(ValidationFailedError):
        human.update_item(req.id, {"status": "approved"}, req.revision)


def test_noop_update_changes_nothing(human: Service) -> None:
    req = build_chain(human)["req"]
    result = human.update_item(req.id, {"title": req.title}, req.revision)
    assert result.revision == req.revision


# ------------------------------------------------------ stale propagation


def test_editing_approved_req_stales_dependents(human: Service, agent: Service) -> None:
    chain = build_chain(human)
    req, spec, ver = chain["req"], chain["spec"], chain["ver"]
    approve(human, req.id)
    approve(human, spec.id)  # Verification stays in draft.

    agent.update_item(req.id, {"body": "Changed meaning"}, human.get_item(req.id).revision)

    assert status_of(human, req.id) is Status.PROPOSED
    assert status_of(human, spec.id) is Status.STALE
    assert status_of(human, ver.id) is Status.DRAFT


def test_editing_unreviewed_item_does_not_stale_dependents(human: Service) -> None:
    chain = build_chain(human)
    approve(human, chain["spec"].id)
    req = chain["req"]
    human.update_item(req.id, {"title": "Draft tweak"}, req.revision)
    assert status_of(human, chain["spec"].id) is Status.APPROVED


def test_human_can_clear_stale_but_agent_cannot(human: Service, agent: Service) -> None:
    chain = build_chain(human)
    approve(human, chain["req"].id)
    approve(human, chain["spec"].id)
    human.update_item(chain["req"].id, {"title": "New"}, human.get_item("REQ-001").revision)
    with pytest.raises(ForbiddenForAgentError):
        agent.approve_item("SPEC-001")
    human.approve_item("SPEC-001")
    assert status_of(human, "SPEC-001") is Status.APPROVED


# ----------------------------------------------------- derived `verified`


def test_item_becomes_verified_when_all_verifications_pass(human: Service, agent: Service) -> None:
    chain = build_chain(human)
    req = chain["req"]
    approve(human, req.id)
    agent.mark_implemented(req.id, evidence="PR #1")
    assert status_of(human, req.id) is Status.IMPLEMENTED

    run_check(agent, "VER-001", VerificationResult.PASS, evidence="ci run 42")
    assert status_of(human, req.id) is Status.VERIFIED


def test_passing_before_implementation_verifies_on_implement(human: Service) -> None:
    chain = build_chain(human)
    req = chain["req"]
    run_check(human, "VER-001", VerificationResult.PASS)
    assert status_of(human, req.id) is Status.DRAFT
    approve(human, req.id)
    human.mark_implemented(req.id)
    assert status_of(human, req.id) is Status.VERIFIED


def test_failure_blocks_verified_and_stales_verified_items(human: Service) -> None:
    chain = build_chain(human)
    req = chain["req"]
    approve(human, req.id)
    human.mark_implemented(req.id)
    run_check(human, "VER-001", VerificationResult.FAIL)
    assert status_of(human, req.id) is Status.IMPLEMENTED

    run_check(human, "VER-001", VerificationResult.PASS)
    assert status_of(human, req.id) is Status.VERIFIED
    run_check(human, "VER-001", VerificationResult.FAIL, run_ref="run-43")
    assert status_of(human, req.id) is Status.STALE
    assert human.get_item("VER-001").run_ref == "run-43"


def test_report_verification_only_on_verifications(human: Service) -> None:
    req = build_chain(human)["req"]
    with pytest.raises(ValidationFailedError):
        human.report_verification(req.id, VerificationResult.PASS)


# ------------------------------------------------------------------ links


def test_link_rules(human: Service) -> None:
    chain = build_chain(human)
    other_req = human.create_item(ItemType.REQ, "Second req", parent_id="FEAT-001")

    linked = human.link_items("SPEC-001", other_req.id, "satisfies")
    assert linked.satisfies == [other_req.id]
    assert human.link_items("SPEC-001", other_req.id, "satisfies").satisfies == [other_req.id]
    assert human.get_item("SPEC-001").satisfies == [other_req.id]

    with pytest.raises(ValidationFailedError):
        human.link_items(chain["req"].id, other_req.id, "satisfies")  # req cannot satisfy
    with pytest.raises(ValidationFailedError):
        human.link_items("SPEC-001", chain["req"].id, "satisfies")  # already the parent
    with pytest.raises(ValidationFailedError):
        human.link_items("VER-001", chain["feat"].id, "verifies")  # feature is not verifiable

    human.unlink_items("SPEC-001", other_req.id, "satisfies")
    assert human.get_item("SPEC-001").satisfies == []
    with pytest.raises(NotFoundError):
        human.unlink_items("SPEC-001", other_req.id, "satisfies")


# ------------------------------------------------------------------- gaps


def test_list_gaps(human: Service) -> None:
    chain = build_chain(human)
    lonely = human.create_item(ItemType.REQ, "Lonely req", parent_id="FEAT-001")

    gaps = human.list_gaps()
    assert gaps.reqs_without_spec == [lonely.id]
    assert gaps.reqs_without_verification == [lonely.id]
    assert gaps.specs_without_verification == ["SPEC-001"]

    human.create_item(
        ItemType.VERIFICATION,
        "Spec check",
        parent_id="SPEC-001",
        method=VerificationMethod.AUTOMATED,
    )
    run_check(human, "VER-001", VerificationResult.FAIL)
    gaps = human.list_gaps()
    assert gaps.specs_without_verification == []
    assert gaps.failed_verifications == ["VER-001"]

    scoped = human.list_gaps(scope_id=chain["req"].id)
    assert lonely.id not in scoped.reqs_without_spec


def test_list_items_filters_and_orders(human: Service) -> None:
    build_chain(human)
    human.create_item(ItemType.REQ, "Password reset", parent_id="FEAT-001")
    assert [i.id for i in human.list_items(item_type=ItemType.REQ)] == ["REQ-001", "REQ-002"]
    assert [i.id for i in human.list_items(query="reset")] == ["REQ-002"]
    assert [i.id for i in human.list_items(parent_id="REQ-001")] == ["SPEC-001", "VER-001"]
    assert human.list_items(status=Status.APPROVED) == []


# ------------------------------------------------- context, trace, next work


def test_get_context_and_depth(human: Service) -> None:
    build_chain(human)
    ctx = human.get_context("REQ-001")
    assert [i.id for i in ctx.ancestors] == ["EPIC-001", "FEAT-001"]
    assert [i.id for i in ctx.descendants] == ["SPEC-001", "VER-001"]

    top = human.get_context("EPIC-001", depth=1)
    assert [i.id for i in top.descendants] == ["FEAT-001"]
    assert len(human.get_context("EPIC-001").descendants) == 4


def test_trace_directions(human: Service) -> None:
    build_chain(human)
    both = human.trace("SPEC-001")
    assert {i.id for i in both.upstream} == {"REQ-001", "FEAT-001", "EPIC-001"}
    assert both.downstream == []
    assert human.trace("REQ-001", "down").upstream == []
    assert {i.id for i in human.trace("REQ-001", "up").upstream} == {"FEAT-001", "EPIC-001"}
    assert human.trace("REQ-001", "up").downstream == []


def test_trace_follows_links(human: Service) -> None:
    build_chain(human)
    other = human.create_item(ItemType.REQ, "Other", parent_id="FEAT-001")
    human.link_items("SPEC-001", other.id, "satisfies")
    assert other.id in {i.id for i in human.trace("SPEC-001", "up").upstream}
    assert "SPEC-001" in {i.id for i in human.trace(other.id, "down").downstream}


def test_next_work_requires_ready_parent(human: Service) -> None:
    build_chain(human)
    assert human.next_work() == []
    approve(human, "SPEC-001")  # Parent req is still a draft: spec is not ready.
    assert human.next_work() == []
    approve(human, "REQ-001")
    assert [i.id for i in human.next_work()] == ["REQ-001", "SPEC-001"]
    assert [i.id for i in human.next_work(limit=1)] == ["REQ-001"]
    human.mark_implemented("REQ-001")
    assert [i.id for i in human.next_work()] == ["SPEC-001"]


def test_overview_coverage(human: Service) -> None:
    build_chain(human)
    human.create_item(ItemType.REQ, "Uncovered", parent_id="FEAT-001")
    overview = human.get_overview()
    assert overview.total_items == 6
    assert overview.by_type["req"] == 2
    assert overview.by_status["draft"] == 6
    assert overview.coverage_percent == 50.0
    assert overview.gaps > 0 and overview.stale == 0


# ---------------------------------------------- request changes, edit impact


def test_a_human_can_send_a_proposal_back_with_a_comment(human: Service, agent: Service) -> None:
    req = build_chain(human)["req"]
    agent.propose_item(req.id)

    returned = human.request_changes(req.id, "  Split this into two requirements.  ")
    assert returned.status is Status.DRAFT

    entry = human.get_activity(item_id=req.id).entries[0]
    assert (entry.action, entry.actor) == ("request_changes", "human")
    assert entry.details["comment"] == "Split this into two requirements."  # Trimmed.
    assert entry.details["from_status"] == "proposed" and entry.details["to_status"] == "draft"

    # The author can propose again after fixing it.
    agent.propose_item(req.id)
    assert human.get_item(req.id).status is Status.PROPOSED


def test_an_agent_cannot_request_changes(human: Service, agent: Service) -> None:
    req = build_chain(human)["req"]
    agent.propose_item(req.id)
    with pytest.raises(ForbiddenForAgentError):
        agent.request_changes(req.id, "Nope")
    assert status_of(human, req.id) is Status.PROPOSED


def test_requesting_changes_needs_a_real_comment_and_a_proposed_item(human: Service) -> None:
    req = build_chain(human)["req"]
    with pytest.raises(InvalidTransitionError):
        human.request_changes(req.id, "Too early: it is still a draft.")
    human.propose_item(req.id)
    for bad in ("", "   \n "):
        with pytest.raises(ValidationFailedError) as exc:
            human.request_changes(req.id, bad)
        assert exc.value.details["field"] == "comment"
    with pytest.raises(ValidationFailedError):
        human.request_changes(req.id, "x" * 2001)
    assert status_of(human, req.id) is Status.PROPOSED  # None of the failures changed anything.


def test_edit_impact_lists_what_would_become_stale(human: Service) -> None:
    chain = build_chain(human)
    approve(human, chain["req"].id)
    approve(human, chain["spec"].id)  # The verification stays a draft.

    impact = human.edit_impact("REQ-001")
    assert impact.returns_to_review and impact.status_after_edit is Status.PROPOSED
    assert impact.would_become_stale == ["SPEC-001"]  # Drafts are never staled.


def test_edit_impact_is_empty_for_unreviewed_items_and_changes_nothing(human: Service) -> None:
    chain = build_chain(human)
    human.propose_item(chain["req"].id)
    approve(human, chain["spec"].id)
    before = human.get_item("SPEC-001").revision

    proposed = human.edit_impact("REQ-001")
    assert not proposed.returns_to_review and proposed.would_become_stale == []
    assert human.edit_impact("VER-001").would_become_stale == []
    assert human.get_item("SPEC-001").revision == before  # A preview never writes.

    with pytest.raises(NotFoundError):
        human.edit_impact("REQ-099")


# ------------------------------------------- activity, stale reasons, version


def test_activity_is_newest_first_and_can_be_filtered_and_paged(
    human: Service, agent: Service
) -> None:
    chain = build_chain(human)
    agent.propose_item(chain["req"].id)
    human.approve_item(chain["req"].id)

    everything = human.get_activity(limit=100)
    assert everything.total == len(everything.entries) > 5
    assert everything.entries[0].action == "approve_item"  # Newest first.
    assert everything.entries[-1].action == "create_item"

    by_agent = human.get_activity(actor="agent")
    assert {e.actor for e in by_agent.entries} == {"agent"}

    page = human.get_activity(limit=2, offset=1)
    assert [e.action for e in page.entries] == [e.action for e in everything.entries[1:3]]
    assert page.total == everything.total


def test_item_history_includes_what_the_item_caused(human: Service, agent: Service) -> None:
    chain = build_chain(human)
    approve(human, chain["req"].id)
    approve(human, chain["spec"].id)
    agent.update_item("REQ-001", {"title": "Changed"}, human.get_item("REQ-001").revision)

    history = human.get_activity(item_id="REQ-001")
    actions = [(e.item_id, e.action) for e in history.entries]
    assert ("REQ-001", "update_item") in actions
    assert ("SPEC-001", "mark_stale") in actions  # An effect of editing REQ-001.
    assert all(e.item_id in ("REQ-001", "SPEC-001") for e in history.entries)


def test_activity_entries_keep_their_details(agent: Service) -> None:
    agent.create_item(ItemType.EPIC, "E")
    entry = agent.get_activity().entries[0]
    assert entry.action == "create_item" and entry.item_id == "EPIC-001"
    assert entry.details == {"parent": None} and entry.ts


def test_stale_reason_names_the_upstream_change_and_who_made_it(
    human: Service, agent: Service
) -> None:
    chain = build_chain(human)
    approve(human, chain["req"].id)
    approve(human, chain["spec"].id)
    agent.update_item("REQ-001", {"title": "Changed"}, human.get_item("REQ-001").revision)

    reason = human.stale_reasons()["SPEC-001"]
    assert reason.kind == "upstream_change"
    assert reason.caused_by == "REQ-001" and reason.changed_by == "agent" and reason.ts


def test_stale_reason_for_a_failed_verification(human: Service) -> None:
    chain = build_chain(human)
    approve(human, chain["req"].id)
    human.mark_implemented("REQ-001")
    run_check(human, "VER-001", VerificationResult.PASS)
    run_check(human, "VER-001", VerificationResult.FAIL)

    assert human.get_item("REQ-001").status is Status.STALE
    assert human.stale_reasons()["REQ-001"].kind == "failed_verification"


def test_only_stale_items_have_a_reason(human: Service) -> None:
    build_chain(human)
    assert human.stale_reasons() == {}


def test_change_version_grows_with_every_change(human: Service) -> None:
    before = human.change_version()
    human.create_item(ItemType.EPIC, "E")
    after_create = human.change_version()
    human.propose_item("EPIC-001")
    assert before < after_create < human.change_version()
    human.get_overview()  # Reads do not change it.
    assert human.change_version() == after_create + 1


# -------------------------------------------------------- readonly + audit


def test_readonly_blocks_writes_but_allows_reads(storage: Storage) -> None:
    writer = Service(storage, Actor.HUMAN)
    req = build_chain(writer)["req"]
    reader = Service(storage, Actor.AGENT, readonly=True)

    assert reader.get_item(req.id).title == req.title
    assert reader.list_gaps().total > 0
    with pytest.raises(ReadonlyModeError):
        reader.create_item(ItemType.EPIC, "Nope")
    with pytest.raises(ReadonlyModeError):
        reader.propose_item(req.id)
    with pytest.raises(ReadonlyModeError):
        reader.update_item(req.id, {"title": "x"}, req.revision)


def test_audit_log_records_actor_and_derived_changes(storage: Storage) -> None:
    human = Service(storage, Actor.HUMAN)
    agent = Service(storage, Actor.AGENT)
    chain = build_chain(human)
    approve(human, chain["req"].id)
    approve(human, chain["spec"].id)
    agent.update_item("REQ-001", {"title": "Changed"}, human.get_item("REQ-001").revision)

    by_action = {e["action"]: e for e in storage.log_entries()}
    assert by_action["update_item"]["actor"] == "agent"
    assert by_action["approve_item"]["actor"] == "human"
    assert by_action["mark_stale"]["actor"] == "system"
    assert by_action["mark_stale"]["caused_by"] == "REQ-001"


# ------------------------------------------------------------- link rules


def two_epics(svc: Service) -> None:
    """build_chain, a second requirement and a spec under it, and a second epic with a req."""
    build_chain(svc)
    svc.create_item(ItemType.REQ, "Second req", parent_id="FEAT-001")  # REQ-002
    svc.create_item(ItemType.SPEC, "Second spec", parent_id="REQ-002")  # SPEC-002
    svc.create_item(ItemType.EPIC, "Billing")  # EPIC-002
    svc.create_item(ItemType.FEATURE, "Invoices", parent_id="EPIC-002")  # FEAT-002
    svc.create_item(ItemType.REQ, "Number invoices", parent_id="FEAT-002")  # REQ-003


ONE_OF_EACH = {
    ItemType.EPIC: "EPIC-001",
    ItemType.FEATURE: "FEAT-001",
    ItemType.REQ: "REQ-002",
    ItemType.SPEC: "SPEC-002",
    ItemType.VERIFICATION: "VER-002",
}


@pytest.mark.parametrize("relation", ["satisfies", "verifies"])
def test_only_the_allowed_type_pairs_can_be_linked(human: Service, relation: str) -> None:
    two_epics(human)
    human.create_item(
        ItemType.VERIFICATION,
        "Other check",
        parent_id="REQ-003",
        method=VerificationMethod.AUTOMATED,
    )  # VER-002
    source_type, target_types = LINK_RULES[relation]
    sources = {**ONE_OF_EACH, ItemType.SPEC: "SPEC-001", ItemType.VERIFICATION: "VER-001"}
    for from_type, from_id in sources.items():
        for to_type, to_id in ONE_OF_EACH.items():
            if from_type is source_type and to_type in target_types:
                assert to_id in getattr(human.link_items(from_id, to_id, relation), relation)
            else:
                with pytest.raises(ValidationFailedError):
                    human.link_items(from_id, to_id, relation)


@pytest.mark.parametrize("operation", ["link_items", "unlink_items", "link_targets"])
def test_an_unknown_relation_is_a_validation_error(human: Service, operation: str) -> None:
    # The items do not even exist: the relation is checked first.
    arguments = ["SPEC-009", "blocks"]
    if operation != "link_targets":
        arguments.insert(1, "REQ-009")
    with pytest.raises(ValidationFailedError) as exc:
        getattr(human, operation)(*arguments)
    assert exc.value.details["field"] == "relation"


def test_linking_needs_existing_items(human: Service) -> None:
    two_epics(human)
    with pytest.raises(NotFoundError):
        human.link_items("SPEC-099", "REQ-002", "satisfies")
    with pytest.raises(NotFoundError):
        human.link_items("SPEC-001", "REQ-099", "satisfies")


def test_adding_an_existing_link_changes_and_records_nothing(human: Service) -> None:
    two_epics(human)
    first = human.link_items("SPEC-001", "REQ-002", "satisfies")
    version = human.change_version()
    again = human.link_items("SPEC-001", "REQ-002", "satisfies")
    assert again.revision == first.revision and human.change_version() == version


def test_linking_keeps_review_states_and_records_the_actor(human: Service, agent: Service) -> None:
    two_epics(human)
    approve(human, "SPEC-001")
    human.create_item(
        ItemType.VERIFICATION,
        "Spec check",
        parent_id="SPEC-001",
        method=VerificationMethod.AUTOMATED,
    )
    approve(human, "VER-002")

    human.link_items("SPEC-001", "REQ-002", "satisfies")
    assert status_of(human, "SPEC-001") is Status.APPROVED
    assert status_of(human, "VER-002") is Status.APPROVED
    assert human.get_activity(item_id="SPEC-001").entries[0].actor == "human"

    agent.unlink_items("SPEC-001", "REQ-002", "satisfies")
    assert status_of(human, "SPEC-001") is Status.APPROVED
    assert human.get_activity(item_id="SPEC-001").entries[0].actor == "agent"


# ----------------------------------------------------------- link targets


def ids(items: list[Item]) -> list[str]:
    return [i.id for i in items]


def test_link_targets_are_the_valid_ones_from_any_epic(human: Service) -> None:
    two_epics(human)
    assert ids(human.link_targets("SPEC-001", "satisfies")) == ["REQ-002", "REQ-003"]
    assert ids(human.link_targets("VER-001", "verifies")) == [
        "REQ-002",
        "REQ-003",
        "SPEC-001",
        "SPEC-002",
    ]


def test_linked_targets_are_hidden_until_unlinked_and_the_query_writes_nothing(
    human: Service,
) -> None:
    two_epics(human)
    human.link_items("SPEC-001", "REQ-003", "satisfies")
    version = human.change_version()
    assert ids(human.link_targets("SPEC-001", "satisfies")) == ["REQ-002"]
    assert human.change_version() == version
    human.unlink_items("SPEC-001", "REQ-003", "satisfies")
    assert ids(human.link_targets("SPEC-001", "satisfies")) == ["REQ-002", "REQ-003"]


@pytest.mark.parametrize(
    ("source", "relation"), [("SPEC-001", "satisfies"), ("VER-001", "verifies")]
)
def test_every_offered_target_is_accepted(human: Service, source: str, relation: str) -> None:
    two_epics(human)
    offered = ids(human.link_targets(source, relation))
    allowed = LINK_RULES[relation][1]
    parent = human.get_item(source).parent
    assert set(offered) == {i.id for i in human.list_items() if i.type in allowed} - {parent}
    for target in offered:
        human.link_items(source, target, relation)
    assert human.link_targets(source, relation) == []


def test_link_targets_reject_the_wrong_source(human: Service) -> None:
    two_epics(human)
    with pytest.raises(ValidationFailedError):
        human.link_targets("REQ-001", "satisfies")
    with pytest.raises(ValidationFailedError):
        human.link_targets("SPEC-001", "verifies")
    with pytest.raises(NotFoundError):
        human.link_targets("SPEC-099", "satisfies")


# ----------------------------------------- derived status after changes


def verified_req(human: Service) -> None:
    """build_chain with REQ-001 verified through its only verification, VER-001."""
    build_chain(human)
    approve(human, "REQ-001")
    human.mark_implemented("REQ-001")
    run_check(human, "VER-001", VerificationResult.PASS)
    assert status_of(human, "REQ-001") is Status.VERIFIED


def verified_spec(human: Service) -> None:
    """SPEC-001 verified through VER-002, which belongs to REQ-002 and is linked to it."""
    two_epics(human)
    human.create_item(
        ItemType.VERIFICATION,
        "Shared check",
        parent_id="REQ-002",
        method=VerificationMethod.AUTOMATED,
    )  # VER-002
    human.link_items("VER-002", "SPEC-001", "verifies")
    approve(human, "SPEC-001")
    human.mark_implemented("SPEC-001")
    run_check(human, "VER-002", VerificationResult.PASS)
    assert status_of(human, "SPEC-001") is Status.VERIFIED


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        (None, Status.IMPLEMENTED),
        (VerificationResult.SKIPPED, Status.IMPLEMENTED),
        (VerificationResult.FAIL, Status.STALE),
        (VerificationResult.PASS, Status.VERIFIED),
    ],
)
def test_linking_a_verification_rederives_a_verified_target(
    human: Service, result: VerificationResult | None, expected: Status
) -> None:
    verified_spec(human)
    human.create_item(
        ItemType.VERIFICATION, "Extra", parent_id="REQ-003", method=VerificationMethod.AUTOMATED
    )  # VER-003
    if result is not None:
        run_check(human, "VER-003", result)
    human.link_items("VER-003", "SPEC-001", "verifies")
    assert status_of(human, "SPEC-001") is expected
    if expected is not Status.VERIFIED:
        entry = human.get_activity(item_id="SPEC-001").entries[0]
        assert (entry.action, entry.actor) == ("derive_status", "system")


def test_unlinking_the_only_pending_verification_verifies_the_item(human: Service) -> None:
    verified_spec(human)
    human.create_item(
        ItemType.VERIFICATION, "Pending", parent_id="REQ-003", method=VerificationMethod.AUTOMATED
    )
    human.link_items("VER-003", "SPEC-001", "verifies")
    human.unlink_items("VER-003", "SPEC-001", "verifies")
    assert status_of(human, "SPEC-001") is Status.VERIFIED


def test_unlinking_the_last_verification_leaves_the_item_implemented(human: Service) -> None:
    verified_spec(human)
    human.unlink_items("VER-002", "SPEC-001", "verifies")
    assert status_of(human, "SPEC-001") is Status.IMPLEMENTED


@pytest.mark.parametrize("state", ["draft", "proposed", "approved", "stale"])
def test_review_states_are_never_derived(human: Service, state: str) -> None:
    two_epics(human)
    if state != "draft":
        human.propose_item("SPEC-001")
    if state in ("approved", "stale"):
        human.approve_item("SPEC-001")
    if state == "stale":
        approve(human, "REQ-001")
        revision = human.get_item("REQ-001").revision
        human.update_item("REQ-001", {"title": "Changed"}, revision)
    human.create_item(
        ItemType.VERIFICATION, "Passing", parent_id="REQ-002", method=VerificationMethod.AUTOMATED
    )
    run_check(human, "VER-002", VerificationResult.PASS)

    human.link_items("VER-002", "SPEC-001", "verifies")
    human.create_item(
        ItemType.VERIFICATION, "New", parent_id="SPEC-001", method=VerificationMethod.AUTOMATED
    )
    human.unlink_items("VER-002", "SPEC-001", "verifies")
    assert status_of(human, "SPEC-001") is Status(state)


def test_satisfies_links_alter_no_status(human: Service) -> None:
    verified_req(human)
    human.create_item(ItemType.REQ, "Other", parent_id="FEAT-001")
    human.create_item(ItemType.SPEC, "Draft spec", parent_id="REQ-002")
    human.link_items("SPEC-002", "REQ-001", "satisfies")
    human.unlink_items("SPEC-002", "REQ-001", "satisfies")
    assert status_of(human, "REQ-001") is Status.VERIFIED


def test_reporting_skipped_takes_verified_back_to_implemented(human: Service) -> None:
    verified_req(human)
    run_check(human, "VER-001", VerificationResult.SKIPPED)
    assert status_of(human, "REQ-001") is Status.IMPLEMENTED


def test_a_failed_derivation_rolls_the_link_back(
    human: Service, storage: Storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    verified_spec(human)
    human.create_item(
        ItemType.VERIFICATION, "Pending", parent_id="REQ-003", method=VerificationMethod.AUTOMATED
    )
    before = (storage.get("VER-003"), storage.get("SPEC-001"), storage.log_count())
    original = storage.save

    def flaky(item: Item) -> None:
        if item.id == "SPEC-001":
            raise RuntimeError("boom")
        original(item)

    monkeypatch.setattr(storage, "save", flaky)
    with pytest.raises(RuntimeError):
        human.link_items("VER-003", "SPEC-001", "verifies")
    assert (storage.get("VER-003"), storage.get("SPEC-001"), storage.log_count()) == before


# ------------------------------------------- creating under a verified item


@pytest.mark.parametrize("actor", ["human", "agent"])
@pytest.mark.parametrize("target", ["REQ-001", "SPEC-001"])
def test_a_new_verification_takes_its_verified_parent_back_to_implemented(
    human: Service, agent: Service, actor: str, target: str
) -> None:
    verified_req(human) if target == "REQ-001" else verified_spec(human)
    creator = human if actor == "human" else agent
    creator.create_item(
        ItemType.VERIFICATION, "Never run", parent_id=target, method=VerificationMethod.AUTOMATED
    )
    assert status_of(human, target) is Status.IMPLEMENTED

    newest = human.get_activity(limit=2).entries
    assert [(e.action, e.actor) for e in newest] == [
        ("derive_status", "system"),
        ("create_item", actor),
    ]


def test_creating_does_not_move_other_parents(human: Service) -> None:
    verified_req(human)
    human.create_item(ItemType.SPEC, "Another spec", parent_id="REQ-001")
    assert status_of(human, "REQ-001") is Status.VERIFIED

    human.create_item(ItemType.REQ, "Implemented", parent_id="FEAT-001")
    approve(human, "REQ-002")
    human.mark_implemented("REQ-002")
    human.create_item(
        ItemType.VERIFICATION, "New", parent_id="REQ-002", method=VerificationMethod.AUTOMATED
    )
    assert status_of(human, "REQ-002") is Status.IMPLEMENTED


# ------------------------------------------------------------------- moving


def move(svc: Service, item_id: str, new_parent: str) -> Item:
    return svc.move_item(item_id, new_parent, svc.get_item(item_id).revision)


@pytest.mark.parametrize(
    ("item_id", "new_parent"),
    [
        ("FEAT-001", "EPIC-002"),
        ("REQ-001", "FEAT-002"),
        ("SPEC-001", "REQ-003"),
        ("VER-001", "REQ-003"),
        ("VER-001", "SPEC-002"),
    ],
)
def test_moving_changes_only_the_parent(human: Service, item_id: str, new_parent: str) -> None:
    two_epics(human)
    before = human.get_item(item_id)
    children = {i.id: i.parent for i in human.list_items(parent_id=item_id)}

    moved = move(human, item_id, new_parent)

    assert moved.parent == new_parent
    assert moved.model_dump(exclude={"parent"}) == before.model_dump(exclude={"parent"})
    assert {i: human.get_item(i).parent for i in children} == children


def test_a_verification_can_move_to_a_spec_and_back(agent: Service) -> None:
    two_epics(agent)
    assert move(agent, "VER-001", "SPEC-001").parent == "SPEC-001"
    assert move(agent, "VER-001", "REQ-001").parent == "REQ-001"


@pytest.mark.parametrize(
    ("item_id", "new_parent"),
    [
        ("EPIC-001", "EPIC-002"),
        ("FEAT-001", "FEAT-002"),
        ("REQ-001", "EPIC-002"),
        ("SPEC-001", "FEAT-002"),
        ("VER-001", "FEAT-002"),
        ("SPEC-001", "SPEC-002"),
    ],
)
def test_moving_rejects_invalid_parents(human: Service, item_id: str, new_parent: str) -> None:
    two_epics(human)
    version = human.change_version()
    with pytest.raises(InvalidParentError):
        move(human, item_id, new_parent)
    with pytest.raises(InvalidParentError):
        human.move_impact(item_id, new_parent)
    assert human.change_version() == version


def test_moving_needs_existing_items(human: Service) -> None:
    two_epics(human)
    with pytest.raises(NotFoundError):
        human.move_item("SPEC-099", "REQ-002", "x")
    with pytest.raises(NotFoundError):
        move(human, "SPEC-001", "REQ-099")


def test_moving_to_the_current_parent_does_nothing(human: Service) -> None:
    two_epics(human)
    approve(human, "SPEC-001")
    version = human.change_version()
    assert move(human, "SPEC-001", "REQ-001").status is Status.APPROVED
    assert human.change_version() == version
    impact = human.move_impact("SPEC-001", "REQ-001")
    assert not impact.returns_to_review and impact.would_become_stale == []


def test_a_link_to_the_new_parent_is_dropped(human: Service) -> None:
    two_epics(human)
    human.link_items("SPEC-001", "REQ-002", "satisfies")
    human.link_items("SPEC-001", "REQ-003", "satisfies")
    moved = move(human, "SPEC-001", "REQ-002")
    assert moved.satisfies == ["REQ-003"]  # And no link back to the old parent.
    entry = human.get_activity(item_id="SPEC-001").entries[0]
    assert entry.details["removed_links"] == [{"relation": "satisfies", "to": "REQ-002"}]


def test_a_readonly_service_cannot_move(storage: Storage) -> None:
    two_epics(Service(storage, Actor.HUMAN))
    reader = Service(storage, Actor.AGENT, readonly=True)
    with pytest.raises(ReadonlyModeError):
        move(reader, "SPEC-001", "REQ-002")


@pytest.mark.parametrize(
    ("state", "expected", "propagates"),
    [
        ("draft", Status.DRAFT, False),
        ("proposed", Status.PROPOSED, False),
        ("approved", Status.PROPOSED, True),
        ("implemented", Status.PROPOSED, True),
        ("verified", Status.PROPOSED, True),
        ("stale", Status.PROPOSED, False),
    ],
)
def test_moving_returns_reviewed_items_to_review(
    human: Service, agent: Service, state: str, expected: Status, propagates: bool
) -> None:
    two_epics(human)
    human.create_item(
        ItemType.VERIFICATION, "Child", parent_id="SPEC-001", method=VerificationMethod.AUTOMATED
    )  # VER-002
    human.create_item(
        ItemType.VERIFICATION, "Linked", parent_id="REQ-003", method=VerificationMethod.AUTOMATED
    )  # VER-003
    human.link_items("VER-003", "SPEC-001", "verifies")
    human.create_item(
        ItemType.VERIFICATION, "Draft", parent_id="SPEC-001", method=VerificationMethod.AUTOMATED
    )  # VER-004
    if state != "draft":
        human.propose_item("SPEC-001")
    if state in ("approved", "implemented", "verified", "stale"):
        human.approve_item("SPEC-001")
    if state in ("implemented", "verified"):
        human.mark_implemented("SPEC-001")
    if state == "verified":
        for ver in ("VER-002", "VER-003", "VER-004"):
            run_check(human, ver, VerificationResult.PASS)
    if state == "stale":
        approve(human, "REQ-001")
        human.update_item("REQ-001", {"title": "x"}, human.get_item("REQ-001").revision)
    assert status_of(human, "SPEC-001") is Status(state)
    for ver in ("VER-002", "VER-003"):
        approve_check(human, ver)

    move(agent, "SPEC-001", "REQ-002")

    assert status_of(human, "SPEC-001") is expected
    dependents = {status_of(human, v) for v in ("VER-002", "VER-003")}
    assert dependents == {Status.STALE if propagates else Status.APPROVED}
    # A draft is never staled; in the "verified" case it was approved to report on it.
    draft = Status.STALE if state == "verified" else Status.DRAFT
    assert status_of(human, "VER-004") is draft
    if propagates:
        causes = {
            e.details["caused_by"]
            for e in human.get_activity(item_id="SPEC-001", limit=100).entries
            if e.action == "mark_stale" and e.item_id != "SPEC-001"
        }
        assert causes == {"SPEC-001"}
        for item_id in ("SPEC-001", "VER-002"):
            with pytest.raises(ForbiddenForAgentError):
                agent.approve_item(item_id)


def test_a_moved_verification_loses_its_result(human: Service) -> None:
    two_epics(human)
    run_check(human, "VER-001", VerificationResult.PASS, evidence="ci", run_ref="7")
    moved = move(human, "VER-001", "REQ-002")
    assert moved.status is Status.PROPOSED
    assert (moved.result, moved.evidence, moved.run_ref) == (None, "", None)


def implemented(human: Service, item_id: str) -> None:
    approve(human, item_id)
    human.mark_implemented(item_id)


def test_the_old_parent_is_verified_when_its_pending_verification_leaves(human: Service) -> None:
    two_epics(human)
    human.create_item(
        ItemType.VERIFICATION, "Passing", parent_id="REQ-001", method=VerificationMethod.AUTOMATED
    )  # VER-002
    run_check(human, "VER-002", VerificationResult.PASS)
    implemented(human, "REQ-001")
    move(human, "VER-001", "REQ-003")
    assert status_of(human, "REQ-001") is Status.VERIFIED
    entry = human.get_activity(item_id="REQ-001").entries[0]
    assert (entry.action, entry.actor) == ("derive_status", "system")


def test_the_old_parent_loses_verified_with_its_last_verification(human: Service) -> None:
    verified_req(human)
    human.create_item(ItemType.REQ, "Elsewhere", parent_id="FEAT-001")
    move(human, "VER-001", "REQ-002")
    assert status_of(human, "REQ-001") is Status.IMPLEMENTED


def test_a_parent_still_reached_by_a_link_is_no_longer_proven(
    human: Service, storage: Storage
) -> None:
    verified_req(human)
    human.create_item(ItemType.REQ, "Elsewhere", parent_id="FEAT-001")
    # The service forbids linking to the parent, so this state is seeded directly.
    ver = human.get_item("VER-001")
    ver.verifies = ["REQ-001"]
    storage.save(ver)
    move(human, "VER-001", "REQ-002")
    assert status_of(human, "REQ-001") is Status.IMPLEMENTED


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        (VerificationResult.SKIPPED, Status.IMPLEMENTED),
        (VerificationResult.BLOCKED, Status.IMPLEMENTED),
        (VerificationResult.FAIL, Status.IMPLEMENTED),
        (VerificationResult.PASS, Status.VERIFIED),
    ],
)
def test_a_moved_verification_counts_again_after_a_new_run(
    human: Service, result: VerificationResult, expected: Status
) -> None:
    verified_req(human)
    human.create_item(ItemType.REQ, "Elsewhere", parent_id="FEAT-001")
    human.create_item(  # VER-002
        ItemType.VERIFICATION,
        "Incoming",
        parent_id="REQ-002",
        method=VerificationMethod.AUTOMATED,
    )
    run_check(human, "VER-002", VerificationResult.PASS)
    move(human, "VER-002", "REQ-001")
    assert status_of(human, "REQ-001") is Status.IMPLEMENTED  # Unapproved and never run.
    run_check(human, "VER-002", result)
    assert status_of(human, "REQ-001") is expected


def test_an_implemented_new_parent_is_verified_after_the_new_run(human: Service) -> None:
    two_epics(human)
    implemented(human, "REQ-002")
    run_check(human, "VER-001", VerificationResult.PASS)
    move(human, "VER-001", "REQ-002")
    assert status_of(human, "REQ-002") is Status.IMPLEMENTED
    run_check(human, "VER-001", VerificationResult.PASS)
    assert status_of(human, "REQ-002") is Status.VERIFIED


def test_dropping_a_redundant_link_keeps_counting_the_verification(human: Service) -> None:
    verified_spec(human)  # VER-002 belongs to REQ-002 and verifies SPEC-001.
    move(human, "VER-002", "SPEC-001")
    assert human.get_item("VER-002").verifies == []
    assert status_of(human, "SPEC-001") is Status.IMPLEMENTED
    run_check(human, "VER-002", VerificationResult.PASS)
    assert status_of(human, "SPEC-001") is Status.VERIFIED


def test_moving_a_spec_changes_neither_requirement(human: Service) -> None:
    verified_req(human)
    human.create_item(ItemType.REQ, "Elsewhere", parent_id="FEAT-001")
    implemented(human, "REQ-002")
    human.create_item(
        ItemType.VERIFICATION,
        "Spec check",
        parent_id="SPEC-001",
        method=VerificationMethod.AUTOMATED,
    )
    move(human, "SPEC-001", "REQ-002")
    assert status_of(human, "REQ-001") is Status.VERIFIED
    assert status_of(human, "REQ-002") is Status.IMPLEMENTED


# ------------------------------------------------- move audit and preview


@pytest.mark.parametrize("actor", ["human", "agent"])
def test_a_move_is_logged_before_what_it_causes(human: Service, agent: Service, actor: str) -> None:
    verified_spec(human)
    before = human.change_version()
    mover = human if actor == "human" else agent
    move(mover, "VER-002", "REQ-003")
    new = human.get_activity(limit=human.change_version() - before).entries[::-1]
    assert (new[0].action, new[0].actor, new[0].item_id) == ("move_item", actor, "VER-002")
    assert new[0].details == {
        "from_parent": "REQ-002",
        "to_parent": "REQ-003",
        "from_status": "approved",
        "to_status": "proposed",
        "removed_links": [],
    }


def test_a_move_with_an_old_revision_conflicts(human: Service) -> None:
    two_epics(human)
    old = human.get_item("SPEC-001").revision
    human.move_item("SPEC-001", "REQ-002", old)
    version = human.change_version()
    with pytest.raises(RevisionConflictError) as exc:
        human.move_item("SPEC-001", "REQ-003", old)
    assert exc.value.details["current_revision"] == human.get_item("SPEC-001").revision
    with pytest.raises(RevisionConflictError):
        human.update_item("SPEC-001", {"title": "x"}, old)
    assert human.change_version() == version


def test_the_stale_reason_says_whether_it_was_moved_or_edited(
    human: Service, agent: Service
) -> None:
    two_epics(human)
    human.create_item(
        ItemType.VERIFICATION, "Child", parent_id="SPEC-001", method=VerificationMethod.AUTOMATED
    )  # VER-002
    for item_id in ("SPEC-001", "VER-002"):
        approve(human, item_id)
    move(agent, "SPEC-001", "REQ-002")
    reason = human.stale_reasons()["VER-002"]
    assert (reason.caused_by, reason.change, reason.changed_by) == ("SPEC-001", "move", "agent")

    # A later edit that does not stale it again leaves the reason alone.
    human.update_item("SPEC-001", {"title": "x"}, human.get_item("SPEC-001").revision)
    assert human.stale_reasons()["VER-002"].change == "move"

    human.approve_item("SPEC-001")
    human.approve_item("VER-002")
    human.update_item("SPEC-001", {"title": "y"}, human.get_item("SPEC-001").revision)
    reason = human.stale_reasons()["VER-002"]
    assert (reason.change, reason.changed_by) == ("edit", "human")


def test_move_targets_are_the_other_parents_of_an_allowed_type(human: Service) -> None:
    two_epics(human)
    version = human.change_version()
    assert ids(human.move_targets("FEAT-001")) == ["EPIC-002"]
    assert ids(human.move_targets("SPEC-001")) == ["REQ-002", "REQ-003"]
    assert ids(human.move_targets("VER-001")) == ["REQ-002", "REQ-003", "SPEC-001", "SPEC-002"]
    assert human.move_targets("EPIC-001") == []
    assert human.change_version() == version


@pytest.mark.parametrize(
    ("item_id", "new_parent"),
    [
        ("VER-002", "REQ-003"),
        ("VER-002", "SPEC-001"),
        ("SPEC-001", "REQ-003"),
        ("REQ-002", "FEAT-002"),
    ],
)
def test_the_preview_matches_what_the_move_does(
    human: Service, item_id: str, new_parent: str
) -> None:
    verified_spec(human)
    implemented(human, "REQ-003")
    for ver in ("VER-001", "VER-002"):
        approve_check(human, ver)
    approve(human, "REQ-002")
    before = {i.id: i for i in human.list_items()}
    version = human.change_version()

    impact = human.move_impact(item_id, new_parent)
    assert human.change_version() == version
    move(human, item_id, new_parent)
    after = {i.id: i for i in human.list_items()}

    moved = after[item_id]
    assert impact.status_after_move is moved.status
    assert impact.returns_to_review == (moved.status is not before[item_id].status)
    parents = {change.id: change.to_status for change in impact.parent_changes}
    changed = {i for i in after if i != item_id and after[i].status is not before[i].status}
    assert changed == set(impact.would_become_stale) | set(parents)
    assert all(after[i].status is Status.STALE for i in impact.would_become_stale)
    assert all(after[i].status is status for i, status in parents.items())
    removed = {(link.relation, link.to) for link in impact.removed_links}
    assert removed == {
        (relation, target)
        for relation in ("satisfies", "verifies")
        for target in getattr(before[item_id], relation)
        if target not in getattr(moved, relation)
    }
