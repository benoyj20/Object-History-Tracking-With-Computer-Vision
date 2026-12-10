"""Display names for sessions ("Breakfast clean-up"), kept in a small file the service owns.

The history's SQLite format belongs to the tracking package, so names are not stored in it
(docs/adr/0011-session-names-in-a-service-file.md). They live in a JSON file, by default
`session-names.json` next to the history (`OBJHIST_SESSION_NAMES_PATH` overrides it):

    {"version": 1, "names": {"2026-12-01-0900": "Breakfast clean-up"}}

A name only labels a session for people; the session ID and its photo times stay the
session's identity. A missing file means no session has a name. A file that cannot be read
or does not match this format is an error, never an empty list, so a broken file is noticed
instead of every name silently disappearing (and then being overwritten by the next rename).
"""

import json
import os
import tempfile
import threading
import unicodedata
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

from .photos import SESSION_ID_PATTERN

MAX_SESSION_NAME_CHARACTERS = 60
"""Long enough for "Breakfast clean-up after the party", short enough for the session bar."""
FILE_VERSION = 1

_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cs"})
"""Control characters (tabs, newlines, escapes) and lone surrogates, which cannot be saved."""


class SessionNamesError(Exception):
    """The names file could not be read or written; the message names no local paths."""


def clean_session_name(raw: str) -> str | None:
    """The name to store: trimmed, or None for an empty name (which clears it). Raises
    ValueError with a message for people when the name is too long or has control
    characters."""
    name = raw.strip()
    if not name:
        return None
    if len(name) > MAX_SESSION_NAME_CHARACTERS:
        raise ValueError(f"A session name can be at most {MAX_SESSION_NAME_CHARACTERS} characters.")
    if any(unicodedata.category(character) in _FORBIDDEN_CATEGORIES for character in name):
        raise ValueError("A session name cannot contain control characters such as line breaks.")
    return name


class _NamesFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    version: Literal[1]
    names: dict[str, str]

    @field_validator("names")
    @classmethod
    def _valid_entries(cls, names: dict[str, str]) -> dict[str, str]:
        for session_id, name in names.items():
            if not SESSION_ID_PATTERN.fullmatch(session_id):
                raise ValueError(f"{session_id!r} is not a session ID")
            if clean_session_name(name) != name:
                raise ValueError(f"the name of {session_id} is empty, untrimmed or not allowed")
        return names


class SessionNames:
    """Reads the names file on every call (it is tiny), and writes it whole, atomically: a
    temporary file in the same folder replaces it, so a crash leaves the old or the new file,
    never half of one. Writes are serialised by a lock; the service is the only writer."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()

    def read(self) -> dict[str, str]:
        try:
            text = self._path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return {}
        except (OSError, UnicodeDecodeError) as error:
            raise SessionNamesError(
                f"The session names file ({self._path.name}, next to the history) could not "
                f"be read: {getattr(error, 'strerror', None) or error}."
            ) from error
        try:
            return _NamesFile.model_validate(json.loads(text)).names
        except (ValueError, ValidationError) as error:
            # json.JSONDecodeError is a ValueError. Only the first problem, without the input.
            reason = (
                error.errors(include_input=False)[0]["msg"]
                if isinstance(error, ValidationError)
                else str(error)
            )
            raise SessionNamesError(
                f"The session names file ({self._path.name}, next to the history) is not "
                f"valid ({reason}). Fix it, or delete it to clear every name."
            ) from error

    def set(self, session_id: str, name: str | None) -> None:
        """Give a session a name (already cleaned), or clear it with None."""
        with self._lock:
            names = self.read()
            if name is None:
                if session_id not in names:
                    return
                names.pop(session_id)
            else:
                names[session_id] = name
            self._write(names)

    def _write(self, names: dict[str, str]) -> None:
        body = json.dumps(
            {"version": FILE_VERSION, "names": dict(sorted(names.items()))},
            indent=2,
            ensure_ascii=False,
        )
        temporary: Path | None = None
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                "w",
                encoding="utf-8",
                dir=self._path.parent,
                prefix=f".{self._path.stem}-",
                suffix=".tmp",
                delete=False,
            ) as file:
                temporary = Path(file.name)
                file.write(body + "\n")
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, self._path)
            temporary = None
        except OSError as error:
            raise SessionNamesError(
                f"The session name could not be saved: {error.strerror or error}."
            ) from error
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
