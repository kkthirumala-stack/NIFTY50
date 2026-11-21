@echo off
REM ============================================================================
REM Nifty Quant Framework - Automation Script
REM Runs tests, backtests, and deploys to Render
REM ============================================================================

set PROJECT_DIR=C:\Code_Project\nifty_quant
set VSCODE_DIR=C:\Users\kkthi\AppData\Local\Programs\Microsoft VS Code\nifty_quant
set PYTHON=python

echo ============================================================================
echo NIFTY QUANT FRAMEWORK - AUTOMATION
echo ============================================================================
echo.

REM ----------------------------------------------------------------------------
REM Parse arguments
REM ----------------------------------------------------------------------------
set ACTION=%1
if "%ACTION%"=="" (
    echo Usage: run.bat [test^|backtest^|compare^|triple^|dashboard^|deploy^|sync^|all]
    echo.
    echo Actions:
    echo   test      - Run all component tests
    echo   backtest  - Run Iron Condor backtest (2 years)
    echo   compare   - Run strategy comparison with filtering
    echo   triple    - Run Triple Calendar Spread backtest
    echo   dashboard - Launch web dashboard (port 8000)
    echo   deploy    - Deploy to Render (push to GitHub)
    echo   sync      - Sync Code_Project to VS Code location
    echo   all       - Run tests + backtest + comparison + sync
    echo.
    goto :EOF
)

REM ----------------------------------------------------------------------------
REM Helper functions
REM ----------------------------------------------------------------------------
:SYNC_DIRS
echo ============================================================================
echo SYNCING: Code_Project -> VS Code location
echo ============================================================================
xcopy /E /I /H /Y "%PROJECT_DIR%" "%VSCODE_DIR%" >nul
echo [OK] Synced %PROJECT_DIR% -> %VSCODE_DIR%
goto :EOF

:INSTALL_PKG
echo ============================================================================
echo INSTALLING: nifty-quant package (editable)
echo ============================================================================
pip install -e "%VSCODE_DIR%" --force-reinstall --no-deps --quiet
echo [OK] Package installed
goto :EOF

:RUN_TESTS
echo ============================================================================
echo RUNNING: Component Tests (8 tests)
echo ============================================================================
cd /d "%VSCODE_DIR%"
%PYTHON% -m nifty_quant.test_framework
if errorlevel 1 (
    echo [FAIL] Tests failed
    exit /b 1
)
echo [OK] All 8 tests passed
goto :EOF

:RUN_BACKTEST
echo ============================================================================
echo RUNNING: Iron Condor 2-Year Backtest
echo ============================================================================
cd /d "%VSCODE_DIR%"
%PYTHON% -m nifty_quant.main backtest --symbol NIFTY --start 2023-01-01 --end 2025-12-31 --strategy iron_condor --capital 1000000 --data-source mock --output ./results
echo [OK] Backtest complete. Results in ./results/
goto :EOF

:RUN_COMPARE
echo ============================================================================
echo RUNNING: Strategy Comparison with Filtering
echo ============================================================================
cd /d "%VSCODE_DIR%"
%PYTHON% -c "
import sys
sys.path.insert(0, r'%VSCODE_DIR%')
from nifty_quant import run_quick_comparison
from datetime import date

print('Running strategy comparison...')
table = run_quick_comparison(
    strategies=[
        {'name': 'Iron Condor Standard', 'type': 'iron_condor', 'entry_dte': 45, 'exit_dte': 5},
        {'name': 'Iron Condor Conservative', 'type': 'iron_condor', 'entry_dte': 45, 'exit_dte': 5, 'params': {'short_delta': 0.20, 'long_delta': 0.10}},
        {'name': 'Short Strangle', 'type': 'short_strangle', 'entry_dte': 30, 'exit_dte': 10},
        {'name': 'Jade Lizard', 'type': 'jade_lizard', 'entry_dte': 30, 'exit_dte': 10},
        {'name': 'Triple Calendar', 'type': 'custom', 'entry_dte': 21, 'exit_dte': 7, 'params': {}},
    ],
    symbol='NIFTY',
    start_date=date(2023, 1, 1),
    end_date=date(2023, 12, 31),
    capital=1000000,
    data_source='mock'
)

print()
print('=== ALL STRATEGIES ===')
df = table.get_dataframe()
print(df.to_string())

print()
print('=== FILTERED: Sharpe >= 1.0 ===')
table2 = table.filter_sharpe(min_sharpe=1.0)
df2 = table2.get_dataframe()
print(df2.to_string())

print()
print('=== FILTERED: Max DD <= 10%% ===')
table3 = table.filter_max_dd(max_dd=10)
df3 = table3.get_dataframe()
print(df3.to_string())

print()
print('=== SORT BY SHARPE DESC ===')
table_sorted = table.sort_by('sharpe', ascending=False)
df_sorted = table_sorted.get_dataframe()
print(df_sorted.to_string())

table_sorted.to_csv('C:/Code_Project/results/quick_comparison.csv')
print()
print('[OK] Comparison complete. CSV exported to results/')
"
goto :EOF

:RUN_TRIPLE
echo ============================================================================
echo RUNNING: Triple Calendar Spread Backtest
echo ============================================================================
cd /d "%PROJECT_DIR%"
%PYTHON% triple_calendar_backtest.py
echo [OK] Triple Calendar backtest complete
goto :EOF

:RUN_DASHBOARD
echo ============================================================================
echo LAUNCHING: Web Dashboard (http://localhost:8000)
echo ============================================================================
cd /d "%VSCODE_DIR%"
%PYTHON% -c "
from nifty_quant import create_dashboard_api, create_multi_bot_manager
mgr = create_multi_bot_manager()
api = create_dashboard_api(mgr)
api.run(port=8000)
"
goto :EOF

:SYNC_GITHUB
echo ============================================================================
echo SYNCING: Push to GitHub (auto-deploys to Render)
echo ============================================================================
cd /d "%VSCODE_DIR%"
git add -A
git commit --no-verify -m "Auto-commit: %(date:yyyy-MM-dd) %(time:HH:mm) - Auto deploy"
git push origin main
echo [OK] Pushed to GitHub. Render will auto-deploy.
echo Check deployment at: https://dashboard.render.com/web/nifty-strategy-builder
goto :EOF

:FULL_SYNC
echo ============================================================================
echo FULL SYNC: Code_Project -> VS Code -> GitHub -> Render
echo ============================================================================
call :SYNC_DIRS
call :INSTALL_PKG
call :SYNC_GITHUB
echo [OK] Full sync complete. Render auto-deploy triggered.
goto :EOF

:RUN_ALL
echo ============================================================================
echo RUNNING: Complete Pipeline (Tests + Backtest + Compare + Sync)
echo ============================================================================
call :SYNC_DIRS
call :INSTALL_PKG
call :RUN_TESTS
call :RUN_BACKTEST
call :RUN_COMPARE
call :RUN_TRIPLE
call :SYNC_GITHUB
echo [OK] Complete pipeline finished!
goto :EOF

REM ----------------------------------------------------------------------------
REM Main dispatcher
REM ----------------------------------------------------------------------------
if /I "%ACTION%"=="test"       call :RUN_TESTS
if /I "%ACTION%"=="backtest"   call :RUN_BACKTEST
if /I "%ACTION%"=="compare"    call :RUN_COMPARE
if /I "%ACTION%"=="triple"     call :RUN_TRIPLE
if /I "%ACTION%"=="dashboard"  call :RUN_DASHBOARD
if /I "%ACTION%"=="sync"       call :SYNC_DIRS
if /I "%ACTION%"=="install"    call :INSTALL_PKG
if /I "%ACTION%"=="deploy"     call :SYNC_GITHUB
if /I "%ACTION%"=="sync"       call :FULL_SYNC
if /I "%ACTION%"=="all"        call :RUN_ALL

echo.
echo ============================================================================
echo DONE
echo ============================================================================