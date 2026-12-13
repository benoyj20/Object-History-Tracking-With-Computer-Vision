"""Health and the read-only history endpoints, over the synthetic demo history."""

from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from fastapi.testclient import TestClient

from objhist_service.settings import ServiceSettings

if TYPE_CHECKING:
    from conftest import FakeApi, Scripted, Service

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"


def test_health_reports_history_and_assistant(client: TestClient) -> None:
    body = client.get("/health").json()

    assert body["status"] == "ok"
    assert body["history"]["available"] is True
    assert body["history"]["session_count"] == 2
    assert body["history"]["photo_count"] == 16
    assert body["history"]["data"]["preset"] == "demo"
    assert body["assistant"]["configured"] is True
    # No file paths reach the page.
    assert "sqlite" not in str(body) and "sequences" not in str(body)


def test_health_without_credentials_is_degraded_not_failed(service: "Service") -> None:
    with service.client(configured=False) as client:
        response = client.get("/health")
        ask = client.post("/ask", json={"question": "What is on the counter?"})

    assert response.status_code == 200
    assert response.json()["status"] == "degraded"
    assert response.json()["assistant"]["configured"] is False
    assert "ANTHROPIC_API_KEY" in response.json()["assistant"]["detail"]
    assert ask.status_code == 503
    assert ask.headers["content-type"] == "application/problem+json"
    assert ask.json()["type"] == "assistant-unconfigured"


def test_missing_history_is_named_and_blocks_history_routes(
    service: "Service", tmp_path: Path
) -> None:
    with service.client(history_path=tmp_path / "missing.sqlite") as client:
        health = client.get("/health").json()
        sessions = client.get("/sessions")

    assert health["history"]["available"] is False
    assert health["history"]["reason"] == "missing_file"
    assert health["history"]["session_count"] == 0
    assert health["history"]["data"] is None
    assert str(tmp_path) not in health["history"]["detail"]
    assert sessions.status_code == 503
    assert sessions.json()["type"] == "history-unavailable"


def test_preset_matching_nothing_is_reported(service: "Service", tmp_path: Path) -> None:
    other = tmp_path / "other.toml"
    other.write_text(
        'name = "other"\ntracker_version = "class-count-v1"\ndetector_version = "nope"\n',
        encoding="utf-8",
    )
    with service.client(assistant_preset=str(other)) as client:
        health = client.get("/health").json()

    assert health["history"]["reason"] == "no_runs"


def test_bad_preset_is_reported(service: "Service") -> None:
    with service.client(assistant_preset="no-such-preset") as client:
        health = client.get("/health").json()

    assert health["history"]["reason"] == "preset_invalid"


def test_sessions_list_photo_counts_and_changes(client: TestClient) -> None:
    body = client.get("/sessions").json()

    assert [s["session_id"] for s in body["sessions"]] == [MORNING, EVENING]
    morning, evening = body["sessions"]
    assert morning["photo_count"] == 10
    assert morning["first_photo"]["captured_at"] == "2026-12-01T09:00:00-05:00"
    # Morning: a cup removed, a spoon added, a knife removed. Evening: a cup added.
    assert morning["change_count"] == 3
    assert evening["change_count"] == 1
    # The glass moves once, in the evening; nothing moves in the morning.
    assert (morning["move_count"], evening["move_count"]) == (0, 1)
    assert body["sessions_without_run"] == []


def test_session_photos_are_in_time_order(client: TestClient) -> None:
    body = client.get(f"/sessions/{EVENING}/photos").json()

    assert [p["photo_id"] for p in body["photos"]] == [
        f"{EVENING}/{index:06d}.jpg" for index in range(1, 7)
    ]
    assert client.get("/sessions/unknown-session/photos").status_code == 404
    assert client.get("/sessions/..%2Fetc/photos").status_code in (404, 422)


def test_detected_counts_are_per_photo_before_confirmation(client: TestClient) -> None:
    body = client.get(f"/sessions/{MORNING}/detected-counts").json()
    photos = client.get(f"/sessions/{MORNING}/photos").json()["photos"]

    assert [p["photo"] for p in body["photos"]] == photos
    # The demo morning: 2 cups until one is taken away after photo 3, a spoon from photo 7.
    assert body["photos"][0]["counts"] == {
        "cup": 2,
        "fork": 1,
        "glass": 1,
        "knife": 1,
        "plate": 1,
    }
    assert body["photos"][3]["counts"]["cup"] == 1
    assert "spoon" not in body["photos"][5]["counts"]
    assert body["photos"][6]["counts"]["spoon"] == 1
    # Each photo's counts are exactly its boxes in /snapshot.
    snapshot = client.get("/snapshot", params={"photo_id": photos[6]["photo_id"]}).json()
    seen: dict[str, int] = {}
    for item in snapshot["objects"]:
        seen[item["class_name"]] = seen.get(item["class_name"], 0) + 1
    assert body["photos"][6]["counts"] == dict(sorted(seen.items()))
    assert client.get("/sessions/unknown-session/detected-counts").status_code == 404


def test_events_give_intervals_and_filter(client: TestClient) -> None:
    body = client.get("/events", params={"session_id": MORNING, "class_name": "cup"}).json()

    present, removed = body["events"]
    assert present["change"] == "present_at_first_photo"
    assert present["happened_after"] is None
    assert removed["change"] == "removed"
    assert (removed["count_before"], removed["count_after"]) == (2, 1)
    assert removed["happened_after"]["captured_at"] == "2026-12-01T09:12:00-05:00"
    assert removed["happened_by"]["captured_at"] == "2026-12-01T09:18:00-05:00"
    assert "spoon" in body["known_classes"]


@pytest.mark.parametrize(
    "params",
    [
        {"start": "2026-12-01T10:00:00"},  # no offset
        {"start": "noon"},
        {"start": "2026-12-01T10:00:00-05:00", "end": "2026-12-01T09:00:00-05:00"},
        {"limit": "0"},
    ],
)
def test_invalid_event_queries_are_422_problems(client: TestClient, params: dict[str, str]) -> None:
    response = client.get("/events", params=params)

    assert response.status_code == 422
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == "invalid-request"


def test_counts_at_a_time_within_a_session(client: TestClient) -> None:
    body = client.get("/counts", params={"at": "2026-12-01T09:20:00-05:00"}).json()

    assert body["status"] == "within_session"
    assert body["as_of"]["captured_at"] == "2026-12-01T09:18:00-05:00"
    assert body["counts"] == {"cup": 1, "fork": 1, "glass": 1, "knife": 1, "plate": 1}


def test_snapshot_by_photo_id_has_boxes_and_confirmed_counts(client: TestClient) -> None:
    photo_id = f"{MORNING}/000007.jpg"

    body = client.get("/snapshot", params={"photo_id": photo_id}).json()

    assert body["photo"]["photo_id"] == photo_id
    assert body["photo_index"] == 6 and body["session_photo_count"] == 10
    assert body["previous_photo"]["photo_id"] == f"{MORNING}/000006.jpg"
    assert body["next_photo"]["photo_id"] == f"{MORNING}/000008.jpg"
    assert body["image"] == {"width_px": 1600, "height_px": 1200, "available": True}
    assert sorted(o["class_name"] for o in body["objects"]) == [
        "cup",
        "fork",
        "glass",
        "knife",
        "plate",
        "spoon",
    ]
    for item in body["objects"]:
        box = item["box"]
        assert 0 <= box["left"] < box["right"] <= 1 and 0 <= box["top"] < box["bottom"] <= 1
    # The spoon first appears in photo 7; photo 8 confirms it (2-photo rule), and the change
    # is dated from photo 7, so the confirmed count at photo 7 already includes it.
    assert body["confirmed"]["counts"]["spoon"] == 1
    assert body["confirmed"]["changes_in_progress"] == []


def test_snapshot_defaults_to_latest_and_handles_before_first_photo(client: TestClient) -> None:
    latest = client.get("/snapshot").json()
    before = client.get("/snapshot", params={"at": "2026-11-30T12:00:00-05:00"}).json()

    assert latest["photo"]["photo_id"] == f"{EVENING}/000006.jpg"
    assert latest["next_photo"] is None
    assert before["status"] == "before_first_photo"
    assert before["photo"] is None and before["objects"] == []
    assert before["next_photo"]["photo_id"] == f"{MORNING}/000001.jpg"


def test_snapshot_rejects_unknown_or_conflicting_selection(client: TestClient) -> None:
    unknown = client.get("/snapshot", params={"photo_id": f"{MORNING}/999999.jpg"})
    both = client.get(
        "/snapshot", params={"photo_id": f"{MORNING}/000001.jpg", "at": "2026-12-01T09:00:00Z"}
    )

    assert unknown.status_code == 404
    assert both.status_code == 422


def test_snapshot_without_the_photo_file_says_so(service: "Service", tmp_path: Path) -> None:
    with service.client(sequences_dir=tmp_path / "elsewhere") as client:
        body = client.get("/snapshot").json()

    assert body["image"]["available"] is False
    assert body["objects"]  # the detections are still in the history


def test_other_hosts_are_refused(client: TestClient) -> None:
    response = client.get("/health", headers={"host": "attacker.example"})

    assert response.status_code == 400


def test_settings_default_paths_follow_the_data_dir(tmp_path: Path) -> None:
    settings = ServiceSettings.model_validate({"data_dir": tmp_path})

    assert settings.resolved_history_path == tmp_path / "histories" / "history.sqlite"
    assert settings.resolved_sequences_dir == tmp_path / "raw" / "sequences"
    assert settings.resolved_thumbnail_dir == tmp_path / "interim" / "web-thumbnails"


def test_blank_api_key_counts_as_unset() -> None:
    settings = ServiceSettings.model_validate({"ANTHROPIC_API_KEY": "  "})

    assert settings.anthropic_api_key is None


def test_snapshot_neighbours_stay_in_the_session(client: TestClient) -> None:
    last_morning = client.get("/snapshot", params={"photo_id": f"{MORNING}/000010.jpg"}).json()
    first_evening = client.get("/snapshot", params={"photo_id": f"{EVENING}/000001.jpg"}).json()

    assert last_morning["next_photo"] is None
    assert last_morning["previous_photo"]["photo_id"] == f"{MORNING}/000009.jpg"
    assert first_evening["previous_photo"] is None


def test_snapshot_at_a_time_after_the_session_reports_that_time(client: TestClient) -> None:
    at = "2026-12-01T12:00:00-05:00"
    body = client.get("/snapshot", params={"at": at}).json()

    assert body["status"] == "after_session_end"
    assert body["photo"]["photo_id"] == f"{MORNING}/000010.jpg"
    assert body["confirmed"]["status"] == "after_session_end"
    assert body["confirmed"]["requested_at"] == at


def test_snapshot_counts_by_photo_match_counts_by_time(client: TestClient) -> None:
    # Index-based counts for a photo must agree with the time-based /counts at its time.
    for number in range(1, 11):
        snapshot = client.get(
            "/snapshot", params={"photo_id": f"{MORNING}/{number:06d}.jpg"}
        ).json()
        counts = client.get("/counts", params={"at": snapshot["photo"]["captured_at"]}).json()

        assert snapshot["confirmed"]["counts"] == counts["counts"], number
        assert [c["class_name"] for c in snapshot["confirmed"]["changes_in_progress"]] == [
            c["class_name"] for c in counts["changes_in_progress"]
        ], number


def test_a_key_added_to_env_after_startup_is_used_without_a_restart(
    service: "Service", api: "FakeApi", scripted: type["Scripted"]
) -> None:
    key: list[str | None] = [None]
    api.replies.append(scripted.message(scripted.text("Hello.")))

    with service.client(
        configured=False, reread_settings=lambda: service.settings(ANTHROPIC_API_KEY=key[0])
    ) as client:
        before = client.get("/health").json()["assistant"]
        key[0] = "sk-ant-added-later"
        after = client.get("/health").json()["assistant"]
        ask = client.post("/ask", json={"question": "Hi?"})

    assert before["configured"] is False
    assert after["configured"] is True
    assert ask.status_code == 200
    assert ask.json()["text"] == "Hello."


def test_an_invalid_env_file_is_named_without_its_values(service: "Service") -> None:
    def invalid() -> ServiceSettings:
        return service.settings(video_device="sk-ant-secret; rm")

    with service.client(configured=False, reread_settings=invalid) as client:
        detail = client.get("/health").json()["assistant"]["detail"]

    assert detail.startswith("The .env file is not valid: video_device")
    assert "sk-ant-secret" not in detail


def test_a_key_changed_or_removed_in_env_is_followed(service: "Service") -> None:
    key: list[str | None] = ["sk-ant-first"]

    with service.client(
        configured=False, reread_settings=lambda: service.settings(ANTHROPIC_API_KEY=key[0])
    ) as client:
        with_first = client.get("/health").json()["assistant"]["configured"]
        key[0] = None
        removed = client.get("/health").json()["assistant"]["configured"]
        key[0] = "sk-ant-corrected"
        corrected = client.get("/health").json()["assistant"]["configured"]

    assert (with_first, removed, corrected) == (True, False, True)


def test_a_half_edited_env_file_leaves_a_working_assistant_alone(service: "Service") -> None:
    broken = [False]

    def reread() -> ServiceSettings:
        if broken[0]:
            return service.settings(video_device="not a device")
        return service.settings(ANTHROPIC_API_KEY="sk-ant-key")

    with service.client(configured=False, reread_settings=reread) as client:
        before = client.get("/health").json()["assistant"]["configured"]
        broken[0] = True
        during = client.get("/health").json()["assistant"]["configured"]

    assert before is True and during is True
