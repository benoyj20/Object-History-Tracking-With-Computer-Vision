"""History-load messages reach the page through /health, so they must not name local paths."""

from pathlib import Path

from objhist_service.history import _without_paths


def test_history_path_is_named_plainly() -> None:
    path = Path("C:/Program Files/objhist/history.sqlite")

    message = _without_paths(f"no such table in {path}", path)

    assert message == "no such table in the history file"


def test_other_absolute_paths_are_removed() -> None:
    message = (
        r"cannot read C:\Users\someone\preset.toml; also /home/someone/h.sqlite, "
        r"\\server\share\f.toml and 'D:/x/y.toml'"
    )

    cleaned = _without_paths(message, Path("C:/elsewhere/history.sqlite"))

    assert cleaned == "cannot read <path> also <path> <path> and '<path>'"


def test_ordinary_slashes_are_kept() -> None:
    message = "counts 2/3 and/or session 2026-12-01-0900/000001.jpg"

    assert _without_paths(message, Path("C:/elsewhere/history.sqlite")) == message
