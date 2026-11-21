#!/bin/bash
cd "$(dirname "$0")"
if command -v python3 &>/dev/null; then
    python3 launch_workbench.py
else
    python launch_workbench.py
fi
