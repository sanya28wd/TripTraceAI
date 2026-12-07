"""Copy a render output with object detector classes re-mapped from a newer config.

Run: python relabel_renders.py --source OUT_DIR --config CONFIG_JSON --output NEW_DIR

Images and masks are hard-linked; meta files are rewritten so each object's
detector_class follows CONFIG_JSON's categories (for example shopping bags and
briefcases counted as "handbag" instead of unlabelled). Run merge_shards.py on
NEW_DIR afterwards to rebuild labels. No pixels change.
"""
import argparse
import json
import os
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", required=True, type=Path)
    ap.add_argument("--config", required=True, type=Path)
    ap.add_argument("--output", required=True, type=Path)
    args = ap.parse_args()
    mapping = {c["id"]: c["detector_class"] for c in json.loads(args.config.read_text())["categories"]}
    src, out = args.source.resolve(strict=True), args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    for d in ("images", "masks"):
        (out / d).mkdir()
        for f in sorted((src / d).iterdir()):
            os.link(f, out / d / f.name)
    (out / "meta").mkdir()
    changed = 0
    for f in sorted((src / "meta").glob("*.json")):
        meta = json.loads(f.read_text())
        for o in meta["objects"]:
            new = mapping[o["category"]]
            if new != o["detector_class"]:
                o["detector_class"] = new
                changed += 1
        meta["relabelled_from"] = str(src)
        (out / "meta" / f.name).write_text(json.dumps(meta, indent=1))
    print(json.dumps({"source": str(src), "output": str(out), "objects_relabelled": changed}))


if __name__ == "__main__":
    main()
