# LeftInCAR v1 — person B handoff

The frozen artifact is `leftincar-v1/`: development and held-out manifests,
excluded manifest, per-image review decisions, original numeric YOLO labels,
category mapping and checksum summary. Raw images and review previews remain
outside Git. Source: [LeftInCAR v1](https://data.mendeley.com/datasets/dd4hw3r6dh/1),
DOI 10.17632/dd4hw3r6dh.1, by Ana Santos and collaborators, CC BY 4.0.
This handoff derives annotations/manifests and a metadata-stripped PNG; source
BMP files and source annotations are unchanged.

## Decisions and boundaries

- All 971 BMPs decode; 934 source annotation files contain 4,076 valid boxes.
  There are no orphan annotations or exact duplicate image hashes.
- All 971 images received chronological contact-sheet visual review. This
  detects gross discrepancies; tiny-object semantics and every box edge are
  not independently certified at full resolution.
- 803 images are included: 648 development, 155 held-out (19.3%). Seven capture
  groups are inferred from filename timestamps separated by more than ten
  minutes. Group 6 is held out in full. Groups and exact byte duplicates cannot
  cross splits. Both splits contain all nine accepted source classes and
  verified source negatives. The freeze guard permits 15–25% held-out around
  the 20% target to accommodate whole capture groups.
- Exclude 149 images containing unresolved `card` annotations, 16 additional
  active-display frames requiring closer privacy review, and three ambiguous
  book-containing source negatives. These conservative exclusions can be
  reconsidered in a separately reviewed dataset version.
- Preserve original YOLO classes and coordinates. `category-map.json` maps
  source names separately to the canonical TripTrace taxonomy; `card` remains
  unresolved (`null`), never guessed to be an ID or bank card. Sensitivity is
  determined by the canonical taxonomy, not the source dataset table.
- The 34 accepted unannotated images receive empty derived labels. Their
  `no_item` decision means absence of the ten source target classes, not absence
  of every possible lost object. Some out-of-taxonomy objects remain visible.
- Label acceptance is separate from upload approval. Only development image
  `images/image__104_2024-09-19_15-31-42.bmp` is approved for the local checkpoint:
  individual preview inspection shows clothing, dark screens and no visible
  faces, cards or private text. Every other image remains `not_approved` for
  raw upload. Public availability alone does not establish privacy safety.
- Capture-group separation does not prove separation of vehicles, physical
  items or backgrounds. Reused cabin/props limit generalization claims.
- Pillow exposes only compression/dpi metadata in these BMPs. This is not a
  forensic privacy certification. Export reconstructs RGB pixels without
  embedded metadata, preserves pixel values and requires PNG size <= 5 MiB.
- No API contract, backend, UI, model training or redaction behavior changes.
  C owns storage/API; A owns UI. The API stores uploaded image bytes unchanged.

## Use and verification

Run commands from the repository root. Source is the existing local
`/Users/tacticalcamel/Downloads/leftincar-data` directory.

```sh
uv run --project data python data/scripts/verify_dataset.py
uv run --project data python data/scripts/export_demo.py /Users/tacticalcamel/Downloads/leftincar-data data/labels/leftincar-v1 images/image__104_2024-09-19_15-31-42.bmp data/review/leftincar/demo
```

Export requires a new output directory; the existing local demo is already
exported. Audit, review and freeze CLI usage is documented in their module
docstrings. Review output starts pending; freezing rejects unfinished reviews,
unresolved mappings, stale source bytes, leakage and invalid split allocation.
Freeze never overwrites an existing artifact directory. Per-image paths and
hashes in all three manifests cover the full audited input.

Dataset CLI smoke checks pass, including invalid annotations, pending review,
leakage, incorrect ratio, stale source, overwrite refusal and restricted export.
`npm run verify:real` in `api/` passes. A temporary copy of that existing verifier
with only its staged image path replaced by the exported PNG also passes:
3,330,426 bytes upload/download intact, matching SHA-256, timeline and storage
survive server restart. Both use isolated temporary storage, removed afterward.
No deployment or production data was touched.

`npm run verify` in `api/` fails at the passenger driver-alert state check;
`node web/smoke-test.js` fails at line 21. Both fail identically in a fresh archive
of baseline main `0c3db05bc222eedcd136feced39ead88150a6384`. These existing A/C
issues remain outside this change. Independent code review identified the
missing ratio guard; the guard and a rejection smoke check are now present.

## Current development splits without cards

Use `data/development/leftincar-v1-no-card/data.yaml` for the next detector run.
The dataset uses the 648 reviewed v1 development images and excludes the 40
card-annotated frames used in the earlier benchmark. Training has 543 images
from sessions 01, 02, 05, and 07. Validation has 105 from sessions 03 and 04.
They include 15 and 7 source negatives, respectively.

The builder writes a nine-class YOLO configuration and renumbers the local
labels to IDs 0–8. For example, suitcase moves from source ID 3 to local ID 2.
Box coordinates are preserved. `source-to-local-class-id.json` records the
mapping needed to score the unchanged 155-image frozen test set later. The
output also contains train and validation manifests with image and label hashes.

```sh
uv run --project data --frozen python data/scripts/build_card_free_leftincar.py \
  /Users/tacticalcamel/Downloads/leftincar-data \
  data/development/leftincar-v1-no-card
```

## Historical card-aware benchmark splits

`leftincar-v1-card-splits/` adds the broad, sensitive `card` category (source YOLO
class 2) for local detector work. Each annotation retains its source class ID
and box. The review records decisions and reasons, with no card subtypes or
transcribed text. Review used full-frame previews and close-ups of card boxes,
with higher-resolution checks on ambiguous regions. Of 116 development-session
candidates, 40 were accepted and 76 were excluded for ambiguous card boxes or
unresolved privacy. Acceptance applies to local detector work only.

| Set | Capture sessions | Images | Card images | Source negatives |
| --- | --- | ---: | ---: | ---: |
| Train | 01, 02, 05, 07 | 560 | 17 | 15 |
| Validation | 03, 04 | 128 | 23 | 7 |
| Frozen test | 06 | 155 | 0 | 12 |

The two validation sessions cover two capture periods and leave four sessions
for training. The frozen test manifest is unchanged. The 33 excluded card
images from its session stay outside development. Final card evaluation needs
a separately reviewed test set.

From the repository root, pass the local source directory and two new output
directories. The first output contains reproducible manifests. The second
contains BMPs and matching YOLO labels under `images/{train,val}` and
`labels/{train,val}`. Both example output paths below are Git-ignored.

```sh
uv run --project data python data/scripts/build_leftincar_splits.py \
  /Users/tacticalcamel/Downloads/leftincar-data \
  data/labels/leftincar-v1-card-review.csv \
  data/review/leftincar/card-split-manifests-rebuild \
  data/development/leftincar-v1-card-rebuild
diff -r data/labels/leftincar-v1-card-splits data/review/leftincar/card-split-manifests-rebuild
```
