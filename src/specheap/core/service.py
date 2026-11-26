"""Application service: the single entry point every interface goes through.

``Service`` enforces the business rules (permissions per actor, lifecycle, optimistic
concurrency, stale propagation, derived ``verified`` status and auditing). The MCP server,
CLI and web UI are thin layers on top of it.
"""

from __future__ import annotations

import functools
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Concatenate, Literal

from pydantic import BaseModel, ValidationError

from specheap.core.errors import (
    InvalidParentError,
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
    """Old and new parent whose derived status would change."""


# Moving one of these changes which items count for a derived status.
_AFFECTS_PARENTS = frozenset({ItemType.SPEC, ItemType.VERIFICATION})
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
        return ActivityPage(entries=[_to_activity(e) for e in page], total=len(entries))

    def stale_reasons(self) -> dict[str, StaleReason]:
        """Why each currently stale item is stale."""
        return {
            item.id: self._stale_reason(item.id)
            for item in self.list_items(status=Status.STALE)
        }

    def edit_impact(self, item_id: str) -> EditImpact:
        """Preview the consequences of editing an item without changing anything."""
        item = self._require(item_id)
        after = status_after_edit(item.status)
        stale: list[str] = []
        if item.status in _REVIEWED:
            graph = Graph(self._storage.all())
            stale = [d.id for d in _staleable_dependents(graph, item_id)]
        return EditImpact(
            item_id=item_id,
            status_after_edit=after,
            returns_to_review=after is not item.status,
            would_become_stale=stale,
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
        self._check_new_parent(item, new_parent_id)
        impact = MoveImpact(
            item_id=item_id,
            from_parent=item.parent,
            to_parent=new_parent_id,
            status_after_move=item.status,
            returns_to_review=False,
            would_become_stale=[],
            removed_links=[],
            parent_changes=[],
        )
        if new_parent_id == item.parent:
            return impact
        moved, impact.removed_links = _moved(item, new_parent_id)
        graph = Graph([moved if i.id == item_id else i for i in self._storage.all()])
        impact.status_after_move = moved.status
        impact.returns_to_review = moved.status is not item.status
        if item.status in _REVIEWED:
            impact.would_become_stale = [d.id for d in _staleable_dependents(graph, item_id)]
        for parent_id in _affected_parents(item, new_parent_id):
            parent = graph.get(parent_id)
            if parent is None:
                continue
            after = _derived(graph, parent)
            if after is not parent.status:
                impact.parent_changes.append(
                    StatusChange(id=parent_id, from_status=parent.status, to_status=after)
                )
        return impact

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
    ) -> Item:
        """Create an item in ``draft`` status under a valid parent."""
        self._require_writable()
        validate_parent(item_type, parent_id)
        if parent_id is not None:
            self._require(parent_id)
        item = self._build(
            id=format_id(item_type, self._storage.next_number(item_type)),
            type=item_type,
            title=title,
            parent=parent_id,
            body=body,
        )
        self._storage.save(item)
        self._audit("create_item", item.id, parent=parent_id)
        if item_type is ItemType.VERIFICATION and parent_id is not None:
            self._refresh_verified(parent_id)  # A new verification has not passed yet.
        return item

    @_atomic
    def update_item(self, item_id: str, patch: dict[str, Any], expected_revision: str) -> Item:
        """Edit title/body using optimistic concurrency.

        Editing a reviewed item sends it back to ``proposed`` and marks everything that
        depends on it as ``stale``.
        """
        self._require_writable()
        item = self._require(item_id)
        self._check_revision(item, expected_revision)
        unknown = set(patch) - EDITABLE_FIELDS
        if unknown:
            raise ValidationFailedError(
                f"Fields cannot be edited: {', '.join(sorted(unknown))}.",
                hint=f"Editable fields: {', '.join(sorted(EDITABLE_FIELDS))}.",
                fields=sorted(unknown),
            )
        updated = self._build(**{**item.model_dump(), **patch})
        if updated == item:
            return item
        previous = item.status
        updated.status = status_after_edit(previous)
        self._storage.save(updated)
        self._audit("update_item", item_id, fields=sorted(patch), previous_status=previous.value)
        if previous in _REVIEWED:
            self._mark_dependents_stale(item_id)
        return updated

    @_atomic
    def move_item(self, item_id: str, new_parent_id: str, expected_revision: str) -> Item:
        """Give an item another parent, keeping its identifier, content and descendants.

        Like an edit, moving a reviewed item sends it back to ``proposed`` and marks its
        dependents ``stale``. A link to the new parent is dropped (the parent relationship is
        implicit), and the derived status of both parents is recalculated.
        """
        item = self._require(item_id)
        self._check_revision(item, expected_revision)
        self._check_new_parent(item, new_parent_id)
        if new_parent_id == item.parent:
            return item
        moved, removed = _moved(item, new_parent_id)
        self._storage.save(moved)
        self._audit(
            "move_item",
            item_id,
            from_parent=item.parent,
            to_parent=new_parent_id,
            from_status=item.status.value,
            to_status=moved.status.value,
            removed_links=[link.model_dump() for link in removed],
        )
        if item.status in _REVIEWED:
            self._mark_dependents_stale(item_id)
        for parent_id in _affected_parents(item, new_parent_id):
            self._refresh_verified(parent_id)
        return self._require(item_id)

    def propose_item(self, item_id: str) -> Item:
        """Move an item from ``draft`` to ``proposed`` (requests human review)."""
        return self._transition(item_id, Status.PROPOSED, "propose_item")

    def approve_item(self, item_id: str) -> Item:
        """Approve a proposed item. Reserved for human actors."""
        return self._transition(item_id, Status.APPROVED, "approve_item")

    @_atomic
    def request_changes(self, item_id: str, comment: str) -> Item:
        """Send a proposed item back to ``draft`` with a reviewer's comment (humans only).

        The comment is stored in the audit log, where the author reads it through the item's
        history.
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
        return self._transition(item_id, Status.DRAFT, "request_changes", comment=text)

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
    ) -> Item:
        """Record the outcome of a verification and re-derive the status of its targets.

        A requirement or spec becomes ``verified`` once it is ``implemented`` and all its
        verifications passed; a failure on a ``verified`` item sends it to ``stale``.
        """
        self._require_writable()
        item = self._require(item_id)
        if item.type is not ItemType.VERIFICATION:
            raise ValidationFailedError(
                f"Results can only be reported on verifications, not a {item.type.value}.",
                field="id",
            )
        item.result, item.evidence, item.run_ref = result, evidence, run_ref
        self._storage.save(item)
        self._audit("report_verification", item_id, result=result.value, run_ref=run_ref)
        for target in dict.fromkeys([item.parent, *item.verifies]):
            if target is not None:
                self._refresh_verified(target)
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
        self._storage.save(source)
        self._audit("link_items" if add else "unlink_items", from_id, to=to_id, relation=relation)
        if relation == "verifies":
            self._refresh_verified(to_id)  # It changes which verifications count for the target.
        return source

    def _mark_dependents_stale(self, root_id: str) -> None:
        for dependent in _staleable_dependents(Graph(self._storage.all()), root_id):
            check_transition(dependent.status, Status.STALE, Actor.SYSTEM)
            dependent.status = Status.STALE
            self._storage.save(dependent)
            self._audit("mark_stale", dependent.id, actor=Actor.SYSTEM, caused_by=root_id)

    def _refresh_verified(self, item_id: str) -> None:
        """Re-derive a requirement's or spec's status from its verification results."""
        graph = Graph(self._storage.all())
        item = graph.get(item_id)
        if item is None or item.type not in (ItemType.REQ, ItemType.SPEC):
            return
        target = _derived(graph, item)
        if target is not item.status:
            self._system_transition(item, target)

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
    return derived_status(item.status, [v.result for v in graph.verifications_for(item.id)])


def _moved(item: Item, new_parent_id: str) -> tuple[Item, list[RemovedLink]]:
    """The item as it will be after moving, and the links that become redundant."""
    moved = item.model_copy(deep=True)
    moved.parent = new_parent_id
    moved.status = status_after_edit(item.status)
    removed: list[RemovedLink] = []
    relations: tuple[Relation, ...] = ("satisfies", "verifies")
    for relation in relations:
        links: list[str] = getattr(moved, relation)
        if new_parent_id in links:
            links.remove(new_parent_id)
            removed.append(RemovedLink(relation=relation, to=new_parent_id))
    return moved, removed


def _affected_parents(item: Item, new_parent_id: str) -> list[str]:
    """Old and new parent, when moving ``item`` can change their derived status."""
    if item.type not in _AFFECTS_PARENTS:
        return []
    return list(dict.fromkeys(p for p in (item.parent, new_parent_id) if p is not None))


def _sort_key(item: Item) -> tuple[int, int]:
    return _TYPE_ORDER.index(item.type), parse_id(item.id)[1]
