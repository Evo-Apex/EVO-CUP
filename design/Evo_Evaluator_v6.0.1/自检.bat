@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul || (echo [ERROR] Python not found. Install Python 3.9+ first. & pause & exit /b 1)

echo === Evo Evaluator v6.0.1 : self check 1/2 (elo_model) ===
python tests\test_elo_model.py
if errorlevel 1 goto fail

echo.
echo === self check 2/2 (pipeline elo_core) ===
cd /d "%~dp0pipeline"
python tests_elo_core.py
if errorlevel 1 goto fail

echo.
echo ALL PASSED - install OK
pause
exit /b 0

:fail
echo.
echo SELF CHECK FAILED
pause
exit /b 1
