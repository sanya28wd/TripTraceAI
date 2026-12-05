"""Turns raw RF-DETR detections into evidence items. Pure functions: no model, no I/O.

Rules (see model-card.json and docs/phase-4-evidence-contract.md):
- Detector classes map onto the shared taxonomy (data/labels/item-taxonomy.md). A class
  outside the map is dropped, never guessed.
- Scores become bands here, once, using the model card's thresholds. Below the "low"
  threshold a detection is not reported at all.
- The seat hint is a coarse guess from where the box sits in the image. It is only as good
  as the camera mounting, so callers configure whether the image is mirrored.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

# Detector class order, fixed by training (ml/scripts/training_dataset.py NAMES).
DETECTOR_CLASSES: tuple[str, ...] = (
    "smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag",
)

# Same mapping as data/labels/leftincar-v1/category-map.json (card is not a detector class).
CATEGORY_BY_CLASS: dict[str, str] = {
    "smartphone": "phone",
    "laptop": "electronics_large",
    "suitcase": "bag",
    "wallet": "wallet",
    "backpack": "bag",
    "clothing": "clothing_accessory",
    "keys": "keys",
    "glasses": "clothing_accessory",
    "handbag": "bag",
}

MAX_ITEMS = 10


@dataclass(frozen=True)
class Bands:
    high: float
    medium: float
    low: float

    def __post_init__(self) -> None:
        if not 0.0 < self.low <= self.medium <= self.high <= 1.0:
            raise ValueError("band thresholds must satisfy 0 < low <= medium <= high <= 1")

    def band(self, score: float) -> str | None:
        if score >= self.high:
            return "high"
        if score >= self.medium:
            return "medium"
        if score >= self.low:
            return "low"
        return None


def seat_area_hint(x_centre: float, box_width: float, mirrored: bool) -> str:
    """Thirds of the image width. A box wider than half the image is too broad to place."""
    if box_width > 0.5:
        return "unknown"
    x = 1.0 - x_centre if mirrored else x_centre
    if x < 1 / 3:
        return "left_seat"
    if x > 2 / 3:
        return "right_seat"
    return "middle_seat"


@dataclass(frozen=True)
class Item:
    category: str
    detector_class: str
    score: float
    confidence_band: str
    seat_area_hint: str
    box_xyxy: tuple[float, float, float, float]  # pixels
    box_normalised: dict[str, float]  # x, y, width, height in 0-1, top-left origin


def build_items(
    boxes_xyxy: Sequence[Sequence[float]],
    scores: Sequence[float],
    class_ids: Sequence[int],
    width: int,
    height: int,
    bands: Bands,
    mirrored: bool = False,
) -> list[Item]:
    """Returns reportable items, most confident first, at most MAX_ITEMS."""
    if width <= 0 or height <= 0:
        raise ValueError("image size must be positive")
    items: list[Item] = []
    for box, score, class_id in zip(boxes_xyxy, scores, class_ids):
        class_id = int(class_id)
        if not 0 <= class_id < len(DETECTOR_CLASSES):
            continue
        band = bands.band(float(score))
        if band is None:
            continue
        name = DETECTOR_CLASSES[class_id]
        x1, y1, x2, y2 = (float(v) for v in box)
        x1, x2 = sorted((min(max(x1, 0.0), width), min(max(x2, 0.0), width)))
        y1, y2 = sorted((min(max(y1, 0.0), height), min(max(y2, 0.0), height)))
        if x2 - x1 < 1 or y2 - y1 < 1:
            continue
        norm = {
            "x": round(x1 / width, 4), "y": round(y1 / height, 4),
            "width": round((x2 - x1) / width, 4), "height": round((y2 - y1) / height, 4),
        }
        hint = seat_area_hint((x1 + x2) / 2 / width, norm["width"], mirrored)
        items.append(Item(CATEGORY_BY_CLASS[name], name, round(float(score), 4), band, hint, (x1, y1, x2, y2), norm))
    items.sort(key=lambda item: item.score, reverse=True)
    return items[:MAX_ITEMS]


def crop_box(box_xyxy: tuple[float, float, float, float], width: int, height: int, pad: float = 0.15, min_side: int = 64) -> tuple[int, int, int, int]:
    """Box padded on every side (and grown to min_side), clamped to the image. Integer pixels."""
    x1, y1, x2, y2 = box_xyxy
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    w = max((x2 - x1) * (1 + 2 * pad), min_side)
    h = max((y2 - y1) * (1 + 2 * pad), min_side)
    left, top = max(0, int(cx - w / 2)), max(0, int(cy - h / 2))
    right, bottom = min(width, int(round(cx + w / 2))), min(height, int(round(cy + h / 2)))
    return left, top, right, bottom
