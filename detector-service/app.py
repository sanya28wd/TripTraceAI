"""Item detector service. Internal only: never expose it through nginx.

It must only ever receive images that the privacy gateway has already redacted; the API
sends the stored redacted bytes, never an original upload. Crops are cut from those same
redacted bytes, so they are redacted too.

POST /v1/detect   body = raw JPEG/PNG bytes (Content-Type image/jpeg | image/png)
  200 {"status": "item" | "no_item", "modelVersion": ..., "items": [...]}
  400 / 413 / 415 / 503 {"status": "failed", "reason": "..."}
GET  /health      200 {"status": "ok", "modelVersion": ...} or 503 while the model is missing

Items carry the taxonomy category, the detector class, a confidence band and score, a seat
hint, a normalised box and a JPEG crop. The API decides what of that reaches a screen.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import os
import threading
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from PIL import Image

from postprocess import Bands, build_items, crop_box

log = logging.getLogger("triptrace.detector")
MAX_BODY_BYTES = 6 * 1024 * 1024
ALLOWED = {"image/jpeg", "image/png"}

# predict(image) -> (boxes_xyxy, scores, class_ids); injectable so tests need no model.
Predict = Callable[[Image.Image], tuple[list, list, list]]


def _failed(status_code: int, reason: str) -> JSONResponse:
    return JSONResponse({"status": "failed", "reason": reason}, status_code=status_code)


def _crop_jpeg(image: Image.Image, box: tuple[float, float, float, float]) -> str:
    crop = image.crop(crop_box(box, image.width, image.height))
    buffer = io.BytesIO()
    crop.save(buffer, "JPEG", quality=90)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def create_app(predict: Predict | None, model_version: str | None, bands: Bands, mirrored: bool) -> FastAPI:
    app = FastAPI(title="TripTrace item detector", docs_url=None, redoc_url=None)
    lock = threading.Lock()  # one inference at a time; the model is not safe to call concurrently

    @app.get("/health")
    def health():
        if predict is None:
            return JSONResponse({"status": "not_ready"}, status_code=503)
        return {"status": "ok", "modelVersion": model_version}

    @app.post("/v1/detect")
    async def detect(request: Request):
        if predict is None:
            return _failed(503, "detector_not_ready")
        content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if content_type not in ALLOWED:
            return _failed(415, "unsupported_format")
        if int(request.headers.get("content-length") or 0) > MAX_BODY_BYTES:
            return _failed(413, "image_too_large")
        body = await request.body()
        if not body:
            return _failed(400, "empty_image")
        if len(body) > MAX_BODY_BYTES:
            return _failed(413, "image_too_large")
        try:
            image = Image.open(io.BytesIO(body))
            image.load()
            image = image.convert("RGB")
        except Exception:  # noqa: BLE001 - any decode problem is the caller's bad input
            return _failed(400, "undecodable_image")

        try:
            with lock:
                boxes, scores, class_ids = predict(image)
            items = build_items(boxes, scores, class_ids, image.width, image.height, bands, mirrored)
        except Exception:  # noqa: BLE001 - report a failure, never a fake "no_item"
            log.exception("detection failed")
            return _failed(500, "detector_error")

        return {
            "status": "item" if items else "no_item",
            "modelVersion": model_version,
            "items": [
                {
                    "category": item.category,
                    "detectorClass": item.detector_class,
                    "score": item.score,
                    "confidenceBand": item.confidence_band,
                    "seatAreaHint": item.seat_area_hint,
                    "boundingBox": item.box_normalised,
                    "crop": {"contentType": "image/jpeg", "base64": _crop_jpeg(image, item.box_xyxy)},
                }
                for item in items
            ],
        }

    return app


def load_card(path: str) -> dict:
    card = json.loads(Path(path).read_text())
    for key in ("modelVersion", "architecture", "resolution", "checkpointSha256", "bands"):
        if key not in card:
            raise ValueError(f"model card is missing {key}")
    return card


def build_predict(card: dict, checkpoint: str) -> Predict:
    path = Path(checkpoint)
    if not path.is_file():
        raise FileNotFoundError(f"detector checkpoint not found: {checkpoint}")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != card["checkpointSha256"]:
        raise ValueError(f"checkpoint {checkpoint} does not match the model card (sha256 {digest[:12]})")
    from rfdetr import RFDETRMedium, RFDETRSmall

    model_class = {"rfdetr-small": RFDETRSmall, "rfdetr-medium": RFDETRMedium}[card["architecture"]]
    model = model_class(resolution=int(card["resolution"]), device="cpu", pretrain_weights=str(path))
    floor = float(card["bands"]["low"])

    def predict(image: Image.Image) -> tuple[list, list, list]:
        result = model.predict(image, threshold=floor)
        return result.xyxy.tolist(), result.confidence.tolist(), result.class_id.tolist()

    return predict


def main_app() -> FastAPI:
    """Entry point for uvicorn: `uvicorn app:main_app --factory`."""
    logging.basicConfig(level=logging.INFO)
    card_path = os.environ.get("DETECTOR_MODEL_CARD", "/app/model-card.json")
    checkpoint = os.environ.get("DETECTOR_CHECKPOINT", "/models/triptrace-detector.pth")
    mirrored = os.environ.get("DETECTOR_SEAT_MIRRORED", "false").lower() == "true"
    card = load_card(card_path)
    bands = Bands(**{k: float(v) for k, v in card["bands"].items()})
    try:
        predict: Predict | None = build_predict(card, checkpoint)
    except Exception:  # noqa: BLE001 - stay up but report not-ready, so the API records detection as failed
        log.exception("could not load the detector; serving 503")
        predict = None
    return create_app(predict, card["modelVersion"], bands, mirrored)
