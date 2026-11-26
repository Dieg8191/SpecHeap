"""Web application: JSON API and static hosting of the compiled frontend.

Like the MCP server, this module is a thin adapter: every action goes through
``Service(actor=Actor.HUMAN)``, so business rules are not duplicated here.

The API is the only network interface where approval is available, so it is hardened even
though it targets local use:

* The ``Host`` header is validated (blocks DNS-rebinding from other websites).
* State-changing requests need a per-process CSRF token sent in a custom header, which also
  forces a CORS preflight that this server never grants (blocks cross-site requests).
* Pages cannot be framed, and scripts may only come from the app itself.
"""

from __future__ import annotations

import base64
import binascii
import secrets
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

from pydantic import BaseModel
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Route

from specheap.core.attachments import (
    IMAGE_TYPES,
    MAX_ATTACHMENTS,
    TEXT_TYPE,
    Attachment,
    NewAttachment,
)
from specheap.core.errors import SpecHeapError, ValidationFailedError
from specheap.core.models import (
    Actor,
    Item,
    ItemType,
    Status,
    VerificationMethod,
    VerificationResult,
)
from specheap.core.ports import Storage
from specheap.core.schemas import ItemDTO, to_dtos
from specheap.core.service import (
    MAX_COMMENT_LENGTH,
    MAX_EVIDENCE_CHARS,
    ActivityPage,
    Gaps,
    MoveImpact,
    Overview,
    Service,
    StaleReason,
)

HISTORY_PREVIEW = 15
MAX_PAGE_SIZE = 200
MAX_BODY_CHARS = 100_000
# Room for five base64 files of 5 MB plus the other fields.
MAX_REQUEST_BYTES = 40 * 1024 * 1024
MAX_RUN_REF_CHARS = 200
_ACTORS = frozenset(actor.value for actor in Actor)

STATIC_DIR = Path(__file__).parent / "static"
DEFAULT_ALLOWED_HOSTS = ("127.0.0.1", "localhost")
CSRF_HEADER = "x-csrf-token"

_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)

FRONTEND_MISSING = (
    "The SpecHeap frontend has not been built.\n"
    "Run `npm install && npm run build` inside the frontend/ directory, "
    "or use the Vite dev server (`npm run dev`), which proxies /api to this server.\n"
)

# Error codes that map to something other than a generic 409 conflict.
_STATUS_FOR_CODE = {
    "NOT_FOUND": 404,
    "FORBIDDEN_FOR_AGENT": 403,
    "VALIDATION_ERROR": 400,
    "REQUEST_TOO_LARGE": 413,
}


@dataclass(frozen=True)
class Action:
    """A lifecycle action a human can trigger from the UI."""

    slug: str
    label: str
    style: str
    run: Callable[[Service, str], Item] | None = None
    """Runs the action. ``None`` for actions that need input and have their own endpoint."""
    needs_input: bool = False


ACTIONS: dict[str, Action] = {
    "propose": Action("propose", "Propose for review", "secondary", Service.propose_item),
    "approve": Action("approve", "Approve", "primary", Service.approve_item),
    "implement": Action(
        "implement", "Mark implemented", "secondary", lambda s, i: s.mark_implemented(i)
    ),
}
# Needs a comment, so it is not part of the generic action endpoint.
REQUEST_CHANGES = Action("request-changes", "Request changes", "secondary", needs_input=True)


def actions_for(item: Item) -> list[Action]:
    """Actions that make sense for the item's current status."""
    if item.status is Status.DRAFT:
        return [ACTIONS["propose"]]
    if item.status is Status.PROPOSED:
        return [ACTIONS["approve"], REQUEST_CHANGES]
    if item.status is Status.STALE:
        return [ACTIONS["approve"]]
    if item.status is Status.APPROVED and item.type in (ItemType.REQ, ItemType.SPEC):
        return [ACTIONS["implement"]]
    return []


# ------------------------------------------------------------------- API models


class ActionView(BaseModel):
    slug: str
    label: str
    style: str
    needs_input: bool = False
    """The UI must ask for a comment first (and call the dedicated endpoint)."""


class Dashboard(BaseModel):
    """Everything the overview, review and explorer pages need in one round trip."""

    version: int
    """Grows with every change; the UI polls ``/api/changes`` and reloads when it moves."""
    overview: Overview
    gaps: Gaps
    items: list[ItemDTO]
    stale_reasons: dict[str, StaleReason]


class ItemDetail(BaseModel):
    """An item with the surrounding graph and the actions available to a human."""

    item: ItemDTO
    ancestors: list[ItemDTO]
    children: list[ItemDTO]
    downstream: list[ItemDTO]
    targets: list[ItemDTO]
    actions: list[ActionView]
    stale_reason: StaleReason | None
    history: ActivityPage
    """The most recent activity about this item and what it caused."""
    attachments: list[Attachment]
    """Every evidence file of this item, oldest first."""


class NextWork(BaseModel):
    """Approved items that are ready to implement."""

    items: list[ItemDTO]


class LinkTargets(BaseModel):
    """Items the source item can still be linked to."""

    items: list[ItemDTO]


class MoveTargets(BaseModel):
    """Items that could become the new parent."""

    items: list[ItemDTO]


# --------------------------------------------------------------------- plumbing


class SecurityHeaders(BaseHTTPMiddleware):
    """Add defensive headers to every response."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        response.headers.setdefault("Content-Security-Policy", _CSP)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response


def frontend_built(static_dir: Path = STATIC_DIR) -> bool:
    """Whether the compiled frontend is available."""
    return (static_dir / "index.html").is_file()


def _json(model: BaseModel, status_code: int = 200) -> JSONResponse:
    return JSONResponse(model.model_dump(mode="json"), status_code=status_code)


def _error(code: str, message: str, status_code: int, **extra: Any) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message, **extra}}, status_code)


class _TooLarge(SpecHeapError):
    code = "REQUEST_TOO_LARGE"

    def __init__(self) -> None:
        super().__init__(
            f"The request is larger than {MAX_REQUEST_BYTES // (1024 * 1024)} MB.",
            hint="Attach fewer or smaller files.",
        )


def _attachments(body: dict[str, Any]) -> list[NewAttachment]:
    """The files of a JSON body: ``[{"name": ..., "content_base64": ...}]``."""
    raw = body.get("attachments", [])
    if not isinstance(raw, list) or len(raw) > MAX_ATTACHMENTS:
        raise ValidationFailedError(
            f"'attachments' must be a list of at most {MAX_ATTACHMENTS} files.",
            field="attachments",
        )
    files: list[NewAttachment] = []
    for entry in raw:
        name = entry.get("name") if isinstance(entry, dict) else None
        content = entry.get("content_base64") if isinstance(entry, dict) else None
        if not isinstance(name, str) or not isinstance(content, str):
            raise ValidationFailedError(
                "Each attachment needs a 'name' and 'content_base64'.", field="attachments"
            )
        try:
            data = base64.b64decode(content, validate=True)
        except (binascii.Error, ValueError):
            raise ValidationFailedError(
                f"The content of '{name}' is not valid base64.", field="attachments"
            ) from None
        files.append(NewAttachment(name=name, data=data))
    return files


def _method(body: dict[str, Any]) -> VerificationMethod | None:
    text = _text(body, "method", required=False, max_length=20)
    if text is None:
        return None
    try:
        return VerificationMethod(text)
    except ValueError:
        raise ValidationFailedError(
            f"Unknown method: {text!r}.",
            hint=f"Use one of: {', '.join(m.value for m in VerificationMethod)}.",
            field="method",
        ) from None


def _domain_error(exc: SpecHeapError) -> JSONResponse:
    return JSONResponse({"error": exc.to_dict()}, _STATUS_FOR_CODE.get(exc.code, 409))


async def _json_body(request: Request) -> dict[str, Any]:
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_REQUEST_BYTES:
        raise _TooLarge()
    if len(await request.body()) > MAX_REQUEST_BYTES:
        raise _TooLarge()
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise ValidationFailedError(
            "The request body must be a JSON object.",
            hint='Send Content-Type: application/json with an object such as {"title": "..."}.',
        )
    return body


def _text(
    body: dict[str, Any], key: str, *, required: bool, max_length: int, default: str | None = None
) -> str | None:
    """A string field of a JSON body, validated for presence, type and length."""
    value = body.get(key, default)
    if value is None:
        if required:
            raise ValidationFailedError(f"'{key}' is required.", field=key)
        return None
    if not isinstance(value, str):
        raise ValidationFailedError(f"'{key}' must be a string.", field=key)
    if len(value) > max_length:
        raise ValidationFailedError(
            f"'{key}' is too long (maximum {max_length} characters).", field=key
        )
    return value


def _int_param(request: Request, name: str, default: int, *, minimum: int, maximum: int) -> int:
    raw = request.query_params.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        value = minimum - 1
    if not minimum <= value <= maximum:
        raise ValidationFailedError(
            f"Query parameter '{name}' must be an integer between {minimum} and {maximum}.",
            field=name,
        )
    return value


def create_app(
    storage: Storage,
    *,
    allowed_hosts: Sequence[str] = DEFAULT_ALLOWED_HOSTS,
    csrf_token: str | None = None,
    static_dir: Path = STATIC_DIR,
) -> Starlette:
    """Build the ASGI application.

    Args:
        storage: where items live.
        allowed_hosts: accepted ``Host`` header values (ports are ignored).
        csrf_token: fixed token, for tests. By default a random one is generated per process.
        static_dir: directory with the compiled frontend.
    """
    service = Service(storage, Actor.HUMAN)
    token = csrf_token or secrets.token_urlsafe(32)
    root = static_dir.resolve()

    def detail(item_id: str) -> ItemDetail:
        context = service.get_context(item_id)
        children = service.list_items(parent_id=item_id)
        child_ids = {c.id for c in children}
        item = context.item
        return ItemDetail(
            item=ItemDTO.from_item(item),
            ancestors=to_dtos(context.ancestors),
            children=to_dtos(children),
            downstream=to_dtos([i for i in context.descendants if i.id not in child_ids]),
            targets=to_dtos([service.get_item(t) for t in (*item.satisfies, *item.verifies)]),
            actions=[
                ActionView(slug=a.slug, label=a.label, style=a.style, needs_input=a.needs_input)
                for a in actions_for(item)
            ],
            stale_reason=service.stale_reasons().get(item_id),
            history=service.get_activity(item_id=item_id, limit=HISTORY_PREVIEW),
            attachments=service.attachments_for(item_id),
        )

    def csrf_error(request: Request) -> JSONResponse | None:
        """A 403 response when the CSRF header is missing or wrong, otherwise ``None``."""
        submitted = request.headers.get(CSRF_HEADER, "")
        if secrets.compare_digest(submitted.encode(), token.encode()):
            return None
        return _error(
            "CSRF_INVALID",
            "Missing or invalid CSRF token.",
            403,
            hint="Reload the page to obtain a fresh token.",
        )

    async def session(request: Request) -> Response:
        return JSONResponse({"csrf_token": token})

    async def changes(request: Request) -> Response:
        return JSONResponse({"version": service.change_version()})

    async def dashboard(request: Request) -> Response:
        # The version is read first: if something changes while the rest is read, the client
        # simply sees a newer version on its next poll and reloads once more.
        version = service.change_version()
        return _json(
            Dashboard(
                version=version,
                overview=service.get_overview(),
                gaps=service.list_gaps(),
                items=to_dtos(service.list_items()),
                stale_reasons=service.stale_reasons(),
            )
        )

    async def activity(request: Request) -> Response:
        try:
            actor = request.query_params.get("actor")
            if actor is not None and actor not in _ACTORS:
                raise ValidationFailedError(
                    f"Unknown actor: {actor!r}.", hint=f"Use one of: {', '.join(sorted(_ACTORS))}."
                )
            page = service.get_activity(
                item_id=request.query_params.get("item_id"),
                actor=actor,
                limit=_int_param(request, "limit", 50, minimum=1, maximum=MAX_PAGE_SIZE),
                offset=_int_param(request, "offset", 0, minimum=0, maximum=10_000_000),
            )
            return _json(page)
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def next_work(request: Request) -> Response:
        try:
            limit = _int_param(request, "limit", 50, minimum=1, maximum=MAX_PAGE_SIZE)
            return _json(NextWork(items=to_dtos(service.next_work(limit))))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def item_detail(request: Request) -> Response:
        try:
            return _json(detail(request.path_params["item_id"]))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def run_action(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        action = ACTIONS.get(request.path_params["action"])
        if action is None or action.run is None:
            return _error(
                "UNKNOWN_ACTION", "Unknown action.", 404, hint=f"Use: {', '.join(ACTIONS)}."
            )
        item_id: str = request.path_params["item_id"]
        try:
            action.run(service, item_id)
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def create_item(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        try:
            body = await _json_body(request)
            type_text = _text(body, "type", required=True, max_length=20)
            try:
                item_type = ItemType(type_text)
            except ValueError:
                raise ValidationFailedError(
                    f"Unknown item type: {type_text!r}.",
                    hint=f"Use one of: {', '.join(t.value for t in ItemType)}.",
                    field="type",
                ) from None
            created = service.create_item(
                item_type,
                _text(body, "title", required=True, max_length=200) or "",
                parent_id=_text(body, "parent_id", required=False, max_length=20),
                body=_text(body, "body", required=False, max_length=MAX_BODY_CHARS) or "",
                method=_method(body),
            )
            return _json(detail(created.id), 201)
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def update_item(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        item_id: str = request.path_params["item_id"]
        try:
            body = await _json_body(request)
            revision = _text(body, "expected_revision", required=True, max_length=64)
            patch: dict[str, str] = {}
            title = _text(body, "title", required=False, max_length=200)
            text = _text(body, "body", required=False, max_length=MAX_BODY_CHARS)
            if title is not None:
                patch["title"] = title
            if text is not None:
                patch["body"] = text
            if (method := _method(body)) is not None:
                patch["method"] = method.value
            if not patch:
                raise ValidationFailedError(
                    "Nothing to update.", hint="Provide title, body and/or method."
                )
            service.update_item(item_id, patch, revision or "")
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def edit_impact(request: Request) -> Response:
        try:
            return _json(service.edit_impact(request.path_params["item_id"]))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def report_result(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        item_id: str = request.path_params["item_id"]
        try:
            body = await _json_body(request)
            result_text = _text(body, "result", required=True, max_length=20)
            try:
                result = VerificationResult(result_text)
            except ValueError:
                raise ValidationFailedError(
                    f"Unknown result: {result_text!r}.",
                    hint=f"Use one of: {', '.join(r.value for r in VerificationResult)}.",
                    field="result",
                ) from None
            service.report_verification(
                item_id,
                result,
                evidence=_text(body, "evidence", required=False, max_length=MAX_EVIDENCE_CHARS)
                or "",
                run_ref=_text(body, "run_ref", required=False, max_length=MAX_RUN_REF_CHARS)
                or None,
                attachments=_attachments(body),
            )
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def request_changes(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        item_id: str = request.path_params["item_id"]
        try:
            body = await _json_body(request)
            comment = _text(body, "comment", required=True, max_length=MAX_COMMENT_LENGTH)
            service.request_changes(item_id, comment or "", _attachments(body))
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def link_targets(request: Request) -> Response:
        try:
            found = service.link_targets(
                request.path_params["item_id"],
                request.query_params.get("relation", ""),  # type: ignore[arg-type]
            )
            return _json(LinkTargets(items=to_dtos(found)))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def add_link(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        item_id: str = request.path_params["item_id"]
        try:
            body = await _json_body(request)
            relation = _text(body, "relation", required=True, max_length=20)
            target = _text(body, "target_id", required=True, max_length=20)
            service.link_items(item_id, target or "", relation or "")  # type: ignore[arg-type]
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def remove_link(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        params = request.path_params
        try:
            service.unlink_items(params["item_id"], params["target_id"], params["relation"])
            return _json(detail(params["item_id"]))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def move_targets(request: Request) -> Response:
        try:
            found = service.move_targets(request.path_params["item_id"])
            return _json(MoveTargets(items=to_dtos(found)))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def move_impact(request: Request) -> Response:
        try:
            parent_id = request.query_params.get("parent_id")
            if not parent_id:
                raise ValidationFailedError(
                    "Query parameter 'parent_id' is required.", field="parent_id"
                )
            impact: MoveImpact = service.move_impact(request.path_params["item_id"], parent_id)
            return _json(impact)
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def move_item(request: Request) -> Response:
        if (denied := csrf_error(request)) is not None:
            return denied
        item_id: str = request.path_params["item_id"]
        try:
            body = await _json_body(request)
            parent_id = _text(body, "parent_id", required=True, max_length=20)
            revision = _text(body, "expected_revision", required=True, max_length=64)
            service.move_item(item_id, parent_id or "", revision or "")
            return _json(detail(item_id))
        except SpecHeapError as exc:
            return _domain_error(exc)

    async def attachment(request: Request) -> Response:
        try:
            found, data = service.get_attachment(request.path_params["attachment_id"])
        except SpecHeapError as exc:
            return _domain_error(exc)
        disposition = "inline" if found.media_type in IMAGE_TYPES else "attachment"
        media_type = found.media_type
        if media_type == TEXT_TYPE:
            media_type = f"{TEXT_TYPE}; charset=utf-8"
        return Response(
            data,
            headers={
                "Content-Type": media_type,
                "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(found.name)}",
                # Nothing in an uploaded file may run, whatever it contains.
                "Content-Security-Policy": "default-src 'none'; sandbox",
            },
        )

    async def api_not_found(request: Request) -> Response:
        return _error("NOT_FOUND", "Unknown API endpoint.", 404)

    async def frontend(request: Request) -> Response:
        index = root / "index.html"
        if not index.is_file():
            return PlainTextResponse(FRONTEND_MISSING, status_code=503)
        requested = request.path_params["path"]
        candidate = (root / requested).resolve()
        if requested and candidate.is_file() and candidate.is_relative_to(root):
            return FileResponse(candidate)
        # Client-side routes fall back to the single-page app.
        return FileResponse(index, headers={"Cache-Control": "no-cache"})

    return Starlette(
        routes=[
            Route("/api/session", session),
            Route("/api/changes", changes),
            Route("/api/dashboard", dashboard),
            Route("/api/activity", activity),
            Route("/api/next-work", next_work),
            Route("/api/attachments/{attachment_id}", attachment),
            Route("/api/items", create_item, methods=["POST"]),
            Route("/api/items/{item_id}", item_detail),
            Route("/api/items/{item_id}", update_item, methods=["PATCH"]),
            Route("/api/items/{item_id}/impact", edit_impact),
            Route("/api/items/{item_id}/result", report_result, methods=["POST"]),
            Route("/api/items/{item_id}/request-changes", request_changes, methods=["POST"]),
            Route("/api/items/{item_id}/actions/{action}", run_action, methods=["POST"]),
            Route("/api/items/{item_id}/link-targets", link_targets),
            Route("/api/items/{item_id}/links", add_link, methods=["POST"]),
            Route(
                "/api/items/{item_id}/links/{relation}/{target_id}",
                remove_link,
                methods=["DELETE"],
            ),
            Route("/api/items/{item_id}/move-targets", move_targets),
            Route("/api/items/{item_id}/move-impact", move_impact),
            Route("/api/items/{item_id}/move", move_item, methods=["POST"]),
            Route("/api/{rest:path}", api_not_found, methods=["GET", "POST", "PATCH", "DELETE"]),
            Route("/{path:path}", frontend),
        ],
        middleware=[
            Middleware(TrustedHostMiddleware, allowed_hosts=list(allowed_hosts)),
            Middleware(SecurityHeaders),
        ],
    )
