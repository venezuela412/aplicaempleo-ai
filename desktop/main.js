// AplicaEmpleo AUTÓMATICO — Proceso principal de la app de escritorio (Electron).
//
// Qué hace:
//   1. Garantiza que el frontend esté compilado (client/dist).
//   2. Arranca el backend local (Express + WebSocket + SQLite) como proceso hijo.
//   3. Espera a que el backend responda y abre la ventana nativa.
//   4. Al salir, apaga el backend y barre los Chromium de Playwright del agente.
//
// El botón de aplicar y las sesiones de login siguen abriendo ventanas de
// Chromium (Playwright) — son independientes de esta ventana de Electron.

const { app, BrowserWindow, shell, dialog, Tray, Menu, nativeImage } = require('electron');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT_DIR, 'server');
const CLIENT_DIR = path.join(ROOT_DIR, 'client');
const CLIENT_DIST_INDEX = path.join(CLIENT_DIR, 'dist', 'index.html');
const SERVER_PORT = process.env.PORT || 3001;
const BASE_URL = `http://localhost:${SERVER_PORT}`;
const SMOKE_TEST = process.argv.includes('--smoke');

let mainWindow = null;
let serverProcess = null;
let serverOwnedByUs = false;
let tray = null;
let isQuitting = false;

// -------------------------------------------------------------
// Utilidades
// -------------------------------------------------------------

function log(...args) { console.log('[Desktop]', ...args); }

// Ejecutar un comando y resolver cuando termina
function runCmd(cmd, args, cwd, label) {
  return new Promise((resolve, reject) => {
    log(`▶️ ${label}…`);
    const child = spawn(cmd, args, { cwd, shell: true, stdio: 'inherit' });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`'${label}' terminó con código ${code}`))));
    child.on('error', reject);
  });
}

// Localizar el ejecutable de Node.js del sistema (el servidor NO corre dentro de
// Electron: sqlite3 está compilado para el ABI de Node, no para el de Electron).
// Honesto y simple: se usa 'node' del PATH; si no existe, devolvemos null y el
// arranque muestra un diálogo pidiendo instalar Node.js.
function findNodeBinary() {
  try {
    execSync('node --version', { stdio: 'ignore' });
    return 'node';
  } catch {
    return null;
  }
}

// ¿Responde el backend?
function pingBackend(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/profile`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false); });
  });
}

// Esperar a que el backend esté listo (poll cada 500 ms)
async function waitForBackend(maxMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await pingBackend()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// Compilar el frontend si no existe dist/index.html
async function ensureClientBuilt() {
  if (fs.existsSync(CLIENT_DIST_INDEX)) { log('✅ Frontend compilado presente.'); return; }
  log('⚠️ No hay build del frontend. Compilando (solo la primera vez)…');
  if (!fs.existsSync(path.join(CLIENT_DIR, 'node_modules'))) {
    await runCmd('npm', ['install'], CLIENT_DIR, 'Instalando dependencias del cliente');
  }
  await runCmd('npm', ['run', 'build'], CLIENT_DIR, 'Compilando frontend');
}

// Arrancar el backend como proceso hijo (o reutilizar uno ya activo)
async function startBackend() {
  if (await pingBackend()) {
    log('ℹ️ Ya hay un backend activo en el puerto ' + SERVER_PORT + '. Se reutiliza.');
    serverOwnedByUs = false;
    return true;
  }
  log('📡 Arrancando backend (API + WebSocket + SQLite)…');
  const nodeBin = findNodeBinary();
  if (!nodeBin) {
    dialog.showErrorBox(
      'Node.js no encontrado',
      'El backend necesita Node.js instalado y disponible en el PATH.\n' +
      'Descarga la versión LTS desde https://nodejs.org, instálala y vuelve a abrir la aplicación.'
    );
    return false;
  }
  serverProcess = spawn(nodeBin, ['server.js'], {
    cwd: SERVER_DIR,
    shell: true,
    env: { ...process.env, PORT: String(SERVER_PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverOwnedByUs = true;
  serverProcess.stdout.on('data', (d) => process.stdout.write(`[Server] ${d}`));
  serverProcess.stderr.on('data', (d) => process.stderr.write(`[Server] ${d}`));
  serverProcess.on('exit', (code) => {
    log(`Backend terminó (código ${code}).`);
    serverProcess = null;
    if (!isQuitting && mainWindow) {
      dialog.showErrorBox(
        'Backend detenido',
        'El servidor local se detuvo inesperadamente. Cierra y vuelve a abrir la aplicación.'
      );
    }
  });
  return waitForBackend(60000);
}

// Apagar el backend hijo y barrer los Chromium de Playwright de ESTE proyecto (Windows).
// El barrido SOLO se ejecuta si esta app fue quien arrancó el backend (serverOwnedByUs):
// si el usuario ya tenía su propio backend (p. ej. con `node run.js`), no tocamos nada.
// Además, solo se matan procesos cuya línea de comandos referencia el perfil de
// Chromium de este proyecto (chrome_user_session) o su directorio de datos —
// nunca navegadores Playwright de otros proyectos de la máquina.
function stopBackend() {
  const ownedBackend = serverOwnedByUs;
  serverOwnedByUs = false; // evitar doble barrido (before-quit + will-quit)

  if (serverProcess && ownedBackend) {
    log('🛑 Apagando backend…');
    try {
      if (process.platform === 'win32') {
        // Matar el árbol completo (node → posibles hijos)
        execSync(`taskkill /PID ${serverProcess.pid} /T /F`, { stdio: 'ignore' });
      } else {
        serverProcess.kill('SIGTERM');
      }
    } catch { /* ya muerto */ }
    serverProcess = null;
  }

  if (ownedBackend && process.platform === 'win32') {
    try {
      const sessionDir = path.join(SERVER_DIR, 'chrome_user_session');
      const dataDir = process.env.APLICAEMPLEO_DATA_DIR ? path.resolve(process.env.APLICAEMPLEO_DATA_DIR) : null;
      const marks = [sessionDir, dataDir]
        .filter(Boolean)
        .map((m) => `($_.CommandLine -like '*${m.replace(/'/g, "''")}*')`)
        .join(' -or ');
      execSync(
        `powershell -NoProfile -Command "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and (${marks}) -and ($_.ProcessId -ne $PID) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`,
        { stdio: 'ignore' }
      );
    } catch { /* barrido best-effort */ }
  }
}

// -------------------------------------------------------------
// Ventana principal
// -------------------------------------------------------------

function createWindow() {
  const iconPath = path.join(__dirname, 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    title: 'AplicaEmpleo AUTÓMATICO',
    backgroundColor: '#060a14',
    autoHideMenuBar: true,
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  // Los enlaces externos (ofertas, webs de portales) se abren en el navegador del sistema
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(BASE_URL);
}

function createTray() {
  try {
    const iconPath = path.join(__dirname, 'icon.png');
    if (!fs.existsSync(iconPath)) return;
    const image = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip('AplicaEmpleo AUTÓMATICO');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir panel', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } else createWindow(); } },
      { type: 'separator' },
      { label: 'Salir', click: () => { isQuitting = true; app.quit(); } }
    ]));
    tray.on('click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
  } catch (e) {
    log('Bandeja no disponible:', e.message);
  }
}

// -------------------------------------------------------------
// Ciclo de vida de la app
// -------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await ensureClientBuilt();
    } catch (e) {
      dialog.showErrorBox('No se pudo compilar el frontend', e.message);
      app.quit();
      return;
    }

    const backendUp = await startBackend();
    if (!backendUp) {
      dialog.showErrorBox(
        'El backend no arrancó',
        'No se pudo contactar con el servidor local en el puerto ' + SERVER_PORT + '.\n' +
        'Revisa que no haya otra instancia en ejecución y que Node.js esté instalado.'
      );
      stopBackend();
      app.quit();
      return;
    }

    createWindow();
    createTray();

    if (SMOKE_TEST) {
      log('✅ SMOKE TEST OK: backend + ventana operativos. Saliendo en 6 s…');
      setTimeout(() => { isQuitting = true; app.quit(); }, 6000);
    }
  });

  app.on('window-all-closed', () => {
    // En escritorio clásico, cerrar la ventana cierra la app (y el backend).
    app.quit();
  });

  app.on('before-quit', () => { isQuitting = true; stopBackend(); });
  app.on('will-quit', () => { stopBackend(); });
}
