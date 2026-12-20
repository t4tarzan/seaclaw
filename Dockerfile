# Sea-Claw Docker Image (Production — Chainguard Wolfi, zero/minimal OS CVEs)
# Multi-stage: build portable C11 release binary on Wolfi, run as nonroot (65532).
#
# Build: docker build -t seaclaw .
# Run:   docker run --rm -v seaclaw-data:/var/lib/seaclaw seaclaw

# ── Stage 1: Build (Wolfi) ────────────────────────────────────
FROM cgr.dev/chainguard/wolfi-base:latest AS builder

RUN apk add --no-cache \
        build-base \
        curl-dev \
        sqlite-dev \
        ca-certificates

WORKDIR /build
COPY . .

# Portable release binary (no -march=native so images run cleanly on any GCP VM/CPU)
RUN make clean && make ARCH=generic PORTABLE=1 release

# ── Stage 2: Runtime (Wolfi minimal, nonroot) ─────────────────
FROM cgr.dev/chainguard/wolfi-base:latest

RUN apk add --no-cache \
        libcurl-openssl4 \
        sqlite-libs \
        ca-certificates \
    && mkdir -p /var/lib/seaclaw \
    && chown -R 65532:65532 /var/lib/seaclaw

COPY --from=builder /build/dist/sea_claw /usr/local/bin/sea_claw
COPY --chmod=0755 docker-entrypoint.sh /entrypoint.sh

ENV SEACLAW_CONFIG_DIR=/var/lib/seaclaw \
    HOME=/var/lib/seaclaw

VOLUME ["/var/lib/seaclaw"]

USER 65532:65532

ENTRYPOINT ["/entrypoint.sh"]
CMD ["run"]
