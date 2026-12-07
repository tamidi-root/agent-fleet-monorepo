"""Images sent in a chat app's thread (Slack, Lark, Telegram): read and checked here, uploaded by each app's module."""

from __future__ import annotations

import os
import uuid
from dataclasses import dataclass

#-- at most this many images in one message (docs/agent-git-access-plan.md §3 step 5)
MAX_IMAGES = 5
#-- the smallest of the apps' limits (Telegram's photos, Lark's images)
MAX_IMAGE_BYTES = 10 * 1024 * 1024
KINDS = {b"\x89PNG\r\n\x1a\n": ("image/png", ".png"), b"\xff\xd8\xff": ("image/jpeg", ".jpg")}


@dataclass
class Image:
    name: str
    data: bytes
    kind: str


def read_images(paths: list[str] | None) -> list[Image]:
    """The images to send, read and checked: PNG or JPEG files (by their content), at most MAX_IMAGES, each at most
    MAX_IMAGE_BYTES. A ValueError says what is wrong, before anything is sent."""
    paths = list(paths or [])
    if len(paths) > MAX_IMAGES:
        raise ValueError(f"at most {MAX_IMAGES} images in a message")
    out = []
    for path in paths:
        try:
            with open(path, "rb") as handle:
                data = handle.read(MAX_IMAGE_BYTES + 1)
        except OSError as error:
            raise ValueError(f"{os.path.basename(path)} can't be read ({error.strerror or error})") from None
        if len(data) > MAX_IMAGE_BYTES:
            raise ValueError(f"{os.path.basename(path)} is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB")
        found = next((kind for magic, kind in KINDS.items() if data.startswith(magic)), None)
        if not found:
            raise ValueError(f"{os.path.basename(path)} isn't a PNG or JPEG image")
        stem = os.path.splitext(os.path.basename(path))[0] or "image"
        out.append(Image(stem + found[1], data, found[0]))
    return out


def multipart(fields: dict[str, str], files: list[tuple[str, Image]]) -> tuple[bytes, str]:
    """A multipart/form-data body and its content type: text fields, then files as (field, image)."""
    boundary = f"----fleet{uuid.uuid4().hex}"
    out = bytearray()
    for name, value in fields.items():
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'.encode() + str(value).encode() + b"\r\n"
    for name, image in files:
        out += (f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{image.name}"\r\n'
                f"Content-Type: {image.kind}\r\n\r\n").encode() + image.data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"
