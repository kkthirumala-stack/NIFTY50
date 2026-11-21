@echo off
setlocal
cd /d "%~dp0"

echo.
echo ==========================================
echo   NIFTY Strategy Builder
echo ==========================================
echo.
echo Opening Nifty_Strategy_Builder.html in default browser...
echo.
echo Note: Live NSE data requires manual CSV upload or API credentials.
echo The app works fully offline with simulated data for backtesting.
echo.

start "" "%~dp0Nifty_Strategy_Builder.html"

echo.
echo If browser doesn't open, double-click Nifty_Strategy_Builder.html manually.
echo.
pause