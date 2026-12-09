# FourScan API for Google Cloud Run (or any container host).
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080

WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY app ./app

# Run as an unprivileged user.
RUN useradd --system --uid 10001 fourscan
USER fourscan

# One async process per container; Cloud Run adds containers as traffic grows.
# Proxy headers: Cloud Run terminates HTTPS and passes the client address in X-Forwarded-For.
CMD exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} \
    --proxy-headers --forwarded-allow-ips="*" --no-server-header \
    --timeout-keep-alive 30
