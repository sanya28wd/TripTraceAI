# Privacy gateway with model assets installed at build time.
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends git curl libglib2.0-0 libxcb1 libgl1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip==26.2 setuptools==84.1.0 \
    && pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir git+https://github.com/ultralytics/CLIP.git@7ffa84b3bfa40c42ecc1c77147a855e69cb2dd40

COPY build_vocab.py detectors.py redaction.py ./

# Models are fetched at build time so the running container needs no internet.
RUN mkdir /models \
    && curl -fsSL -o /models/face_detection_yunet_2023mar.onnx \
       https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    && python build_vocab.py /models/triptrace-vocab.pt \
    && rm -f yolov8s-worldv2.pt

COPY app.py ./

ENV YOLO_AUTOINSTALL=false
RUN useradd --system --no-create-home privacy
USER privacy
EXPOSE 8100
CMD ["uvicorn", "app:main_app", "--factory", "--host", "0.0.0.0", "--port", "8100"]

HEALTHCHECK --start-period=60s CMD curl -fsS http://127.0.0.1:8100/health || exit 1
