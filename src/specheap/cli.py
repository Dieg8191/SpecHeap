"""Command line interface.

Humans use it to initialize a workspace, approve items and inspect gaps; ``specheap mcp``
starts the MCP server for AI agents and ``specheap serve`` the web UI. Workspaces live in a
SQLite database at ``<project>/.specheap/specheap.db``.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from specheap import __version__
from specheap.core.errors import SpecHeapError
from specheap.core.models import Actor
from specheap.core.ports import Storage
from specheap.core.service import Service
from specheap.storage import SQLiteStorage, project_database_path


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="specheap", description="Spec-Driven Development workspace."
    )
    parser.add_argument("--version", action="version", version=f"specheap {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    def add_root(p: argparse.ArgumentParser) -> None:
        p.add_argument("--root", default=".", help="Project root (default: current directory).")

    add_root(sub.add_parser("init", help="Create the workspace database (.specheap/specheap.db)."))

    mcp = sub.add_parser("mcp", help="Run the MCP server over stdio.")
    add_root(mcp)
    mcp.add_argument("--readonly", action="store_true", help="Expose read tools only.")

    serve = sub.add_parser("serve", help="Run the local web UI.")
    add_root(serve)
    serve.add_argument("--host", default="127.0.0.1", help="Interface to bind (default: loopback).")
    serve.add_argument("--port", type=int, default=8765, help="Port (default: 8765).")
    serve.add_argument(
        "--allowed-host",
        action="append",
        default=[],
        help="Extra Host header value to accept (repeatable). Needed when exposing the UI.",
    )

    approve = sub.add_parser("approve", help="Approve a proposed item (humans only).")
    add_root(approve)
    approve.add_argument("item_id", help="Item id, e.g. REQ-012.")

    gaps = sub.add_parser("gaps", help="List traceability gaps.")
    add_root(gaps)
    gaps.add_argument("--scope", default=None, help="Limit to an item and its dependents.")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    root = Path(args.root)
    try:
        if args.command == "init":
            storage = SQLiteStorage.for_project(root)
            storage.close()
            print(f"Initialized {project_database_path(root)}")
            message, warning = _connect_agents(root)
            print(message, file=sys.stderr if warning else sys.stdout)
            return 0

        database = project_database_path(root)
        if not database.is_file():
            print(
                f"error: no workspace in {root.resolve()}. Run 'specheap init' first.",
                file=sys.stderr,
            )
            return 2
        storage = SQLiteStorage(database)
        try:
            return _run(args, storage)
        finally:
            storage.close()
    except SpecHeapError as error:
        hint = f"\nhint: {error.hint}" if error.hint else ""
        print(f"error [{error.code}]: {error.message}{hint}", file=sys.stderr)
        return 1


def _run(args: argparse.Namespace, storage: SQLiteStorage) -> int:
    if args.command == "mcp":
        from specheap.mcp import build_server

        service = Service(storage, Actor.AGENT, readonly=args.readonly)
        build_server(service).run(transport="stdio")
        return 0
    if args.command == "serve":
        return _serve(storage, args)
    service = Service(storage, Actor.HUMAN)
    if args.command == "approve":
        item = service.approve_item(args.item_id)
        print(f"{item.id} approved.")
        return 0
    if args.command == "gaps":
        return _print_gaps(service, args.scope)
    return 2


MCP_CONFIG_NAME = ".mcp.json"
MCP_CONFIG = {"mcpServers": {"specheap": {"command": "specheap", "args": ["mcp", "--root", "."]}}}


def _has_specheap_server(path: Path) -> bool | None:
    """Whether an existing MCP config declares a ``specheap`` server; ``None`` if unreadable."""
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
        return "specheap" in config["mcpServers"]
    except KeyError:
        return False
    except (OSError, ValueError, TypeError):
        return None


def _connect_agents(root: Path) -> tuple[str, bool]:
    """Create ``.mcp.json`` for MCP clients unless the project already has one.

    Returns the message and whether it is a warning (an existing file that does not give agents
    the ``specheap`` server). The existing file is never changed.
    """
    path = root / MCP_CONFIG_NAME
    snippet = json.dumps(MCP_CONFIG, indent=2)
    explanation = (
        "Agents connect over MCP, which uses stdio: the client starts 'specheap mcp' itself, so "
        "there is no port or URL for it. 'specheap serve' is only the review UI for people."
    )
    if not path.exists():
        path.write_text(f"{snippet}\n", encoding="utf-8")
        created = f"Created {path} so agents opened in this folder can find the server."
        return f"{created}\n{explanation}", False
    declared = _has_specheap_server(path)
    if declared:
        return f"{path} already declares the specheap server.\n{explanation}", False
    reason = "is not valid JSON" if declared is None else "has no 'specheap' server"
    warning = (
        f"warning: {path} {reason}, so agents will not find SpecHeap. It was left unchanged; "
        "add this server to it:"
    )
    return f"{warning}\n{snippet}\n{explanation}", True


_LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")


def _serve(storage: Storage, args: argparse.Namespace) -> int:
    import uvicorn

    from specheap.web import DEFAULT_ALLOWED_HOSTS, create_app, frontend_built

    if not frontend_built():
        print(
            "warning: the frontend is not built; only the API is available. "
            "Run 'npm install && npm run build' in frontend/.",
            file=sys.stderr,
        )
    allowed = [*DEFAULT_ALLOWED_HOSTS, args.host, *args.allowed_host]
    if args.host not in _LOOPBACK_HOSTS:
        print(
            f"warning: binding to {args.host} exposes the UI, including approval, to the network "
            "without authentication.",
            file=sys.stderr,
        )
    app = create_app(storage, allowed_hosts=sorted(set(allowed)))
    print(f"SpecHeap UI running at http://{args.host}:{args.port} (Ctrl+C to stop)")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    return 0


def _print_gaps(service: Service, scope: str | None) -> int:
    gaps = service.list_gaps(scope)
    for name, ids in gaps.model_dump().items():
        if ids:
            print(f"{name.replace('_', ' ')}: {', '.join(ids)}")
    print(f"{gaps.total} gap(s).")
    return 0 if gaps.total == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
