"""Download licence-filtered assets for the synthetic cabin pilot.

Objects come from Objaverse-LVIS (only licences named in the config are kept,
with attribution recorded). HDRIs and cabin textures come from Poly Haven (CC0).
Writes ASSETS/manifest.json, which the renderer reads.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import sys
import time
import urllib.request
from pathlib import Path

POLYHAVEN = "https://api.polyhaven.com"
UA = {"User-Agent": "synthetic-cabin-asset-fetch/1.0"}


def retry(fn, attempts=6):
    for i in range(attempts):
        try:
            return fn()
        except OSError as e:  # URLError and connection resets are OSErrors
            if i == attempts - 1:
                raise
            print(f"retrying after network error: {e}", flush=True)
            time.sleep(5 * (i + 1))


def get_json(url: str):
    def go():
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
            return json.load(r)
    return retry(go)


def download(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")

    def go():
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f)
    retry(go)
    tmp.rename(dest)
    return dest


def fetch_polyhaven(out: Path, rng: random.Random) -> dict:
    hdris = []
    outdoor = set(get_json(f"{POLYHAVEN}/assets?t=hdris&c=outdoor"))
    pool = sorted((set(get_json(f"{POLYHAVEN}/assets?t=hdris&c=urban")) | set(get_json(f"{POLYHAVEN}/assets?t=hdris&c=skies"))) & outdoor)
    night = sorted(set(get_json(f"{POLYHAVEN}/assets?t=hdris&c=night")) & outdoor)
    picks = rng.sample(pool, 30) + rng.sample(night, min(6, len(night)))
    for aid in picks:
        files = get_json(f"{POLYHAVEN}/files/{aid}")
        url = files["hdri"]["2k"]["hdr"]["url"]
        p = download(url, out / "hdris" / f"{aid}_2k.hdr")
        hdris.append({"id": aid, "path": str(p), "night": aid in night, "license": "CC0", "source": f"https://polyhaven.com/a/{aid}"})
        print("hdri", aid, flush=True)

    textures = {"seat": [], "carpet": []}
    fabric = sorted(get_json(f"{POLYHAVEN}/assets?t=textures&c=fabric"))
    leather = sorted(get_json(f"{POLYHAVEN}/assets?t=textures&c=leather"))
    chosen = {"seat": rng.sample(fabric, min(10, len(fabric))) + leather, "carpet": [a for a in fabric if "carpet" in a or "rug" in a][:6] or rng.sample(fabric, 4)}
    for group, ids in chosen.items():
        for aid in ids:
            files = get_json(f"{POLYHAVEN}/files/{aid}")
            entry = {"id": aid, "license": "CC0", "source": f"https://polyhaven.com/a/{aid}"}
            for key, name in [("Diffuse", "diffuse"), ("nor_gl", "normal"), ("Rough", "rough")]:
                if key in files and "1k" in files[key]:
                    url = files[key]["1k"]["jpg"]["url"]
                    entry[name] = str(download(url, out / "textures" / aid / f"{name}.jpg"))
            if "diffuse" in entry:
                textures[group].append(entry)
                print("texture", group, aid, flush=True)
    textures["panel"] = textures["seat"]
    return {"hdris": hdris, "textures": textures}


def fetch_objaverse(cfg: dict, out: Path, rng: random.Random, processes: int) -> list:
    import objaverse

    lvis = retry(objaverse.load_lvis_annotations)
    wanted = {}
    for cat in cfg["categories"]:
        uids = sorted({u for key in cat["lvis"] for u in lvis.get(key, [])})
        wanted[cat["id"]] = uids
    all_uids = sorted({u for v in wanted.values() for u in v})
    ann = retry(lambda: objaverse.load_annotations(all_uids))
    allowed = set(cfg["allowed_licenses"])
    per_cat = cfg["models_per_category"]
    counts = cfg.get("models_per_category_override", {})  # e.g. take every usable phone
    max_bytes = cfg["max_glb_megabytes"] * 1024 * 1024

    selected = {}
    for cid, uids in wanted.items():
        ok = [u for u in uids if u in ann and ann[u].get("license") in allowed]
        rng.shuffle(ok)
        # Over-select so size/screening rejects still leave enough models.
        selected[cid] = ok[: counts.get(cid, per_cat) * 2]
        print(f"{cid}: {len(uids)} LVIS models, {len(ok)} with allowed licence", flush=True)

    to_get = sorted({u for v in selected.values() for u in v})
    paths = retry(lambda: objaverse.load_objects(uids=to_get, download_processes=processes))

    models = []
    for cid, uids in selected.items():
        kept = 0
        for u in uids:
            p = paths.get(u)
            if not p or not os.path.exists(p) or os.path.getsize(p) > max_bytes:
                continue
            a = ann[u]
            models.append({
                "uid": u, "category": cid, "path": p, "name": a.get("name"),
                "license": a.get("license"), "author": (a.get("user") or {}).get("username"),
                "source": a.get("viewerUrl") or f"https://sketchfab.com/3d-models/{u}",
            })
            kept += 1
            if kept >= counts.get(cid, per_cat):
                break
        print(f"{cid}: kept {kept} models", flush=True)
    return models


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--assets", required=True)
    ap.add_argument("--processes", type=int, default=4)
    args = ap.parse_args()
    cfg = json.loads(Path(args.config).read_text())
    out = Path(args.assets)
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(cfg["seed"])

    manifest = fetch_polyhaven(out, rng)
    manifest["models"] = fetch_objaverse(cfg, out, rng, args.processes)
    manifest["config_name"] = cfg["name"]
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    with open(out / "ATTRIBUTION.tsv", "w") as f:
        f.write("category\tuid\tname\tauthor\tlicense\tsource\n")
        for m in manifest["models"]:
            f.write(f"{m['category']}\t{m['uid']}\t{m['name']}\t{m['author']}\t{m['license']}\t{m['source']}\n")
    print(f"models={len(manifest['models'])} hdris={len(manifest['hdris'])}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
