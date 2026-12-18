@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    python -m venv .venv || goto :failed
)
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :failed
".venv\Scripts\python.exe" server.py --open
if errorlevel 1 goto :failed
exit /b 0
:failed
echo MediaPress could not start. Check the message above.
pause
exit /b 1
