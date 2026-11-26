"""Tests for the web API, its security boundary and static hosting."""

from __future__ import annotations

import base64
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from specheap.core.models import Actor, ItemType, Status, VerificationMethod, VerificationResult
from specheap.core.ports import Storage
from specheap.core.service import Service
from specheap.web import create_app, frontend_built
from tests.helpers import approve_check, run_check

TOKEN = "test-token"
CSRF = {"X-CSRF-Token": TOKEN}


@pytest.fixture
def agent(storage: Storage) -> Service:
    return Service(storage, Actor.AGENT)


@pytest.fixture
def static_dir(tmp_path: Path) -> Path:
    directory = tmp_path / "static"
    (directory / "assets").mkdir(parents=True)
    index = "<!doctype html><title>SpecHeap</title>"
    (directory / "index.html").write_text(index, encoding="utf-8")
    (directory / "assets" / "app.js").write_text("console.log('app')", encoding="utf-8")
    return directory


@pytest.fixture
def client(storage: Storage, static_dir: Path) -> TestClient:
    app = create_app(storage, csrf_token=TOKEN, static_dir=static_dir)
    return TestClient(app, base_url="http://localhost", follow_redirects=False)


def seed(agent: Service) -> None:
    """Epic > feature > req (proposed) > spec + verification, plus a req with no spec."""
    epic = agent.create_item(ItemType.EPIC, "Authentication")
    feat = agent.create_item(ItemType.FEATURE, "Login", parent_id=epic.id)
    req = agent.create_item(
        ItemType.REQ, "Lock after failures", parent_id=feat.id, body="WHEN 3 failures, LOCK."
    )
    agent.create_item(ItemType.SPEC, "Counter", parent_id=req.id)
    agent.create_item(
        ItemType.VERIFICATION, "Lockout test", parent_id=req.id, method=VerificationMethod.AUTOMATED
    )
    agent.create_item(ItemType.REQ, "Password reset", parent_id=feat.id)
    agent.propose_item(req.id)


def act(client: TestClient, item_id: str, action: str, headers: dict[str, str] | None = None):
    return client.post(
        f"/api/items/{item_id}/actions/{action}", headers=CSRF if headers is None else headers
    )


# --------------------------------------------------------------------- reading


def test_session_returns_csrf_token(client: TestClient) -> None:
    assert client.get("/api/session").json() == {"csrf_token": TOKEN}


def test_empty_dashboard(client: TestClient) -> None:
    data = client.get("/api/dashboard").json()
    assert data["items"] == []
    assert data["overview"]["total_items"] == 0 and data["overview"]["coverage_percent"] == 100.0


def test_dashboard_contents(client: TestClient, agent: Service) -> None:
    seed(agent)
    data = client.get("/api/dashboard").json()
    assert data["overview"]["total_items"] == 6
    assert [i["id"] for i in data["items"]][:3] == ["EPIC-001", "FEAT-001", "REQ-001"]
    assert data["gaps"]["reqs_without_spec"] == ["REQ-002"]
    assert data["items"][2]["revision"]
    assert {"id", "type", "title", "status", "parent", "body"} <= data["items"][0].keys()


def test_item_detail(client: TestClient, agent: Service) -> None:
    seed(agent)
    data = client.get("/api/items/REQ-001").json()
    assert data["item"]["title"] == "Lock after failures"
    assert [a["id"] for a in data["ancestors"]] == ["EPIC-001", "FEAT-001"]
    assert [c["id"] for c in data["children"]] == ["SPEC-001", "VER-001"]
    assert data["downstream"] == [] and data["targets"] == []
    assert data["actions"] == [
        {"slug": "approve", "label": "Approve", "style": "primary", "needs_input": False},
        {
            "slug": "request-changes",
            "label": "Request changes",
            "style": "secondary",
            "needs_input": True,
        },
    ]


def test_downstream_excludes_direct_children(client: TestClient, agent: Service) -> None:
    seed(agent)
    agent.create_item(
        ItemType.VERIFICATION,
        "Counter test",
        parent_id="SPEC-001",
        method=VerificationMethod.AUTOMATED,
    )
    data = client.get("/api/items/REQ-001").json()
    assert [d["id"] for d in data["downstream"]] == ["VER-002"]


def test_verification_detail_carries_result(client: TestClient, agent: Service) -> None:
    seed(agent)
    run_check(agent, "VER-001", VerificationResult.FAIL, evidence="boom", run_ref="run-7")
    item = client.get("/api/items/VER-001").json()["item"]
    assert (item["result"], item["evidence"], item["run_ref"]) == ("fail", "boom", "run-7")


def test_unknown_and_malformed_items_return_structured_404(client: TestClient) -> None:
    missing = client.get("/api/items/REQ-099")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "NOT_FOUND" and missing.json()["error"]["hint"]
    malformed = client.get("/api/items/nope")
    assert malformed.status_code == 400
    assert malformed.json()["error"]["code"] == "VALIDATION_ERROR"


def test_unknown_api_route_is_json_404(client: TestClient) -> None:
    response = client.get("/api/nothing/here")
    assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (Status.DRAFT, ["propose"]),
        (Status.PROPOSED, ["approve", "request-changes"]),
        (Status.APPROVED, ["implement"]),
    ],
)
def test_available_actions_follow_status(
    client: TestClient, agent: Service, status: Status, expected: list[str]
) -> None:
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    epic = agent.create_item(ItemType.EPIC, "E")
    feat = agent.create_item(ItemType.FEATURE, "F", parent_id=epic.id)
    req = agent.create_item(ItemType.REQ, "R", parent_id=feat.id)
    if status in (Status.PROPOSED, Status.APPROVED):
        agent.propose_item(req.id)
    if status is Status.APPROVED:
        human.approve_item(req.id)
    actions = client.get(f"/api/items/{req.id}").json()["actions"]
    assert [a["slug"] for a in actions] == expected


def test_no_actions_on_approved_epic(client: TestClient, agent: Service) -> None:
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    epic = agent.create_item(ItemType.EPIC, "E")
    agent.propose_item(epic.id)
    human.approve_item(epic.id)
    assert client.get(f"/api/items/{epic.id}").json()["actions"] == []


# ------------------------------------------------ live updates, history, reasons


def make_stale(agent: Service, human: Service) -> None:
    """Approve REQ-001 and SPEC-001, then edit the requirement so the spec turns stale."""
    for item_id in ("REQ-001", "SPEC-001"):
        if agent.get_item(item_id).status is Status.DRAFT:
            agent.propose_item(item_id)
        human.approve_item(item_id)
    agent.update_item("REQ-001", {"title": "Changed"}, human.get_item("REQ-001").revision)


def test_changes_version_moves_with_every_change(client: TestClient, agent: Service) -> None:
    first = client.get("/api/changes").json()["version"]
    assert client.get("/api/changes").json()["version"] == first  # Reads do not move it.
    agent.create_item(ItemType.EPIC, "New")
    assert client.get("/api/changes").json()["version"] > first


def test_dashboard_carries_the_version_and_stale_reasons(
    client: TestClient, agent: Service
) -> None:
    seed(agent)
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    make_stale(agent, human)
    data = client.get("/api/dashboard").json()
    assert data["version"] == client.get("/api/changes").json()["version"]
    reason = data["stale_reasons"]["SPEC-001"]  # What the review queue shows.
    assert reason["kind"] == "upstream_change" and reason["caused_by"] == "REQ-001"
    assert reason["changed_by"] == "agent"
    # Only SPEC-001 was reviewed; VER-001 is still a draft and drafts are never staled.
    assert set(data["stale_reasons"]) == {"SPEC-001"}


def test_item_detail_includes_history_and_the_stale_reason(
    client: TestClient, agent: Service
) -> None:
    seed(agent)
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    make_stale(agent, human)

    spec = client.get("/api/items/SPEC-001").json()
    assert spec["stale_reason"]["caused_by"] == "REQ-001"
    assert spec["history"]["entries"][0]["action"] == "mark_stale"

    req = client.get("/api/items/REQ-001").json()
    assert req["stale_reason"] is None
    actions = [(e["item_id"], e["action"]) for e in req["history"]["entries"]]
    assert ("SPEC-001", "mark_stale") in actions  # What the requirement caused.
    assert req["history"]["total"] >= len(req["history"]["entries"])


def test_activity_endpoint_filters_and_pages(client: TestClient, agent: Service) -> None:
    seed(agent)
    everything = client.get("/api/activity").json()
    assert everything["total"] > 5 and everything["entries"][0]["action"] == "propose_item"

    page = client.get("/api/activity", params={"limit": 2, "offset": 1}).json()
    assert len(page["entries"]) == 2 and page["total"] == everything["total"]
    assert page["entries"] == everything["entries"][1:3]

    only_req = client.get("/api/activity", params={"item_id": "REQ-001"}).json()
    assert {e["item_id"] for e in only_req["entries"]} == {"REQ-001"}
    assert client.get("/api/activity", params={"actor": "human"}).json()["entries"] == []


@pytest.mark.parametrize(
    "params",
    [{"actor": "robot"}, {"limit": "0"}, {"limit": "abc"}, {"limit": "9999"}, {"offset": "-1"}],
)
def test_activity_endpoint_rejects_bad_parameters(
    client: TestClient, params: dict[str, str]
) -> None:
    response = client.get("/api/activity", params=params)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_next_work_endpoint(client: TestClient, agent: Service) -> None:
    seed(agent)
    assert client.get("/api/next-work").json() == {"items": []}
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    human.approve_item("REQ-001")
    items = client.get("/api/next-work").json()["items"]
    assert [i["id"] for i in items] == ["REQ-001"] and items[0]["revision"]
    assert client.get("/api/next-work", params={"limit": "0"}).status_code == 400


# ------------------------------------------------------------ authoring (phase 2)


def post(client: TestClient, path: str, payload: object, *, headers: dict[str, str] | None = None):
    return client.post(path, json=payload, headers=CSRF if headers is None else headers)


def test_create_an_item_under_a_parent(client: TestClient, agent: Service) -> None:
    seed(agent)
    response = post(
        client,
        "/api/items",
        {"type": "spec", "parent_id": "REQ-002", "title": "Reset flow", "body": "Email token."},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["item"]["id"] == "SPEC-002" and body["item"]["status"] == "draft"
    assert body["item"]["parent"] == "REQ-002" and body["item"]["body"] == "Email token."
    assert agent.get_item("SPEC-002").title == "Reset flow"
    assert agent.get_activity(item_id="SPEC-002").entries[0].actor == "human"


def test_create_an_epic_without_a_parent(client: TestClient, agent: Service) -> None:
    response = post(client, "/api/items", {"type": "epic", "title": "Billing"})
    assert response.status_code == 201
    item = response.json()["item"]
    assert (item["id"], item["status"], item["parent"]) == ("EPIC-001", "draft", None)
    assert agent.get_activity(item_id="EPIC-001").entries[0].actor == "human"


def test_an_epic_cannot_be_given_a_parent(client: TestClient, agent: Service) -> None:
    seed(agent)
    before = len(agent.list_items())
    response = post(
        client, "/api/items", {"type": "epic", "title": "Billing", "parent_id": "EPIC-001"}
    )
    assert (response.status_code, response.json()["error"]["code"]) == (409, "INVALID_PARENT")
    assert len(agent.list_items()) == before


@pytest.mark.parametrize(
    ("payload", "code", "status"),
    [
        ({"type": "banana", "title": "x"}, "VALIDATION_ERROR", 400),
        ({"title": "x"}, "VALIDATION_ERROR", 400),
        ({"type": "req", "title": "", "parent_id": "FEAT-001"}, "VALIDATION_ERROR", 400),
        ({"type": "req", "title": "x"}, "INVALID_PARENT", 409),  # A requirement needs a parent.
        ({"type": "req", "title": "x", "parent_id": "EPIC-001"}, "INVALID_PARENT", 409),
        ({"type": "req", "title": "x", "parent_id": "FEAT-099"}, "NOT_FOUND", 404),
        ({"type": "epic", "title": "x" * 201}, "VALIDATION_ERROR", 400),
        ({"type": "epic", "title": "x", "body": "y" * 100_001}, "VALIDATION_ERROR", 400),
        ({"type": "epic", "title": 5}, "VALIDATION_ERROR", 400),
    ],
)
def test_create_rejects_bad_input(
    client: TestClient, agent: Service, payload: dict[str, object], code: str, status: int
) -> None:
    seed(agent)
    before = len(agent.list_items())
    response = post(client, "/api/items", payload)
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert len(agent.list_items()) == before


def test_edit_title_and_body_with_the_current_revision(client: TestClient, agent: Service) -> None:
    seed(agent)
    revision = agent.get_item("REQ-002").revision
    response = client.patch(
        "/api/items/REQ-002",
        json={"expected_revision": revision, "title": "Password reset v2", "body": "New body"},
        headers=CSRF,
    )
    assert response.status_code == 200
    item = response.json()["item"]
    assert item["title"] == "Password reset v2" and item["body"] == "New body"
    assert item["revision"] != revision
    assert agent.get_activity(item_id="REQ-002").entries[0].details["fields"] == ["body", "title"]


def test_editing_a_reviewed_item_returns_it_to_review_and_stales_dependents(
    client: TestClient, agent: Service
) -> None:
    seed(agent)
    human = Service(agent._storage, Actor.HUMAN)  # noqa: SLF001
    for item_id in ("REQ-001", "SPEC-001"):
        if agent.get_item(item_id).status is Status.DRAFT:
            agent.propose_item(item_id)
        human.approve_item(item_id)

    impact = client.get("/api/items/REQ-001/impact").json()
    assert impact == {
        "item_id": "REQ-001",
        "status_after_edit": "proposed",
        "returns_to_review": True,
        "would_become_stale": ["SPEC-001"],
        "clears_results": [],
    }
    revision = agent.get_item("REQ-001").revision
    client.patch(
        "/api/items/REQ-001", json={"expected_revision": revision, "title": "Changed"}, headers=CSRF
    )
    assert agent.get_item("REQ-001").status is Status.PROPOSED
    assert agent.get_item("SPEC-001").status is Status.STALE  # Exactly what the preview said.


def test_a_stale_revision_is_a_409_with_the_current_one(client: TestClient, agent: Service) -> None:
    seed(agent)
    old = agent.get_item("REQ-002").revision
    agent.update_item("REQ-002", {"title": "Edited elsewhere"}, old)
    response = client.patch(
        "/api/items/REQ-002", json={"expected_revision": old, "title": "Mine"}, headers=CSRF
    )
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "REVISION_CONFLICT"
    assert error["details"]["current_revision"] == agent.get_item("REQ-002").revision
    assert agent.get_item("REQ-002").title == "Edited elsewhere"


@pytest.mark.parametrize(
    "payload",
    [{}, {"expected_revision": "abc"}, {"title": "no revision"}, {"expected_revision": 5}],
)
def test_edit_requires_a_revision_and_something_to_change(
    client: TestClient, agent: Service, payload: dict[str, object]
) -> None:
    seed(agent)
    response = client.patch("/api/items/REQ-002", json=payload, headers=CSRF)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_edit_cannot_change_managed_fields(client: TestClient, agent: Service) -> None:
    seed(agent)
    revision = agent.get_item("REQ-002").revision
    response = client.patch(
        "/api/items/REQ-002",
        json={"expected_revision": revision, "status": "approved", "parent": "FEAT-009"},
        headers=CSRF,
    )
    assert response.status_code == 400  # Only title and body are accepted; the rest is ignored.
    assert agent.get_item("REQ-002").status is Status.DRAFT


def test_report_a_verification_result(client: TestClient, agent: Service) -> None:
    seed(agent)
    approve_check(agent, "VER-001")
    response = post(
        client,
        "/api/items/VER-001/result",
        {"result": "pass", "evidence": "Checked by hand on staging.", "run_ref": "manual-1"},
    )
    assert response.status_code == 200
    item = response.json()["item"]
    assert (item["result"], item["evidence"], item["run_ref"]) == (
        "pass",
        "Checked by hand on staging.",
        "manual-1",
    )
    assert agent.get_activity(item_id="VER-001").entries[0].actor == "human"


@pytest.mark.parametrize(
    ("path", "payload", "status"),
    [
        ("/api/items/VER-001/result", {"result": "maybe"}, 400),
        ("/api/items/VER-001/result", {}, 400),
        ("/api/items/VER-001/result", {"result": "pass", "evidence": "x" * 20_001}, 400),
        ("/api/items/REQ-001/result", {"result": "pass"}, 400),  # Not a verification.
        ("/api/items/VER-099/result", {"result": "pass"}, 404),
    ],
)
def test_report_result_rejects_bad_input(
    client: TestClient, agent: Service, path: str, payload: dict[str, object], status: int
) -> None:
    seed(agent)
    assert post(client, path, payload).status_code == status
    assert agent.get_item("VER-001").result is None


def test_request_changes_sends_the_proposal_back_with_the_comment(
    client: TestClient, agent: Service
) -> None:
    seed(agent)  # REQ-001 is proposed.
    response = post(client, "/api/items/REQ-001/request-changes", {"comment": "Add a timeout."})
    assert response.status_code == 200
    body = response.json()
    assert body["item"]["status"] == "draft"
    assert [a["slug"] for a in body["actions"]] == ["propose"]
    latest = body["history"]["entries"][0]
    assert latest["action"] == "request_changes"
    assert latest["details"]["comment"] == "Add a timeout."


@pytest.mark.parametrize(
    ("item_id", "payload", "status"),
    [
        ("REQ-001", {}, 400),
        ("REQ-001", {"comment": "   "}, 400),
        ("REQ-001", {"comment": "x" * 2001}, 400),
        ("REQ-002", {"comment": "It is a draft."}, 409),  # Only proposals can be sent back.
        ("REQ-099", {"comment": "Missing."}, 404),
    ],
)
def test_request_changes_rejects_bad_input(
    client: TestClient, agent: Service, item_id: str, payload: dict[str, object], status: int
) -> None:
    seed(agent)
    response = post(client, f"/api/items/{item_id}/request-changes", payload)
    assert response.status_code == status
    assert agent.get_item("REQ-001").status is Status.PROPOSED


def test_the_generic_action_endpoint_does_not_accept_request_changes(
    client: TestClient, agent: Service
) -> None:
    seed(agent)
    assert act(client, "REQ-001", "request-changes").status_code == 404
    assert agent.get_item("REQ-001").status is Status.PROPOSED


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("POST", "/api/items", {"type": "epic", "title": "x"}),
        ("PATCH", "/api/items/REQ-002", {"expected_revision": "x", "title": "x"}),
        ("POST", "/api/items/VER-001/result", {"result": "pass"}),
        ("POST", "/api/items/REQ-001/request-changes", {"comment": "x"}),
    ],
)
def test_every_new_write_endpoint_requires_the_csrf_token(
    client: TestClient, agent: Service, method: str, path: str, payload: dict[str, object]
) -> None:
    seed(agent)
    before = agent.change_version()
    for headers in ({}, {"X-CSRF-Token": "wrong"}):
        response = client.request(method, path, json=payload, headers=headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "CSRF_INVALID"
    assert agent.change_version() == before  # Nothing was written.


def test_bodies_must_be_json_objects(client: TestClient, agent: Service) -> None:
    seed(agent)
    for content in (b"not json", b"[]", b'"text"', b""):
        response = client.post(
            "/api/items", content=content, headers={**CSRF, "Content-Type": "application/json"}
        )
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_write_endpoints_reject_foreign_hosts(
    storage: Storage, agent: Service, static_dir: Path
) -> None:
    seed(agent)
    app = create_app(storage, csrf_token=TOKEN, static_dir=static_dir)
    rebinding = TestClient(app, base_url="http://evil.example", follow_redirects=False)
    response = rebinding.post("/api/items", json={"type": "epic", "title": "x"}, headers=CSRF)
    assert response.status_code == 400
    assert agent.get_item("EPIC-001").title == "Authentication"  # No new epic.
    assert len(agent.list_items(item_type=ItemType.EPIC)) == 1


# --------------------------------------------------------------------- actions


def test_human_approves_and_response_reflects_new_state(client: TestClient, agent: Service) -> None:
    seed(agent)
    response = act(client, "REQ-001", "approve")
    assert response.status_code == 200
    body = response.json()
    assert body["item"]["status"] == "approved"
    assert [a["slug"] for a in body["actions"]] == ["implement"]
    assert agent.get_item("REQ-001").status is Status.APPROVED


def test_full_lifecycle(client: TestClient, agent: Service) -> None:
    seed(agent)
    for action in ("propose", "approve", "implement"):
        assert act(client, "REQ-002", action).status_code == 200
    assert agent.get_item("REQ-002").status is Status.IMPLEMENTED


def test_invalid_transition_is_a_409_and_changes_nothing(
    client: TestClient, agent: Service
) -> None:
    seed(agent)  # REQ-002 is still a draft.
    response = act(client, "REQ-002", "approve")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "INVALID_TRANSITION"
    assert agent.get_item("REQ-002").status is Status.DRAFT


def test_unknown_action_and_unknown_item(client: TestClient, agent: Service) -> None:
    seed(agent)
    assert act(client, "REQ-001", "delete").status_code == 404
    assert act(client, "REQ-001", "delete").json()["error"]["code"] == "UNKNOWN_ACTION"
    assert act(client, "REQ-099", "approve").status_code == 404


def test_get_cannot_trigger_actions(client: TestClient, agent: Service) -> None:
    seed(agent)
    assert client.get("/api/items/REQ-001/actions/approve").status_code in (404, 405)
    assert agent.get_item("REQ-001").status is Status.PROPOSED


# -------------------------------------------------------------------- security


@pytest.mark.parametrize("headers", [{}, {"X-CSRF-Token": "wrong"}, {"X-CSRF-Token": ""}])
def test_actions_require_the_csrf_token(
    client: TestClient, agent: Service, headers: dict[str, str]
) -> None:
    seed(agent)
    response = act(client, "REQ-001", "approve", headers=headers)
    assert response.status_code == 403 and response.json()["error"]["code"] == "CSRF_INVALID"
    assert agent.get_item("REQ-001").status is Status.PROPOSED


def test_form_posts_without_the_header_cannot_approve(client: TestClient, agent: Service) -> None:
    """A classic cross-site form submission cannot set custom headers."""
    seed(agent)
    response = client.post("/api/items/REQ-001/actions/approve", data={"csrf_token": TOKEN})
    assert response.status_code == 403
    assert agent.get_item("REQ-001").status is Status.PROPOSED


def test_foreign_host_header_is_rejected(
    storage: Storage, agent: Service, static_dir: Path
) -> None:
    seed(agent)
    app = create_app(storage, csrf_token=TOKEN, static_dir=static_dir)
    rebinding = TestClient(app, base_url="http://evil.example", follow_redirects=False)
    assert rebinding.get("/api/dashboard").status_code == 400
    assert rebinding.post("/api/items/REQ-001/actions/approve", headers=CSRF).status_code == 400
    assert agent.get_item("REQ-001").status is Status.PROPOSED


def test_extra_allowed_hosts_are_honoured(storage: Storage, static_dir: Path) -> None:
    app = create_app(storage, allowed_hosts=["specs.internal"], static_dir=static_dir)
    allowed = TestClient(app, base_url="http://specs.internal:8765")
    assert allowed.get("/api/session").status_code == 200
    assert TestClient(app, base_url="http://localhost").get("/api/session").status_code == 400


def test_security_headers(client: TestClient) -> None:
    headers = client.get("/api/dashboard").headers
    csp = headers["content-security-policy"]
    assert "frame-ancestors 'none'" in csp and "script-src 'self'" in csp
    assert "unsafe-eval" not in csp and "script-src 'self' 'unsafe-inline'" not in csp
    assert headers["x-frame-options"] == "DENY"
    assert headers["x-content-type-options"] == "nosniff"


def test_random_csrf_token_differs_per_app(storage: Storage, static_dir: Path) -> None:
    def token() -> str:
        app = create_app(storage, static_dir=static_dir)
        return TestClient(app, base_url="http://localhost").get("/api/session").json()["csrf_token"]

    first, second = token(), token()
    assert first != second and len(first) >= 32


# --------------------------------------------------------------- static hosting


def test_serves_index_and_assets(client: TestClient) -> None:
    assert "<title>SpecHeap</title>" in client.get("/").text
    assert "console.log" in client.get("/assets/app.js").text


def test_client_side_routes_fall_back_to_index(client: TestClient) -> None:
    response = client.get("/items/REQ-001")
    assert response.status_code == 200 and "<title>SpecHeap</title>" in response.text
    assert response.headers["cache-control"] == "no-cache"


def test_static_hosting_blocks_path_traversal(
    storage: Storage, static_dir: Path, tmp_path: Path
) -> None:
    (tmp_path / "secret.txt").write_text("TOP SECRET", encoding="utf-8")
    app = create_app(storage, static_dir=static_dir)
    client = TestClient(app, base_url="http://localhost")
    for path in ("/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"):
        assert "TOP SECRET" not in client.get(path).text


def test_missing_frontend_explains_how_to_build_it(storage: Storage, tmp_path: Path) -> None:
    empty = tmp_path / "nothing"
    assert not frontend_built(empty)
    client = TestClient(create_app(storage, static_dir=empty), base_url="http://localhost")
    response = client.get("/")
    assert response.status_code == 503 and "npm run build" in response.text
    assert client.get("/api/session").status_code == 200  # The API still works.


# ------------------------------------------------------------ links and moves


def delete(client: TestClient, path: str, *, headers: dict[str, str] | None = None):
    return client.delete(path, headers=CSRF if headers is None else headers)


@pytest.mark.parametrize(
    ("source", "relation", "target"),
    [("SPEC-001", "satisfies", "REQ-002"), ("VER-001", "verifies", "REQ-002")],
)
def test_add_and_remove_a_link(
    client: TestClient, agent: Service, source: str, relation: str, target: str
) -> None:
    seed(agent)
    added = post(client, f"/api/items/{source}/links", {"relation": relation, "target_id": target})
    assert added.status_code == 200
    assert added.json()["item"][relation] == [target]
    assert [t["id"] for t in added.json()["targets"]] == [target]
    assert agent.get_activity(item_id=source).entries[0].actor == "human"

    version = agent.change_version()
    again = post(client, f"/api/items/{source}/links", {"relation": relation, "target_id": target})
    assert again.status_code == 200 and agent.change_version() == version

    removed = delete(client, f"/api/items/{source}/links/{relation}/{target}")
    assert removed.status_code == 200 and removed.json()["targets"] == []
    entry = agent.get_activity(item_id=source).entries[0]
    assert (entry.action, entry.actor) == ("unlink_items", "human")


@pytest.mark.parametrize(
    ("source", "payload", "code", "status"),
    [
        ("SPEC-001", [], "VALIDATION_ERROR", 400),
        ("SPEC-001", {"target_id": "REQ-002"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"relation": "satisfies"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"relation": "blocks", "target_id": "REQ-002"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"relation": "satisfies", "target_id": "EPIC-001"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"relation": "satisfies", "target_id": "REQ-001"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"relation": "satisfies", "target_id": "REQ-099"}, "NOT_FOUND", 404),
        ("SPEC-099", {"relation": "satisfies", "target_id": "REQ-002"}, "NOT_FOUND", 404),
    ],
)
def test_add_link_rejects_bad_input(
    client: TestClient, agent: Service, source: str, payload: object, code: str, status: int
) -> None:
    seed(agent)
    version = agent.change_version()
    response = post(client, f"/api/items/{source}/links", payload)
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert agent.change_version() == version


@pytest.mark.parametrize(
    ("path", "code", "status"),
    [
        ("SPEC-001/links/satisfies/REQ-002", "NOT_FOUND", 404),
        ("SPEC-099/links/satisfies/REQ-002", "NOT_FOUND", 404),
        ("SPEC-001/links/satisfies/REQ-099", "NOT_FOUND", 404),
        ("SPEC-001/links/blocks/REQ-002", "VALIDATION_ERROR", 400),
    ],
)
def test_remove_link_errors(
    client: TestClient, agent: Service, path: str, code: str, status: int
) -> None:
    seed(agent)
    version = agent.change_version()
    response = delete(client, f"/api/items/{path}")
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert agent.change_version() == version


@pytest.mark.parametrize("headers", [{}, {"X-CSRF-Token": "wrong"}])
def test_link_and_move_writes_need_the_csrf_token(
    client: TestClient, agent: Service, headers: dict[str, str]
) -> None:
    seed(agent)
    agent.link_items("SPEC-001", "REQ-002", "satisfies")
    version = agent.change_version()
    revision = agent.get_item("SPEC-001").revision
    responses = [
        post(
            client,
            "/api/items/VER-001/links",
            {"relation": "verifies", "target_id": "REQ-002"},
            headers=headers,
        ),
        delete(client, "/api/items/SPEC-001/links/satisfies/REQ-002", headers=headers),
        post(
            client,
            "/api/items/SPEC-001/move",
            {"parent_id": "REQ-002", "expected_revision": revision},
            headers=headers,
        ),
    ]
    assert {(r.status_code, r.json()["error"]["code"]) for r in responses} == {
        (403, "CSRF_INVALID")
    }
    assert agent.change_version() == version


@pytest.mark.parametrize("method", ["DELETE", "PATCH"])
def test_unknown_api_paths_are_json_404_for_every_verb(client: TestClient, method: str) -> None:
    response = client.request(method, "/api/nothing/here", headers=CSRF)
    assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"


def test_link_targets_endpoint(client: TestClient, agent: Service) -> None:
    seed(agent)
    response = client.get("/api/items/SPEC-001/link-targets", params={"relation": "satisfies"})
    assert response.status_code == 200
    assert [i["id"] for i in response.json()["items"]] == ["REQ-002"]
    for item_id, params, status in [
        ("SPEC-001", {}, 400),
        ("SPEC-001", {"relation": "blocks"}, 400),
        ("REQ-001", {"relation": "satisfies"}, 400),
        ("SPEC-099", {"relation": "satisfies"}, 404),
    ]:
        failed = client.get(f"/api/items/{item_id}/link-targets", params=params)
        assert failed.status_code == status


def test_move_preview_and_move(client: TestClient, agent: Service) -> None:
    seed(agent)
    targets = client.get("/api/items/SPEC-001/move-targets").json()["items"]
    assert [i["id"] for i in targets] == ["REQ-002"]

    version = agent.change_version()
    impact = client.get("/api/items/SPEC-001/move-impact", params={"parent_id": "REQ-002"})
    assert impact.status_code == 200
    assert impact.json() == {
        "item_id": "SPEC-001",
        "from_parent": "REQ-001",
        "to_parent": "REQ-002",
        "status_after_move": "draft",
        "returns_to_review": False,
        "would_become_stale": [],
        "removed_links": [],
        "parent_changes": [],
        "clears_results": [],
    }
    assert agent.change_version() == version

    revision = agent.get_item("SPEC-001").revision
    moved = post(
        client,
        "/api/items/SPEC-001/move",
        {"parent_id": "REQ-002", "expected_revision": revision},
    )
    assert moved.status_code == 200 and moved.json()["item"]["parent"] == "REQ-002"
    assert agent.get_activity(item_id="SPEC-001").entries[0].actor == "human"


OLD = {"expected_revision": "old"}


@pytest.mark.parametrize(
    ("item_id", "payload", "code", "status"),
    [
        ("SPEC-001", {"expected_revision": "now"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"parent_id": "REQ-002"}, "VALIDATION_ERROR", 400),
        ("SPEC-001", {"parent_id": "REQ-002"} | OLD, "REVISION_CONFLICT", 409),
        ("SPEC-001", {"parent_id": "FEAT-001", "expected_revision": "now"}, "INVALID_PARENT", 409),
        ("SPEC-001", {"parent_id": "REQ-099", "expected_revision": "now"}, "NOT_FOUND", 404),
        ("SPEC-099", {"parent_id": "REQ-002", "expected_revision": "now"}, "NOT_FOUND", 404),
    ],
)
def test_move_errors(
    client: TestClient,
    agent: Service,
    item_id: str,
    payload: dict[str, str],
    code: str,
    status: int,
) -> None:
    seed(agent)
    if payload.get("expected_revision") == "now" and item_id == "SPEC-001":
        payload = {**payload, "expected_revision": agent.get_item(item_id).revision}
    version = agent.change_version()
    response = post(client, f"/api/items/{item_id}/move", payload)
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert agent.change_version() == version


def test_move_impact_errors(client: TestClient, agent: Service) -> None:
    seed(agent)
    for item_id, params, status in [
        ("SPEC-001", {}, 400),
        ("SPEC-001", {"parent_id": "FEAT-001"}, 409),
        ("SPEC-001", {"parent_id": "REQ-099"}, 404),
        ("SPEC-099", {"parent_id": "REQ-002"}, 404),
    ]:
        response = client.get(f"/api/items/{item_id}/move-impact", params=params)
        assert response.status_code == status
    assert client.get("/api/items/SPEC-099/move-targets").status_code == 404


# ------------------------------------------------------- test cases, evidence


def encoded(name: str, data: bytes) -> dict[str, str]:
    return {"name": name, "content_base64": base64.b64encode(data).decode("ascii")}


def test_create_and_edit_carry_the_method(client: TestClient, agent: Service) -> None:
    seed(agent)
    created = post(
        client,
        "/api/items",
        {"type": "verification", "parent_id": "REQ-001", "title": "M", "method": "manual"},
    )
    assert created.status_code == 201 and created.json()["item"]["method"] == "manual"
    item = created.json()["item"]
    edited = client.patch(
        f"/api/items/{item['id']}",
        json={"expected_revision": item["revision"], "method": "automated"},
        headers=CSRF,
    )
    assert edited.json()["item"]["method"] == "automated"
    for payload in (
        {"type": "verification", "parent_id": "REQ-001", "title": "none"},
        {"type": "verification", "parent_id": "REQ-001", "title": "bad", "method": "magic"},
    ):
        assert post(client, "/api/items", payload).status_code == 400


@pytest.mark.parametrize(
    ("name", "data", "media_type", "disposition"),
    [
        ("shot.png", b"\x89PNG\r\n\x1a\nrest", "image/png", "inline"),
        ("report.pdf", b"%PDF-1.7", "application/pdf", "attachment"),
        ("page.html", b"<script>alert(1)</script>", "text/plain; charset=utf-8", "attachment"),
    ],
)
def test_evidence_is_served_as_inert_content(
    client: TestClient,
    agent: Service,
    name: str,
    data: bytes,
    media_type: str,
    disposition: str,
) -> None:
    seed(agent)
    approve_check(agent, "VER-001")
    response = post(
        client,
        "/api/items/VER-001/result",
        {"result": "blocked", "evidence": "why", "attachments": [encoded(name, data)]},
    )
    assert response.status_code == 200
    (found,) = response.json()["attachments"]
    assert "data" not in found
    assert response.json()["history"]["entries"][0]["attachments"][0]["id"] == found["id"]

    served = client.get(f"/api/attachments/{found['id']}")
    assert served.status_code == 200 and served.content == data
    assert served.headers["content-type"] == media_type
    assert served.headers["content-disposition"].startswith(f"{disposition}; filename")
    assert served.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert served.headers["x-content-type-options"] == "nosniff"
    foreign = client.get(f"/api/attachments/{found['id']}", headers={"Host": "evil.example"})
    assert foreign.status_code == 400


def test_unknown_attachment_is_a_404(client: TestClient) -> None:
    response = client.get("/api/attachments/nope")
    assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"


def test_request_changes_accepts_evidence(client: TestClient, agent: Service) -> None:
    seed(agent)
    agent.propose_item("VER-001")
    response = post(
        client,
        "/api/items/VER-001/request-changes",
        {"comment": "Wrong", "attachments": [encoded("a.txt", b"log")]},
    )
    assert response.status_code == 200 and len(response.json()["attachments"]) == 1


@pytest.mark.parametrize(
    "attachments",
    [
        "no",
        [{"name": "a"}],
        [{"name": "a", "content_base64": "***"}],
        [encoded("x.exe", b"MZ\x00")],
        [encoded(f"{n}.txt", b"x") for n in range(6)],
    ],
)
def test_bad_attachments_change_nothing(
    client: TestClient, agent: Service, attachments: object
) -> None:
    seed(agent)
    approve_check(agent, "VER-001")
    version = agent.change_version()
    response = post(
        client, "/api/items/VER-001/result", {"result": "pass", "attachments": attachments}
    )
    assert (response.status_code, response.json()["error"]["code"]) == (400, "VALIDATION_ERROR")
    assert agent.change_version() == version


def test_a_huge_request_is_a_413(client: TestClient, agent: Service) -> None:
    seed(agent)
    response = client.post(
        "/api/items/VER-001/result",
        content=b"x" * (40 * 1024 * 1024 + 1),
        headers={**CSRF, "Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "REQUEST_TOO_LARGE"


@pytest.mark.parametrize(
    ("payload", "status"),
    [({"result": "blocked"}, 400), ({"result": "fail", "evidence": "  "}, 400)],
)
def test_rejections_need_evidence_over_http(
    client: TestClient, agent: Service, payload: dict[str, str], status: int
) -> None:
    seed(agent)
    approve_check(agent, "VER-001")
    assert post(client, "/api/items/VER-001/result", payload).status_code == status


def test_reporting_on_an_unapproved_verification_is_a_409(
    client: TestClient, agent: Service
) -> None:
    seed(agent)
    response = post(client, "/api/items/VER-001/result", {"result": "pass"})
    assert (response.status_code, response.json()["error"]["code"]) == (409, "INVALID_TRANSITION")
