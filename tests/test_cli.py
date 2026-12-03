"""Tests for the command line interface."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from specheap.cli import main
from specheap.core.models import Actor, ItemType, Status
from specheap.core.service import Service
from specheap.storage import SQLiteStorage, project_database_path


def open_db(root: Path) -> SQLiteStorage:
    return SQLiteStorage.for_project(root)


def test_commands_require_init(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["gaps", "--root", str(tmp_path)]) == 2
    assert "specheap init" in capsys.readouterr().err


def test_init_creates_the_database_and_is_idempotent(tmp_path: Path) -> None:
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert project_database_path(tmp_path).is_file()
    storage = open_db(tmp_path)
    Service(storage, Actor.AGENT).create_item(ItemType.EPIC, "Keep me")
    storage.close()

    assert main(["init", "--root", str(tmp_path)]) == 0  # Does not wipe anything.
    storage = open_db(tmp_path)
    try:
        assert [i.title for i in storage.all()] == ["Keep me"]
    finally:
        storage.close()


def test_init_creates_an_mcp_config_agents_can_use(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["init", "--root", str(tmp_path)]) == 0
    config = json.loads((tmp_path / ".mcp.json").read_text(encoding="utf-8"))
    assert config == {
        "mcpServers": {"specheap": {"command": "specheap", "args": ["mcp", "--root", "."]}}
    }
    output = capsys.readouterr().out
    assert "no port" in output  # MCP is stdio; the UI port is not an MCP endpoint.


def test_init_warns_when_an_existing_mcp_config_lacks_specheap(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    mine = '{"mcpServers": {"other": {"command": "x"}}}\n'
    (tmp_path / ".mcp.json").write_text(mine, encoding="utf-8")
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert (tmp_path / ".mcp.json").read_text(encoding="utf-8") == mine  # Never overwritten.
    captured = capsys.readouterr()
    assert "warning" in captured.err and "no 'specheap' server" in captured.err
    assert '"specheap"' in captured.err  # It shows what to add.
    assert main(["init", "--root", str(tmp_path)]) == 0  # And running it again is harmless.
    assert (tmp_path / ".mcp.json").read_text(encoding="utf-8") == mine


def test_init_warns_about_an_unreadable_mcp_config(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    for broken in ("{not json", "[]", "null", '{"mcpServers": []}'):
        (tmp_path / ".mcp.json").write_text(broken, encoding="utf-8")
        assert main(["init", "--root", str(tmp_path)]) == 0
        assert "warning" in capsys.readouterr().err, broken
        assert (tmp_path / ".mcp.json").read_text(encoding="utf-8") == broken


def test_init_is_quiet_when_the_mcp_config_already_has_specheap(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["init", "--root", str(tmp_path)]) == 0
    capsys.readouterr()
    assert main(["init", "--root", str(tmp_path)]) == 0
    captured = capsys.readouterr()
    assert "already declares the specheap server" in captured.out
    assert captured.err == ""


def test_serve_starts_uvicorn_on_loopback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    import uvicorn

    calls: list[dict[str, object]] = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kwargs: calls.append(kwargs))
    main(["init", "--root", str(tmp_path)])

    assert main(["serve", "--root", str(tmp_path), "--port", "9999"]) == 0
    assert calls[0]["host"] == "127.0.0.1" and calls[0]["port"] == 9999
    assert "without authentication" not in capsys.readouterr().err


def test_serve_warns_when_exposed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    import uvicorn

    monkeypatch.setattr(uvicorn, "run", lambda app, **kwargs: None)
    main(["init", "--root", str(tmp_path)])
    main(["serve", "--root", str(tmp_path), "--host", "0.0.0.0"])
    assert "without authentication" in capsys.readouterr().err


def test_approve_flow_and_errors(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    main(["init", "--root", str(tmp_path)])
    storage = open_db(tmp_path)
    agent = Service(storage, Actor.AGENT)
    epic = agent.create_item(ItemType.EPIC, "Auth")

    assert main(["approve", epic.id, "--root", str(tmp_path)]) == 1
    assert "INVALID_TRANSITION" in capsys.readouterr().err  # still a draft

    agent.propose_item(epic.id)
    assert main(["approve", epic.id, "--root", str(tmp_path)]) == 0
    assert agent.get_item(epic.id).status is Status.APPROVED
    storage.close()

    assert main(["approve", "EPIC-099", "--root", str(tmp_path)]) == 1
    assert "NOT_FOUND" in capsys.readouterr().err


def test_gaps_output_and_exit_code(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    main(["init", "--root", str(tmp_path)])
    assert main(["gaps", "--root", str(tmp_path)]) == 0
    storage = open_db(tmp_path)
    service = Service(storage, Actor.HUMAN)
    epic = service.create_item(ItemType.EPIC, "E")
    feat = service.create_item(ItemType.FEATURE, "F", parent_id=epic.id)
    service.create_item(ItemType.REQ, "R", parent_id=feat.id)
    storage.close()
    capsys.readouterr()
    assert main(["gaps", "--root", str(tmp_path)]) == 1
    out = capsys.readouterr().out
    assert "reqs without spec: REQ-001" in out and "2 gap(s)." in out
