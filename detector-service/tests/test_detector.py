"""Runs without the model: post-processing rules and the HTTP layer with a fake predictor.
Run from detector-service/: python -m pytest tests"""

import base64
import io
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import create_app, load_card  # noqa: E402
from postprocess import CATEGORY_BY_CLASS, DETECTOR_CLASSES, Bands, build_items, crop_box, seat_area_hint  # noqa: E402

BANDS = Bands(high=0.5, medium=0.3, low=0.2)


def jpeg(width=300, height=200) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buffer, "JPEG")
    return buffer.getvalue()


def test_every_detector_class_maps_into_the_taxonomy():
    taxonomy = (Path(__file__).resolve().parents[2] / "data" / "labels" / "item-taxonomy.md").read_text()
    for name in DETECTOR_CLASSES:
        assert f"`{CATEGORY_BY_CLASS[name]}`" in taxonomy


def test_bands_and_floor():
    assert [BANDS.band(s) for s in (0.9, 0.5, 0.49, 0.3, 0.29, 0.2, 0.19)] == ["high", "high", "medium", "medium", "low", "low", None]
    with pytest.raises(ValueError):
        Bands(high=0.3, medium=0.5, low=0.2)


def test_seat_hint_thirds_mirroring_and_wide_boxes():
    assert seat_area_hint(0.1, 0.1, False) == "left_seat"
    assert seat_area_hint(0.5, 0.1, False) == "middle_seat"
    assert seat_area_hint(0.9, 0.1, False) == "right_seat"
    assert seat_area_hint(0.1, 0.1, True) == "right_seat"
    assert seat_area_hint(0.5, 0.6, False) == "unknown"


def test_build_items_drops_low_scores_unknown_classes_and_degenerate_boxes():
    items = build_items(
        boxes_xyxy=[[10, 10, 60, 60], [100, 20, 150, 90], [0, 0, 10, 10], [5, 5, 5, 40], [200, 50, 400, 120]],
        scores=[0.35, 0.8, 0.1, 0.9, 0.6],
        class_ids=[3, 0, 4, 4, 99],
        width=300, height=200, bands=BANDS,
    )
    assert [(i.detector_class, i.category, i.confidence_band) for i in items] == [("smartphone", "phone", "high"), ("wallet", "wallet", "medium")]
    assert items[0].box_normalised == {"x": 0.3333, "y": 0.1, "width": 0.1667, "height": 0.35}


def test_crop_box_pads_and_clamps():
    assert crop_box((0, 0, 10, 10), 300, 200) == (0, 0, 37, 37)
    left, top, right, bottom = crop_box((100, 50, 200, 150), 300, 200)
    assert (left, top, right, bottom) == (85, 35, 215, 165)


def client(predict):
    return TestClient(create_app(predict, "test-model@0", BANDS, mirrored=False))


def test_detect_item_returns_band_category_and_redacted_crop():
    response = client(lambda image: ([[30, 40, 90, 120]], [0.7], [8])).post("/v1/detect", content=jpeg(), headers={"Content-Type": "image/jpeg"})
    body = response.json()
    assert response.status_code == 200 and body["status"] == "item" and body["modelVersion"] == "test-model@0"
    item = body["items"][0]
    assert (item["category"], item["detectorClass"], item["confidenceBand"], item["seatAreaHint"]) == ("bag", "handbag", "high", "left_seat")
    crop = Image.open(io.BytesIO(base64.b64decode(item["crop"]["base64"])))
    assert crop.format == "JPEG" and crop.size == (78, 104)


def test_detect_no_item_is_explicit():
    body = client(lambda image: ([[1, 1, 50, 50]], [0.1], [0])).post("/v1/detect", content=jpeg(), headers={"Content-Type": "image/jpeg"}).json()
    assert body == {"status": "no_item", "modelVersion": "test-model@0", "items": []}


def test_failures_are_never_reported_as_no_item():
    def boom(image):
        raise RuntimeError("model crashed")
    assert client(boom).post("/v1/detect", content=jpeg(), headers={"Content-Type": "image/jpeg"}).json() == {"status": "failed", "reason": "detector_error"}
    not_ready = client(None)
    assert not_ready.get("/health").status_code == 503
    assert not_ready.post("/v1/detect", content=jpeg(), headers={"Content-Type": "image/jpeg"}).status_code == 503
    ok = client(lambda image: ([], [], []))
    assert ok.post("/v1/detect", content=b"GIF89a", headers={"Content-Type": "image/gif"}).status_code == 415
    assert ok.post("/v1/detect", content=b"not an image", headers={"Content-Type": "image/jpeg"}).json()["reason"] == "undecodable_image"


def test_shipped_model_card_is_complete():
    card = load_card(str(Path(__file__).resolve().parents[1] / "model-card.json"))
    Bands(**card["bands"])
    assert card["architecture"] in {"rfdetr-small", "rfdetr-medium"} and len(card["checkpointSha256"]) == 64
