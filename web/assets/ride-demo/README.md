# Ride demo photos

These photos are used by the ride demo (`/ride/`, see `docs/ride-demo.md`).

- **What they are.** Synthetic renders of a cab interior, not photos of real people or vehicles. Each scenario has two renders of the same scene from the same camera: `*-before.jpg` (before the ride) and `*-after.jpg` (after the ride).
- **How they were made.** `ml/synthetic/render_cabin_scene.py` with `ml/configs/synthetic-ride-demo.json` (pair mode: the passenger's items are hidden in the before render). In `driver-bag-*`, the red backpack is in both renders and stands for the driver's own bag. Each pair was brightened by one factor so that both photos stay alike.
- **How they were picked.** 240 pairs were rendered. Each was sent through the real ride API (redaction, trained detector and before/after comparison). Only pairs where the system's answer matched the render's ground truth were kept, and the clearest one per scenario was chosen.
- **What they are not.** An accuracy test. Because the pairs were picked, the demo shows the system working as designed. The measured accuracy is in `detector-service/model-card.json`.

| Files | Scenario | Expected result |
| --- | --- | --- |
| `backpack-*` | Large item | Driver alert with crop |
| `sunglasses-*` | Small item | Driver alert with crop |
| `phone-*` | Sensitive item | Operations (`sensitive_item_detected`) |
| `driver-bag-*` | Driver's item already in the cab | No case; the report goes to operations (`claim_without_detection`) |
| `empty-*` | No item | No case; the report goes to operations (`claim_without_detection`) |
