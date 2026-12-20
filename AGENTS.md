# AGENTS.md — Sea-Claw (`t4tarzan/seaclaw`)

Canonical instructions shared by **Antigravity (AGY)** and **Claude Code**.

## Architecture & Packaging
- Pure C11 binary (`sea_claw`) linked against `libcurl` and `libsqlite3` (embedded internal SQLite; strictly parameterized queries, zero public DB network surface).
- **Container Standard**: Multi-stage **Chainguard Wolfi** ([Dockerfile](Dockerfile)) running as `nonroot` (`65532:65532`) with `PORTABLE=1 ARCH=generic` (no `-march=native` in container builds).
- **GCP Target (`hub3-t4tarzan`)**:
  - Stateful Telegram polling daemon with local SQLite persists data under `/var/lib/seaclaw` (`SEACLAW_CONFIG_DIR`).
  - Recommended GCP host: **Compute Engine (`e2-micro` Container-Optimized OS)** with persistent disk + Secret Manager + Cloud Logging (or refactor Telegram polling to webhook + Cloud Run + Firestore/Cloud SQL if serverless scaling is needed).

## Security & Consensus Rules
- Never commit `keys.md`, `keys/`, `.env`, `config.json`, or static GCP JSON keys.
- All CI/CD to `hub3-t4tarzan` uses **GitHub Workload Identity Federation (WIF)** via `.github/workflows/hub3-staging.yml`.
- Never push directly to `main`. Open a PR and verify `gitleaks`, C unit tests (`make ARCH=generic test-docker`), and **AGY ↔ Claude dual-engine review** before promotion.
