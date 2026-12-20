#!/bin/sh
set -eu

CONFIG_DIR="${SEACLAW_CONFIG_DIR:-${HOME:-/var/lib/seaclaw}/.config/seaclaw}"
CONFIG_FILE="${CONFIG_DIR}/config.json"

ensure_headless_config() {
    mkdir -p "$CONFIG_DIR"
    if [ ! -f "$CONFIG_FILE" ]; then
        cat > "$CONFIG_FILE" <<EOF
{
  "llm_provider": "${SEACLAW_LLM_PROVIDER:-gemini}",
  "llm_model": "${SEACLAW_LLM_MODEL:-gemini-2.5-flash}",
  "arena_size_mb": 16,
  "db_path": "${CONFIG_DIR}/seaclaw.db"
}
EOF
    fi
}

case "${1:-run}" in
    gateway)
        shift
        ensure_headless_config
        exec /usr/local/bin/sea_claw --config "$CONFIG_FILE" --gateway "$@"
        ;;
    doctor)
        ensure_headless_config
        exec /usr/local/bin/sea_claw --doctor --config "$CONFIG_FILE"
        ;;
    --help|-h)
        exec /usr/local/bin/sea_claw --help
        ;;
    --onboard)
        mkdir -p "$CONFIG_DIR"
        cd "$CONFIG_DIR"
        exec /usr/local/bin/sea_claw --onboard
        ;;
    *)
        if [ "${SEACLAW_HEADLESS:-0}" = "1" ]; then
            ensure_headless_config
            exec /usr/local/bin/sea_claw --config "$CONFIG_FILE" --gateway "$@"
        fi
        mkdir -p "$CONFIG_DIR"
        if [ ! -f "$CONFIG_FILE" ]; then
            echo "Sea-Claw: no config found at $CONFIG_FILE; starting onboarding..."
            cd "$CONFIG_DIR"
            /usr/local/bin/sea_claw --onboard
        fi
        exec /usr/local/bin/sea_claw --config "$CONFIG_FILE" "$@"
        ;;
esac
