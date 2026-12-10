"""Serving counter photos to the local web page, downscaled and without metadata.

A photo is found only through the history: the frame ID (`<session_id>/<file>`, the path
relative to the sequences folder, ADR 0005) must be a photo the preset's detector processed,
and the resolved file must stay inside the sequences folder. Thumbnails are written once to
a cache under the Git-ignored data folder, then served from there. EXIF (including GPS), ICC
and XMP data are never copied into a thumbnail; orientation is applied to the pixels first,
because the detector's boxes are in the upright photo's pixels.
"""

import hashlib
import logging
import re
import tempfile
import threading
from pathlib import Path

from PIL import Image, ImageOps

from objhist_assistant.history_reader import HistoryReader

SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
"""The session folder names the dataset tools allow (counter_labels/sessions.py)."""
PHOTO_FILE_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:[Jj][Pp][Ee]?[Gg]|[Pp][Nn][Gg])$")
"""Case-insensitive extension (phones write `.JPG`), spelled out rather than with a flag: the
route passes `.pattern` to FastAPI as a plain string, which would drop `re.IGNORECASE`."""

THUMBNAIL_SIZES = (640, 1280)
"""Longest edge in pixels: 640 for lists and phones, 1280 for the snapshot stage."""
FULL_SIZE = "full"
"""The photo at its own resolution, for "open the original". It is still re-encoded, so it
carries no metadata either."""
PHOTO_SIZES = (*(str(size) for size in THUMBNAIL_SIZES), FULL_SIZE)
"""The `size` values the photo route accepts."""
THUMBNAIL_QUALITY = 82
FULL_SIZE_QUALITY = 90
WEBP_MAX_EDGE_PX = 16383
"""WebP cannot store a longer edge; a larger photo is scaled down to fit."""

_log = logging.getLogger(__name__)
_key_locks: dict[str, threading.Lock] = {}
_key_locks_guard = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    """One lock per thumbnail, so concurrent first requests make it once. The dict holds one
    small lock per photo and size ever requested, which is bounded by the history."""
    with _key_locks_guard:
        return _key_locks.setdefault(key, threading.Lock())


class PhotoUnavailableError(Exception):
    """The photo is in the history but its file is not on this machine or cannot be read."""


def photo_path(reader: HistoryReader, sequences_dir: Path, frame_id: str) -> Path | None:
    """The file of a photo the history knows, or None for anything else."""
    session_id, _, filename = frame_id.partition("/")
    if not (SESSION_ID_PATTERN.match(session_id) and PHOTO_FILE_PATTERN.match(filename)):
        return None
    if reader.photo(frame_id) is None:
        return None
    root = sequences_dir.resolve()
    candidate = (root / session_id / filename).resolve()
    if not candidate.is_relative_to(root):
        return None
    return candidate


def thumbnail(source: Path, cache_dir: Path, frame_id: str, size: str) -> Path:
    """The cached WebP copy of `source` at `size` (one of `PHOTO_SIZES`), made on first use.
    The cache key includes the source's modification time, so a replaced photo gets a new
    copy."""
    if size not in PHOTO_SIZES:
        raise ValueError(f"size must be one of {', '.join(PHOTO_SIZES)}")
    try:
        modified_ns = source.stat().st_mtime_ns
    except OSError as error:
        raise PhotoUnavailableError(f"photo {frame_id} is not on this machine") from error
    key = hashlib.sha256(f"{frame_id}\n{size}\n{modified_ns}".encode()).hexdigest()[:32]
    target = cache_dir / f"{key}.webp"
    if target.is_file():
        return target
    with _lock_for(key):
        if target.is_file():
            return target
        cache_dir.mkdir(parents=True, exist_ok=True)
        return _write_thumbnail(source, target, frame_id, size)


def _write_thumbnail(source: Path, target: Path, frame_id: str, size: str) -> Path:
    full = size == FULL_SIZE
    edge_px = WEBP_MAX_EDGE_PX if full else int(size)
    # A unique partial file in the cache folder, renamed into place once complete. Errors keep
    # their detail (which names local paths) in the server log, never in the response.
    handle, partial_name = tempfile.mkstemp(dir=target.parent, suffix=".partial")
    partial = Path(partial_name)
    try:
        with open(handle, "wb") as out:
            with Image.open(source) as original:
                upright = ImageOps.exif_transpose(original)
                rgb = upright.convert("RGB")
            # Only ever shrink: contain() would also enlarge a photo smaller than the size, and
            # `full` must keep the photo's own pixels.
            small = ImageOps.contain(rgb, (edge_px, edge_px)) if max(rgb.size) > edge_px else rgb
            # A new image object carries no info dict from the source; no exif/icc/xmp is passed.
            Image.frombytes("RGB", small.size, small.tobytes()).save(
                out,
                format="WEBP",
                quality=FULL_SIZE_QUALITY if full else THUMBNAIL_QUALITY,
                method=4,
            )
        partial.replace(target)
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        partial.unlink(missing_ok=True)
        if isinstance(error, PermissionError) and target.is_file():
            # Windows refuses to replace a file that is open; another process made it already.
            return target
        _log.warning("thumbnail of %s failed: %s", frame_id, error)
        raise PhotoUnavailableError(f"photo {frame_id} cannot be read") from error
    return target
