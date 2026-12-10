"""The web app's recorded fixtures must match what the service returns today."""

from pathlib import Path

from objhist_service.export_fixtures import FIXTURES_DIR, build_fixtures, write_fixtures

REGENERATE = "uv run python -m objhist_service.export_fixtures"


def test_recorded_fixtures_are_current(tmp_path: Path) -> None:
    fresh = write_fixtures(build_fixtures(tmp_path / "work"), tmp_path / "fixtures")

    committed = sorted(p.name for p in FIXTURES_DIR.glob("*.json"))
    assert committed == sorted(p.name for p in fresh), f"fixtures changed; run {REGENERATE}"
    for path in fresh:
        assert (FIXTURES_DIR / path.name).read_text(encoding="utf-8") == path.read_text(
            encoding="utf-8"
        ), f"{path.name} is stale; run {REGENERATE}"


def test_fixtures_hold_no_local_paths() -> None:
    for path in FIXTURES_DIR.glob("*.json"):
        text = path.read_text(encoding="utf-8")
        assert ":\\\\" not in text and "/tmp" not in text and "sqlite" not in text, path.name
