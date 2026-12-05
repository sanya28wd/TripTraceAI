# RF-DETR training on BITS Hyderabad Sharanga

TripTraceAI fine-tunes RF-DETR Small from official COCO weights on nine card-free LeftInCAR classes. The approved split contains 543 training and 105 validation images. The 155-image frozen holdout stays outside training and model selection. Dataset images, weights, environments and results belong in private storage outside Git.

## Training choice

Use `configs/main.json` for the first main experiment. The existing [benchmark](../docs/leftincar-detector-benchmark.md) supports keeping RF-DETR Small and testing 704-pixel input: 704 gave the best card-aware validation score in that comparison. It is evidence for an experiment, not a measured card-free result. A larger model is not automatically better with 543 training images. Card detection and synthetic card augmentation remain separate future work.

| Setting | Main experiment | Reason |
| --- | --- | --- |
| Model and initialization | RF-DETR Small, official pretrained weights | Retains the model supported by the team's comparison. |
| Input resolution | 704 pixels | Helps preserve small objects; selected from the existing development benchmark. |
| Epoch budget | Up to 100 | Allows convergence; stop after 20 validation checks without an EMA mAP improvement of 0.001. |
| Physical / effective batch | 8 / 16 on one GPU | Gradient accumulation of 2; smoke-check memory at the actual input size. |
| Learning rates | 5e-5 head, 7.5e-5 encoder | Conservative fine-tuning on a small dataset. |
| Schedule | Five warmup epochs, cosine decay to 10% | Avoids an abrupt update at initialization and reduces learning rate through the run. |
| Precision | BF16 on A100/H100/H200 | Requires native BF16 support; no CPU or precision fallback. |
| Validation | Every epoch, regular and EMA models, per-class metrics | Selects checkpoints from validation, rather than taking the final epoch. |
| Checkpoints | `last.ckpt` every epoch; archives every five | Preserves optimizer/scheduler state for interrupted jobs. |
| Augmentation | RF-DETR's standard training transforms | Avoids unvalidated synthetic data or aggressive changes in the first run. |

These settings follow the pinned RF-DETR 1.9.4 configuration schema. See Roboflow's [training guidance](https://rfdetr.roboflow.com/latest/learn/train/) and [parameter reference](https://rfdetr.roboflow.com/latest/learn/train/training-parameters/). Accuracy must be measured; a single run cannot establish robustness across random seeds or unseen taxi interiors.

## Storage and environment

Sharanga access is arranged through a faculty advisor. See the [account instructions](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/accounts/) and [login instructions](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/login/). Use the account's existing registered SSH key. Preserve other projects' environments, checkpoints and outputs.

Create a separate TripTraceAI workspace with private permissions. [Home storage](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/storage/) has a 40 GiB quota; scratch is temporary and files are purged after 15 days without modification. Keep backups outside scratch. Downloading and file transfers can use the login node; data preparation, CUDA checks, training and evaluation run through Slurm.

The virtual environments' Python interpreter must also live on shared storage. A Python installation under a compute node's `/usr/bin` may be absent on GPU nodes, even when the environment directory itself is shared. Install managed Python into the private project workspace and require its use. Stage the Linux `uv` executable on shared storage too if the login node's installation is unavailable on compute nodes.

From a repository checkout on shared storage, choose a private shared tools path:

```sh
export UV_PYTHON_INSTALL_DIR=/absolute/path/to/private/shared/tools/python
uv python install --no-bin 3.12
uv sync --project data --frozen --managed-python --python 3.12
uv sync --project ml --frozen --managed-python --python 3.12
```

The ML lockfile selects PyTorch 2.15.0 with CUDA 13 dependencies on Linux. Check the allocated node's driver before installing or launching. CUDA 13 normally needs driver branch 580 or newer, and its builds do not support Volta/V100. An older CUDA module does not replace the runtime bundled with PyTorch. If the cluster requires a different build, resolve and record a compatible project environment before training; do not change another project's shared installation. See NVIDIA's [driver compatibility table](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html).

Inspect current partition names and limits, including any account/QOS restrictions:

```sh
sinfo -o "%P %a %l %D %G"
scontrol show partition gpu_h100_4
squeue -u "$USER"
```

The official [CUDA FAQ](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/software/cuda/) lists `gpu_` partitions. The [usage policy](https://sharanga.hpc.bits-hyderabad.ac.in/docs/misc_docs/usage/) states a 12-hour GPU limit, even where Slurm advertises a longer partition limit; keep allocations within policy unless administrators explicitly authorize otherwise.

## Source data and weights

The official [LeftInCAR v1 release](https://data.mendeley.com/datasets/dd4hw3r6dh/1) contains 971 images and is licensed CC BY 4.0. Use the direct `leftincar-data.zip` file, not the website's generated Download All archive. Its published size is 8,387,037,854 bytes and SHA-256 is:

```text
3b7904ba71650c42a1c8d9c7a6257a35e75c8c0716094afdcac9408155ddf9a0
```

Verify the archive before extraction. The source root must contain `data.yaml`, `images/` and `labels/`; inspect the archive for nesting. Use TripTraceAI's reviewed split builder, rather than the dataset's random splitter. Raw dataset images are for detector research; application upload approval is a separate boundary described in [the dataset review](../data/labels/leftincar.md).

Download the official pretrained Small checkpoint to private shared storage before submitting, since compute-node network access is not assumed:

```sh
curl -fL --retry 3 -o /absolute/path/to/rf-detr-small.pth \
  https://storage.googleapis.com/rfdetr/small_coco/checkpoint_best_regular.pth
printf '%s  %s\n' fb37061c1af7bace359c91b723a8d5c1 /absolute/path/to/rf-detr-small.pth | md5sum -c -
```

RF-DETR publishes that URL and MD5. Each run also records the local file's SHA-256.

## Prepare and smoke-check

Submit all commands from the repository root, using absolute shared paths. A new dataset and a new training output directory must not already exist.

```sh
sbatch --partition=compute ml/slurm/prepare.sbatch /absolute/path/to/source /absolute/path/to/new-dataset
```

Wait for preparation to succeed. It remaps the nine retained classes to IDs 0–8, checks source hashes and capture-group separation, and retains no-item images. The trainer verifies image and label bytes, class mapping, normalized boxes and training/validation separation again. Dataset and run output must share a filesystem: the trainer creates a hard-linked RF-DETR layout with valid YAML paths inside the run directory, so images need no duplicate storage and the library need not use its legacy path fallback. Treat the linked dataset files as immutable.

Inspect the actual GPU driver inside an allocation:

```sh
srun --partition=gpu_h100_4 --nodes=1 --ntasks=1 --cpus-per-task=4 \
  --mem=4G --time=00:05:00 --gres=gpu:1 nvidia-smi
```

Then submit the one-epoch smoke experiment. It uses the main run's resolution, physical batch, effective batch and augmentation so that it exercises representative GPU memory and validation behavior. Its learning-rate warmup is zero because it lasts only one epoch.

```sh
sbatch --test-only --partition=gpu_h100_4 ml/slurm/train.sbatch \
  /absolute/path/to/new-dataset /absolute/path/to/new-smoke-output \
  /absolute/path/to/rf-detr-small.pth ml/configs/smoke.json
sbatch --partition=gpu_h100_4 ml/slurm/train.sbatch \
  /absolute/path/to/new-dataset /absolute/path/to/new-smoke-output \
  /absolute/path/to/rf-detr-small.pth ml/configs/smoke.json
```

Require successful training, validation, readable checkpoints and metrics before the main experiment. Check GPU memory, elapsed time and the saved nine-class model configuration. Choose a batch size that fits the real allocation; change both configurations together if the smoke run demonstrates memory pressure.

## Main experiment and resume

After the smoke run passes, estimate total time including validation and checkpoint writes. The Slurm wrapper requests one GPU, four CPU cores and 32 GiB host memory, with two data-loader workers. Sharanga's H200 submission policy allows at most four CPU cores per GPU. Use up to 11 hours 30 minutes for the main allocation:

```sh
sbatch --partition=gpu_h100_4 --time=11:30:00 ml/slurm/train.sbatch \
  /absolute/path/to/new-dataset /absolute/path/to/new-main-output \
  /absolute/path/to/rf-detr-small.pth ml/configs/main.json
```

The main experiment starts from the official pretrained checkpoint. It runs until convergence or the 100-epoch budget. It saves `checkpoint_best_total.pth` for the best validation model, not necessarily the final epoch. For a job interrupted by a time limit, resume its full training state in the same directory:

```sh
sbatch --partition=gpu_h100_4 ml/slurm/resume.sbatch \
  /absolute/path/to/existing-main-output /absolute/path/to/existing-main-output/last.ckpt
```

The resume entry point requires the original configuration, dataset and pretrained-weight hashes, and a full checkpoint from that run containing optimizer and scheduler state. It keeps the original 100-epoch horizon and logs a resume receipt. Inference-only `.pth` files are not full-state resume checkpoints. Resume may repeat the unfinished portion of the last epoch. It does not automatically requeue jobs.

Monitor and inspect both logs:

```sh
squeue -u "$USER"
sacct -j JOB_ID --format=JobID,JobName,State,ExitCode,Elapsed,MaxRSS
tail -n 80 triptrace-train-JOB_ID.out
tail -n 80 triptrace-train-JOB_ID.err
```

## Evaluation and artifacts

Use validation mAP50–95 for model selection, and report mAP50, per-class precision/recall, small-object performance, latency and false alerts on no-item images. A high aggregate score can hide poor phone, key or wallet performance. Keep counts and raw predictions so class imbalance and the small number of negative frames remain visible. Calibrate any driver-alert confidence threshold on validation only, prioritizing precision; do not assume 0.25 is appropriate. The per-epoch library metrics are not a full operational false-alert evaluation.

The frozen 155-image holdout is reserved for one final evaluation after settings and thresholds are frozen. A separate final evaluator must reconcile its original source IDs with the nine-class mapping. Do not report the earlier ten-class benchmark as the new card-free result. The dataset is limited to its captured vehicle scenes; independent staged taxi-cabin images are needed to measure deployment generalization. Detection does not establish ownership.

Retain the selected `checkpoint_best_total.pth`, full `last.ckpt`, periodic `checkpoint_*.ckpt`, `metrics.csv`, `training_config.json`, `requested-config.json`, `run-metadata.json`, resume receipts, split manifests and Slurm logs. Best weights and full-state checkpoints serve different purposes. Back these up before scratch cleanup.

For standalone dataset verification on an allocated CPU node:

```sh
ml/.venv/bin/python ml/scripts/verify_training_dataset.py --dataset /absolute/path/to/prepared-dataset
```

The training CLI accepts `--dataset`, `--output`, `--weights` and `--config`, all required. The resume CLI accepts `--output` and `--checkpoint`, both required. GPU execution must be validated on Sharanga before a training result can be claimed.

## Synthetic data and mixed-dataset experiments

These tools produced the detector the app ships (run F, see [the detector service](../detector-service/README.md)).

| Tool | Purpose |
| --- | --- |
| `synthetic/render_cabin_scene.py`, `procedural_objects.py`, `procedural_people.py` | BlenderProc front- and back-view cabin renders with procedural items, seated people and unlabelled clutter; configured by `configs/synthetic-*.json` |
| `synthetic/relabel_renders.py`, `merge_shards.py` | Change render labels from a config, and merge render shards |
| `slurm/synthetic_*.sbatch` | Render on Sharanga (single job or a whole `big_compute` node) |
| `scripts/build_mixed_dataset.py` | Add reviewed pools to the approved 543/105 split; refuses any other base and keeps the 105-image validation set pinned |
| `../data/scripts/build_sviro_negatives.py` | Object-free SVIRO scenes from other vehicles as training negatives (never the Lexus) |
| `../data/scripts/build_sviro_vehicle_test.py` | Held-out SVIRO vehicle test set (Lexus), test only |
| `scripts/evaluate_detector.py` | COCO mAP and simple counts on a split or a test set; `--class-agnostic` for SVIRO, `--save-predictions` for per-image analysis |
| `scripts/train_detector.py --model small\|medium` | RF-DETR Small (default) or Medium |

Result summary: adding the 300 SVIRO negatives (run F) kept LeftInCAR validation at 68.4 and raised the unseen-vehicle score from 51.3 to 53.5 while cutting its false alarms from 130 to 1. Adding 1,500 more renders (run G) or switching to Medium did not improve on F. F scored 63.6 on the frozen 155-image holdout, measured once. SVIRO is CC BY-NC-SA 4.0 (non-commercial).
