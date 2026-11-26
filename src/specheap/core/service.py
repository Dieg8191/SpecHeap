"""Application service: the single entry point every interface goes through.

``Service`` enforces the business rules (permissions per actor, lifecycle, optimistic
concurrency, stale propagation, derived ``verified`` status and auditing). The MCP server,
CLI and web UI are thin layers on top of it.
"""

from __future__ import annotations

import contextlib
import functools
import hashlib
import uuid
from collections.abc import Callable, Iterator, Sequence
from datetime import UTC, datetime
from typing import Any, Concatenate, Literal

from pydantic import BaseModel, ValidationError

from specheap.core.attachments import (
    Attachment,
    CheckedAttachment,
    NewAttachment,
    check_attachments,
)
from specheap.core.errors import (
    ForbiddenForAgentError,
    InvalidParentError,
    InvalidTransitionError,
    NotFoundError,
    ReadonlyModeError,
    RevisionConflictError,
    ValidationFailedError,
)
from specheap.core.graph import Graph
from specheap.core.ids import format_id, parse_id
from specheap.core.lifecycle import check_transition, derived_status, status_after_edit
from specheap.core.models import (
    LINK_RULES,
    PARENT_TYPES,
    Actor,
    Item,
    ItemType,
    Status,
    VerificationMethod,
    VerificationResult,
    validate_parent,
)
from specheap.core.ports import Storage

Relation = Literal["satisfies", "verifies"]

# Fields a caller may change through ``update_item``. Everything else is managed by the core.
EDITABLE_FIELDS = frozenset({"title", "body"})

# Statuses whose content was already reviewed; editing them invalidates dependents.
_REVIEWED = frozenset({Status.APPROVED, Status.IMPLEMENTED, Status.VERIFIED})
# Statuses that become ``stale`` when something upstream changes.
_STALEABLE = frozenset({Status.PROPOSED, Status.APPROVED, Status.IMPLEMENTED, Status.VERIFIED})

_TYPE_ORDER = list(ItemType)
# Results that reject what was checked, and so must say why.
_NEEDS_EXPLANATION = frozenset({VerificationResult.FAIL, VerificationResult.BLOCKED})
MAX_EVIDENCE_CHARS = 20_000


class _Scratch:
    """A throwaway, in-memory copy of the items, used to preview operations."""

    def __init__(self, items: list[Item]) -> None:
        self._items = {item.id: item.model_copy(deep=True) for item in items}
        self._log: list[dict[str, Any]] = []

    def get(self, item_id: str) -> Item | None:
        item = self._items.get(item_id)
        return item.model_copy(deep=True) if item is not None else None

    def save(self, item: Item) -> None:
        self._items[item.id] = item.model_copy(deep=True)

    def all(self) -> list[Item]:
        return [item.model_copy(deep=True) for item in self._items.values()]

    def next_number(self, item_type: ItemType) -> int:
        raise NotImplementedError("Previews never create items.")

    def append_log(self, entry: dict[str, Any]) -> None:
        self._log.append(entry)

    def log_entries(self, *, involving: str | None = None) -> list[dict[str, Any]]:
        return []

    def log_count(self) -> int:
        return len(self._log)

    def add_attachment(self, attachment: Attachment, data: bytes) -> None:
        raise NotImplementedError("Previews never attach files.")

    def get_attachment(self, attachment_id: str) -> tuple[Attachment, bytes] | None:
        return None

    def attachments_for(self, item_id: str) -> list[Attachment]:
        return []

    @contextlib.contextmanager
    def transaction(self) -> Iterator[None]:
        yield


def _atomic[**P, R](
    method: Callable[Concatenate[Service, P], R],
) -> Callable[Concatenate[Service, P], R]:
    """Run a write operation as a single storage transaction.

    The read-only check runs first so read-only services never take the write lock. Reading
    the current state, checking the revision, allocating an identifier and every resulting
    write (including stale propagation and audit entries) then happen under one lock: they
    either all take effect or none does, and concurrent writers cannot interleave.
    """

    @functools.wraps(method)
    def wrapper(self: Service, *args: P.args, **kwargs: P.kwargs) -> R:
        self._require_writable()
        with self._storage.transaction():
            return method(self, *args, **kwargs)

    return wrapper


class Gaps(BaseModel):
    """Traceability problems found in the graph."""

    reqs_without_spec: list[str] = []
    reqs_without_verification: list[str] = []
    specs_without_verification: list[str] = []
    stale: list[str] = []
    failed_verifications: list[str] = []

    @property
    def total(self) -> int:
        return sum(len(v) for v in self.model_dump().values())


class Overview(BaseModel):
    """High-level health of the workspace."""

    total_items: int
    by_type: dict[str, int]
    by_status: dict[str, int]
    coverage_percent: float
    """Share of requirements that have at least one spec and one verification."""
    gaps: int
    stale: int


class Context(BaseModel):
    """Everything an agent needs to work on one item."""

    item: Item
    ancestors: list[Item]
    descendants: list[Item]


class Trace(BaseModel):
    """Traceability chains around one item."""

    item: Item
    upstream: list[Item] = []
    downstream: list[Item] = []


class ActivityEntry(BaseModel):
    """One audit log entry, as shown in activity feeds and item history."""

    ts: str
    actor: str
    action: str
    item_id: str | None = None
    details: dict[str, Any] = {}
    """Everything else the entry recorded (statuses, causes, results...)."""
    attachments: list[Attachment] = []
    """Evidence files submitted with (or cleared by) this entry."""


class ActivityPage(BaseModel):
    """A page of activity, newest first."""

    entries: list[ActivityEntry]
    total: int


class StaleReason(BaseModel):
    """Why an item is stale, reconstructed from the audit log."""

    kind: Literal["upstream_change", "failed_verification", "unknown"]
    caused_by: str | None = None
    """The item whose change made this one stale (for ``upstream_change``)."""
    changed_by: str | None = None
    """Who made that change: ``human`` or ``agent``."""
    change: Literal["edit", "move"] | None = None
    """What kind of change it was."""
    ts: str | None = None


class EditImpact(BaseModel):
    """What editing an item would set off, so a person can decide before saving."""

    item_id: str
    status_after_edit: Status
    returns_to_review: bool
    """True when the edit sends the item itself back to ``proposed``."""
    would_become_stale: list[str]
    """Dependents (specs, verifications...) that would be marked ``stale``."""
    clears_results: list[str] = []
    """Verifications whose result would stop counting and need a new run."""


class RemovedLink(BaseModel):
    """A link a move drops because its target becomes the (implicit) parent."""

    relation: Relation
    to: str


class StatusChange(BaseModel):
    """A derived status change of another item."""

    id: str
    from_status: Status
    to_status: Status


class MoveImpact(BaseModel):
    """What moving an item would set off, so a person can decide before saving."""

    item_id: str
    from_parent: str | None
    to_parent: str
    status_after_move: Status
    returns_to_review: bool
    would_become_stale: list[str]
    removed_links: list[RemovedLink]
    parent_changes: list[StatusChange]
    """Old and new parent, and anything else, whose derived status would change."""
    clears_results: list[str] = []


_CHANGE_ACTIONS: dict[str, Literal["edit", "move"]] = {"update_item": "edit", "move_item": "move"}

MAX_COMMENT_LENGTH = 2000


class Service:
    """Business operations on the traceability graph, bound to one actor."""

    def __init__(self, storage: Storage, actor: Actor, *, readonly: bool = False) -> None:
        self._storage = storage
        self.actor = actor
        self.readonly = readonly

    # ------------------------------------------------------------------ reads

    def get_item(self, item_id: str) -> Item:
        """Return an item or raise ``NotFoundError``."""
        return self._require(item_id)

    def list_items(
        self,
        *,
        item_type: ItemType | None = None,
        status: Status | None = None,
        parent_id: str | None = None,
        query: str | None = None,
    ) -> list[Item]:
        """List items, optionally filtered, ordered by hierarchy level then number."""
        needle = query.lower() if query else None
        result = [
            item
            for item in self._storage.all()
            if (item_type is None or item.type is item_type)
            and (status is None or item.status is status)
            and (parent_id is None or item.parent == parent_id)
            and (needle is None or needle in item.title.lower() or needle in item.body.lower())
        ]
        return sorted(result, key=_sort_key)

    def get_overview(self) -> Overview:
        """Summarize item counts, requirement coverage and open gaps."""
        graph = Graph(self._storage.all())
        items = graph.items()
        reqs = graph.items(ItemType.REQ)
        covered = [r for r in reqs if graph.specs_for(r.id) and graph.verifications_for(r.id)]
        gaps = self.list_gaps()
        return Overview(
            total_items=len(items),
            by_type={t.value: sum(1 for i in items if i.type is t) for t in ItemType},
            by_status={s.value: sum(1 for i in items if i.status is s) for s in Status},
            coverage_percent=round(100 * len(covered) / len(reqs), 1) if reqs else 100.0,
            gaps=gaps.total,
            stale=len(gaps.stale),
        )

    def get_context(self, item_id: str, depth: int | None = None) -> Context:
        """Return an item with its ancestor chain and everything below it.

        ``depth`` limits how many levels of descendants are included (``None`` = all).
        """
        item = self._require(item_id)
        graph = Graph(self._storage.all())
        return Context(
            item=item,
            ancestors=graph.ancestors(item_id),
            descendants=sorted(graph.descendants(item_id, depth), key=_sort_key),
        )

    def trace(self, item_id: str, direction: Literal["up", "down", "both"] = "both") -> Trace:
        """Follow traceability links upstream (to the epic) and/or downstream (to verifications)."""
        item = self._require(item_id)
        graph = Graph(self._storage.all())
        return Trace(
            item=item,
            upstream=sorted(graph.upstream(item_id), key=_sort_key) if direction != "down" else [],
            downstream=(
                sorted(graph.descendants(item_id), key=_sort_key) if direction != "up" else []
            ),
        )

    def next_work(self, limit: int = 10) -> list[Item]:
        """Approved requirements and specs that are ready to implement.

        A spec is ready only when its parent requirement is itself approved or further along.
        Results are ordered by hierarchy level, then number.
        """
        graph = Graph(self._storage.all())
        ready_parent = {Status.APPROVED, Status.IMPLEMENTED, Status.VERIFIED}
        ready: list[Item] = []
        for item in graph.items():
            if item.status is not Status.APPROVED or item.type not in (ItemType.REQ, ItemType.SPEC):
                continue
            parent = graph.get(item.parent) if item.parent else None
            if item.type is ItemType.SPEC and (parent is None or parent.status not in ready_parent):
                continue
            ready.append(item)
        return sorted(ready, key=_sort_key)[: max(limit, 0)]

    def list_gaps(self, scope_id: str | None = None) -> Gaps:
        """Report traceability gaps, optionally limited to ``scope_id`` and its dependents."""
        graph = Graph(self._storage.all())
        if scope_id is not None:
            self._require(scope_id)
            scope = {scope_id, *graph.dependents(scope_id)}
        else:
            scope = {item.id for item in graph.items()}

        gaps = Gaps()
        for item in sorted(graph.items(), key=_sort_key):
            if item.id not in scope:
                continue
            if item.status is Status.STALE:
                gaps.stale.append(item.id)
            if item.type is ItemType.REQ:
                if not graph.specs_for(item.id):
                    gaps.reqs_without_spec.append(item.id)
                if not graph.verifications_for(item.id):
                    gaps.reqs_without_verification.append(item.id)
            elif item.type is ItemType.SPEC and not graph.verifications_for(item.id):
                gaps.specs_without_verification.append(item.id)
            elif item.result is VerificationResult.FAIL:
                gaps.failed_verifications.append(item.id)
        return gaps

    def get_activity(
        self,
        *,
        item_id: str | None = None,
        actor: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> ActivityPage:
        """The audit log, newest first, optionally about one item (and what it caused)."""
        if item_id is not None:
            parse_id(item_id)
        entries = self._storage.log_entries(involving=item_id)
        if actor is not None:
            entries = [e for e in entries if e.get("actor") == actor]
        entries.reverse()
        page = entries[max(offset, 0) : max(offset, 0) + max(limit, 0)]
        return ActivityPage(
            entries=[self._with_attachments(_to_activity(e)) for e in page], total=len(entries)
        )

    def attachments_for(self, item_id: str) -> list[Attachment]:
        """The evidence files of an item, oldest first, without their content."""
        self._require(item_id)
        return self._storage.attachments_for(item_id)

    def get_attachment(self, attachment_id: str) -> tuple[Attachment, bytes]:
        """An evidence file and its content, or ``NotFoundError``."""
        found = self._storage.get_attachment(attachment_id)
        if found is None:
            raise NotFoundError(
                f"Attachment {attachment_id!r} does not exist.",
                hint="Attachment ids are listed in the item's history.",
                id=attachment_id,
            )
        return found

    def stale_reasons(self) -> dict[str, StaleReason]:
        """Why each currently stale item is stale."""
        return {
            item.id: self._stale_reason(item.id) for item in self.list_items(status=Status.STALE)
        }

    def edit_impact(self, item_id: str) -> EditImpact:
        """Preview the consequences of editing an item without changing anything."""
        item = self._require(item_id)
        before, after = self._simulate(
            lambda s: s.update_item(item_id, {"body": f"{item.body}."}, item.revision)
        )
        status = after[item_id].status
        return EditImpact(
            item_id=item_id,
            status_after_edit=status,
            returns_to_review=status is not item.status,
            would_become_stale=_newly_stale(before, after, item_id),
            clears_results=_cleared(before, after),
        )

    def link_targets(self, item_id: str, relation: Relation) -> list[Item]:
        """Items ``item_id`` can still be linked to with ``relation``."""
        source_type, target_types = _link_rule(relation)
        source = self._require(item_id)
        if source.type is not source_type:
            raise ValidationFailedError(
                f"A {source.type.value} cannot have '{relation}' links.",
                hint="satisfies: spec -> req; verifies: verification -> req or spec.",
                relation=relation,
            )
        excluded = {source.parent, *getattr(source, relation)}
        return sorted(
            (i for i in self._storage.all() if i.type in target_types and i.id not in excluded),
            key=_sort_key,
        )

    def move_targets(self, item_id: str) -> list[Item]:
        """Items that could become the new parent of ``item_id`` (none for an epic)."""
        item = self._require(item_id)
        allowed = PARENT_TYPES[item.type]
        return sorted(
            (i for i in self._storage.all() if i.type in allowed and i.id != item.parent),
            key=_sort_key,
        )

    def move_impact(self, item_id: str, new_parent_id: str) -> MoveImpact:
        """Preview the consequences of moving an item without changing anything."""
        item = self._require(item_id)
        before, after = self._simulate(lambda s: s.move_item(item_id, new_parent_id, item.revision))
        moved = after[item_id]
        stale = _newly_stale(before, after, item_id)
        return MoveImpact(
            item_id=item_id,
            from_parent=item.parent,
            to_parent=new_parent_id,
            status_after_move=moved.status,
            returns_to_review=moved.status is not item.status,
            would_become_stale=stale,
            removed_links=_removed_links(item, moved),
            parent_changes=[
                StatusChange(id=i.id, from_status=before[i.id].status, to_status=i.status)
                for i in sorted(after.values(), key=_sort_key)
                if i.id != item_id and i.id not in stale and i.status is not before[i.id].status
            ],
            clears_results=_cleared(before, after),
        )

    def change_version(self) -> int:
        """Grows with every change to the workspace; cheap to poll."""
        return self._storage.log_count()

    # ----------------------------------------------------------------- writes

    @_atomic
    def create_item(
        self,
        item_type: ItemType,
        title: str,
        *,
        parent_id: str | None = None,
        body: str = "",
        method: VerificationMethod | None = None,
    ) -> Item:
        """Create an item in ``draft`` status under a valid parent.

        A verification must say whether it is performed manually or by automation.
        """
        self._require_writable()
        validate_parent(item_type, parent_id)
        if parent_id is not None:
            self._require(parent_id)
        if (item_type is ItemType.VERIFICATION) != (method is not None):
            raise ValidationFailedError(
                "A verification needs a method."
                if method is None
                else f"A {item_type.value} has no method.",
                hint="Use method 'manual' or 'automated', for verifications only.",
                field="method",
            )
        item = self._build(
            id=format_id(item_type, self._storage.next_number(item_type)),
            type=item_type,
            title=title,
            parent=parent_id,
            body=body,
            method=method,
        )
        self._storage.save(item)
        self._audit("create_item", item.id, parent=parent_id)
        if item_type is ItemType.VERIFICATION:
            self._refresh_targets(item)  # A new verification has not passed yet.
        return item

    @_atomic
    def update_item(self, item_id: str, patch: dict[str, Any], expected_revision: str) -> Item:
        """Edit title, body or (verifications) method using optimistic concurrency.

        Editing a reviewed item sends it back to ``proposed`` and marks everything that
        depends on it as ``stale``. The result of an edited verification stops counting.
        """
        self._require_writable()
        item = self._require(item_id)
        self._check_revision(item, expected_revision)
        editable = EDITABLE_FIELDS
        if item.type is ItemType.VERIFICATION:
            editable = editable | {"method"}
        unknown = set(patch) - editable
        if unknown:
            raise ValidationFailedError(
                f"Fields cannot be edited: {', '.join(sorted(unknown))}.",
                hint=f"Editable fields: {', '.join(sorted(editable))}.",
                fields=sorted(unknown),
            )
        updated = self._build(**{**item.model_dump(), **patch})
        if updated == item:
            return item
        previous = item.status
        updated.status = status_after_edit(previous)
        self._audit("update_item", item_id, fields=sorted(patch), previous_status=previous.value)
        self._invalidate_result(updated, "edit")
        self._storage.save(updated)
        if previous in _REVIEWED:
            self._mark_dependents_stale(item_id)
        if updated.type is ItemType.VERIFICATION:
            self._refresh_targets(updated)
        return self._require(item_id)

    @_atomic
    def move_item(self, item_id: str, new_parent_id: str, expected_revision: str) -> Item:
        """Give an item another parent, keeping its identifier, content and descendants.

        Like an edit, moving a reviewed item sends it back to ``proposed`` and marks its
        dependents ``stale``. A link to the new parent is dropped (the parent relationship is
        implicit), a moved verification loses its result, and derived statuses are updated.
        """
        item = self._require(item_id)
        self._check_revision(item, expected_revision)
        self._check_new_parent(item, new_parent_id)
        if new_parent_id == item.parent:
            return item
        moved = _moved(item, new_parent_id)
        self._audit(
            "move_item",
            item_id,
            from_parent=item.parent,
            to_parent=new_parent_id,
            from_status=item.status.value,
            to_status=moved.status.value,
            removed_links=[link.model_dump() for link in _removed_links(item, moved)],
        )
        self._invalidate_result(moved, "move")
        self._storage.save(moved)
        if item.status in _REVIEWED:
            self._mark_dependents_stale(item_id)
        if item.type is ItemType.VERIFICATION:
            self._refresh_targets(item, moved)
        elif item.type is ItemType.SPEC:
            for parent_id in (item.parent, new_parent_id):
                if parent_id is not None:
                    self._refresh_verified(parent_id)
        return self._require(item_id)

    def propose_item(self, item_id: str) -> Item:
        """Move an item from ``draft`` to ``proposed`` (requests human review)."""
        return self._transition(item_id, Status.PROPOSED, "propose_item")

    def approve_item(self, item_id: str) -> Item:
        """Approve a proposed item. Reserved for human actors."""
        return self._transition(item_id, Status.APPROVED, "approve_item")

    @_atomic
    def request_changes(
        self, item_id: str, comment: str, attachments: Sequence[NewAttachment] = ()
    ) -> Item:
        """Send a proposed item back to ``draft`` with a reviewer's comment (humans only).

        The comment is stored in the audit log, where the author reads it through the item's
        history. Evidence files can be attached when the item is a verification.
        """
        text = comment.strip()
        if not text:
            raise ValidationFailedError(
                "A comment is required to request changes.",
                hint="Say what should change so the author can act on it.",
                field="comment",
            )
        if len(text) > MAX_COMMENT_LENGTH:
            raise ValidationFailedError(
                f"The comment is too long (maximum {MAX_COMMENT_LENGTH} characters).",
                field="comment",
            )
        item = self._require(item_id)
        check_transition(item.status, Status.DRAFT, self.actor)
        files = self._check_evidence(item, attachments)
        extra: dict[str, Any] = {"comment": text}
        if files:
            extra["attachments"] = self._store(item_id, files)
        return self._transition(item_id, Status.DRAFT, "request_changes", **extra)

    @_atomic
    def mark_implemented(self, item_id: str, evidence: str = "") -> Item:
        """Mark an approved requirement or spec as implemented."""
        item = self._require(item_id)
        if item.type not in (ItemType.REQ, ItemType.SPEC):
            raise ValidationFailedError(
                f"Only requirements and specs can be implemented, not a {item.type.value}.",
                field="id",
            )
        self._transition(item_id, Status.IMPLEMENTED, "mark_implemented", evidence=evidence)
        self._refresh_verified(item_id)
        return self._require(item_id)

    def link_items(self, from_id: str, to_id: str, relation: Relation) -> Item:
        """Add a ``satisfies`` (spec to req) or ``verifies`` (verification to req/spec) link."""
        return self._change_link(from_id, to_id, relation, add=True)

    def unlink_items(self, from_id: str, to_id: str, relation: Relation) -> Item:
        """Remove a previously created link."""
        return self._change_link(from_id, to_id, relation, add=False)

    @_atomic
    def report_verification(
        self,
        item_id: str,
        result: VerificationResult,
        *,
        evidence: str = "",
        run_ref: str | None = None,
        attachments: Sequence[NewAttachment] = (),
    ) -> Item:
        """Record the outcome of an approved verification and re-derive its targets.

        Only people report manual verifications. ``fail`` and ``blocked`` need an explanation.
        A requirement or spec becomes ``verified`` once it is ``implemented`` and all its
        verifications are approved and passed; a failure on a ``verified`` item sends it to
        ``stale``.
        """
        self._require_writable()
        item = self._require(item_id)
        if item.type is not ItemType.VERIFICATION:
            raise ValidationFailedError(
                f"Results can only be reported on verifications, not a {item.type.value}.",
                field="id",
            )
        if item.method is VerificationMethod.MANUAL and self.actor is not Actor.HUMAN:
            raise ForbiddenForAgentError(
                f"{item_id} is a manual verification: its result is reserved for humans.",
                hint="A person must run manual verifications; ask them to run it in the "
                "Test cases tab.",
            )
        if item.status is not Status.APPROVED:
            raise InvalidTransitionError(
                f"A result cannot be reported on a {item.status.value} verification.",
                hint="It must be proposed and approved by a person first.",
                current=item.status.value,
            )
        text = evidence.strip()
        if result in _NEEDS_EXPLANATION and not text:
            raise ValidationFailedError(
                f"Explain why the result is '{result.value}'.",
                hint="Say what happened so that it can be acted on.",
                field="evidence",
            )
        if len(text) > MAX_EVIDENCE_CHARS:
            raise ValidationFailedError(
                f"The evidence is too long (maximum {MAX_EVIDENCE_CHARS} characters).",
                field="evidence",
            )
        files = self._check_evidence(item, attachments)
        extra: dict[str, Any] = {"result": result.value, "run_ref": run_ref}
        if text:
            extra["evidence"] = text
        if files:
            extra["attachments"] = self._store(item_id, files)
        item.result, item.evidence, item.run_ref = result, text, run_ref
        self._storage.save(item)
        self._audit("report_verification", item_id, **extra)
        self._refresh_targets(item)
        return item

    # -------------------------------------------------------------- internals

    def _stale_reason(self, item_id: str) -> StaleReason:
        about_item = self._storage.log_entries(involving=item_id)
        entries = [e for e in about_item if e.get("id") == item_id]
        cause = next(
            (
                e
                for e in reversed(entries)
                if e.get("action") == "mark_stale"
                or (e.get("action") == "derive_status" and e.get("to_status") == Status.STALE.value)
            ),
            None,
        )
        if cause is None:
            return StaleReason(kind="unknown")
        if cause.get("action") == "derive_status":
            return StaleReason(kind="failed_verification", ts=cause.get("ts"))

        caused_by = cause.get("caused_by")
        change: dict[str, Any] = {}
        if isinstance(caused_by, str):
            # The change behind it is the last edit or move logged before the stale entry.
            related = self._storage.log_entries(involving=caused_by)
            position = max((i for i, e in enumerate(related) if e == cause), default=len(related))
            change = next(
                (
                    e
                    for e in reversed(related[:position])
                    if e.get("id") == caused_by and e.get("action") in _CHANGE_ACTIONS
                ),
                {},
            )
        return StaleReason(
            kind="upstream_change",
            caused_by=caused_by,
            changed_by=change.get("actor"),
            change=_CHANGE_ACTIONS.get(str(change.get("action"))),
            ts=cause.get("ts"),
        )

    def _require(self, item_id: str) -> Item:
        parse_id(item_id)  # Validates the format before touching storage.
        item = self._storage.get(item_id)
        if item is None:
            raise NotFoundError(
                f"Item {item_id} does not exist.",
                hint="Use list_items to find valid ids.",
                id=item_id,
            )
        return item

    @staticmethod
    def _check_revision(item: Item, expected_revision: str) -> None:
        if item.revision != expected_revision:
            raise RevisionConflictError(
                f"{item.id} changed since it was read.",
                hint=f"Re-read the item (current revision: {item.revision}) and retry.",
                current_revision=item.revision,
            )

    def _check_new_parent(self, item: Item, new_parent_id: str) -> None:
        if item.type is ItemType.EPIC:
            raise InvalidParentError(
                f"{item.id} is an epic: epics are roots and cannot be moved.",
                hint="Move the features under it instead.",
            )
        validate_parent(item.type, new_parent_id)
        self._require(new_parent_id)

    def _require_writable(self) -> None:
        if self.readonly:
            raise ReadonlyModeError(
                "The workspace is in read-only mode.",
                hint="Restart without --readonly to allow changes.",
            )

    @staticmethod
    def _build(**data: Any) -> Item:
        try:
            return Item.model_validate(data)
        except ValidationError as error:
            first = error.errors()[0]
            field = ".".join(str(part) for part in first["loc"])
            raise ValidationFailedError(
                f"Invalid value for '{field}': {first['msg']}.",
                field=field,
            ) from error

    @_atomic
    def _transition(self, item_id: str, target: Status, action: str, **extra: Any) -> Item:
        self._require_writable()
        item = self._require(item_id)
        check_transition(item.status, target, self.actor)
        previous = item.status
        item.status = target
        self._storage.save(item)
        self._audit(action, item_id, from_status=previous.value, to_status=target.value, **extra)
        if item.type is ItemType.VERIFICATION:
            self._refresh_targets(item)  # Only approved verifications count.
        return item

    @_atomic
    def _change_link(self, from_id: str, to_id: str, relation: Relation, *, add: bool) -> Item:
        self._require_writable()
        source_type, target_types = _link_rule(relation)
        source = self._require(from_id)
        target = self._require(to_id)
        if source.type is not source_type or target.type not in target_types:
            raise ValidationFailedError(
                f"A '{relation}' link cannot go from a {source.type.value} "
                f"to a {target.type.value}.",
                hint="satisfies: spec -> req; verifies: verification -> req or spec.",
                relation=relation,
            )
        original = source.model_copy(deep=True)
        links: list[str] = getattr(source, relation)
        if add:
            if to_id == source.parent:
                raise ValidationFailedError(
                    f"{to_id} is already the parent of {from_id}.",
                    hint="The parent link is implicit; no extra link is needed.",
                )
            if to_id in links:
                return source  # Already linked: nothing changes, nothing to audit.
            links.append(to_id)
        else:
            if to_id not in links:
                raise NotFoundError(
                    f"No '{relation}' link from {from_id} to {to_id}.",
                    hint="Check the item's current links with get_item.",
                )
            links.remove(to_id)

        extra: dict[str, Any] = {"to": to_id, "relation": relation}
        # An agent changing what a reviewed test case proves sends it back to review.
        resets = (
            relation == "verifies"
            and self.actor is Actor.AGENT
            and source.status in (Status.APPROVED, Status.STALE)
        )
        if resets:
            source.status = status_after_edit(original.status)
            extra |= {"from_status": original.status.value, "to_status": source.status.value}
        self._audit("link_items" if add else "unlink_items", from_id, **extra)
        if resets:
            self._invalidate_result(source, "relink")
        self._storage.save(source)
        if relation == "verifies":
            self._refresh_targets(original, source)
        return source

    def _mark_dependents_stale(self, root_id: str) -> None:
        verifications: list[Item] = []
        for dependent in _staleable_dependents(Graph(self._storage.all()), root_id):
            check_transition(dependent.status, Status.STALE, Actor.SYSTEM)
            dependent.status = Status.STALE
            self._audit("mark_stale", dependent.id, actor=Actor.SYSTEM, caused_by=root_id)
            self._invalidate_result(dependent, "stale")
            self._storage.save(dependent)
            if dependent.type is ItemType.VERIFICATION:
                verifications.append(dependent)
        # Once everything is stale, so that no item is derived from a half-applied change.
        for verification in verifications:
            self._refresh_targets(verification)

    def _invalidate_result(self, item: Item, cause: str) -> None:
        """Make a verification's result stop counting, keeping it in the history.

        The caller saves the item.
        """
        if item.result is None:
            return
        reports = [
            e
            for e in self._storage.log_entries(involving=item.id)
            if e.get("id") == item.id and e.get("action") == "report_verification"
        ]
        self._audit(
            "clear_result",
            item.id,
            actor=Actor.SYSTEM,
            cause=cause,
            previous_result=item.result.value,
            previous_evidence=item.evidence,
            previous_run_ref=item.run_ref,
            attachments=reports[-1].get("attachments", []) if reports else [],
        )
        item.result, item.evidence, item.run_ref = None, "", None

    def _refresh_targets(self, *versions: Item) -> None:
        """Re-derive everything a verification verifies (before and after a change)."""
        targets = [t for v in versions for t in (v.parent, *v.verifies)]
        for target in dict.fromkeys(targets):
            if target is not None:
                self._refresh_verified(target)

    def _refresh_verified(self, item_id: str) -> None:
        """Re-derive a requirement's or spec's status from its verification results."""
        graph = Graph(self._storage.all())
        item = graph.get(item_id)
        if item is None or item.type not in (ItemType.REQ, ItemType.SPEC):
            return
        target = _derived(graph, item)
        if target is not item.status:
            self._system_transition(item, target)

    def _check_evidence(
        self, item: Item, attachments: Sequence[NewAttachment]
    ) -> list[CheckedAttachment]:
        if not attachments:
            return []
        if self.actor is not Actor.HUMAN:
            raise ForbiddenForAgentError(
                "Attaching evidence files is reserved for humans.",
                hint="Describe what happened in the evidence text instead.",
            )
        if item.type is not ItemType.VERIFICATION:
            raise ValidationFailedError(
                f"Files can only be attached to verifications, not a {item.type.value}.",
                field="attachments",
            )
        return check_attachments(attachments)

    def _store(self, item_id: str, files: list[CheckedAttachment]) -> list[str]:
        ids: list[str] = []
        for file in files:
            attachment = Attachment(
                id=uuid.uuid4().hex,
                item_id=item_id,
                name=file.name,
                media_type=file.media_type,
                size=len(file.data),
                sha256=hashlib.sha256(file.data).hexdigest(),
                actor=self.actor.value,
                created_at=datetime.now(UTC).isoformat(timespec="seconds"),
            )
            self._storage.add_attachment(attachment, file.data)
            ids.append(attachment.id)
        return ids

    def _with_attachments(self, entry: ActivityEntry) -> ActivityEntry:
        for attachment_id in entry.details.get("attachments", []):
            found = self._storage.get_attachment(attachment_id)
            if found is not None:
                entry.attachments.append(found[0])
        return entry

    def _simulate(
        self, operation: Callable[[Service], object]
    ) -> tuple[dict[str, Item], dict[str, Item]]:
        """Run an operation on a throwaway copy of the items: the exact preview of it.

        Returns the items before and after. Nothing in the workspace changes.
        """
        scratch = _Scratch(self._storage.all())
        before = {item.id: item for item in scratch.all()}
        operation(Service(scratch, self.actor))
        return before, {item.id: item for item in scratch.all()}

    def _system_transition(self, item: Item, target: Status) -> None:
        check_transition(item.status, target, Actor.SYSTEM)
        previous = item.status
        item.status = target
        self._storage.save(item)
        self._audit(
            "derive_status",
            item.id,
            actor=Actor.SYSTEM,
            from_status=previous.value,
            to_status=target.value,
        )

    def _audit(
        self, action: str, item_id: str, *, actor: Actor | None = None, **extra: Any
    ) -> None:
        self._storage.append_log(
            {
                "ts": datetime.now(UTC).isoformat(timespec="seconds"),
                "actor": (actor or self.actor).value,
                "action": action,
                "id": item_id,
                **extra,
            }
        )


def _to_activity(entry: dict[str, Any]) -> ActivityEntry:
    reserved = {"ts", "actor", "action", "id"}
    return ActivityEntry(
        ts=str(entry.get("ts", "")),
        actor=str(entry.get("actor", "")),
        action=str(entry.get("action", "")),
        item_id=entry.get("id"),
        details={k: v for k, v in entry.items() if k not in reserved},
    )


def _link_rule(relation: str) -> tuple[ItemType, frozenset[ItemType]]:
    rule = LINK_RULES.get(relation)
    if rule is None:
        raise ValidationFailedError(
            f"Unknown relation: {relation!r}.",
            hint=f"Use one of: {', '.join(LINK_RULES)}.",
            field="relation",
        )
    return rule


def _staleable_dependents(graph: Graph, root_id: str) -> list[Item]:
    """Everything depending on ``root_id`` that a change to it would turn ``stale``."""
    found = [graph.get(dependent_id) for dependent_id in graph.dependents(root_id)]
    return sorted((i for i in found if i is not None and i.status in _STALEABLE), key=_sort_key)


def _derived(graph: Graph, item: Item) -> Status:
    # An unapproved verification proves nothing: it counts as not passed.
    results = [
        v.result if v.status is Status.APPROVED else None for v in graph.verifications_for(item.id)
    ]
    return derived_status(item.status, results)


def _moved(item: Item, new_parent_id: str) -> Item:
    """The item as it is right after moving: new parent and status, no redundant link."""
    moved = item.model_copy(deep=True)
    moved.parent = new_parent_id
    moved.status = status_after_edit(item.status)
    for links in (moved.satisfies, moved.verifies):
        if new_parent_id in links:
            links.remove(new_parent_id)
    return moved


def _removed_links(before: Item, after: Item) -> list[RemovedLink]:
    relations: tuple[Relation, ...] = ("satisfies", "verifies")
    return [
        RemovedLink(relation=relation, to=target)
        for relation in relations
        for target in getattr(before, relation)
        if target not in getattr(after, relation)
    ]


def _newly_stale(before: dict[str, Item], after: dict[str, Item], root_id: str) -> list[str]:
    """Dependents of ``root_id`` that turned ``stale`` between two snapshots."""
    dependents = Graph(after.values()).dependents(root_id)
    found = [
        item
        for item in after.values()
        if item.id in dependents
        and item.status is Status.STALE
        and before[item.id].status is not Status.STALE
    ]
    return [item.id for item in sorted(found, key=_sort_key)]


def _cleared(before: dict[str, Item], after: dict[str, Item]) -> list[str]:
    found = [i for i in after.values() if i.result is None and before[i.id].result is not None]
    return [item.id for item in sorted(found, key=_sort_key)]


def _sort_key(item: Item) -> tuple[int, int]:
    return _TYPE_ORDER.index(item.type), parse_id(item.id)[1]
