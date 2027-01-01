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

rem Locate serve\nemochonk_kind.py inside the Strata folder
set "SERVE_DIR="
if exist "%STRATA_DIR%\serve\nemochonk_kind.py" set "SERVE_DIR=%STRATA_DIR%\serve"
if not defined SERVE_DIR if exist "%STRATA_DIR%\terminal\serve\nemochonk_kind.py" set "SERVE_DIR=%STRATA_DIR%\terminal\serve"
if not defined SERVE_DIR (
  echo ERROR: Could not find serve\nemochonk_kind.py inside "%STRATA_DIR%"
  exit /b 1
)

rem Locate strata-nemochonk.exe if not explicitly provided
if not defined NCX_EXE (
  for %%D in ("%STRATA_DIR%" "%LOCALAPPDATA%\Strata" "%USERPROFILE%\.strata") do (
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
  echo Done.
  exit /b 0
)

if not exist "%SERVE_DIR%\nemochonk_kind.py.orig" copy /y "%SERVE_DIR%\nemochonk_kind.py" "%SERVE_DIR%\nemochonk_kind.py.orig" >nul
if not exist "%SERVE_DIR%\server.py.orig" copy /y "%SERVE_DIR%\server.py" "%SERVE_DIR%\server.py.orig" >nul
if not exist "%NCX_EXE%.orig" copy /y "%NCX_EXE%" "%NCX_EXE%.orig" >nul

copy /y "%HERE%serve\nemochonk_kind.py" "%SERVE_DIR%\nemochonk_kind.py" >nul || exit /b 1
copy /y "%HERE%serve\server.py" "%SERVE_DIR%\server.py" >nul || exit /b 1
copy /y "%HERE%strata-nemochonk.exe" "%NCX_EXE%" >nul || exit /b 1

echo Applied overlay successfully (originals saved as *.orig).
echo Restart Strata to use logprobs with NemoChonk.
endlocal
