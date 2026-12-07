# TripTrace AI

TripTrace AI is a privacy-first lost-property recovery prototype for taxi fleets. It includes passenger and driver demo screens, a Node.js API with persistent trip and case records, and a Python privacy service that redacts image uploads before storage.

Use synthetic or consented images during development. The redaction service can miss sensitive content, so inspect every output image during testing.

## Project structure

- `web/` — passenger and driver demo interfaces, mock image assets, and Nginx configuration.
- `api/` — Node.js HTTP API, SQLite repositories, image object storage, mock data, and API verification scripts.
- `detector-service/` — trained RF-DETR item detector (FastAPI), its model card and tests.
- `privacy-service/` — FastAPI redaction gateway, YuNet face detector, YOLO-World object detector, redaction policy, and Python tests.
- `docs/` — API contract, case schema and state transitions, handoff notes, and demo guidance.
- `data/` — dataset documentation, labels, and development/held-out data directories.
- `docs/` — screen flows, privacy and API contracts, and the Phase 7 matching rules.

## Prerequisites

- Docker Desktop with Docker Compose.
- Internet access for the first privacy image build. The build installs Python/PyTorch dependencies, fetches the YuNet model, and builds YOLO-World weights with TripTrace's vocabulary.
- For local tests outside Docker: Node.js 22 or later and Python 3.12 with the privacy service requirements installed.

The first privacy image build can take several minutes and needs significant disk space for the model dependencies. The running privacy service does not publish a host port; the API reaches it on the Compose network.

## Start the stack

From the repository root:

```sh
docker compose up --build -d
```

Check that the services started and the privacy service became healthy:

```sh
docker compose ps
docker compose logs -f privacy api
```

The log command follows new output. Press **Ctrl+C** to stop following logs without stopping the containers. The API is available at `http://localhost:8000`; the web app is at `http://localhost:8080`.

Use the stack as a local, single-operator demo. Keep the host ports on loopback and open the web app through its local origin. Sharing access to case records, evidence, or driver actions requires authenticated users and record-level permissions.

The privacy service loads its models before reporting healthy. If its model files are missing or fail to load, uploads are blocked. The Compose health check reports this state, and the API waits for the privacy service to become healthy before starting.

To stop the stack while keeping stored API data:

```sh
docker compose down
```

The `api-data` Docker volume stores SQLite data and image objects. Removing the volume deletes that data.

## Demo UI and mock data

- Scripted passenger demo: `http://localhost:8080/passenger/`
- English and Arabic passenger conversation: `http://localhost:8080/conversation/` (requires the backend and configured model provider).
- Driver demo: `http://localhost:8080/driver/`
- Operations review checkpoint: `http://localhost:8080/operations/`

Claim parsing and redacted-image description use local Ollama by default. Start Ollama on the host, pull `qwen3-vl:8b-instruct`, and make the local endpoint accessible to Docker Desktop at `host.docker.internal:11434`. Use `LLM_BASE_URL` and `LLM_MODEL` to configure Ollama.

To use OpenAI for claim parsing and Ollama for image descriptions, copy `.env.example` to `.env` and add your API key to `OPENAI_API_KEY` before starting Compose. Docker Compose reads the root `.env` automatically; the file is ignored by Git. `CLAIM_LLM_PROVIDER` and `EVIDENCE_LLM_PROVIDER` independently select `openai` or `ollama`. If either is unset, it uses `LLM_PROVIDER`, which defaults to `ollama`. Set `OPENAI_MODEL` to override `gpt-4.1-mini`; a model used for image descriptions must support structured outputs and image input. Requests routed to OpenAI send claim text or redacted images as applicable, with SDK tracing and response storage disabled. Keep credentials out of the repository.

On the conversation page, choose **Create a demo trip** or enter an existing persistent Trip ID. Send a synthetic description in English or Arabic. If TripTrace asks for a detail, send one reply to add it to the same case. Keep the case reference if the conversation says a person needs to review the report.

The passenger conversation accepts text only. It stores a validated parse and a routing hint in the case audit. The mock API remains available for the scripted driver flow. When requests go through Nginx, the claim and evidence rate limits are shared across the demo web gateway.

The Operations Review checkpoint runs on three synthetic fixtures covering a strong match, a clarification request, and a sensitive passport. Use synthetic notes. Decisions stay in the current tab and clarification requests are recorded locally. See the [Matching Rule Matrix](docs/MATCHING_RULE_MATRIX.md) for the proposed live matching and review contract.

## Test image redaction through the persistent API

The upload pipeline is:

1. Create a trip and a case.
2. Send raw JPEG or PNG bytes to the case image endpoint.
3. The API sends the image in memory to the privacy service.
4. Only the returned redacted bytes are stored. The API records the image and redaction audit events after a successful response.
5. Retrieve the stored image through its returned URL.

Create a trip and a detection case from a terminal:

```sh
TRIP_ID=$(curl -sS -X POST http://localhost:8000/v1/trips \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["tripId"])')

curl -sS -X POST http://localhost:8000/v1/cases \
  -H 'Content-Type: application/json' \
  -d "{\"tripId\":\"$TRIP_ID\",\"sourceType\":\"detection\"}"
```

Copy the returned `caseId`, then upload an image. Replace the example case ID and file path; use `image/jpeg` for JPEG files.

```sh
curl -i -X POST \
  http://localhost:8000/v1/cases/CASE_ID/images \
  -H 'Content-Type: image/png' \
  --data-binary @"/path/to/synthetic-image.png"
```

The endpoint expects raw image bytes, not multipart form data. It accepts JPEG and PNG images up to 5 MB. A successful upload returns `201` and a `url`, such as `/v1/images/IMAGE_ID`. Open `http://localhost:8000` plus that path to inspect the stored image. The returned `sizeBytes` and `sha256` describe the redacted image.

Check the case audit timeline for a `redaction_passed` event and detector region counts:

```sh
curl -sS http://localhost:8000/v1/cases/CASE_ID/timeline
```

A successful response means the configured detectors ran and the service applied masks to regions it detected. It does not guarantee that every sensitive object was found. Visually inspect each output, especially documents and phone screens.

Uploads return `422 privacy_check_failed` when redaction refuses an image and `503 privacy_check_failed` when the privacy service is unavailable or returns an invalid response. A failed upload is not stored. A detected case may move to `manual_review` after a redaction failure.

## Redaction behavior and tuning

The privacy service exposes `GET /health` and `POST /v1/redact` on the internal Compose network. The API calls it through `REDACTION_URL=http://privacy:8100`.

- Faces are pixelated with 15% padding. A person detection can provide a head-region fallback when no face is found in that person's head area.
- Documents are covered with a solid mask.
- Phone bodies are retained as item evidence. Screen-on phone screen detections are pixelated only when their boxes substantially overlap a detected phone and are smaller than the phone body; unrelated mirror detections should be ignored.
- The screen-on distinction uses object detector prompts and is not perfect. If the phone body is missed, its screen candidate is not masked.
- The object confidence threshold defaults to `0.35`. Override it for a Compose run by setting `PRIVACY_OBJECT_CONFIDENCE`, for example:

  ```sh
  PRIVACY_OBJECT_CONFIDENCE=0.4 docker compose up --build -d privacy
  ```

  Higher thresholds can reduce false positives but may miss real objects. Evaluate both lit and unlit screens, documents, and faces on synthetic examples before relying on a setting.

Changing redaction code or detector vocabulary requires rebuilding the privacy image. Previously stored images are not reprocessed automatically; upload the original again to get a new redacted image.

### Remaining privacy work

- Publish detected tags, bounding boxes, confidence scores, and redaction status through the API. The current API exposes audit region counts, but does not provide the full detection details to clients.
- Continue fixing and validating phone-screen redaction so it masks only an illuminated display, preserves the phone body, and leaves mirrors and other reflective surfaces untouched.
- Evaluate redaction recall and false positives on more real-world samples, preferably from the LeftIncAr and Cabin datasets, before relying on the current thresholds and prompts.

## Tests and checks

Python redaction and FastAPI tests (install the requirements first):

```sh
cd privacy-service
pip install -r requirements.txt
python -m pytest -q tests
```

Node integration tests use the real Node storage code and a local fake-detector privacy gateway:

```sh
cd api
node --test test/redaction-flow.test.js
```

The mock API verification script is:

```sh
cd api
npm run verify
```

Run the persistent API and simulation checks against a running privacy gateway:

```sh
REDACTION_URL=http://127.0.0.1:8100 npm --prefix api run verify:real
```

## Simulated detection demo

Start the demo with `TRIPTRACE_SIMULATED_DETECTION=1 docker compose up --build -d`.
Create a trip and a detection case, then submit one of the approved fixtures to
the case image endpoint. The black-bag fixture creates an alert at
`http://localhost:8080/driver/`. The empty-seat fixture closes the case without
an alert. See the [API contract](docs/api-contract.md#opt-in-simulated-detection)
for fixture paths and replay behavior. Start Compose without the setting to use
the scripted mock inbox.

## Ride demo

With the trained detector running, `http://localhost:8080/ride/` plays one taxi ride from start to finish:
a before-ride cabin photo, the ride, an after-ride photo compared with the first one, the
passenger's report by Trip ID, and then a driver alert with a redacted crop (or operations, for a
sensitive item). Scenarios: small item, large item, no item, sensitive item, and a driver's own
item that must not be reported. See [docs/ride-demo.md](docs/ride-demo.md).

## Trained detector

The trained item detector (RF-DETR Small, run F) runs as the `detector` service in the
`model` Compose profile. Put its checkpoint at `detector-service/models/triptrace-detector.pth`
(see [the detector README](detector-service/README.md)), then start:

```sh
TRIPTRACE_MODEL_DETECTION=1 docker compose --profile model up --build -d
```

Detection-case uploads then use the model instead of the two fixtures: a high-confidence,
non-sensitive item alerts the driver with a redacted crop; a sensitive or less confident
item goes to manual review; no item closes the case. The Results screen at
`http://localhost:8080/results/` shows these live. See the
[API contract](docs/api-contract.md#opt-in-model-detection). Detector tests:

```sh
cd detector-service && python -m pytest tests
PYTHON=python3 node --test api/test/model-detection.test.js
```

## Project contracts

- [API contract](docs/api-contract.md)
- [Case schema](docs/case-schema.md)
- [Case states and transitions](docs/case-states.md)
- [Team handoff notes](docs/handoff-for-team.md)
- [User journey](docs/user-journey.md)
- [Demo story](docs/demo-story.md)
- [Privacy and evidence contract](docs/phase-4-evidence-contract.md)
- [Matching Rule Matrix](docs/MATCHING_RULE_MATRIX.md)

## Development data

Keep personal data out of the repository. Use synthetic or consented test images and review generated outputs for missed or overly broad masks. Do not commit real passenger information, real identity documents, or images containing personal data.

## Render demo

The root `render.yaml` runs three Docker services. The public Nginx service
requires a shared demo login and sends same-origin `/v1/` traffic to the
private API. The API uses a persistent disk for case records and contacts the
private privacy service for image redaction. Use synthetic inputs and a
dedicated demo workspace. The shared login does not provide per-record access.

Set `TRIPTRACE_HTPASSWD` in Render to the single record generated by
`htpasswd -nB demo`. Set `OPENAI_API_KEY` in Render for the API. Both claim
parsing and evidence description use OpenAI so the deployment does not depend
on a local Ollama server. Simulated detection is enabled for the demo and is
separate from the live image redaction service.

The public `/health` path checks the API through Nginx. To verify model
readiness, request `http://127.0.0.1:8100/health` in the privacy service shell.
