# RF-DETR training on BITS Hyderabad Sharanga

This workflow fine-tunes an object detector on the nine-class card-free LeftInCAR development split. Its predictions are class labels, confidence scores and bounding boxes, not segmentation masks or natural-language descriptions. The first run is a three-epoch smoke baseline; a useful training budget requires evaluation. The earlier three-epoch card-aware RF-DETR benchmark used different data and is not a card-free result.

Sanya runs dataset preparation and training on Sharanga. After the run, she shares the selected checkpoint, metrics, run metadata, and Slurm logs privately. If the job fails, she shares the job ID and error log.

## Before transfer

Download [LeftInCAR v1](https://data.mendeley.com/datasets/dd4hw3r6dh/1) (CC BY 4.0); unpack it with `data.yaml`, `images/` and `labels/` under the source directory. Image bytes are not in Git. Existing review permits local detector work and separately approves only one image for raw application upload; approval for transfer to Sharanga is not established. Confirm applicable team and HPC data permissions, use private storage, and keep images, weights and run outputs out of Git. The 155-image frozen holdout is not used by this workflow.

## Prepare the environment

Use a Sharanga account, persistent private storage, and a checkout containing these files. From the repository root on the login node, set up the locked environments using `uv` with Python 3.12; consult the HPC administrators if software installation or package downloads require assistance. Do not execute data preparation, GPU checks, or training on the login node. Sharanga requires jobs through Slurm. See its [usage policy](https://sharanga.hpc.bits-hyderabad.ac.in/docs/misc_docs/usage/).

```sh
uv sync --project data --frozen
uv sync --project ml --frozen
```

Select Python 3.12 explicitly with `uv sync --project data --frozen --python 3.12` and `uv sync --project ml --frozen --python 3.12` if the login environment's Python is outside the ML project's supported range. Student access is arranged through a faculty advisor; see Sharanga's [account instructions](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/accounts/).

The ML lockfile resolves PyTorch 2.15.0 and CUDA 13 dependencies on Linux. Start by checking access to `gpu_a100_8` or `gpu_h100_4`, which are listed in the [current CUDA FAQ](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/software/cuda/). Do not use this environment unchanged on a V100: CUDA 13 removes compilation support for Volta. CUDA 13 normally requires a driver from branch 580 or newer; verify the allocated node with `nvidia-smi` and an actual PyTorch CUDA operation. See NVIDIA's [architecture guidance](https://developer.nvidia.com/blog/navigating-gpu-architecture-support-a-guide-for-nvidia-cuda-developers/) and [driver compatibility table](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html). Loading an older CUDA module does not replace the CUDA runtime installed by the locked Python environment.

After setting `GPU_PARTITION` to an accessible partition, run this short allocation from the repository root before submitting training:

```sh
srun --partition="$GPU_PARTITION" --nodes=1 --ntasks=1 --cpus-per-task=4 \
  --mem=4G --time=00:05:00 --gres=gpu:1 nvidia-smi
srun --partition="$GPU_PARTITION" --nodes=1 --ntasks=1 --cpus-per-task=4 \
  --mem=4G --time=00:05:00 --gres=gpu:1 \
  ml/.venv/bin/python -c 'import torch; print(torch.__version__, torch.version.cuda, torch.cuda.get_arch_list()); assert torch.cuda.device_count() == 1; print(torch.cuda.get_device_name(0)); x = torch.ones((32, 32), device="cuda"); print((x @ x).sum().item()); torch.cuda.synchronize()'
```

Both commands must succeed. They execute on allocated GPU nodes, not the login node. Use shared storage for the environment and dataset. Check the [storage policy](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/storage/) before staging: home has a 40 GiB quota and scratch files are purged after 15 days without modification. Keep checkpoints backed up outside scratch.

Download the official pretrained Small checkpoint to private shared storage before submitting (compute-node internet access is not assumed):

```sh
curl -fL --retry 3 -o /absolute/path/to/rf-detr-small.pth \
  https://storage.googleapis.com/rfdetr/small_coco/checkpoint_best_regular.pth
printf '%s  %s\n' fb37061c1af7bace359c91b723a8d5c1 /absolute/path/to/rf-detr-small.pth | md5sum -c -
```

RF-DETR publishes this URL and MD5 in its package. Check that the downloaded file passes before submission. The script records its SHA-256 with each run.

## Submit jobs

Use `sinfo` or `scontrol show partitions` to discover partitions your account can access. The current [GPU FAQ](https://sharanga.hpc.bits-hyderabad.ac.in/docs/faq/software/cuda/) lists `gpu_` partitions; older GPU examples mention a generic `gpu` partition, so verify the actual name rather than assuming it. Submit from the repository root, using absolute paths on shared storage. `NEW_DATASET_DIR` and `NEW_OUTPUT_DIR` must not already exist.

```sh
sbatch --test-only --partition=CPU_PARTITION ml/slurm/prepare.sbatch /absolute/path/to/source /absolute/path/to/new-dataset
sbatch --partition=CPU_PARTITION ml/slurm/prepare.sbatch /absolute/path/to/source /absolute/path/to/new-dataset
```

Wait for successful preparation before submitting training. It builds 543 train and 105 validation images and checks source hashes and capture-group separation. To submit the GPU smoke run:

```sh
sbatch --test-only --partition=GPU_PARTITION ml/slurm/train.sbatch /absolute/path/to/new-dataset /absolute/path/to/new-output /absolute/path/to/rf-detr-small.pth 3 2 4 2 42
sbatch --partition=GPU_PARTITION ml/slurm/train.sbatch /absolute/path/to/new-dataset /absolute/path/to/new-output /absolute/path/to/rf-detr-small.pth 3 2 4 2 42
```

The five trailing arguments are epochs, batch size, gradient accumulation steps, data-loader workers and seed. After the smoke run succeeds, use its measured epoch time to choose a main-run budget. For example, 50 epochs is an initial experiment, not an established optimum:

```sh
sbatch --partition=GPU_PARTITION --time=11:30:00 ml/slurm/train.sbatch \
  /absolute/path/to/new-dataset /absolute/path/to/new-main-output \
  /absolute/path/to/rf-detr-small.pth 50 2 4 2 42
```

Use this budget only if the measured runtime, including validation and checkpoint writes, fits the allocation. The main run starts from the official pretrained weights in a new output directory. The repository trainer has no resume option; do not expect a timed-out run to continue automatically. Add and validate full-state resume support before scheduling an experiment expected to exceed one allocation. RF-DETR supports resuming from full `checkpoint_*.ckpt` files, but its inference weights are not equivalent to those training-state checkpoints.

The GPU job requests one GPU, four CPU cores, 24 GB host RAM and four hours; adjust after measuring usage. Sharanga's published GPU limit is 12 hours. Slurm sets `CUDA_VISIBLE_DEVICES`; do not overwrite it. The job validates image and label hashes, requires exactly one visible CUDA GPU, trains at 512 pixels, validates each epoch and saves checkpoints plus run metadata. The locked PyTorch/CUDA build must be compatible with the actual node driver; a CUDA failure needs an administrator-compatible environment, not a silent CPU fallback.

Use `squeue -u "$USER"` to monitor, and read `triptrace-data-JOBID.out` / `.err` or `triptrace-train-JOBID.out` / `.err` from the submission directory. The Slurm scripts run with `srun`. Preserve those logs and the private output directory. If a job fails, use a new output directory for a fresh run; this workflow does not implement resume.

## Interpret results

Evaluate per-class precision and recall, validation mAP, and false alarms on no-item images; the library's epoch metrics do not constitute a complete no-item analysis. The nine classes are smartphone, laptop, suitcase, wallet, backpack, clothing, keys, glasses and handbag. Card detection is excluded. Compare future experiments using the same card-free split and training budget. The frozen test group remains untouched until a separate final evaluation. Detection does not establish ownership.

A later experiment can use a vision-language model on privacy-approved image crops to describe visible attributes. Compare its descriptions against human labels and include uncertain or bad crops; do not assume a detector box or model description is correct. Segmentation, VLM integration, synthetic-data experiments and application integration are not implemented by this training workflow.

## Script reference

| Entry point | Inputs and behavior | Outputs |
| --- | --- | --- |
| `data/scripts/build_card_free_leftincar.py SOURCE OUTPUT` | Reads the original source and Git-tracked reviewed labels and manifests. Uses fixed capture groups and remaps the nine retained classes to IDs 0–8 while preserving box coordinates. Requires a new output directory. | YOLO images and labels, `data.yaml`, train and validation hash manifests and the source-to-local class mapping. |
| `data/scripts/build_leftincar_splits.py` | Historical card-aware builder. Also provides shared grouping, copying and split checks used by the card-free builder. See `data/labels/leftincar.md` for the historical rebuild command. | Historical card-aware manifests and local YOLO files when invoked directly. |
| `ml/slurm/prepare.sbatch SOURCE OUTPUT` | Schedules the card-free builder with one task, four cores, 8 GB RAM and a one-hour limit. | Dataset plus job-specific stdout and stderr. |
| `ml/scripts/train_detector.py` | Verifies split sizes and file hashes, creates links in RF-DETR's expected YOLO layout, then fine-tunes RF-DETR Small using PyTorch and a local pretrained checkpoint. | Checkpoints, validation metrics and run provenance in the requested output directory. |
| `ml/slurm/train.sbatch DATASET OUTPUT WEIGHTS EPOCHS BATCH_SIZE GRAD_ACCUM_STEPS WORKERS SEED` | Runs the trainer with explicit single-GPU training parameters. | Training directory plus job-specific stdout and stderr. |

| Parameter | Baseline value | How to tune |
| --- | --- | --- |
| `--epochs` | 3 for smoke; 50 as an initial main-run experiment | Choose a budget after measuring runtime and review validation trends. |
| `--batch-size`, `--grad-accum-steps` | 2, 4 | Effective batch size is 8 on one GPU. For GPU memory pressure, try 1 and 8. |
| `--workers` | 2 | Tune within the CPU allocation. Compare GPU utilization and loader throughput before increasing. |
| `--seed` | 42 | Keep fixed for paired comparisons, then repeat promising runs with additional seeds. |
| Input size | 512 px, fixed in the trainer | Treat larger inputs as a separate experiment and record latency and memory. |
| Learning rate and augmentation | RF-DETR 1.9.4 defaults | Inspect `training_config.json` before changing settings. |

The Python CLI and Slurm wrapper require explicit arguments. The table records the example values above. The baseline selects checkpoints using development validation and writes a periodic checkpoint every epoch.

## Local execution and evaluation

Use the same setup and pretrained checkpoint above on a Linux workstation with one compatible NVIDIA GPU. From the repository root:

```sh
uv run --project data --frozen python data/scripts/build_card_free_leftincar.py "$SOURCE" "$DATASET"
uv run --project ml --frozen python ml/scripts/train_detector.py \
  --dataset "$DATASET" --output "$OUTPUT" --weights "$WEIGHTS" \
  --epochs 3 --batch-size 2 --grad-accum-steps 4 --workers 2 --seed 42 --verify-only
CUDA_VISIBLE_DEVICES=0 uv run --project ml --frozen python ml/scripts/train_detector.py \
  --dataset "$DATASET" --output "$OUTPUT" --weights "$WEIGHTS" \
  --epochs 3 --batch-size 2 --grad-accum-steps 4 --workers 2 --seed 42
```

Set the four uppercase variables to absolute paths first. The verification command works without CUDA. The training command requires exactly one visible CUDA device. Distributed training and standalone checkpoint evaluation have no repository entry points yet. For the current evaluation loop, use the per-epoch validation metrics emitted by training. Implement a separate checkpoint evaluator before scoring the frozen holdout, using the recorded class mapping to reconcile source IDs with the nine training IDs.

## Artifacts to retain

| Artifact | Location and purpose |
| --- | --- |
| Selected weights | `OUTPUT/checkpoint_best_total.pth` is the overall selection. The library can also write `checkpoint_best_regular.pth` and `checkpoint_best_ema.pth`. |
| Periodic training state | `OUTPUT/checkpoint_*.ckpt`. Retain these for diagnosis and future resume support. |
| Metrics and configuration | `OUTPUT/metrics.csv`, `training_config.json` and `run-metadata.json`. Save split manifests with the run record. |
| Logs | Slurm stdout and stderr in the submission directory. For local runs, capture terminal output separately. |

A reduced CPU smoke experiment previously completed a real RF-DETR train/validation cycle and wrote a best checkpoint. The full card-free baseline, live Sharanga submission and GPU runtime remain to be verified.
