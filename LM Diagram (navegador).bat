@echo off
rem Lanzador de LM Diagram: levanta un servidor local y abre la app en el navegador predeterminado.
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Se abre la version sin servidor ^(dist\index.html^).
  start "" "%~dp0dist\index.html"
  exit /b 0
)
if not exist "dist\index.html" (
  echo Falta la carpeta dist. Compilando por primera vez...
  if not exist "node_modules" call npm install || goto :error
  call npm run build || goto :error
)
start "LM Diagram - servidor" /min node serve.mjs --open --browser %*
exit /b 0

:error
echo No se pudo compilar LM Diagram.
pause
exit /b 1
