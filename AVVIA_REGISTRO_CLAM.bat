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

set "TARGET_DATA_DIR=data"
if defined CLAM_DATA_DIR set "TARGET_DATA_DIR=%CLAM_DATA_DIR%"
if not exist "%TARGET_DATA_DIR%" mkdir "%TARGET_DATA_DIR%"

node -e "const fs=require('fs'),path=require('path'),cp=require('child_process');const d=process.env.CLAM_DATA_DIR||'data';const lf=path.join(d,'.instance.lock'),pf=path.join(d,'.port'),ef=path.join(d,'.port.err');try{if(fs.existsSync(lf)){const lk=JSON.parse(fs.readFileSync(lf,'utf8'));const pid=Number(lk&&lk.pid);let alive=false;if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);alive=true;}catch(e){alive=e&&e.code==='EPERM';}}if(alive){const p=Number(lk.port)||(fs.existsSync(pf)?Number(fs.readFileSync(pf,'utf8').trim()):3456)||3456;const proto=lk.protocol==='https'?'https':'http';const url=proto+'://127.0.0.1:'+p;console.log('  [AVVISO] Il programma e\' gia\' in esecuzione (PID '+pid+'). Apertura browser su '+url+' ...\n');if(process.env.CLAM_NO_BROWSER!=='1'){cp.spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore'}).unref();}process.exit(20);}}}catch{}try{if(fs.existsSync(pf))fs.unlinkSync(pf);}catch{}try{if(fs.existsSync(ef))fs.unlinkSync(ef);}catch{}process.exit(0);"
if "%ERRORLEVEL%"=="20" (
  exit /b 0
)

echo Avvio del server locale in corso ^(127.0.0.1^)...
echo Il browser si aprira' automaticamente appena il server sara' pronto.
echo Non chiudere questa finestra finche' utilizzi il programma.
echo.

start "" /b cmd /c ""%~f0" --wait-and-open"
node src/server.mjs
set "SERVER_EXIT=%ERRORLEVEL%"

if "%SERVER_EXIT%"=="2" (
  node -e "const fs=require('fs'),path=require('path'),cp=require('child_process');const d=process.env.CLAM_DATA_DIR||'data';const ef=path.join(d,'.port.err');try{const msg=fs.readFileSync(ef,'utf8').trim();const m=/https?:\/\/127\.0\.0\.1:\d+/.exec(msg);if(m){console.log('  [AVVISO] '+msg);if(process.env.CLAM_NO_BROWSER!=='1'){cp.spawn('cmd',['/c','start','',m[0]],{detached:true,stdio:'ignore'}).unref();}process.exit(0);}}catch{}process.exit(2);"
  if "%ERRORLEVEL%"=="0" exit /b 0
)

if not "%SERVER_EXIT%"=="0" (
  echo.
  echo [ERRORE] Il server si e' arrestato con codice di errore %SERVER_EXIT%.
)
if not defined CLAM_BAT_NONINTERACTIVE pause
exit /b %SERVER_EXIT%

:wait_and_open
node -e "const fs=require('fs'),path=require('path'),http=require('http'),https=require('https'),cp=require('child_process');const dataDir=process.env.CLAM_DATA_DIR||'data';const portErrFile=path.join(dataDir,'.port.err'),portFile=path.join(dataDir,'.port'),lockFile=path.join(dataDir,'.instance.lock'),cfgFile=path.join(dataDir,'config.json');const resolveProto=()=>{try{if(fs.existsSync(lockFile)){const lk=JSON.parse(fs.readFileSync(lockFile,'utf8'));if(lk&&lk.protocol==='https')return 'https';if(lk&&lk.protocol==='http')return 'http';}}catch{}try{if(fs.existsSync(cfgFile)){const c=JSON.parse(fs.readFileSync(cfgFile,'utf8'));if(c?.rete?.https?.abilitato)return 'https';}}catch{}return 'http';};const deadline=Date.now()+15000;const openUrl=(url)=>{if(process.env.CLAM_NO_BROWSER!=='1'){cp.spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore'}).unref();}};const check=()=>{if(fs.existsSync(portErrFile)){const msg=fs.readFileSync(portErrFile,'utf8').trim();const existing=/gi[aà] in esecuzione.*?(https?:\/\/127\.0\.0\.1:\d+)/i.exec(msg);if(existing){console.log('  [AVVISO] '+msg+'\n');openUrl(existing[1]);process.exit(0);}console.error('\n[ERRORE] Avvio fallito: '+msg);process.exit(1);}if(fs.existsSync(portFile)){const p=Number(fs.readFileSync(portFile,'utf8').trim());if(p>0){const proto=resolveProto();const client=proto==='https'?https:http;const req=client.get({hostname:'127.0.0.1',port:p,path:'/health',timeout:1200,rejectUnauthorized:false},(res)=>{res.resume();if(res.statusCode===200){const url=proto+'://127.0.0.1:'+p;console.log('  [OK] Server pronto! Apertura browser su '+url+' ...\n');openUrl(url);process.exit(0);}retry();});req.on('error',retry);req.on('timeout',()=>{req.destroy();retry();});return;}}retry();};const retry=()=>{if(Date.now()>=deadline){console.error('\n[ERRORE] Timeout: il server non ha risposto entro 15 secondi su /health.');process.exit(1);}setTimeout(check,250);};check();"
exit /b %ERRORLEVEL%
