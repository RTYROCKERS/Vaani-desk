# syntax=docker/dockerfile:1
# ai-gateway: faster-whisper (base, int8, CPU) + Piper (hi_IN-pratham-medium) + Ollama passthrough, port 9000.
FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    MODELS_DIR=/models \
    HF_HUB_OFFLINE=1

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt && pip check
# Build-time compatibility check: faster-whisper must decode a WAV (+ VAD) with the pinned PyAV/onnxruntime.
COPY scripts/selfcheck.py ./
RUN python selfcheck.py

# Pinned model artefacts (size + sha256 verified, see models.lock.json). Separate layer: cached across code changes.
# SKIP_MODELS=1 is only for offline CI/sandbox builds (engines then report not ready); never for deploys.
ARG FETCH_STRICT=0
ARG SKIP_MODELS=0
COPY models.lock.json scripts/fetch_models.py ./
RUN mkdir -p /models && if [ "$SKIP_MODELS" = "1" ]; then echo "SKIP_MODELS=1: no models baked"; \
    else FETCH_STRICT=${FETCH_STRICT} python fetch_models.py --lock models.lock.json --out /models; fi

RUN groupadd --system --gid 10002 ai && useradd --system --uid 10002 --gid ai --home-dir /app ai \
    && chmod -R a+rX /models
COPY --chown=ai:ai app ./app

USER ai
EXPOSE 9000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:9000/health', timeout=4).status == 200 else 1)"

CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "9000", "--workers", "1", "--no-server-header"]
