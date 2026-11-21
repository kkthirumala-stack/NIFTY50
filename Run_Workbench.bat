@echo off
title NIFTY 12-Leg Options Workbench
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel% equ 0 (
    python launch_workbench.py
    goto :end
)
where py >nul 2>nul
if %errorlevel% equ 0 (
    py launch_workbench.py
    goto :end
)
echo Python was not found in PATH. Please install Python 3 from python.org.
pause
:end
