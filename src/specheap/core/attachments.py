"""Evidence files: what may be attached to a verification and how it is checked.

Uploaded files are untrusted. Their media type is decided from their content, never from what
the client declares, and only formats that cannot run anything when served are accepted.
"""

from __future__ import annotations

from collections.abc import Sequence

from pydantic import BaseModel

from specheap.core.errors import ValidationFailedError

MAX_ATTACHMENTS = 5
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_NAME_CHARS = 200

TEXT_TYPE = "text/plain"
IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})

_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
    (b"%PDF-", "application/pdf"),
)


class NewAttachment(BaseModel):
    """A file a person wants to attach."""

    name: str
    data: bytes


class Attachment(BaseModel):
    """What is known about a stored file (its content is read separately)."""

    id: str
    item_id: str
    name: str
    media_type: str
    size: int
    sha256: str
    actor: str
    created_at: str


class CheckedAttachment(BaseModel):
    """A file that passed every check and is ready to be stored."""

    name: str
    media_type: str
    data: bytes


def detect_media_type(data: bytes) -> str | None:
    """The media type of a file judging by its content, or ``None`` if it is not allowed.

    Anything that is valid UTF-8 without NUL bytes is plain text, markup included: it is only
    ever served and shown as text.
    """
    for signature, media_type in _SIGNATURES:
        if data.startswith(signature):
            return media_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if b"\x00" in data:
        return None
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return TEXT_TYPE


def clean_name(name: str) -> str:
    """The base name of a file without control characters, never empty."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    printable = "".join(char for char in base if char.isprintable()).strip(" .")
    return printable[-MAX_NAME_CHARS:] or "attachment"


def check_attachments(files: Sequence[NewAttachment]) -> list[CheckedAttachment]:
    """Validate a whole submission: one bad file rejects all of it."""
    if len(files) > MAX_ATTACHMENTS:
        raise ValidationFailedError(
            f"Too many files: {len(files)} (maximum {MAX_ATTACHMENTS}).",
            hint="Attach fewer files.",
            field="attachments",
        )
    checked: list[CheckedAttachment] = []
    for file in files:
        name = clean_name(file.name)
        if not file.data:
            raise ValidationFailedError(f"'{name}' is empty.", field="attachments")
        if len(file.data) > MAX_ATTACHMENT_BYTES:
            raise ValidationFailedError(
                f"'{name}' is too large (maximum {MAX_ATTACHMENT_BYTES // (1024 * 1024)} MB).",
                field="attachments",
            )
        media_type = detect_media_type(file.data)
        if media_type is None:
            raise ValidationFailedError(
                f"'{name}' is not an allowed type of file.",
                hint="Attach PNG, JPEG, GIF, WebP, PDF or UTF-8 text files.",
                field="attachments",
            )
        checked.append(CheckedAttachment(name=name, media_type=media_type, data=file.data))
    return checked
