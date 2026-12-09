@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"

if "%~1"=="--wait-and-open" goto :wait_and_open

title C.L.A.M. Soc. Coop. - Registri Carico e Scarico CDM e CSM
echo ===============================================================
echo   Avvio Software Registri Carico/Scarico Molluschi C.L.A.M.
echo   Centro Depurazione (CDM) e Centro Smistamento (CSM)
echo ===============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRORE] Node.js non risulta installato su questo computer.
  echo.
  echo Per utilizzare il programma Registri CDM/CSM scarica e installa
  echo gratuitamente Node.js ^(versione LTS 22 o superiore^) dal sito ufficiale:
  echo.
  echo   https://nodejs.org/it/download
  echo.
  echo Al termine dell'installazione riavvia questo file.
  echo.
  if not defined CLAM_BAT_NONINTERACTIVE pause
  exit /b 1
)

node -e "const maj=Number(process.versions.node.split('.')[0]);process.exit(maj>=22?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [ERRORE] Versione di Node.js troppo vecchia. Richiesta versione 22 o superiore.
  echo Scarica la versione aggiornata da: https://nodejs.org/it/download
  echo.
  if not defined CLAM_BAT_NONINTERACTIVE pause
  exit /b 1
)

if not exist "data" mkdir "data"
if exist "data\.port" del /f /q "data\.port" >nul 2>nul
if exist "data\.port.err" del /f /q "data\.port.err" >nul 2>nul

echo Avvio del server locale in corso ^(127.0.0.1^)...
echo Il browser si aprira' automaticamente appena il server sara' pronto.
echo Non chiudere questa finestra finche' utilizzi il programma.
echo.

start "" /b cmd /c ""%~f0" --wait-and-open"
node src/server.mjs
set "SERVER_EXIT=%ERRORLEVEL%"

if not "%SERVER_EXIT%"=="0" (
  echo.
  echo [ERRORE] Il server si e' arrestato con codice di errore %SERVER_EXIT%.
)
if not defined CLAM_BAT_NONINTERACTIVE pause
exit /b %SERVER_EXIT%

:wait_and_open
node -e "const fs=require('fs'),path=require('path'),http=require('http'),https=require('https'),cp=require('child_process');const dataDir=process.env.CLAM_DATA_DIR||'data';const portErrFile=path.join(dataDir,'.port.err'),portFile=path.join(dataDir,'.port'),cfgFile=path.join(dataDir,'config.json');let useHttps=false;try{if(fs.existsSync(cfgFile)){const c=JSON.parse(fs.readFileSync(cfgFile,'utf8'));useHttps=Boolean(c?.rete?.https?.abilitato&&c.rete.https.certPath&&c.rete.https.keyPath&&fs.existsSync(c.rete.https.certPath)&&fs.existsSync(c.rete.https.keyPath));}}catch{}const client=useHttps?https:http,proto=useHttps?'https':'http';const deadline=Date.now()+15000;const check=()=>{if(fs.existsSync(portErrFile)){const msg=fs.readFileSync(portErrFile,'utf8').trim();console.error('\n[ERRORE] Avvio fallito: '+msg);process.exit(1);}if(fs.existsSync(portFile)){const p=Number(fs.readFileSync(portFile,'utf8').trim());if(p>0){const req=client.get({hostname:'127.0.0.1',port:p,path:'/health',timeout:1200,rejectUnauthorized:false},(res)=>{res.resume();if(res.statusCode===200){const url=proto+'://127.0.0.1:'+p;console.log('  [OK] Server pronto! Apertura browser su '+url+' ...\n');if(process.env.CLAM_NO_BROWSER!=='1'){cp.spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore'}).unref();}process.exit(0);}retry();});req.on('error',retry);req.on('timeout',()=>{req.destroy();retry();});return;}}retry();};const retry=()=>{if(Date.now()>=deadline){console.error('\n[ERRORE] Timeout: il server non ha risposto entro 15 secondi su /health.');process.exit(1);}setTimeout(check,250);};check();"
exit /b %ERRORLEVEL%
