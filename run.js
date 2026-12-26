import { spawn, spawnSync } from 'child_process';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const serverDir = path.join(__dirname, 'server');
const clientDir = path.join(__dirname, 'client');

// Ejecutar un comando y resolver solo cuando termina (await real: evita la carrera del primer arranque)
function runCmd(cmd, args, cwd, label) {
  return new Promise((resolve, reject) => {
    console.log(`▶️  ${label}...`);
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', shell: true });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`'${label}' terminó con código ${code}`));
    });
    child.on('error', reject);
  });
}

async function ensureDependencies() {
  // Servidor (incluye binarios de Playwright/Chromium)
  if (!fs.existsSync(path.join(serverDir, 'node_modules'))) {
    console.log('⚠️  Faltan dependencias del servidor. Instalando (esto ocurre solo la primera vez)...');
    await runCmd('npm', ['install'], serverDir, 'Instalando dependencias del servidor');
  } else {
    console.log('✅ Dependencias del servidor presentes.');
  }

  // Verificar que los binarios de Playwright Chromium existan en disco (evita fallos tras actualizar playwright)
  let needsBrowserInstall = false;
  try {
    const serverRequire = createRequire(path.join(serverDir, 'package.json'));
    const { chromium } = serverRequire('playwright');
    const execPath = chromium.executablePath();
    if (!execPath || !fs.existsSync(execPath)) needsBrowserInstall = true;
  } catch {
    needsBrowserInstall = true;
  }
  if (needsBrowserInstall) {
    try {
      await runCmd('node', ['./node_modules/playwright/cli.js', 'install', 'chromium'], serverDir, 'Descargando navegador Chromium');
    } catch (e) {
      console.warn('⚠️  No se pudo descargar Chromium automáticamente. El agente de navegador lo necesitará.');
    }
  }

  // Cliente
  if (!fs.existsSync(path.join(clientDir, 'node_modules'))) {
    console.log('⚠️  Faltan dependencias del cliente. Instalando...');
    await runCmd('npm', ['install'], clientDir, 'Instalando dependencias del cliente');
  } else {
    console.log('✅ Dependencias del cliente presentes.');
  }

  // Compilar la interfaz la primera vez tras clonar (salvo en --dev) para arrancar en modo ligero
  if (!process.argv.includes('--dev') && !fs.existsSync(path.join(clientDir, 'dist', 'index.html'))) {
    console.log('🏗️  Compilando interfaz Apple × Meta Astryx (solo la primera vez)...');
    await runCmd('npm', ['run', 'build'], clientDir, 'Compilando cliente web');
  }
}

function startProcess(cmd, args, cwd, useShell = true) {
  return spawn(cmd, args, { cwd, stdio: 'inherit', shell: useShell });
}

// Matar un proceso hijo y TODO su árbol de descendientes.
// En Windows, child.kill() solo mata el cmd.exe envoltorio (shell:true) y deja
// huérfanos a node/Vite ocupando los puertos 3000/3001 — taskkill /T /F baja el árbol completo.
function killTree(child) {
  if (!child || child.pid == null) return;
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  } else {
    try { child.kill(); } catch {}
  }
}

// ¿Responde una URL local? (una respuesta cualquiera = servidor arriba)
function pingUrl(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false); });
  });
}

// Abrir el navegador SOLO cuando la interfaz responda (máx ~30 s), en vez de un
// temporizador ciego de 5 s que abría una pestaña en blanco en máquinas lentas.
async function openBrowserWhenReady(devMode) {
  const candidates = devMode
    ? ['http://localhost:3000', 'http://localhost:3001']
    : ['http://localhost:3001'];
  const deadline = Date.now() + 30000;
  let url = null;
  while (!url && Date.now() < deadline) {
    for (const candidate of candidates) {
      if (await pingUrl(candidate)) { url = candidate; break; }
    }
    if (!url) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!url) {
    url = candidates[0];
    console.warn('⚠️  La interfaz no respondió en 30 s; abriendo el navegador de todos modos...');
  }
  console.log('=======================================================');
  console.log('✨ SISTEMA COMPLETO LISTO.');
  console.log(`👉 INTERFAZ DISPONIBLE EN: ${url}`);
  console.log('=======================================================');
  if (process.argv.includes('--no-open')) return;
  const startCmd = process.platform === 'win32' ? 'start' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(startCmd, [url], { shell: true, stdio: 'ignore' }).on('error', () => {});
}

async function main() {
  console.log('=======================================================');
  console.log('🚀 APLICAEMPLEO AUTÓMATICO — ARRANQUE UNIFICADO');
  console.log('=======================================================\n');

  try {
    await ensureDependencies();
  } catch (err) {
    console.error(`❌ Error preparando dependencias: ${err.message}`);
    process.exit(1);
  }

  console.log('\n📡 Arrancando servidor (Base de datos + WebSockets + API)...');
  if (process.platform === 'win32') {
    try {
      spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          "Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -ne $PID -and $_ -gt 4 } | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"
        ],
        { stdio: 'ignore' }
      );
    } catch {}
  }
  let shuttingDown = false;
  let serverProcess = null;

  const launchServer = () => {
    serverProcess = startProcess(process.execPath, ['server.js'], serverDir, false);
    serverProcess.on('exit', (code) => {
      if (shuttingDown) return;
      if (code !== 0 && code !== null) {
        console.warn(`⚠️  El servidor se reiniciará automáticamente tras salida inesperada (código ${code})...`);
        setTimeout(() => {
          if (!shuttingDown) launchServer();
        }, 1500);
      }
    });
  };
  launchServer();

  // MODO LIGERO: si el cliente ya está compilado (client/dist), el propio backend
  // lo sirve en :3001 y NO se arranca Vite (ahorra ~300 MB de RAM y un proceso
  // node entero). `node run.js --dev` fuerza el modo desarrollo con Vite.
  const devMode = process.argv.includes('--dev') || !fs.existsSync(path.join(clientDir, 'dist', 'index.html'));
  let clientProcess = null;
  if (devMode) {
    console.log('💻 Arrancando cliente React (Vite, modo desarrollo)...');
    clientProcess = startProcess('npm', ['run', 'dev'], clientDir, true);
  } else {
    console.log('🪶 Modo ligero: el backend sirve la interfaz compilada (sin Vite).');
  }

  // Abrir el navegador automáticamente cuando la interfaz responda
  openBrowserWhenReady(devMode).catch(() => {});

  // Apagado ordenado: mata los árboles de procesos hijos y cualquier Chromium
  // de Playwright huérfano DE ESTE PROYECTO (nunca procesos de otros proyectos).
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n🛑 Cerrando servidor, cliente y navegadores de forma ordenada...');
    killTree(serverProcess);
    killTree(clientProcess);
    if (process.platform === 'win32') {
      const rootEsc = __dirname.replace(/'/g, "''");
      try {
        spawn('powershell', ['-NoProfile', '-Command',
          `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and ($_.CommandLine -match 'chrome_user_session|ms-playwright|Playwright') -and ($_.CommandLine -like '*${rootEsc}*') -and ($_.ProcessId -ne $PID) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
        ], { detached: true, stdio: 'ignore' }).unref();
      } catch {}
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', (e) => { console.error('Error no capturado:', e); shutdown(); });

  if (clientProcess) {
    clientProcess.on('exit', (code) => {
      if (code !== 0 && code !== null) {
        console.warn(`⚠️  El cliente se detuvo (código ${code}). El servidor sigue activo.`);
      }
    });
  }
}

main();
