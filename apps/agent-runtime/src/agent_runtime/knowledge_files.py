"""A knowledge file, turned into text on the processing agent's computer (docs/shared-memory-plan.md, "Knowledge files").

Text files are read as UTF-8; PDF, Word, Excel and images go through Docling (built into the image with its models, no
download at runtime): every file becomes Markdown, so tables keep their rows and columns for extraction. Images and
scanned pages are read by OCR only; the model never reads an image. Docling runs in a separate process with a time limit,
so a bad file can't hang or crash the runtime.

The platform's limits are checked before anything else, and before any model call: the size by type, and for a
spreadsheet the rows (every sheet together) and the columns (its widest sheet) actually in it. Anything that can't be
read is a failure code the console shows in words (KnowledgeFailure).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

GROUPS = {"txt": "TEXT", "md": "TEXT", "csv": "TEXT", "docx": "TEXT", "pdf": "PDF", "png": "IMAGE", "jpg": "IMAGE", "jpeg": "IMAGE", "xlsx": "XLSX"}
SIZE_LIMIT = {"PDF": "KNOWLEDGE_PDF_MAX_BYTES", "IMAGE": "KNOWLEDGE_IMAGE_MAX_BYTES", "TEXT": "KNOWLEDGE_TEXT_MAX_BYTES", "XLSX": "KNOWLEDGE_XLSX_MAX_BYTES"}
DEFAULT_LIMITS = {
    "KNOWLEDGE_PDF_MAX_BYTES": 5 * 1024 * 1024,
    "KNOWLEDGE_IMAGE_MAX_BYTES": 5 * 1024 * 1024,
    "KNOWLEDGE_TEXT_MAX_BYTES": 3 * 1024 * 1024,
    "KNOWLEDGE_XLSX_MAX_BYTES": 5 * 1024 * 1024,
    "KNOWLEDGE_XLSX_MAX_ROWS": 1000,
    "KNOWLEDGE_XLSX_MAX_COLUMNS": 100,
}
#-- a conversion that takes longer is given up (a crash or a timeout: UNREADABLE_FILE)
CONVERT_SECONDS = 300
#-- Docling's models, bundled in the image
MODELS = os.environ.get("DOCLING_ARTIFACTS_PATH", "/opt/docling-models")
#-- Office files saved with a password are an OLE container, not a zip
OLE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"


class Unreadable(Exception):
    """The file can't be processed: `code` is its KnowledgeFailure, `limit` the SystemSetting it broke (TOO_LARGE)."""

    def __init__(self, code: str, detail: str = "", limit: str = "") -> None:
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code, self.limit = code, limit


def group_of(name: str) -> str | None:
    return GROUPS.get(os.path.splitext(name)[1].lower().lstrip("."))


def limits_of(found: dict | None) -> dict:
    return {key: int((found or {}).get(key) or value) for key, value in DEFAULT_LIMITS.items()}


def _column_number(letters: str) -> int:
    number = 0
    for letter in letters.upper():
        number = number * 26 + ord(letter) - 64
    return number


def sheet_size(data: bytes) -> tuple[int, int]:
    """An .xlsx's rows (every sheet together) and columns (its widest sheet), from the cells actually in it."""
    rows, columns = 0, 0
    try:
        with zipfile.ZipFile(_bytes_file(data)) as book:
            for name in book.namelist():
                if not re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name):
                    continue
                xml = book.read(name).decode("utf-8", "replace")
                rows += len(re.findall(r"<row[\s>]", xml))
                cells = re.findall(r"<c\s[^>]*\br=\"([A-Z]{1,3})\d+\"", xml)
                columns = max([columns, *(_column_number(letters) for letters in cells)])
    except (zipfile.BadZipFile, KeyError, ValueError) as error:
        raise Unreadable("UNREADABLE_FILE", str(error)) from error
    return rows, columns


def _bytes_file(data: bytes):
    import io

    return io.BytesIO(data)


def check(name: str, data: bytes, limits: dict) -> str:
    """The file's type group, if it is within the platform's limits; else Unreadable (before any conversion or model call)."""
    group = group_of(name)
    if not group:
        raise Unreadable("UNSUPPORTED_TYPE", name)
    size_key = SIZE_LIMIT[group]
    if len(data) > limits[size_key]:
        raise Unreadable("TOO_LARGE", f"{len(data)} bytes", size_key)
    extension = os.path.splitext(name)[1].lower()
    if extension in (".docx", ".xlsx") and data.startswith(OLE):
        raise Unreadable("PASSWORD_PROTECTED", name)
    if group == "XLSX":
        rows, columns = sheet_size(data)
        if rows > limits["KNOWLEDGE_XLSX_MAX_ROWS"]:
            raise Unreadable("TOO_LARGE", f"{rows} rows", "KNOWLEDGE_XLSX_MAX_ROWS")
        if columns > limits["KNOWLEDGE_XLSX_MAX_COLUMNS"]:
            raise Unreadable("TOO_LARGE", f"{columns} columns", "KNOWLEDGE_XLSX_MAX_COLUMNS")
    return group


def to_text(name: str, data: bytes, limits: dict | None = None, seconds: int = CONVERT_SECONDS) -> str:
    """The file as text (Markdown for what Docling reads), within the platform's limits; Unreadable otherwise."""
    limits = limits_of(limits)
    check(name, data, limits)
    extension = os.path.splitext(name)[1].lower()
    if extension in (".txt", ".md", ".csv"):
        text = data.decode("utf-8", "replace").replace("\x00", "")
    else:
        text = _convert(extension, data, seconds)
    if not text.strip():
        raise Unreadable("NO_TEXT", name)
    return text


#-- someone waits for the reply: a file the agent reads in a chat gets less time than knowledge processing
READ_SECONDS = 90
#-- an unreadable file, in words for the agent (it tells the sender)
UNREADABLE_WORDS = {
    "TOO_LARGE": "it is too large to read",
    "PASSWORD_PROTECTED": "it is password protected",
    "NO_TEXT": "there is no text in it",
    "UNSUPPORTED_TYPE": "this type of file can't be read as text",
    "UNREADABLE_FILE": "it couldn't be read",
}
#-- files read so far, by path, modification time and size: a file is converted once, however many parts are read
_read: dict[tuple[str, float, int], str] = {}


def read_file(path: str, seconds: int = READ_SECONDS) -> str:
    """A received file, read when the agent asks (docs/internal-channel-plan.md: files are delivered, not pre-read): PDF,
    scanned PDF, Word, Excel and images through Docling as Markdown, text as it is; another type as text when it is
    UTF-8. Unreadable when it can't be read."""
    stat = os.stat(path)
    key = (path, stat.st_mtime, stat.st_size)
    if key not in _read:
        with open(path, "rb") as handle:
            data = handle.read()
        name = os.path.basename(path)
        if group_of(name):
            text = to_text(name, data, seconds=seconds)
        else:
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError as error:
                raise Unreadable("UNSUPPORTED_TYPE", name) from error
            if not text.strip():
                raise Unreadable("NO_TEXT", name)
        if len(_read) > 32:
            _read.clear()
        _read[key] = text
    return _read[key]


def _convert(extension: str, data: bytes, seconds: int) -> str:
    """Docling, in a process of its own: the Markdown it makes, or Unreadable."""
    with tempfile.TemporaryDirectory(prefix="knowledge-") as folder:
        path = os.path.join(folder, f"file{extension}")
        with open(path, "wb") as handle:
            handle.write(data)
        try:
            done = subprocess.run([sys.executable, "-m", "agent_runtime.knowledge_files", path], capture_output=True, timeout=seconds, check=False)
        except subprocess.TimeoutExpired as error:
            raise Unreadable("UNREADABLE_FILE", f"not read within {seconds} s") from error
    try:
        answer = json.loads(done.stdout.decode("utf-8", "replace").strip().splitlines()[-1])
    except (IndexError, ValueError) as error:
        raise Unreadable("UNREADABLE_FILE", f"the converter stopped ({done.returncode})") from error
    if answer.get("error"):
        message = str(answer["error"])
        if extension == ".pdf" and (b"/Encrypt" in data or re.search(r"password|encrypt", message, re.I)):
            raise Unreadable("PASSWORD_PROTECTED", message[:200])
        raise Unreadable("UNREADABLE_FILE", message[:200])
    return str(answer.get("markdown") or "")


def _docling(path: str) -> str:
    """In the converter's process: Docling with the bundled models, OCR by RapidOCR, enrichments off."""
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions, RapidOcrOptions
    from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption

    options = PdfPipelineOptions(artifacts_path=MODELS if os.path.isdir(MODELS) else None)
    options.do_ocr = True
    options.ocr_options = RapidOcrOptions()
    options.do_table_structure = True
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options), InputFormat.IMAGE: ImageFormatOption(pipeline_options=options)})
    return converter.convert(path).document.export_to_markdown()


if __name__ == "__main__":
    try:
        print(json.dumps({"markdown": _docling(sys.argv[1])}))
    except Exception as error:  # noqa: BLE001 - every failure is reported to the parent as one line
        print(json.dumps({"error": f"{type(error).__name__}: {error}"}))
