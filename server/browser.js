// browser.js — Gestor único de Chromium persistente (BrowserManager) y pool de pestañas (Fase 2).
// Garantiza que:
//   1. Solo exista UN proceso Chromium persistente sobre CHROME_SESSION_DIR en todo el sistema,
//      compartiendo todas las cookies/sesiones guardadas (LinkedIn, GetOnBoard, Gupy, Jobicy…)
//      entre todos los workers concurrentes, el gestor de sesiones y la aplicación puntual.
//   2. Las pestañas se asignen desde un pool acotado (maxTabs automático según RAM/CPU o fijado
//      por el usuario) con cola FIFO y watchdog anti-pestañas huérfanas.
//   3. Las fuentes de scraping (sources.js) compartan un único navegador secundario efímero
//      con auto-apagado tras 3 min de inactividad (nunca 1 Chromium por llamada).

import { chromium } from 'playwright';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { CHROME_SESSION_DIR } from './paths.js';
import { detectInstalledBrowser } from './sessions.js';

const COOKIES_BACKUP_FILE = path.join(CHROME_SESSION_DIR, 'aplicaempleo_cookies_backup.json');

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

const TRACKER_HOST_RE = /(google-analytics\.com|googletagmanager\.com|doubleclick\.net|hotjar\.com|segment\.(io|com)|connect\.facebook\.net|clarity\.ms|analytics\.tiktok\.com|bat\.bing\.com| sentry\.io)/i;

// Calcula el número óptimo de pestañas simultáneas según la RAM libre y núcleos de CPU (Fase 2.4)
export function computeAutoMaxTabs(configuredMax = 0) {
  const n = Number(configuredMax) || 0;
  if (n > 0) return Math.max(1, Math.min(8, n));
  const freeMemMB = Math.round(os.freemem() / (1024 * 1024));
  const totalMemMB = Math.round(os.totalmem() / (1024 * 1024));
  // En Windows la memoria en caché cuenta como usada en os.freemem(); usamos el mayor entre libre real y 35% del total
  const effectiveFreeMB = Math.max(freeMemMB, Math.round(totalMemMB * 0.35));
  const byRam = Math.floor((effectiveFreeMB - 1500) / 350);
  const cpus = os.cpus()?.length || 4;
  const byCpu = Math.floor(cpus / 2) + 2;
  return Math.max(2, Math.min(6, Math.min(byRam, byCpu)));
}

class BrowserManager {
  constructor() {
    this.context = null;
    this.browser = null;
    this.headless = true;
    this._launching = null;
    this.maxTabs = computeAutoMaxTabs(0);
    this.maxAgeMs = 150000; // 150s por defecto para el watchdog
    this.activeTabs = new Map(); // tabId -> { tabId, page, purpose, label, portal, jobId, acquiredAt, lightweight }
    this._pageToTabId = new WeakMap();
    this._waitQueue = [];
    this._tabSeq = 0;
    this._watchedTabId = null;
    this._watchdogTimer = null;
    this.onStateChange = null;

    // Navegador ligero separado para scraping en sources.js (sin tocar el perfil persistente)
    this._scraperBrowser = null;
    this._scraperLaunching = null;
    this._scraperIdleTimer = null;
    this._scraperActivePages = 0;
  }

  configure({ maxParallelTabs = 0, headless = true, jobDeadlineSec = 120 } = {}) {
    this.maxTabs = computeAutoMaxTabs(maxParallelTabs);
    this.headless = headless !== false && headless !== 0;
    this.maxAgeMs = Math.max(45000, (Number(jobDeadlineSec) || 120) * 1000 + 30000);
    this._drainQueue();
  }

  isOpen() {
    return !!this.context;
  }

  // Obtiene (o lanza una única vez) el contexto persistente sobre CHROME_SESSION_DIR
  async getContext({ headless } = {}) {
    if (this.context) {
      try {
        // Comprobar que el contexto sigue vivo
        this.context.pages();
        return this.context;
      } catch {
        this.context = null;
        this.browser = null;
        this.activeTabs.clear();
      }
    }
    if (this._launching) return this._launching;

    const useHeadless = headless !== undefined ? !!headless : this.headless;
    this.headless = useHeadless;

    this._launching = (async () => {
      const detected = detectInstalledBrowser();
      const launchOpts = {
        headless: useHeadless,
        userAgent: DESKTOP_UA,
        locale: 'es-ES',
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--renderer-process-limit=4',
          '--js-flags=--max-old-space-size=512',
          '--disable-gpu-shader-disk-cache',
          '--media-cache-size=1048576',
          '--disk-cache-size=10485760',
          '--start-maximized'
        ],
        viewport: useHeadless ? { width: 1366, height: 900 } : null
      };
      if (detected.exe) launchOpts.executablePath = detected.exe;

      let ctx;
      try {
        ctx = await chromium.launchPersistentContext(CHROME_SESSION_DIR, launchOpts);
      } catch {
        delete launchOpts.executablePath;
        ctx = await chromium.launchPersistentContext(CHROME_SESSION_DIR, launchOpts);
      }

      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        if (!window.chrome) window.chrome = { runtime: {} };
      });

      // Restaurar respaldo de cookies persistentes (incluyendo cf_clearance y sesiones de portales)
      try {
        if (fs.existsSync(COOKIES_BACKUP_FILE)) {
          const savedCookies = JSON.parse(fs.readFileSync(COOKIES_BACKUP_FILE, 'utf8'));
          if (Array.isArray(savedCookies) && savedCookies.length > 0) {
            await ctx.addCookies(savedCookies).catch(() => {});
          }
        }
      } catch {}

      ctx.on('close', () => {
        this.context = null;
        this.browser = null;
        this.activeTabs.clear();
        this.onStateChange?.({ open: false, tabs: [] });
      });

      this.context = ctx;
      this.browser = ctx.browser();
      this._startWatchdog();
      this.onStateChange?.({ open: true, tabs: this.listActiveTabs() });
      return ctx;
    })();

    try {
      return await this._launching;
    } finally {
      this._launching = null;
    }
  }

  // Adquiere una pestaña aislada del pool (espera en cola FIFO si se alcanzó maxTabs).
  // Soporta acquirePage({ purpose, label, portal, ... }) y acquirePage(workerId, { domain, jobId, title, company }).
  async acquirePage(arg1 = {}, arg2 = {}) {
    let opts;
    if (typeof arg1 === 'string') {
      opts = {
        purpose: arg1,
        portal: arg2.domain || arg2.portal || 'web',
        jobId: arg2.jobId || null,
        label: arg2.title ? `${arg2.title}${arg2.company ? ` @ ${arg2.company}` : ''}` : arg1,
        title: arg2.title || '',
        company: arg2.company || '',
        lightweight: arg2.lightweight !== false,
        priority: !!arg2.priority,
        timeoutMs: arg2.timeoutMs || 60000
      };
    } else {
      opts = arg1 || {};
    }

    const {
      purpose = 'apply',
      label = '',
      portal = '',
      title = '',
      company = '',
      jobId = null,
      lightweight = true,
      priority = false,
      timeoutMs = 60000
    } = opts;

    const ctx = await this.getContext();

    // Si hay hueco libre o es prioritaria (login manual / verificación de sesión), asignar ya
    if (this.activeTabs.size >= this.maxTabs && !priority) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = this._waitQueue.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) this._waitQueue.splice(idx, 1);
          reject(new Error('Timeout esperando pestaña libre en BrowserManager'));
        }, timeoutMs);
        this._waitQueue.push({
          resolve: () => { clearTimeout(timer); resolve(); }
        });
      });
    }

    const page = await ctx.newPage();
    const tabId = `tab-${++this._tabSeq}`;
    const useLight = lightweight && purpose !== 'session';

    if (useLight) {
      await this._enableLightweightRouting(page, tabId).catch(() => {});
    }

    const meta = {
      tabId,
      page,
      purpose,
      workerId: purpose,
      label: label || purpose,
      title: title || label || purpose,
      company: company || '',
      portal: portal || 'web',
      domain: portal || 'web',
      jobId,
      step: 'Iniciando…',
      acquiredAt: Date.now(),
      lightweight: useLight
    };

    // Adjuntar tabId y page sobre el objeto page para permitir desestructuración { tabId, page } o uso directo de page
    page.tabId = tabId;
    page.page = page;

    this.activeTabs.set(tabId, meta);
    this._pageToTabId.set(page, tabId);

    page.once('close', () => {
      if (this.activeTabs.has(tabId)) {
        this.activeTabs.delete(tabId);
        if (this._watchedTabId === tabId) this._watchedTabId = null;
        this._drainQueue();
        this.onStateChange?.({ open: this.isOpen(), tabs: this.listActiveTabs() });
      }
    });

    this.onStateChange?.({ open: true, tabs: this.listActiveTabs() });
    return page;
  }

  // Actualiza la descripción/paso de una pestaña activa (acepta page o tabId)
  updateTabStatus(pageOrTabId, { step, label, portal, domain, title, url } = {}) {
    const tabId = typeof pageOrTabId === 'string' ? pageOrTabId : this._pageToTabId.get(pageOrTabId);
    if (!tabId) return;
    const meta = this.activeTabs.get(tabId);
    if (!meta) return;
    if (step !== undefined) meta.step = step;
    if (label !== undefined) meta.label = label;
    if (title !== undefined) meta.title = title;
    if (portal !== undefined) meta.portal = portal;
    if (domain !== undefined) { meta.domain = domain; meta.portal = domain; }
    if (url !== undefined) meta.url = url;
    this.onStateChange?.({ open: true, tabs: this.listActiveTabs() });
  }

  // Libera y cierra una pestaña del pool (acepta page o tabId), despertando al siguiente worker en espera
  async releasePage(pageOrTabId) {
    if (!pageOrTabId) return;
    let tabId = null;
    let page = null;
    if (typeof pageOrTabId === 'string') {
      tabId = pageOrTabId;
      const meta = this.activeTabs.get(tabId);
      page = meta?.page || null;
    } else {
      page = pageOrTabId;
      tabId = this._pageToTabId.get(page);
    }
    if (tabId) {
      this.activeTabs.delete(tabId);
      if (this._watchedTabId === tabId) this._watchedTabId = null;
    }
    try {
      if (page && !page.isClosed()) await page.close();
    } catch { /* ya cerrada */ }
    this._scheduleCookieBackup();
    this._drainQueue();
    this.onStateChange?.({ open: this.isOpen(), tabs: this.listActiveTabs() });
  }

  _scheduleCookieBackup() {
    if (this._cookieBackupTimer) return;
    this._cookieBackupTimer = setTimeout(async () => {
      this._cookieBackupTimer = null;
      try {
        if (!this.context) return;
        const cookies = await this.context.cookies().catch(() => []);
        if (Array.isArray(cookies) && cookies.length > 0) {
          if (!fs.existsSync(CHROME_SESSION_DIR)) fs.mkdirSync(CHROME_SESSION_DIR, { recursive: true });
          fs.writeFileSync(COOKIES_BACKUP_FILE, JSON.stringify(cookies, null, 2), 'utf8');
        }
      } catch {}
    }, 8000);
    if (this._cookieBackupTimer.unref) this._cookieBackupTimer.unref();
  }

  _drainQueue() {
    while (this._waitQueue.length > 0 && this.activeTabs.size < this.maxTabs) {
      const next = this._waitQueue.shift();
      if (next) next.resolve();
    }
  }

  // Bloqueo de recursos pesados (imágenes, vídeo, fuentes, trackers) en pestañas de trabajo (Fase 2.3)
  async _enableLightweightRouting(page, tabId) {
    await page.route('**/*', (route) => {
      // Si el usuario está mirando esta pestaña en directo en LiveBrowser, dejar cargar imágenes/fuentes
      if (this._watchedTabId === tabId) return route.continue();
      const req = route.request();
      const type = req.resourceType();
      const url = req.url();
      if (type === 'media' || type === 'font' || (type === 'image' && !/captcha|challenge|turnstile|arkose|recaptcha|hcaptcha/i.test(url))) {
        return route.abort();
      }
      if (TRACKER_HOST_RE.test(url)) {
        return route.abort();
      }
      return route.continue();
    });
  }

  // Lista serializable de pestañas activas para el panel "Trabajadores en vivo" y selector de LiveBrowser
  listActiveTabs() {
    const now = Date.now();
    const out = [];
    for (const meta of this.activeTabs.values()) {
      if (meta.page.isClosed()) continue;
      let url = '';
      try { url = meta.page.url(); } catch {}
      out.push({
        tabId: meta.tabId,
        workerId: meta.workerId || meta.purpose,
        purpose: meta.purpose,
        label: meta.label,
        title: meta.title || meta.label,
        company: meta.company || '',
        portal: meta.portal,
        domain: meta.domain || meta.portal,
        jobId: meta.jobId,
        step: meta.step,
        url: meta.url || url,
        startedAt: meta.acquiredAt,
        elapsedSec: Math.max(0, Math.round((now - meta.acquiredAt) / 1000)),
        watched: this._watchedTabId === meta.tabId
      });
    }
    return out;
  }

  setWatchedTab(tabId) {
    this._watchedTabId = tabId || null;
  }

  // Devuelve la pestaña activa que debe mostrarse en la "Pantalla del robot" (nunca una pestaña huérfana vacía)
  getWatchedPage() {
    if (this._watchedTabId && this.activeTabs.has(this._watchedTabId)) {
      const m = this.activeTabs.get(this._watchedTabId);
      if (m && !m.page.isClosed()) return { page: m.page, meta: m };
    }
    // Preferir la pestaña de aplicación/intervención más reciente
    const activeList = [...this.activeTabs.values()].filter((m) => !m.page.isClosed());
    if (activeList.length > 0) {
      const chosen = activeList[activeList.length - 1];
      return { page: chosen.page, meta: chosen };
    }
    if (this.context) {
      const pages = this.context.pages().filter((p) => !p.isClosed() && p.url() !== 'about:blank');
      if (pages.length > 0) return { page: pages[pages.length - 1], meta: null };
    }
    return { page: null, meta: null };
  }

  // Watchdog cada 30s: cierra pestañas colgadas que superen maxAgeMs y limpia about:blank sobrantes
  _startWatchdog() {
    if (this._watchdogTimer) return;
    this._watchdogTimer = setInterval(async () => {
      if (!this.context) return;
      const now = Date.now();
      for (const [tabId, meta] of [...this.activeTabs.entries()]) {
        if (meta.purpose === 'session') continue; // no cerrar login manual del usuario
        if (now - meta.acquiredAt > this.maxAgeMs) {
          console.warn(`[BrowserManager] 🧹 Watchdog cerrando pestaña huérfana ${tabId} (${meta.label}) tras ${Math.round((now - meta.acquiredAt) / 1000)}s.`);
          await this.releasePage(meta.page);
        }
      }
      try {
        const allPages = this.context.pages();
        if (allPages.length > this.maxTabs + 2) {
          for (const p of allPages.slice(1)) {
            if (!this._pageToTabId.has(p) && p.url() === 'about:blank') {
              await p.close().catch(() => {});
            }
          }
        }
      } catch { /* contexto cerrándose */ }
    }, 30000);
    if (this._watchdogTimer.unref) this._watchdogTimer.unref();
  }

  async closeAll() {
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    while (this._waitQueue.length > 0) {
      const w = this._waitQueue.shift();
      w?.resolve();
    }
    this.activeTabs.clear();
    if (this.context) {
      try { await this.context.close(); } catch { /* ignore */ }
      this.context = null;
      this.browser = null;
    }
    if (this._scraperBrowser) {
      try { await this._scraperBrowser.close(); } catch { /* ignore */ }
      this._scraperBrowser = null;
    }
    this.onStateChange?.({ open: false, tabs: [] });
  }

  // -------------------------------------------------------------
  // NAVEGADOR SECUNDARIO COMPARTIDO PARA SCRAPING (sources.js - Fase 2.7)
  // -------------------------------------------------------------
  async withScraperPage(fn, timeoutMs = 18000) {
    if (this._scraperIdleTimer) {
      clearTimeout(this._scraperIdleTimer);
      this._scraperIdleTimer = null;
    }

    if (!this._scraperBrowser) {
      if (!this._scraperLaunching) {
        this._scraperLaunching = chromium.launch({
          headless: true,
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled']
        }).then((b) => {
          b.on('disconnected', () => { this._scraperBrowser = null; });
          this._scraperBrowser = b;
          return b;
        }).finally(() => {
          this._scraperLaunching = null;
        });
      }
      await this._scraperLaunching;
    }

    this._scraperActivePages++;
    let ctx = null;
    try {
      ctx = await this._scraperBrowser.newContext({
        userAgent: DESKTOP_UA,
        ignoreHTTPSErrors: true,
        viewport: { width: 1280, height: 800 }
      });
      const page = await ctx.newPage();
      await page.route('**/*.{png,jpg,jpeg,gif,webp,svg,mp4,woff,woff2,ttf}', (r) => r.abort()).catch(() => {});
      page.setDefaultTimeout(timeoutMs);
      return await fn(page);
    } finally {
      if (ctx) {
        await ctx.close().catch(() => {});
      }
      this._scraperActivePages = Math.max(0, this._scraperActivePages - 1);
      if (this._scraperActivePages === 0 && this._scraperBrowser) {
        this._scraperIdleTimer = setTimeout(async () => {
          if (this._scraperActivePages === 0 && this._scraperBrowser) {
            try { await this._scraperBrowser.close(); } catch {}
            this._scraperBrowser = null;
          }
        }, 180000); // cerrar tras 3 min de inactividad
        if (this._scraperIdleTimer.unref) this._scraperIdleTimer.unref();
      }
    }
  }
}

export const browserManager = new BrowserManager();
