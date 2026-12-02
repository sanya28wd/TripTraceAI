# TripTraceAI object detector benchmark

**23 November 2026** · LeftInCAR v1 card-aware validation · 128 images, including 7 no-item frames · Apple M4 Pro, PyTorch MPS

| Detector | Checkpoint / input size | mAP50–95 · shared 5 | mAP50–95 · all 10 | Card AP / recall | No-item frames flagged · shared 5 / all 10 | p50 / p95 ms |
|---|---|---:|---:|---:|---:|---:|
| RF-DETR Small | COCO pretrained · 512 | 15.8 | — | — | 0/7 · — | 41.1 / 43.2 |
| YOLO26 Small | COCO pretrained · 640 | 9.7 | — | — | 0/7 · — | 15.8 / 16.8 |
| Grounding DINO Tiny | Zero-shot · 10 prompts · native resize | 15.9 | 16.5 | 4.3 / 0.0% | 0/7 · 6/7 | 397.3 / 466.6 |
| D-FINE Small | COCO pretrained · 640 | 10.3 | — | — | 0/7 · — | 36.8 / 39.3 |
| RF-DETR Small | LeftInCAR fine-tune · 512 | 55.5 | 47.4 | 7.5 / 0.0% | 0/7 · 4/7 | 40.8 / 42.8 |
| RF-DETR Small | Same fine-tuned weights · 704 | 58.5 | 48.9 | 3.1 / 0.0% | 0/7 · 1/7 | 59.1 / 61.7 |
| RF-DETR Small | Same weights · 512 + four tiles | 53.2 | 45.8 | 3.3 / 0.0% | 5/7 · 6/7 | 185.4 / 193.6 |

AP is shown on a 0–100 scale. Precision, recall, and no-item flags use a fixed confidence of 0.25. A match requires IoU ≥ 0.50. The five shared classes are smartphone, laptop, suitcase, backpack, and handbag. Dashes indicate unavailable metrics.

**Decision:** Carry RF-DETR Small at 704 forward as the development baseline. It gave the highest ten-class score among the RF-DETR configurations and flagged fewer no-item frames than 512 or tiling. Card recall was 0/36 at the fixed threshold across the RF-DETR variants, so card detection needs separate work.

## Fine-tuned RF-DETR · per-class precision and recall

| Class | Validation boxes | 512 precision / recall | 704 precision / recall |
|---|---:|---:|---:|
| smartphone | 83 | 25.7% / 32.5% | 38.7% / 34.9% |
| laptop | 68 | 47.1% / 70.6% | 44.2% / 73.5% |
| card | 36 | — / 0.0% | — / 0.0% |
| suitcase | 34 | 75.6% / 91.2% | 91.7% / 97.1% |
| wallet | 57 | 40.6% / 45.6% | 38.6% / 29.8% |
| backpack | 73 | 76.2% / 83.6% | 64.6% / 87.7% |
| clothing | 102 | 69.2% / 79.4% | 66.7% / 78.4% |
| keys | 42 | 25.6% / 81.0% | 40.7% / 88.1% |
| glasses | 82 | 76.4% / 82.9% | 94.6% / 64.6% |
| handbag | 76 | 42.4% / 65.8% | 52.4% / 71.1% |

## Test conditions

- RF-DETR started from `rf-detr-small.pth` and fine-tuned for three epochs on 560 LeftInCAR images at 512, with seed 42 and effective batch size 8. The selected checkpoint was also evaluated at 704 and with a full frame plus four overlapping tiles (25% overlap, class-wise NMS at IoU 0.50). The fine-tune retained the pretrained 90-class head. Evaluation filtered predictions to the ten named dataset classes.
- Latency is warmed batch-one preprocessing, inference, and model postprocessing. It excludes image decoding and model loading. PyTorch MPS CPU operator fallback was enabled.
- Grounding DINO used one fixed prompt per class (cell phone, laptop, card, suitcase, wallet, backpack, clothing, keys, eyeglasses, handbag), with the highest token score in each phrase. The 155-image frozen test set was unused. It has no annotated card positives. Seven no-item frames give a limited estimate of false alarms.
- Packages: `torch 2.15.0`, `rfdetr 1.9.4`, `ultralytics 8.4.216`, `transformers 5.24.0`, `pycocotools 2.0.11`. Grounding DINO revision `a2bb814`; D-FINE revision `f79e65b`; YOLO26 Small weights from the Ultralytics `v8.4.0` assets release.

[Dataset and split details](../data/labels/leftincar.md) · [COCO evaluator](https://github.com/cocodataset/cocoapi/blob/master/PythonAPI/pycocotools/cocoeval.py)
