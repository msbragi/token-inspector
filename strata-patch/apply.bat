@echo off
setlocal EnableDelayedExpansion

rem Overlay script for Strata Windows zip installation (NemoChonk logprobs patch)
rem Usage:
rem   apply.bat "C:\path\to\Strata" ["C:\path\to\strata-nemochonk.exe"]
rem   apply.bat restore "C:\path\to\Strata" ["C:\path\to\strata-nemochonk.exe"]

set "HERE=%~dp0"
set "MODE=apply"
if /i "%~1"=="restore" (
  set "MODE=restore"
  shift
)

set "STRATA_DIR=%~1"
set "NCX_EXE=%~2"

if not defined STRATA_DIR (
  echo Usage:
  echo   apply.bat "C:\path\to\Strata" ["C:\path\to\strata-nemochonk.exe"]
  echo   apply.bat restore "C:\path\to\Strata" ["C:\path\to\strata-nemochonk.exe"]
  echo.
  echo Example:
  echo   apply.bat "C:\Tools\Strata"
  exit /b 1
)

rem Locate serve\nemochonk_kind.py inside the Strata folder (supports zip & components/control/current layouts)
set "SERVE_DIR="
for %%P in (
  "%STRATA_DIR%\components\control\current\serve"
  "%STRATA_DIR%\terminal\current\serve"
  "%STRATA_DIR%\serve"
  "%STRATA_DIR%\terminal\serve"
) do (
  if not defined SERVE_DIR if exist "%%~P\nemochonk_kind.py" set "SERVE_DIR=%%~P"
)
if not defined SERVE_DIR (
  for /f "delims=" %%F in ('dir /b /s "%STRATA_DIR%\nemochonk_kind.py" 2^>nul') do (
    if not defined SERVE_DIR set "SERVE_DIR=%%~dpF"
  )
)
if defined SERVE_DIR if "%SERVE_DIR:~-1%"=="\" set "SERVE_DIR=%SERVE_DIR:~0,-1%"
if not defined SERVE_DIR (
  echo ERROR: Could not find nemochonk_kind.py inside "%STRATA_DIR%"
  exit /b 1
)

rem Locate strata-nemochonk.exe if not explicitly provided (prefer active current\ symlink)
if not defined NCX_EXE (
  for %%E in (
    "%STRATA_DIR%\components\shapes\strata-nemochonk\current\strata-nemochonk.exe"
    "%STRATA_DIR%\components\shapes\nemochonk\current\strata-nemochonk.exe"
    "%STRATA_DIR%\components\engine\current\strata-nemochonk.exe"
  ) do (
    if not defined NCX_EXE if exist "%%~E" set "NCX_EXE=%%~E"
  )
)
if not defined NCX_EXE (
  for %%D in ("%STRATA_DIR%\components\shapes" "%STRATA_DIR%\components" "%STRATA_DIR%" "%LOCALAPPDATA%\Strata" "%USERPROFILE%\.strata") do (
    if not defined NCX_EXE if exist "%%~D" (
      for /f "delims=" %%F in ('dir /b /s "%%~D\strata-nemochonk.exe" 2^>nul') do (
        if not defined NCX_EXE set "NCX_EXE=%%F"
      )
    )
  )
)

if not defined NCX_EXE (
  echo ERROR: Could not auto-locate strata-nemochonk.exe.
  echo Pass its full path as the second argument:
  echo   apply.bat "%STRATA_DIR%" "C:\path\to\strata-nemochonk.exe"
  exit /b 1
)

echo Mode:       %MODE%
echo Serve dir:  %SERVE_DIR%
echo Engine exe: %NCX_EXE%
echo.

if /i "%MODE%"=="restore" (
  if exist "%SERVE_DIR%\nemochonk_kind.py.orig" copy /y "%SERVE_DIR%\nemochonk_kind.py.orig" "%SERVE_DIR%\nemochonk_kind.py" >nul && echo Restored nemochonk_kind.py
  if exist "%SERVE_DIR%\server.py.orig" copy /y "%SERVE_DIR%\server.py.orig" "%SERVE_DIR%\server.py" >nul && echo Restored server.py
  if exist "%NCX_EXE%.orig" copy /y "%NCX_EXE%.orig" "%NCX_EXE%" >nul && echo Restored strata-nemochonk.exe
  for %%M in ("%NCX_EXE%") do set "NCX_DIR=%%~dpM"
  if exist "!NCX_DIR!engine-component.json.orig" copy /y "!NCX_DIR!engine-component.json.orig" "!NCX_DIR!engine-component.json" >nul && echo Restored engine-component.json
  echo Done.
  exit /b 0
)

if not exist "%SERVE_DIR%\nemochonk_kind.py.orig" copy /y "%SERVE_DIR%\nemochonk_kind.py" "%SERVE_DIR%\nemochonk_kind.py.orig" >nul
if not exist "%SERVE_DIR%\server.py.orig" copy /y "%SERVE_DIR%\server.py" "%SERVE_DIR%\server.py.orig" >nul
if not exist "%NCX_EXE%.orig" copy /y "%NCX_EXE%" "%NCX_EXE%.orig" >nul

copy /y "%HERE%serve\nemochonk_kind.py" "%SERVE_DIR%\nemochonk_kind.py" >nul || exit /b 1
copy /y "%HERE%serve\server.py" "%SERVE_DIR%\server.py" >nul || exit /b 1
copy /y "%HERE%strata-nemochonk.exe" "%NCX_EXE%" >nul || exit /b 1

rem Update engine-component.json (bytes + sha256) so Strata accepts the patched binary
for %%M in ("%NCX_EXE%") do set "NCX_DIR=%%~dpM"
if exist "!NCX_DIR!engine-component.json" (
  if not exist "!NCX_DIR!engine-component.json.orig" copy /y "!NCX_DIR!engine-component.json" "!NCX_DIR!engine-component.json.orig" >nul
  powershell.exe -NoProfile -Command "$exe = '%NCX_EXE%'; $mf = '!NCX_DIR!engine-component.json'; $sha = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower(); $size = (Get-Item $exe).Length; $data = Get-Content $mf -Raw | ConvertFrom-Json; foreach ($f in $data.files) { if ($f.path -eq 'strata-nemochonk.exe') { $f.bytes = $size; $f.sha256 = $sha } }; $data.signature = $null; [System.IO.File]::WriteAllText($mf, ($data | ConvertTo-Json -Depth 10) + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding $false))" || exit /b 1
  echo Updated engine-component.json manifest.
)

echo Applied overlay successfully (originals saved as *.orig).
echo Restart Strata to use logprobs with NemoChonk.
endlocal
