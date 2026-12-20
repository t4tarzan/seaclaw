#!/bin/sh
set -eu

CONFIG_DIR="${SEACLAW_CONFIG_DIR:-${HOME:-/var/lib/seaclaw}/.config/seaclaw}"
CONFIG_FILE="${CONFIG_DIR}/config.json"

case "${1:-run}" in
    doctor)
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
        mkdir -p "$CONFIG_DIR"
        if [ ! -f "$CONFIG_FILE" ]; then
            echo "Sea-Claw: no config found at $CONFIG_FILE; starting onboarding..."
            cd "$CONFIG_DIR"
            /usr/local/bin/sea_claw --onboard
        fi
        exec /usr/local/bin/sea_claw --config "$CONFIG_FILE" "$@"
        ;;
esac
