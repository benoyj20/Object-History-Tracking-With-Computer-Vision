"""Session display names: the service's own names file and the rename endpoint, over the
synthetic demo history. The history itself is never written."""

import json
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from fastapi.testclient import TestClient

from objhist_service.session_names import (
    MAX_SESSION_NAME_CHARACTERS,
    SessionNames,
    SessionNamesError,
    clean_session_name,
)
from objhist_service.settings import ServiceSettings

if TYPE_CHECKING:
    from conftest import Service

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"


def names_by_session(client: TestClient) -> dict[str, str | None]:
    response = client.get("/sessions")
    assert response.status_code == 200, response.text
    return {s["session_id"]: s["name"] for s in response.json()["sessions"]}


def test_sessions_have_no_name_until_one_is_given(client: TestClient) -> None:
    assert names_by_session(client) == {MORNING: None, EVENING: None}


def test_renaming_returns_the_session_and_lists_the_name(
    client: TestClient, tmp_path: Path
) -> None:
    history_before = client.get("/sessions").json()["sessions"][0]
    response = client.put(f"/sessions/{MORNING}/name", json={"name": "  Breakfast clean-up  "})

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["name"] == "Breakfast clean-up"
    assert body["session_id"] == MORNING
    # Everything else about the session is as the history says.
    assert {k: v for k, v in body.items() if k != "name"} == {
        k: v for k, v in history_before.items() if k != "name"
    }
    assert names_by_session(client) == {MORNING: "Breakfast clean-up", EVENING: None}
    saved = json.loads((tmp_path / "session-names.json").read_text(encoding="utf-8"))
    assert saved == {"version": 1, "names": {MORNING: "Breakfast clean-up"}}


@pytest.mark.parametrize("empty", ["", "   "])
def test_an_empty_name_clears_it(client: TestClient, empty: str) -> None:
    client.put(f"/sessions/{MORNING}/name", json={"name": "Breakfast"})
    response = client.put(f"/sessions/{MORNING}/name", json={"name": empty})

    assert response.status_code == 200
    assert response.json()["name"] is None
    assert names_by_session(client)[MORNING] is None


def test_renaming_an_unknown_session_is_not_found(client: TestClient, tmp_path: Path) -> None:
    response = client.put("/sessions/2020-01-01-0000/name", json={"name": "Nope"})

    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == "not-found"
    assert not (tmp_path / "session-names.json").exists()


@pytest.mark.parametrize(
    "body",
    [
        {"name": "x" * (MAX_SESSION_NAME_CHARACTERS + 1)},
        {"name": "Breakfast\nclean-up"},
        {"name": "tab\there"},
        {"name": 5},
        {},
        {"name": "ok", "extra": True},
    ],
    ids=["too-long", "newline", "tab", "not-text", "missing", "extra-field"],
)
def test_invalid_names_are_422_problems(client: TestClient, body: dict[str, object]) -> None:
    response = client.put(f"/sessions/{MORNING}/name", json=body)

    assert response.status_code == 422
    assert response.json()["type"] == "invalid-request"
    assert names_by_session(client)[MORNING] is None


def test_a_name_of_exactly_the_limit_is_kept(client: TestClient) -> None:
    name = "é" * MAX_SESSION_NAME_CHARACTERS
    response = client.put(f"/sessions/{MORNING}/name", json={"name": name})

    assert response.status_code == 200
    assert response.json()["name"] == name


@pytest.mark.parametrize(
    "content",
    [
        "not json",
        '{"names": {}}',
        '{"version": 2, "names": {}}',
        '{"version": 1, "names": {"../etc": "x"}}',
        '{"version": 1, "names": {"2026-12-01-0900": ""}}',
        '{"version": 1, "names": {"2026-12-01-0900": 5}}',
        '{"version": 1, "names": {}, "other": 1}',
    ],
    ids=["not-json", "no-version", "new-version", "bad-id", "empty-name", "number", "extra"],
)
def test_a_bad_names_file_is_reported_not_treated_as_empty(
    client: TestClient, tmp_path: Path, content: str
) -> None:
    names_file = tmp_path / "session-names.json"
    names_file.write_text(content, encoding="utf-8")

    listed = client.get("/sessions")
    renamed = client.put(f"/sessions/{MORNING}/name", json={"name": "Breakfast"})

    for response in (listed, renamed):
        assert response.status_code == 503
        assert response.headers["content-type"] == "application/problem+json"
        problem = response.json()
        assert problem["type"] == "session-names-unavailable"
        assert "session-names.json" in problem["detail"]
        assert str(tmp_path) not in problem["detail"]
    # The broken file is left for a person to fix, not overwritten.
    assert names_file.read_text(encoding="utf-8") == content


def test_writes_replace_the_file_whole_and_leave_no_temporary_files(tmp_path: Path) -> None:
    names = SessionNames(tmp_path / "names" / "session-names.json")
    names.set(MORNING, "Breakfast")
    names.set(EVENING, "Dinner")
    names.set(MORNING, None)
    names.set("never-named", None)

    assert names.read() == {EVENING: "Dinner"}
    assert [p.name for p in (tmp_path / "names").iterdir()] == ["session-names.json"]


def test_a_failed_write_is_an_error_and_leaves_no_temporary_file(tmp_path: Path) -> None:
    # A folder where the file should be: the replace fails after the temporary file is made.
    (tmp_path / "blocked").mkdir()
    (tmp_path / "blocked" / "keep").write_text("x", encoding="utf-8")
    blocked = SessionNames(tmp_path / "blocked")

    with pytest.raises(SessionNamesError, match="could not be read|could not be saved"):
        blocked.set(MORNING, "Breakfast")
    assert sorted(p.name for p in tmp_path.iterdir()) == ["blocked"]


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Breakfast clean-up", "Breakfast clean-up"),
        ("  padded\t", "padded"),
        ("", None),
        (" \n ", None),
        ("Café ☕ morning", "Café ☕ morning"),
    ],
)
def test_clean_session_name(raw: str, expected: str | None) -> None:
    assert clean_session_name(raw) == expected


@pytest.mark.parametrize("raw", ["x" * 61, "a\x00b", "a\u0085b", "a\ud800b"])
def test_clean_session_name_refuses(raw: str) -> None:
    with pytest.raises(ValueError):
        clean_session_name(raw)


def test_names_file_defaults_next_to_the_history(tmp_path: Path) -> None:
    settings = ServiceSettings.model_validate(
        {"data_dir": tmp_path, "history_path": tmp_path / "h" / "history.sqlite"}
    )
    assert settings.resolved_session_names_path == tmp_path / "h" / "session-names.json"
    custom = ServiceSettings.model_validate(
        {"data_dir": tmp_path, "session_names_path": tmp_path / "names.json"}
    )
    assert custom.resolved_session_names_path == tmp_path / "names.json"


def test_the_demo_history_is_not_written_by_a_rename(service: "Service") -> None:
    history = service.demo.history_path
    before = history.read_bytes()
    with service.client() as client:
        assert client.put(f"/sessions/{MORNING}/name", json={"name": "Breakfast"}).is_success
    assert history.read_bytes() == before
