"""`/sessions/{id}/change-confidence` over the synthetic demo history, whose changes are clean
steps that hold for several photos, so every one should come out as very likely real."""

from fastapi.testclient import TestClient

from objhist_tracking.count_probability import COUNT_PROBABILITY_VERSION

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"
IDENTITY = (
    "session_id",
    "class_name",
    "change",
    "count_before",
    "count_after",
    "happened_after",
    "happened_by",
)


def test_changes_match_events_and_are_likely_real(client: TestClient) -> None:
    for session_id in (MORNING, EVENING):
        events = client.get("/events", params={"session_id": session_id}).json()["events"]
        response = client.get(f"/sessions/{session_id}/change-confidence")

        assert response.status_code == 200
        body = response.json()
        expected = [
            {key: event[key] for key in IDENTITY}
            for event in events
            if event["change"] != "present_at_first_photo"
        ]
        assert [{key: c[key] for key in IDENTITY} for c in body["changes"]] == expected
        assert expected, "the demo has changes in every session"
        for change in body["changes"]:
            assert 0.9 < change["probability_real"] <= 1


def test_morning_reports_model_rates_and_gaps(client: TestClient) -> None:
    body = client.get(f"/sessions/{MORNING}/change-confidence").json()

    assert body["model"]["version"] == COUNT_PROBABILITY_VERSION
    assert body["model"]["change_confirmation_frames"] == 2
    # Ten photos of six classes are enough to estimate from; the demo has no blips at all.
    assert body["rates"]["miss_rate_source"] == "session"
    assert body["rates"]["single_photo_misses"] == 0
    cup = next(c for c in body["changes"] if c["class_name"] == "cup")
    gaps = [(g["after"]["photo_id"], g["by"]["photo_id"]) for g in cup["gaps"]]
    # One gap before the interval (photos 2-3), the interval (3-4), the confirming run (4-5).
    assert gaps == [
        (f"{MORNING}/000002.jpg", f"{MORNING}/000003.jpg"),
        (f"{MORNING}/000003.jpg", f"{MORNING}/000004.jpg"),
        (f"{MORNING}/000004.jpg", f"{MORNING}/000005.jpg"),
    ]
    best = max(cup["gaps"], key=lambda gap: gap["probability"])
    assert best["by"] == cup["happened_by"]
    assert all(0 <= gap["probability"] <= 1 for gap in cup["gaps"])


def test_unknown_session_is_not_found(client: TestClient) -> None:
    response = client.get("/sessions/2026-01-01-0000/change-confidence")

    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == "not-found"


def test_invalid_session_id_is_rejected(client: TestClient) -> None:
    response = client.get("/sessions/..%2Fetc/change-confidence")

    assert response.status_code in (404, 422)
    assert response.headers["content-type"] == "application/problem+json"
