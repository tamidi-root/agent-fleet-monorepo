"""Files sent in a chat app (Slack, Lark, Telegram, Google Chat): read and checked here, uploaded by each app's module.
Images (PNG, JPEG) go as pictures; text, PDF, Word (.docx) and Excel (.xlsx) files as documents."""

from __future__ import annotations

import io
import mimetypes
import os
import uuid
import zipfile
from dataclasses import dataclass

#-- at most this many files in one message (docs/agent-git-access-plan.md §3 step 5)
MAX_SENT = 5
#-- the smallest of the apps' limits for a picture (Telegram's photos, Lark's images)
MAX_IMAGE_BYTES = 10 * 1024 * 1024
KINDS = {b"\x89PNG\r\n\x1a\n": ("image/png", ".png"), b"\xff\xd8\xff": ("image/jpeg", ".jpg")}
PDF = ("application/pdf", ".pdf")
#-- an Office file is a zip: which one, by the part only it has
OFFICE = {
    "word/document.xml": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
    "xl/workbook.xml": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"),
}
#-- a file sent to the agent in a chat app, or sent by it as a document: at most this large (Telegram's limit on what a bot
#-- downloads; Lark takes 30 MB), and this many in one message
MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_FILES = 5
SENDABLE = "PNG or JPEG images, text files (.md, .txt, .csv, .json…), PDF, Word (.docx) or Excel (.xlsx)"


def media_type(data: bytes, name: str, given: str = "") -> str:
    """A received file's type: PNG or JPEG by its content, else what the app said, else by its name."""
    found = next((kind for magic, (kind, _) in KINDS.items() if data.startswith(magic)), None)
    return found or given or mimetypes.guess_type(name)[0] or "application/octet-stream"


@dataclass
class SentFile:
    name: str
    data: bytes
    kind: str

    @property
    def image(self) -> bool:
        """Sent as a picture (else as a document)."""
        return self.kind in ("image/png", "image/jpeg")


def kind_of(data: bytes, name: str) -> tuple[str, str] | None:
    """What a file to send is, by its content: (media type, the extension it should have), or None when it can't go."""
    found = next((kind for magic, kind in KINDS.items() if data.startswith(magic)), None)
    if found:
        return found
    if data.startswith(b"%PDF-"):
        return PDF
    if data.startswith(b"PK\x03\x04"):
        try:
            parts = set(zipfile.ZipFile(io.BytesIO(data)).namelist())
        except (zipfile.BadZipFile, ValueError):
            return None
        return next((kind for part, kind in OFFICE.items() if part in parts), None)
    if b"\x00" in data:
        return None
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    guessed = mimetypes.guess_type(name)[0] or ""
    return (guessed if guessed.startswith("text/") or guessed in ("application/json", "application/xml") else "text/plain"), ""


def read_files(paths: list[str] | None, root: str | None = None) -> list[SentFile]:
    """The files to send, read and checked: images, text, PDF, .docx or .xlsx (by their content), at most MAX_SENT, an
    image at most MAX_IMAGE_BYTES, another file at most MAX_FILE_BYTES. A relative path is in `root` (the run's working
    folder). A ValueError says what is wrong, before anything is sent."""
    paths = [str(path).strip() for path in paths or [] if str(path).strip()]
    if len(paths) > MAX_SENT:
        raise ValueError(f"at most {MAX_SENT} files in a message")
    out = []
    for path in paths:
        full = os.path.join(root, path) if root and not os.path.isabs(path) else path
        name = os.path.basename(full)
        try:
            with open(full, "rb") as handle:
                data = handle.read(MAX_FILE_BYTES + 1)
        except OSError as error:
            raise ValueError(f"{name} can't be read ({error.strerror or error})") from None
        if len(data) > MAX_FILE_BYTES:
            raise ValueError(f"{name} is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
        found = kind_of(data, name)
        if not found:
            raise ValueError(f"{name} can't be sent: only {SENDABLE}")
        kind, extension = found
        if kind in ("image/png", "image/jpeg") and len(data) > MAX_IMAGE_BYTES:
            raise ValueError(f"{name} is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB")
        #-- the name says what it is (an image always by its content); a text file keeps its own
        stem, given = os.path.splitext(name)
        if extension and (kind.startswith("image/") or given.lower() != extension):
            name = (stem or "file") + extension
        out.append(SentFile(name or "file", data, kind))
    return out


def sendable(path: str) -> bool:
    """The file can go with a chat message (read_files takes it)."""
    try:
        return bool(read_files([path]))
    except ValueError:
        return False


def multipart(fields: dict[str, str], files: list[tuple[str, SentFile]]) -> tuple[bytes, str]:
    """A multipart/form-data body and its content type: text fields, then files as (field, file)."""
    boundary = f"----fleet{uuid.uuid4().hex}"
    out = bytearray()
    for name, value in fields.items():
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'.encode() + str(value).encode() + b"\r\n"
    for name, file in files:
        out += (f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{file.name}"\r\n'
                f"Content-Type: {file.kind}\r\n\r\n").encode() + file.data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"
