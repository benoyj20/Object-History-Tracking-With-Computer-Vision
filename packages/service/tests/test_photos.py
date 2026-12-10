"""Serving photos: only known photos, inside the sequences folder, downscaled, no metadata."""

import io
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from objhist_service.demo import DemoHistory
from objhist_service.photos import thumbnail

if TYPE_CHECKING:
    from conftest import Service

MORNING = "2026-12-01-0900"


def test_photo_is_downscaled_webp_without_exif_or_gps(client: TestClient, tmp_path: Path) -> None:
    response = client.get(f"/photos/{MORNING}/000001.jpg", params={"size": 640})

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/webp"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "etag" in response.headers
    with Image.open(io.BytesIO(response.content)) as image:
        assert image.format == "WEBP"
        assert max(image.size) == 640
        assert image.size == (640, 480)  # aspect ratio kept
        assert not image.getexif()
        assert not {"exif", "xmp", "icc_profile"} & set(image.info)


def test_full_size_keeps_every_pixel_but_no_metadata(
    client: TestClient, demo_template: DemoHistory
) -> None:
    response = client.get(f"/photos/{MORNING}/000001.jpg", params={"size": "full"})

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/webp"
    with (
        Image.open(io.BytesIO(response.content)) as image,
        Image.open(demo_template.sequences_dir / MORNING / "000001.jpg") as source,
    ):
        assert image.size == source.size
        assert not image.getexif()
        assert not {"exif", "xmp", "icc_profile"} & set(image.info)


def test_uppercase_extension_passes_the_route_pattern(client: TestClient) -> None:
    # Phones name photos IMG_1234.JPG. The demo history has no such photo, so the answer must
    # be the history's 404, not the route pattern's 422 refusal.
    response = client.get(f"/photos/{MORNING}/000001.JPG")

    assert response.status_code == 404
    assert response.json()["type"] == "not-found"


def test_small_photo_is_never_enlarged(tmp_path: Path) -> None:
    source = tmp_path / "small.jpg"
    Image.new("RGB", (320, 240), (200, 120, 60)).save(source)

    made = thumbnail(source, tmp_path / "cache", "small/small.jpg", "1280")

    with Image.open(made) as image:
        assert image.size == (320, 240)


def test_source_photo_really_had_gps(demo_template: DemoHistory) -> None:
    # Guards the test above: the drawn source photos do carry made-up GPS.
    with Image.open(demo_template.sequences_dir / MORNING / "000001.jpg") as source:
        assert source.getexif().get_ifd(0x8825)


def test_thumbnail_is_cached(client: TestClient, tmp_path: Path) -> None:
    first = client.get(f"/photos/{MORNING}/000002.jpg")
    cached = list((tmp_path / "thumbnails").glob("*.webp"))
    second = client.get(f"/photos/{MORNING}/000002.jpg")

    assert first.status_code == second.status_code == 200
    assert len(cached) == 1
    assert list((tmp_path / "thumbnails").glob("*.webp")) == cached
    assert first.headers["etag"] == second.headers["etag"]


@pytest.mark.parametrize(
    "path",
    [
        f"/photos/{MORNING}/999999.jpg",  # not in the history
        f"/photos/{MORNING}/..%2F..%2Fhistory.sqlite",
        "/photos/..%2F..%2F/000001.jpg",
        f"/photos/{MORNING}/000001.txt",
        f"/photos/{MORNING}/000001.jpg?size=4000",
        f"/photos/{MORNING}/000001.jpg?size=original",
    ],
)
def test_anything_but_a_known_photo_is_refused(client: TestClient, path: str) -> None:
    response = client.get(path)

    assert response.status_code in (404, 422)
    assert response.headers["content-type"] == "application/problem+json"


def test_missing_photo_file_is_a_clear_404(service: "Service", tmp_path: Path) -> None:
    empty = tmp_path / "empty-sequences"
    empty.mkdir()
    with service.client(sequences_dir=empty) as client:
        response = client.get(f"/photos/{MORNING}/000001.jpg")

    assert response.status_code == 404
    assert response.json()["type"] == "photo-unavailable"


def test_concurrent_first_requests_make_one_thumbnail(demo: DemoHistory, tmp_path: Path) -> None:
    source = demo.sequences_dir / MORNING / "000003.jpg"
    cache = tmp_path / "concurrent-thumbnails"
    with ThreadPoolExecutor(max_workers=8) as pool:
        made = list(
            pool.map(lambda _: thumbnail(source, cache, f"{MORNING}/000003.jpg", "640"), range(16))
        )

    assert len(set(made)) == 1
    assert [p.name for p in cache.iterdir()] == [made[0].name]  # no partial files left


def test_unreadable_photo_error_names_no_path(service: "Service", tmp_path: Path) -> None:
    broken = tmp_path / "broken-sequences"
    shutil.copytree(service.demo.sequences_dir, broken)
    (broken / MORNING / "000001.jpg").write_bytes(b"not a jpeg")
    with service.client(sequences_dir=broken) as client:
        response = client.get(f"/photos/{MORNING}/000001.jpg")

    assert response.status_code == 404
    body = response.json()
    assert body["type"] == "photo-unavailable"
    assert str(tmp_path) not in response.text
    assert ":\\" not in body["detail"] and "/" not in body["detail"].replace(f"{MORNING}/", "")


def test_photos_are_revalidated_not_kept_blindly(client: TestClient) -> None:
    # The URL does not change when a photo file is replaced, so browsers must check each time.
    first = client.get(f"/photos/{MORNING}/000004.jpg")
    again = client.get(
        f"/photos/{MORNING}/000004.jpg", headers={"if-none-match": first.headers["etag"]}
    )

    assert first.headers["cache-control"] == "private, no-cache"
    assert again.status_code == 304
