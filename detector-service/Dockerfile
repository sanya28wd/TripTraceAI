# Item detector (RF-DETR, CPU). The checkpoint is not in Git: put it at
# detector-service/models/triptrace-detector.pth (see README.md); compose mounts it read-only.
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libgl1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt

COPY app.py postprocess.py model-card.json ./

RUN useradd --system --create-home detector
USER detector
EXPOSE 8200
CMD ["uvicorn", "app:main_app", "--factory", "--host", "0.0.0.0", "--port", "8200"]
