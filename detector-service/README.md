# Item detector service

Internal HTTP service that finds left-behind items in **already redacted** cabin photos. The API calls it after the privacy gateway passes an upload (see [the evidence contract](../docs/phase-4-evidence-contract.md)). Never expose it through nginx.

| | |
| --- | --- |
| Model | RF-DETR Small, 704 px input, CPU inference (about 0.2 s per image after warm-up on a laptop CPU) |
| Training run | `mix-real-reviewedv3-svironeg-20261204-01` ("run F"): the approved 543/105 LeftInCAR card-free split, the reviewed synthetic images, and 300 object-free SVIRO scenes from other vehicles as negatives |
| Classes | smartphone, laptop, suitcase, wallet, backpack, clothing, keys, glasses, handbag, mapped to the item taxonomy in `postprocess.py` |
| Model card | [`model-card.json`](model-card.json): checkpoint hash, band thresholds, and test results |

## Put the checkpoint in place

The weights (129 MB) are not in Git. Ask the model owner for `checkpoint_best_ema.pth` from run `mix-real-reviewedv3-svironeg-20261204-01` and save it as `detector-service/models/triptrace-detector.pth`. Its SHA-256 must be the `checkpointSha256` in `model-card.json`:

```sh
shasum -a 256 detector-service/models/triptrace-detector.pth
```

At start-up the service checks the file's SHA-256 against `model-card.json`. A missing or different file leaves the service up but answering `503`, and the API then records each upload's detection as `failed`, never as "no item".

## Run and test

Start it with the rest of the stack (the API uses it only with `TRIPTRACE_MODEL_DETECTION=1`):

```sh
TRIPTRACE_MODEL_DETECTION=1 docker compose --profile model up --build -d
```

How the API routes each result is in the [API contract](../docs/api-contract.md#opt-in-model-detection). Unit tests need no model:

```sh
cd detector-service && python -m pytest tests
```

## Results

All numbers are COCO mAP50-95 unless stated. Run F was chosen on validation and on the Lexus vehicle test; the frozen holdout was scored once, after the choice.

| Test | Score |
| --- | --- |
| LeftInCAR validation (105 images) | 68.4 |
| **LeftInCAR frozen holdout (155 images, scored once)** | **63.6** (mAP50 75.7); at confidence 0.5: precision 84.5%, recall 74.3%, no detections on the 12 empty-cabin photos |
| Unseen vehicle (SVIRO Lexus, 500 images, class-agnostic) | 53.5; 1 false alarm at confidence 0.5 |

Weakest classes on the holdout: keys (29.4) and wallet (52.9).

## Confidence bands

Chosen on the validation photos, then checked once on the holdout. Precision means the share of reported detections that match a real item of the same class.

| Band | Score | Precision (validation) | Precision (holdout) |
| --- | --- | --- | --- |
| High | 0.7 or more | 89% | 92% |
| Medium | 0.5 to 0.7 | about 38% | 44% |
| Low | 0.3 to 0.5 | about 19% | 25% |
| Not reported | under 0.3 | 14% | — |

Only **high** is reliable on its own, so only a high-confidence, non-sensitive item alerts a driver. Medium and low items go to manual review, and the Results screen shows them as "Possible item — not confident".

## Limits

- **Not tested on real RTA footage.** LeftInCAR is one research vehicle; the Lexus test is rendered. Measure on real front- and back-camera footage before relying on it.
- **Seat hint is a guess** from the box's horizontal position. Set `DETECTOR_SEAT_MIRRORED=true` if the image is mirrored relative to the cabin, and check it per camera mounting.
- **No colour**: items report `colour: "unknown"`.
- **Licences:** LeftInCAR is CC BY 4.0. The SVIRO scenes used in training are CC BY-NC-SA 4.0 (non-commercial). Check with the team before any commercial use of these weights.
