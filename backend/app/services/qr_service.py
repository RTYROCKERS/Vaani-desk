"""Local SVG and PNG QR codes (no third-party QR APIs, no Pillow dependency)."""
from __future__ import annotations

import base64
import io
import struct
import zlib

import qrcode
import qrcode.image.svg


def qr_svg(data: str) -> str:
    img = qrcode.make(data, image_factory=qrcode.image.svg.SvgPathImage, box_size=10, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode("utf-8")


def qr_data_uri(data: str) -> str:
    return "data:image/svg+xml;base64," + base64.b64encode(qr_svg(data).encode("utf-8")).decode("ascii")


def _png_chunk(tag: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)


def qr_png(data: str, *, box_size: int = 10, border: int = 4) -> bytes:
    """Pure-Python 8-bit grayscale PNG for WhatsApp / mobile sharing (black modules on white)."""
    qr = qrcode.QRCode(border=border)
    qr.add_data(data)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    size = len(matrix) * box_size

    rows: list[bytes] = []
    black = b"\x00" * box_size
    white = b"\xff" * box_size
    for row in matrix:
        scanline = b"\x00" + b"".join(black if cell else white for cell in row)
        rows.extend([scanline] * box_size)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 0, 0, 0, 0)  # 8-bit grayscale
    idat = zlib.compress(b"".join(rows), level=6)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")
