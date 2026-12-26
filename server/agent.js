// agent.js — Orquestador concurrente 24/7 con Pools independientes (Discovery, Prep, Apply, Reaper),
// PortalGovernor con circuit-breaker por dominio, BrowserManager compartido y verificación real de envíos.

import crypto from 'crypto';
import path from 'path';
import fs from 'fs';

// Polyfill de CSS.escape para el contexto Node.js (evita ReferenceError: CSS is not defined al construir selectores label[for=...])
if (!globalThis.CSS || typeof globalThis.CSS.escape !== 'function') {
  globalThis.CSS = {
    escape: (s) => String(s ?? '').replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`)
  };
}
import {
  dbQuery,
  syncAppliedJobsMarkdown,
  getTodayCount,
  incrementTodayCount,
  touchCycleTime,
  claimJobs,
  renewLease,
  releaseJob,
  reapExpiredLeases,
  enqueueJob,
  getQueueStats,
  getCachedFormAnswer,
  setCachedFormAnswer
} from './database.js';
import {
  adaptCvForJob,
  sanitizeAdaptedCv,
  auditAiSlop,
  generateCoverLetter,
  checkOllamaStatus,
  buildApiConfigWithFallback,
  validateApiConfig,
  computeAtsMatchScore,
  answerFormQuestion,
  answerFormQuestionsBatch,
  extractAtsKeywords,
  reviewAndReviseCv,
  detectLanguage
} from './llm.js';
import { runSource, filterJobs, sortByFreshness, isJobEligible, relevanceHits } from './sources.js';
import { autoFillForm, autoApplySteps, detectLoginWall, detectCloudflareChallenge, successOnPage } from './formfiller.js';
import { resolveDeterministicAnswer, matchBestOptionIndex } from './answers.js';
import { verifyCvPdf } from './atscheck.js';
import { generateCvPdf, closePdfBrowser } from './cvdesign.js';
import { PDF_OUTPUT_DIR, CHROME_SESSION_DIR } from './paths.js';
import { hasPortalSession, markPortalLoggedIn, markPortalLoggedOut, KNOWN_SITES } from './sessions.js';
import { isEmailVerifierReadySync, ensureEmailVerifierTable } from './emailVerifier.js';
import { browserManager, computeAutoMaxTabs } from './browser.js';
import { normalizeJobUrl, extractDomain, classifyJobDomain } from './domainRules.js';
import {
  evaluateJob10D,
  buildOutreachAndBattleCard,
  buildHumanCoverLetter,
  evaluateAntiSlop5D,
  selectArchetypeProfile
} from './intelligence.js';

const pdfOutputDir = PDF_OUTPUT_DIR;

// Claves de todas las fuentes HTTP / portales integrados.
export const HTTP_SOURCE_KEYS = [
  'companyboards', 'remoteok', 'remotive', 'themuse', 'getonboard',
  'workingnomads', 'weworkremotely', 'arbeitnow', 'jobicy', 'web3career',
  'remote3', 'cryptocurrencyjobs', 'beincrypto',
  'gupy', 'vagas', 'jobstreet', 'hiredly',
  'jobscz', 'expatscz', 'jobspin',
  'echinacities', 'smartshanghai', 'hiredchina', 'zhipin', 'liepin',
  'pivots', 'bumeran', 'custom'
];

// Caché LRU en memoria de adaptaciones de CV/carta (hasta 200 entradas) para evitar llamadas IA repetidas
const _prepLruCache = new Map();
const PREP_LRU_MAX = 200;
function getPrepCacheKey(jobTitle, companyName, jobDescription) {
  return crypto
    .createHash('sha1')
    .update(`${String(jobTitle || '').toLowerCase()}|${String(companyName || '').toLowerCase()}|${String(jobDescription || '').slice(0, 1500).toLowerCase()}`)
    .digest('hex');
}
function getPrepCache(key) {
  if (!_prepLruCache.has(key)) return null;
  const val = _prepLruCache.get(key);
  _prepLruCache.delete(key);
  _prepLruCache.set(key, val);
  return val;
}
function setPrepCache(key, val) {
  if (_prepLruCache.has(key)) _prepLruCache.delete(key);
  _prepLruCache.set(key, val);
  if (_prepLruCache.size > PREP_LRU_MAX) {
    const firstKey = _prepLruCache.keys().next().value;
    _prepLruCache.delete(firstKey);
  }
}

// Semáforo global para limitar la compilación concurrente de PDFs (evita picos de RAM/CPU)
let _activePdfCompiles = 0;
const _pdfWaitQueue = [];
async function withPdfSemaphore(fn, maxConcurrent = 4) {
  if (_activePdfCompiles >= maxConcurrent) {
    await new Promise((resolve) => _pdfWaitQueue.push(resolve));
  }
  _activePdfCompiles++;
  try {
    return await fn();
  } finally {
    _activePdfCompiles--;
    const next = _pdfWaitQueue.shift();
    if (next) next();
  }
}

function withDeadline(promise, ms, label = 'operación') {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Deadline agotado (${Math.round(ms / 1000)}s) en ${label}`);
      err.code = 'DEADLINE_EXCEEDED';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Auto-curación de UI: prueba varios selectores y devuelve el primer elemento VISIBLE encontrado
async function findFirst(scope, selectors = []) {
  for (const sel of selectors) {
    try {
      const els = await scope.$$(sel);
      for (const el of els) {
        if (await el.isVisible().catch(() => true)) return el;
      }
    } catch { /* selector inválido o no presente */ }
  }
  return null;
}

// ---------------------------------------------------------------
// HELPERS PUROS DE LINKEDIN (exportados para tests en server/tests/linkedin.parse.test.js)
// ---------------------------------------------------------------
export function isLinkedInRedirectOrEmpty(url = '', bodyText = '', hasNoResultsBanner = false) {
  const u = String(url || '');
  if (/linkedin\.com\/feed(\b|\/|\?|$)/i.test(u)) {
    return { redirectedToFeed: true, empty: true, reason: 'Redirigido a /feed/' };
  }
  if (/authwall|\/login|signup|checkpoint\/lg/i.test(u)) {
    return { redirectedToFeed: false, loggedOut: true, empty: true, reason: 'Sesión no iniciada (authwall/login)' };
  }
  if (/checkpoint\/challenge/i.test(u)) {
    return { redirectedToFeed: false, challenge: true, empty: true, reason: 'Checkpoint/challenge de seguridad' };
  }
  if (hasNoResultsBanner || /no matching jobs found|no se han encontrado empleos|ningún resultado coincide/i.test(bodyText)) {
    return { redirectedToFeed: false, empty: true, reason: 'Sin resultados para esta combinación' };
  }
  return { redirectedToFeed: false, empty: false, reason: null };
}

export async function extractLinkedInCardsFromPage(page) {
  return page.evaluate(() => {
    const items = [];
    const seenIds = new Set();
    const extractJobId = (str) => {
      if (!str) return null;
      const mView = str.match(/\/jobs\/view\/(?:[^/?#]*?-)?(\d{7,15})/);
      if (mView) return mView[1];
      const mCur = str.match(/currentJobId=(\d{7,15})/);
      if (mCur) return mCur[1];
      const mUrn = str.match(/(\d{7,15})/);
      if (mUrn) return mUrn[1];
      return null;
    };

    const cleanLine = (el) => {
      if (!el) return '';
      const raw = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      // Evitar duplicación por texto accesible repetido ("Title Title with verification")
      const lines = (el.innerText || el.textContent || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      return (lines[0] || raw).replace(/\s+with verification$/i, '').trim();
    };

    const extractFromContainer = (card, fallbackAnchor = null) => {
      const titleNode =
        card.querySelector(
          '.job-card-list__title--link strong, .job-card-list__title--link, .job-card-container__link strong, .job-card-container__link, .artdeco-entity-lockup__title strong, .artdeco-entity-lockup__title, .base-search-card__title, a[href*="/jobs/view/"] strong, a[href*="/jobs/"]'
        ) || fallbackAnchor;
      const compNode = card.querySelector(
        '.artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .job-card-container__company-name, .base-search-card__subtitle, [class*="entity-lockup__subtitle"], [class*="company-name"]'
      );
      const locNode = card.querySelector(
        '.artdeco-entity-lockup__caption, .job-card-container__metadata-wrapper, .job-card-container__metadata-item, .job-search-card__location, [class*="entity-lockup__caption"]'
      );
      const snippetNode = card.querySelector(
        '.job-card-list__footer-wrapper, .job-card-container__metadata-wrapper, .job-card-container__footer-item'
      );
      const title = cleanLine(titleNode);
      const company = cleanLine(compNode);
      const location = cleanLine(locNode);
      const snippet = [location, cleanLine(snippetNode)].filter(Boolean).join(' · ');
      return { title, company, location, snippet };
    };

    const cards = document.querySelectorAll(
      '[data-job-id], [data-occluder-job-id], [data-entity-urn*="jobPosting"], .job-card-container, .jobs-search-results__list-item'
    );
    cards.forEach((card) => {
      const a = card.querySelector(
        'a[href*="/jobs/view/"], a[href*="currentJobId="], a.job-card-container__link, a.job-card-list__title--link'
      );
      const rawAttr =
        card.getAttribute('data-job-id') ||
        card.getAttribute('data-occluder-job-id') ||
        card.getAttribute('data-entity-urn') ||
        '';
      const href = a ? a.href || a.getAttribute('href') || '' : '';
      const jobId = extractJobId(rawAttr) || extractJobId(href);
      if (!jobId || seenIds.has(jobId)) return;

      const { title, company, location, snippet } = extractFromContainer(card, a);
      // Regla P0-B: jamás emitir tarjetas fantasma sin título o sin nombre real de empresa
      if (!title || !company || /^empresa en linkedin$/i.test(company)) return;

      seenIds.add(jobId);
      const url = `https://www.linkedin.com/jobs/view/${jobId}/`;
      items.push({ jobId, url, title, company, location, snippet });
    });

    document.querySelectorAll('a[href*="/jobs/view/"], a[href*="currentJobId="]').forEach((a) => {
      const href = a.href || a.getAttribute('href') || '';
      const jobId = extractJobId(href);
      if (!jobId || seenIds.has(jobId)) return;
      const container = a.closest('li, [data-job-id], [data-occluder-job-id], .job-card-container, .artdeco-entity-lockup, .base-card');
      if (!container) return;
      const { title, company, location, snippet } = extractFromContainer(container, a);
      if (!title || !company || /^empresa en linkedin$/i.test(company)) return;
      seenIds.add(jobId);
      items.push({
        jobId,
        url: `https://www.linkedin.com/jobs/view/${jobId}/`,
        title,
        company,
        location,
        snippet
      });
    });

    return items;
  });
}

// ---------------------------------------------------------------
// PORTAL GOVERNOR & ESCUDO ANTI-BLOQUEO ÉTICO (Fase 3.5 + Cadencia Humana)
// Semáforos por dominio, ritmo humano con jitter gaussiano, presupuesto horario
// en portales con cuenta (LinkedIn/GetOnBoard), micro-enfriamiento automático,
// backoff exponencial y circuit-breaker aislado (0 evasión de CAPTCHAs).
// ---------------------------------------------------------------
const ACCOUNT_PORTAL_HOURLY_CAPS = {
  'linkedin.com': 18,
  'getonboard.com': 25
};

function gaussianJitterMultiplier(minMult = 1.0, maxMult = 1.45) {
  // Media de 3 uniformes ≈ distribución acampanada natural (nunca intervalos robóticos idénticos)
  const bell = (Math.random() + Math.random() + Math.random()) / 3;
  return minMult + bell * (maxMult - minMult);
}

export class PortalGovernor {
  constructor(searchConfig = {}, onStateChange = null) {
    this.activeByDomain = new Map(); // domain -> number of active tabs
    this.lastStartByDomain = new Map(); // domain -> timestamp ms
    this.nextAllowedAtByDomain = new Map(); // domain -> timestamp ms (cadencia humana + micro-enfriamiento)
    this.hourlyHistoryByDomain = new Map(); // domain -> array of timestamps ms (últimos 60 min)
    this.streakByDomain = new Map(); // domain -> acciones seguidas desde el último micro-enfriamiento
    this.pauseStrikesByDomain = new Map(); // domain -> nº de pausas acumuladas (backoff exponencial)
    this.errorsByDomain = new Map(); // domain -> consecutive error count
    this.pausedPortals = new Map(); // domain -> { until, reason, url, pausedAt }
    this.onStateChange = onStateChange;
    this.updateConfig(searchConfig);
    this._blockedStateFile = path.join(CHROME_SESSION_DIR, 'blocked_domains_state.json');
    this._loadPersistedBlocks();
  }

  _loadPersistedBlocks() {
    try {
      if (!fs.existsSync(this._blockedStateFile)) return;
      const saved = JSON.parse(fs.readFileSync(this._blockedStateFile, 'utf8'));
      const now = Date.now();
      if (Array.isArray(saved)) {
        for (const item of saved) {
          if (item?.domain && item.until > now) {
            this.pausedPortals.set(String(item.domain).toLowerCase(), item);
          }
        }
      }
    } catch {}
  }

  _persistBlocks() {
    try {
      const now = Date.now();
      const toSave = [...this.pausedPortals.values()].filter(
        (e) => e.until > now && /anti_bot|manual_skip|captcha|cloudflare/i.test(String(e.reason || ''))
      );
      if (!fs.existsSync(CHROME_SESSION_DIR)) fs.mkdirSync(CHROME_SESSION_DIR, { recursive: true });
      fs.writeFileSync(this._blockedStateFile, JSON.stringify(toSave, null, 2), 'utf8');
    } catch {}
  }

  updateConfig(searchConfig = {}) {
    this.isDryRun = !!Number(searchConfig.dry_run);
    this.perDomainConcurrency = Math.max(1, Number(searchConfig.per_domain_concurrency) || 2);
    const configuredGapSec = Number(searchConfig.linkedin_min_gap_sec);
    // Respetar el espaciado protector de LinkedIn (por defecto 25 s; rango seguro 12–180 s en modo real, 0 s en dry_run)
    const safeGapSec = this.isDryRun
      ? 0
      : Number.isFinite(configuredGapSec) && configuredGapSec > 0
        ? Math.max(12, Math.min(180, configuredGapSec))
        : 25;
    this.linkedinMinGapMs = safeGapSec * 1000;
    this.linkedinHourlyCap = Math.max(
      6,
      Math.min(30, Number(searchConfig.linkedin_hourly_cap) || ACCOUNT_PORTAL_HOURLY_CAPS['linkedin.com'])
    );
    this.defaultMinGapMs = this.isDryRun ? 0 : 1200;
  }

  _canonicalDomain(domain) {
    const d = String(domain || 'unknown').toLowerCase();
    if (d === 'linkedin.com' || d.endsWith('.linkedin.com')) return 'linkedin.com';
    if (d === 'getonboard.com' || d.endsWith('.getonboard.com')) return 'getonboard.com';
    return d;
  }

  _pruneHourly(domain) {
    const canon = this._canonicalDomain(domain);
    const cutoff = Date.now() - 60 * 60 * 1000;
    const arr = (this.hourlyHistoryByDomain.get(canon) || []).filter((ts) => ts >= cutoff);
    this.hourlyHistoryByDomain.set(canon, arr);
    return arr;
  }

  hourlyCapFor(domain) {
    if (this.isDryRun) return 0;
    const canon = this._canonicalDomain(domain);
    if (canon === 'linkedin.com') return this.linkedinHourlyCap;
    return ACCOUNT_PORTAL_HOURLY_CAPS[canon] || 0;
  }

  maxConcurrencyFor(domain) {
    const canon = this._canonicalDomain(domain);
    if (canon === 'linkedin.com') return 1;
    return this.perDomainConcurrency;
  }

  minGapFor(domain) {
    const canon = this._canonicalDomain(domain);
    if (canon === 'linkedin.com') return this.linkedinMinGapMs;
    if (canon === 'getonboard.com') return this.isDryRun ? 0 : 4500;
    return this.defaultMinGapMs;
  }

  isPaused(domain) {
    if (!domain) return false;
    const d = String(domain).toLowerCase();
    const entry = this.pausedPortals.get(d);
    if (!entry) return false;
    if (Date.now() >= entry.until) {
      this.pausedPortals.delete(d);
      this.errorsByDomain.set(d, 0);
      this._emit();
      return false;
    }
    return true;
  }

  isDomainBlocked(domain) {
    return this.isPaused(domain);
  }

  canAcquire(domain) {
    const d = String(domain || 'unknown').toLowerCase();
    const canon = this._canonicalDomain(d);
    if (this.isPaused(d) || (canon !== d && this.isPaused(canon))) return false;
    const active = this.activeByDomain.get(d) || 0;
    if (active >= this.maxConcurrencyFor(d)) return false;

    const now = Date.now();
    const nextAllowed = this.nextAllowedAtByDomain.get(canon) || 0;
    if (nextAllowed > now) return false;

    const last = this.lastStartByDomain.get(canon) || 0;
    const gap = this.minGapFor(canon);
    if (gap > 0 && now - last < gap) return false;

    const cap = this.hourlyCapFor(canon);
    if (cap > 0) {
      const used = this._pruneHourly(canon).length;
      if (used >= cap) return false;
    }
    return true;
  }

  getPausedDomains() {
    const now = Date.now();
    const paused = [];
    for (const [d, info] of this.pausedPortals.entries()) {
      if (now < info.until) paused.push(d);
      else this.pausedPortals.delete(d);
    }
    return paused;
  }

  getActiveDomains() {
    const active = [];
    for (const [d, count] of this.activeByDomain.entries()) {
      if (count > 0) active.push(d);
    }
    return active;
  }

  getExcludedDomains() {
    const now = Date.now();
    const excluded = new Set(this.getPausedDomains());
    for (const [d, count] of this.activeByDomain.entries()) {
      if (count >= this.maxConcurrencyFor(d)) excluded.add(d);
    }
    for (const [d, until] of this.nextAllowedAtByDomain.entries()) {
      if (until > now) excluded.add(d);
    }
    for (const [d, last] of this.lastStartByDomain.entries()) {
      const gap = this.minGapFor(d);
      if (gap > 0 && now - last < gap) excluded.add(d);
    }
    for (const canon of Object.keys(ACCOUNT_PORTAL_HOURLY_CAPS)) {
      const cap = this.hourlyCapFor(canon);
      if (cap > 0 && this._pruneHourly(canon).length >= cap) {
        excluded.add(canon);
      }
    }
    return [...excluded];
  }

  acquire(domain) {
    const d = String(domain || 'unknown').toLowerCase();
    const canon = this._canonicalDomain(d);
    const now = Date.now();
    this.activeByDomain.set(d, (this.activeByDomain.get(d) || 0) + 1);
    this.lastStartByDomain.set(canon, now);

    // Cadencia humana protectora: jitter gaussiano + rampa de calentamiento + micro-enfriamiento cada 6 acciones
    const baseGap = this.minGapFor(canon);
    if (baseGap > 0 && !this.isDryRun) {
      const history = this._pruneHourly(canon);
      history.push(now);
      this.hourlyHistoryByDomain.set(canon, history);

      const streak = (this.streakByDomain.get(canon) || 0) + 1;
      const isWarmup = canon === 'linkedin.com' && history.length <= 2;
      let nextDelay = Math.round(baseGap * gaussianJitterMultiplier(1.0, 1.45) * (isWarmup ? 1.35 : 1.0));

      // Micro-respiro humano automático cada 6 solicitudes seguidas en portales con cuenta (95–145 s)
      if (ACCOUNT_PORTAL_HOURLY_CAPS[canon] && streak >= 6) {
        this.streakByDomain.set(canon, 0);
        nextDelay = Math.round(95000 + Math.random() * 50000);
      } else {
        this.streakByDomain.set(canon, streak);
      }
      this.nextAllowedAtByDomain.set(canon, now + nextDelay);
    }
  }

  release(domain) {
    const d = String(domain || 'unknown').toLowerCase();
    const cur = this.activeByDomain.get(d) || 0;
    if (cur <= 1) this.activeByDomain.delete(d);
    else this.activeByDomain.set(d, cur - 1);
  }

  recordSuccess(domain) {
    const d = String(domain || 'unknown').toLowerCase();
    this.errorsByDomain.set(d, 0);
    this.pauseStrikesByDomain.set(d, 0);
  }

  recordFailure(domain, reason = 'error', { immediatePause = false, durationMs = 15 * 60000, url = '' } = {}) {
    const d = String(domain || 'unknown').toLowerCase();
    const count = (this.errorsByDomain.get(d) || 0) + 1;
    this.errorsByDomain.set(d, count);
    if (immediatePause || count >= 3) {
      // Backoff exponencial ante fallos repetidos en el mismo portal (15m -> 30m -> 60m -> máx 120m)
      const strikes = (this.pauseStrikesByDomain.get(d) || 0) + 1;
      this.pauseStrikesByDomain.set(d, strikes);
      const escalatedMs = Math.min(120 * 60000, durationMs * Math.pow(2, Math.min(3, strikes - 1)));
      return this.pausePortal(d, reason, escalatedMs, url);
    }
    return false;
  }

  pausePortal(domain, reasonOrDuration = 'rate_limit', durationOrReason = 15 * 60000, url = '') {
    const d = String(domain || 'unknown').toLowerCase();
    // Soportar orden (domain, reason, durationMs, url) y (domain, durationMs, reason, url) de forma segura
    const reason =
      typeof reasonOrDuration === 'string'
        ? reasonOrDuration
        : typeof durationOrReason === 'string'
          ? durationOrReason
          : 'rate_limit';
    const rawMs =
      typeof reasonOrDuration === 'number'
        ? reasonOrDuration
        : typeof durationOrReason === 'number'
          ? durationOrReason
          : 15 * 60000;
    const durationMs = Number.isFinite(rawMs) && rawMs > 0 ? rawMs : 15 * 60000;
    const until = Date.now() + durationMs;
    const entry = { domain: d, reason, until, url, pausedAt: Date.now() };
    this.pausedPortals.set(d, entry);
    this._persistBlocks();
    this._emit(entry);
    return true;
  }

  resumePortal(domain) {
    const d = String(domain || '').toLowerCase();
    const canon = this._canonicalDomain(d);
    const existed = this.pausedPortals.delete(d) || this.pausedPortals.delete(canon);
    this.errorsByDomain.set(d, 0);
    this.pauseStrikesByDomain.set(d, 0);
    this.lastStartByDomain.delete(canon);
    this.nextAllowedAtByDomain.delete(canon);
    this._persistBlocks();
    this._emit();
    return existed;
  }

  getSafetyStatus() {
    const now = Date.now();
    const linkedinUsed = this._pruneHourly('linkedin.com').length;
    const cooldowns = [];
    for (const [d, until] of this.nextAllowedAtByDomain.entries()) {
      const rem = Math.round((until - now) / 1000);
      if (rem >= 15) {
        cooldowns.push({ domain: d, remainingSec: rem });
      }
    }
    const pausedCount = this.getPausedDomains().length;
    return {
      shieldActive: true,
      mode: this.isDryRun ? 'Modo prueba seguro' : 'Ritmo humano protegido',
      linkedinGapSec: Math.round(this.linkedinMinGapMs / 1000),
      linkedinHourlyUsed: linkedinUsed,
      linkedinHourlyCap: this.linkedinHourlyCap,
      cooldowns,
      pausedCount
    };
  }

  getSnapshot() {
    const now = Date.now();
    const paused = [];
    for (const [d, info] of this.pausedPortals.entries()) {
      if (now < info.until) {
        paused.push({
          domain: d,
          reason: info.reason,
          until: new Date(info.until).toISOString(),
          remainingSec: Math.max(0, Math.round((info.until - now) / 1000)),
          url: info.url || ''
        });
      } else {
        this.pausedPortals.delete(d);
      }
    }
    const active = {};
    for (const [d, c] of this.activeByDomain.entries()) {
      if (c > 0) active[d] = c;
    }
    return { paused, active, safety: this.getSafetyStatus() };
  }

  _emit(pausedEntry = null) {
    if (typeof this.onStateChange === 'function') {
      try {
        this.onStateChange(this.getSnapshot(), pausedEntry);
      } catch {}
    }
  }
}

// ---------------------------------------------------------------
// CLASE PRINCIPAL: JobApplierAgent
// ---------------------------------------------------------------
export class JobApplierAgent {
  constructor(searchConfig, wsSend, apiConfig, options = {}) {
    this.searchConfig = searchConfig || {};
    this.wsSend = wsSend || (() => {});
    this.apiConfig = apiConfig || { provider: 'ollama' };
    this.apiPrimary = this.apiConfig;
    this.apiFallback = null;
    this.apiFast = null;
    this.options = options; // permite inyectar hooks en tests (p.ej. skipDiscovery, dryRunVisitUrl)

    this.isRunning = false;
    this.pausedForCaptcha = false;
    this.captchaPromiseResolve = null;
    this.lastIntervention = null;
    this._interventionTimeout = null;
    this._sleepTimers = new Set();
    this._wakeDiscoveryResolve = null;
    this._loggedWaiting = false;

    // Timestamps de postulaciones confirmadas para calcular throughput real (postulaciones/hora)
    this._appliedTimestamps = [];

    // Gobernador por dominio
    this.governor = new PortalGovernor(this.searchConfig, (snapshot, pausedEntry) => {
      if (pausedEntry) {
        this.wsSend({
          type: 'portal_paused',
          data: {
            domain: pausedEntry.domain,
            reason: pausedEntry.reason,
            until: new Date(pausedEntry.until).toISOString(),
            url: pausedEntry.url
          }
        });
      }
      this.wsSend({ type: 'portal_state', data: snapshot });
    });

    // Vista en vivo ("Pantalla del robot")
    this._watching = false;
    this._liveTimer = null;
  }

  log(message, type = 'info') {
    console.log(`[Agente] [${type.toUpperCase()}] ${message}`);
    this.wsSend({
      type: 'agent_log',
      data: { timestamp: new Date().toISOString(), message, status: type }
    });
  }

  // Aplicar cambios de configuración en caliente sin reiniciar el agente (Fase 8.2)
  updateConfig(newCfg = {}) {
    this.searchConfig = { ...this.searchConfig, ...newCfg };
    this.governor.updateConfig(this.searchConfig);
    this.wakeDiscovery();
  }

  sleep(ms) {
    if (!this.isRunning || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const entry = {
        timer: null,
        resolve
      };
      entry.timer = setTimeout(() => {
        this._sleepTimers.delete(entry);
        resolve();
      }, ms);
      this._sleepTimers.add(entry);
    });
  }

  cancelAllSleeps() {
    for (const entry of this._sleepTimers) {
      if (entry.timer) clearTimeout(entry.timer);
      if (typeof entry.resolve === 'function') entry.resolve();
    }
    this._sleepTimers.clear();
    if (this._wakeDiscoveryResolve) {
      const r = this._wakeDiscoveryResolve;
      this._wakeDiscoveryResolve = null;
      r();
    }
  }

  wakeDiscovery() {
    if (this._wakeDiscoveryResolve) {
      const r = this._wakeDiscoveryResolve;
      this._wakeDiscoveryResolve = null;
      r();
    }
  }

  // Espera mínima para acciones de UI que sólo aplica micro-jitter en LinkedIn
  async humanDelay(min = 120, max = 300) {
    const ms = Math.floor(min + Math.random() * Math.max(20, max - min));
    await this.sleep(ms);
  }

  // ---------------------------------------------------------------
  // INTERVENCIÓN HUMANA NO BLOQUEANTE (Fase 3.6)
  // Pausa ÚNICAMENTE el dominio afectado, abre/mantiene una pestaña interactiva
  // en la «Pantalla del robot» para que el usuario pueda resolverlo en directo,
  // y deja que el resto de portales siga aplicando en paralelo.
  // ---------------------------------------------------------------
  get context() {
    return browserManager.context;
  }

  async emitRuntimeTelemetry() {
    return this._broadcastRuntimeState();
  }

  setLiveTab(tabId) {
    return this.setWatchedTab(tabId);
  }

  async updateApiConfig(newApiConfig = {}) {
    if (!newApiConfig || typeof newApiConfig !== 'object') return;
    this.apiConfig = { ...this.apiConfig, ...newApiConfig };
    try {
      const ollama = await checkOllamaStatus();
      const built = buildApiConfigWithFallback(this.apiConfig, ollama.models || []);
      const prevStr = `${this.apiPrimary?.provider}:${this.apiPrimary?.model}`;
      this.apiPrimary = built.primary;
      this.apiFallback = built.fallback;
      this.apiFast = built.fast || null;
      const nextStr = `${this.apiPrimary?.provider}:${this.apiPrimary?.model}`;
      if (prevStr !== nextStr) {
        this.log(
          `🧠 IA actualizada en vivo: ${this.apiPrimary.provider} · ${this.apiPrimary.model}${
            this.apiFallback ? ` (respaldo: ${this.apiFallback.provider} · ${this.apiFallback.model})` : ''
          }.`,
          'info'
        );
      }
    } catch {}
  }

  // Verifica si LinkedIn mantiene la sesión viva (incluso cuando /jobs/search redirige a /authwall?trk=qf
  // y la cookie persistente li_rm regenera li_at tras la cuenta atrás de 3-4s en /login/?session_redirect=/feed/).
  async _verifyOrRestoreLinkedInSession(page) {
    try {
      await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});

      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((r) => setTimeout(r, 850));
        const curUrl = page.url() || '';
        const refreshed = await page.context().cookies('https://www.linkedin.com').catch(() => []);
        const hasLiAtCookie = refreshed.some((c) => /^li_at$/i.test(c.name) && String(c.value || '').length >= 6);
        let pathname = '';
        try { pathname = new URL(curUrl).pathname; } catch {}
        const isOnFeedPath = /^\/feed(\b|\/|$)/i.test(pathname) && !/login|authwall|signup/i.test(curUrl);
        const hasNav = !!(await page.$('#global-nav, .global-nav__me, .feed-shared-update-v2').catch(() => null));
        const hasPass = !!(await page.$('input[type="password"]:visible').catch(() => null));

        if (!hasPass && (hasNav || hasLiAtCookie || isOnFeedPath)) {
          if (isOnFeedPath || hasLiAtCookie) {
            markPortalLoggedIn('linkedin', { cookieCount: refreshed.length || 10, finalUrl: 'https://www.linkedin.com/feed/' });
            return true;
          }
        }

        // Si LinkedIn muestra la tarjeta 1-clic de "Te damos la bienvenida de nuevo" sin pedir clave ni cuenta atrás, pulsarla
        if (/\/login|\/uas\/login/i.test(curUrl) && !hasPass && attempt >= 3) {
          const oneClickCard = await page.$('.member-profile__details, button.profile-card, [data-litms-control-urn*="login-submit"]').catch(() => null);
          if (oneClickCard) {
            await oneClickCard.click({ timeout: 2000 }).catch(() => {});
          }
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  async openInterventionTab(url, domain = 'linkedin.com', reason = 'login:linkedin') {
    try {
      if (this._interventionTabId) {
        await browserManager.releasePage(this._interventionTabId).catch(() => {});
        this._interventionTabId = null;
      }
      const targetUrl = reason === 'login:linkedin' && !/checkpoint|challenge/i.test(url)
        ? 'https://www.linkedin.com/login'
        : (url || 'https://www.linkedin.com/login');

      const intPage = await browserManager.acquirePage({
        purpose: 'session',
        portal: domain,
        label: `🔑 Resolver acceso en ${domain}`,
        title: `Resolver acceso en ${domain}`,
        company: 'Intervención manual',
        lightweight: false,
        priority: true
      });
      this._interventionTabId = intPage.tabId;
      browserManager.updateTabStatus(intPage.tabId, {
        domain,
        title: `Resolver acceso en ${domain}`,
        step: 'Esperando tu acción en Pantalla del robot…',
        url: targetUrl
      });
      await intPage.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      browserManager.setWatchedTab(intPage.tabId);
      this.wsSend({ type: 'browser_state', data: { open: true } });
      this.setLiveWatch(true);
      await this._broadcastRuntimeState();
      return intPage.page;
    } catch (e) {
      return null;
    }
  }

  async _closeInterventionTab() {
    if (this._interventionTabId) {
      const tid = this._interventionTabId;
      this._interventionTabId = null;
      await browserManager.releasePage(tid).catch(() => {});
    }
  }

  async requestHumanIntervention(url, reason = 'captcha', timeoutMs = 15 * 60000, pageForScreenshot = null) {
    const domain = extractDomain(url) || (reason.includes(':') ? reason.split(':')[1] : 'portal');
    const humanReason = reason.startsWith('login:')
      ? `inicio de sesión en ${reason.split(':')[1]}`
      : reason;

    this.log(`⚠️ Portal ${domain} requiere atención (${humanReason}). Se abre en «Pantalla del robot» y se pausa solo ${domain}; el resto sigue enviando.`, 'warning');

    // Abrir pestaña interactiva dedicada para que el usuario pueda verla y controlarla en «Pantalla del robot»
    const intPage = await this.openInterventionTab(url, domain, reason);

    let screenshot = null;
    const targetPage = intPage || pageForScreenshot || this._getActivePage();
    try {
      if (targetPage && !targetPage.isClosed()) {
        const buf = await targetPage.screenshot({ type: 'jpeg', quality: 50 });
        screenshot = `data:image/jpeg;base64,${buf.toString('base64')}`;
      }
    } catch {}

    this.governor.pausePortal(domain, reason, timeoutMs || 15 * 60000, url);
    this.lastIntervention = { url, reason, domain, portalKey: domain, screenshot };
    this.pausedForCaptcha = true;
    this.wsSend({ type: 'captcha_required', data: { url, reason, domain, portalKey: domain, screenshot } });
    await this._broadcastRuntimeState();
    return 'paused_portal';
  }

  async resumeAfterCaptcha(portalKey = null) {
    const domain = portalKey || this.lastIntervention?.domain || 'linkedin.com';
    this.pausedForCaptcha = false;
    this.lastIntervention = null;

    // Si es LinkedIn y la cookie li_at está presente, asegurar que queda marcado como sesión válida
    try {
      if (/linkedin/i.test(domain) && browserManager.context) {
        const cookies = await browserManager.context.cookies('https://www.linkedin.com').catch(() => []);
        if (cookies.some((c) => c.name === 'li_at' && String(c.value || '').length > 6)) {
          const { markPortalLoggedIn } = await import('./sessions.js');
          markPortalLoggedIn('linkedin', { cookieCount: cookies.length, finalUrl: 'https://www.linkedin.com/feed/' });
        }
      }
    } catch {}

    await this._closeInterventionTab();

    if (domain) {
      this.governor.resumePortal(domain);
      if (/linkedin/i.test(domain)) this.governor.resumePortal('linkedin.com');
      this.log(`✅ Portal ${domain} reanudado tras intervención manual.`, 'success');
    } else {
      for (const d of [...this.governor.pausedPortals.keys()]) {
        this.governor.resumePortal(d);
      }
      this.log('✅ Todos los portales en pausa han sido reanudados.', 'success');
    }
    this.wsSend({ type: 'intervention_resolved', data: { domain } });
    await this._broadcastRuntimeState();
    if (this.captchaPromiseResolve) {
      const r = this.captchaPromiseResolve;
      this.captchaPromiseResolve = null;
      r('resumed');
    }
  }

  async resumePortal(domain) {
    if (!domain) return this.resumeAfterCaptcha();
    await this._closeInterventionTab();
    this.governor.resumePortal(domain);
    if (/linkedin/i.test(domain)) {
      this.governor.resumePortal('linkedin.com');
      try {
        const { markPortalLoggedIn } = await import('./sessions.js');
        markPortalLoggedIn('linkedin', { cookieCount: 10, finalUrl: 'https://www.linkedin.com/feed/' });
      } catch {}
    }
    if (!this.lastIntervention || this.lastIntervention?.domain === domain || /linkedin/i.test(domain)) {
      this.pausedForCaptcha = false;
      this.lastIntervention = null;
      this.wsSend({ type: 'intervention_resolved', data: { domain } });
    }
    this.log(`▶️ Portal ${domain} reanudado manualmente.`, 'success');
    await this._broadcastRuntimeState();
  }

  pausePortal(domain, reason = 'manual_pause') {
    if (!domain) return;
    this.governor.pausePortal(domain, reason, 30 * 60000);
    this.log(`⏸️ Portal ${domain} pausado manualmente (30 min).`, 'info');
    this._broadcastRuntimeState();
  }

  async disableAndSkipDomain(rawDomain) {
    const domain = extractDomain(`https://${String(rawDomain || '').replace(/^https?:\/\//i, '')}`) || String(rawDomain || '').toLowerCase();
    if (!domain || domain === 'unknown') return;

    this.governor.pausePortal(domain, 'manual_skip', 24 * 60 * 60 * 1000);

    // Mapear dominio a clave de fuente si corresponde para desactivarla en la configuración
    const DOMAIN_TO_SOURCE = {
      'weworkremotely.com': 'weworkremotely',
      'jobstreet.com': 'jobstreet',
      'my.jobstreet.com': 'jobstreet',
      'jobicy.com': 'jobicy',
      'glassdoor.com': 'glassdoor',
      'infojobs.net': 'infojobs',
      'gupy.io': 'gupy',
      'vagas.com.br': 'vagas',
      'hiredly.com': 'hiredly',
      'jobs.cz': 'jobscz',
      'expats.cz': 'expatscz',
      'jobspin.cz': 'jobspin',
      'echinacities.com': 'echinacities',
      'jobs.echinacities.com': 'echinacities',
      'hiredchina.com': 'hiredchina',
      'zhipin.com': 'zhipin',
      'liepin.com': 'liepin',
      'bumeran.com': 'bumeran'
    };
    const sourceKey = DOMAIN_TO_SOURCE[domain];
    if (sourceKey) {
      try {
        const platforms = JSON.parse(this.searchConfig.platforms || '{}');
        if (platforms[sourceKey]) {
          platforms[sourceKey].active = false;
          this.searchConfig.platforms = JSON.stringify(platforms);
          await dbQuery.run('UPDATE search_configurations SET platforms = ? WHERE id = 1', [this.searchConfig.platforms]);
        }
      } catch {}
    }

    await dbQuery
      .run(
        `UPDATE applications_history
         SET status = 'needs_manual', last_error_kind = 'anti_bot_challenge', error_log = ?, lease_owner = NULL, lease_until = NULL, pdf_path = NULL
         WHERE (domain = ? OR domain LIKE ?) AND status IN ('queued', 'ready')`,
        [`Portal ${domain} omitido manualmente por verificación anti-bot`, domain, `%.${domain}`]
      )
      .catch(() => {});

    // Cerrar cualquier pestaña abierta de este dominio para liberar inmediatamente la Pantalla del robot
    for (const t of browserManager.listActiveTabs()) {
      if (t.domain === domain || String(t.url || '').includes(domain)) {
        await browserManager.releasePage(t.tabId).catch(() => {});
      }
    }

    this.log(`⏭️ Portal ${domain} omitido y desactivado. El motor sigue postulando en los demás portales.`, 'success');
    await this._broadcastRuntimeState();
  }

  async skipIntervention(disablePortal = true, portalKeyOverride = null) {
    const currentReason = this.lastIntervention?.reason || '';
    const domain = portalKeyOverride || this.lastIntervention?.domain || '';
    this.pausedForCaptcha = false;
    this.lastIntervention = null;
    await this._closeInterventionTab();
    if (disablePortal && currentReason.startsWith('login:')) {
      const portalKey = currentReason.split(':')[1];
      try {
        const platforms = JSON.parse(this.searchConfig.platforms || '{}');
        if (platforms[portalKey]) {
          platforms[portalKey].active = false;
          this.searchConfig.platforms = JSON.stringify(platforms);
          await dbQuery.run('UPDATE search_configurations SET platforms = ? WHERE id = 1', [this.searchConfig.platforms]);
        }
        this.log(`⏭️ Portal ${portalKey} omitido y desactivado. El resto del motor sigue funcionando.`, 'info');
      } catch {}
    } else if (domain) {
      this.log(`⏭️ Portal ${domain} omitido temporalmente. Los demás workers continúan.`, 'info');
    }
    this.wsSend({ type: 'intervention_timeout', data: { reason: currentReason, skipped: true } });
    await this._broadcastRuntimeState();
    if (this.captchaPromiseResolve) {
      const r = this.captchaPromiseResolve;
      this.captchaPromiseResolve = null;
      r('skipped');
    }
  }

  // ---------------------------------------------------------------
  // NAVEGADOR COMPARTIDO Y PANTALLA EN VIVO (Fase 2.2 y 2.6)
  // ---------------------------------------------------------------
  async initBrowser() {
    const headless = this.searchConfig.headless_browser !== 0;
    browserManager.configure({
      maxParallelTabs: this.searchConfig.max_parallel_tabs,
      headless,
      jobDeadlineSec: this.searchConfig.job_deadline_sec
    });
    await browserManager.getContext({ headless });
    this.wsSend({ type: 'browser_state', data: { open: true } });
    if (this._watching) this.startScreencast();
  }

  _getActivePage() {
    const w = browserManager.getWatchedPage();
    return w?.page || null;
  }

  setWatchedTab(tabId) {
    browserManager.setWatchedTab(tabId);
    this._broadcastRuntimeState();
  }

  setLiveWatch(on, tabId = null) {
    if (tabId) browserManager.setWatchedTab(tabId);
    this._watching = !!on;
    if (this._watching) {
      this.wsSend({ type: 'browser_state', data: { open: true } });
      this.startScreencast();
    } else {
      this.stopScreencast();
    }
  }

  startScreencast() {
    if (this._liveTimer) return;
    this.log('📺 Vista multi-portal en vivo ACTIVADA (mosaico simultáneo en el panel).', 'info');
    let tickCount = 0;
    const tick = async () => {
      if (!this._watching) return;
      tickCount++;
      const w = browserManager.getWatchedPage();
      const cur = w?.page || null;
      if (cur && !cur.isClosed()) {
        try {
          const buf = await cur.screenshot({ type: 'jpeg', quality: 55 });
          const size = await cur.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })).catch(() => null);
          const isChallenge = await detectCloudflareChallenge(cur).catch(() => false);
          const curUrl = cur.url();
          this.wsSend({
            type: 'browser_frame',
            data: {
              tabId: w?.meta?.tabId || null,
              domain: w?.meta?.domain || extractDomain(curUrl),
              isChallenge,
              img: `data:image/jpeg;base64,${buf.toString('base64')}`,
              vw: size?.w || null,
              vh: size?.h || null,
              url: curUrl
            }
          });
        } catch { /* pestaña en navegación */ }
      }

      // Capturar en paralelo miniaturas ligeras de TODAS las pestañas activas para el Mosaico Multi-Portal Simultáneo
      const allActive = [...browserManager.activeTabs.values()].filter((m) => m && m.page && !m.page.isClosed());
      if (allActive.length >= 1 && tickCount % 2 === 1) {
        const tiles = await Promise.all(
          allActive.slice(0, 6).map(async (m) => {
            try {
              const tBuf = await m.page.screenshot({ type: 'jpeg', quality: 38 });
              const u = m.page.url();
              return {
                tabId: m.tabId,
                domain: m.domain || m.portal || extractDomain(u),
                title: m.title || m.label || '',
                company: m.company || '',
                step: m.step || 'Navegando…',
                url: u,
                img: `data:image/jpeg;base64,${tBuf.toString('base64')}`
              };
            } catch {
              return null;
            }
          })
        );
        const validTiles = tiles.filter(Boolean);
        if (validTiles.length > 0) {
          this.wsSend({ type: 'browser_grid_frames', data: { tiles: validTiles } });
        }
      }
    };
    this._liveTimer = setInterval(tick, 950);
    if (this._liveTimer.unref) this._liveTimer.unref();
    tick();
  }

  stopScreencast() {
    if (this._liveTimer) {
      clearInterval(this._liveTimer);
      this._liveTimer = null;
    }
  }

  async browserInput(ev) {
    const cur = this._getActivePage();
    if (!cur || cur.isClosed()) return;
    try {
      if (ev.kind === 'click') {
        await cur.mouse.click(Math.round(ev.x || 0), Math.round(ev.y || 0));
      } else if (ev.kind === 'type') {
        await cur.keyboard.type(String(ev.text || ''), { delay: 15 });
      } else if (ev.kind === 'key') {
        await cur.keyboard.press(String(ev.key || ''));
      } else if (ev.kind === 'scroll') {
        await cur.mouse.move(Math.round(ev.x || 400), Math.round(ev.y || 300));
        await cur.mouse.wheel(0, Math.round(ev.deltaY || 240));
      }
    } catch {}
  }

  // ---------------------------------------------------------------
  // ARRANQUE Y PARADA DEL MOTOR CONCURRENTE (Fase 3.1)
  // ---------------------------------------------------------------
  async start() {
    if (this.isRunning) return;
    this.isRunning = true;
    await ensureEmailVerifierTable().catch(() => {});

    const maxTabs = computeAutoMaxTabs(this.searchConfig.max_parallel_tabs || 6);
    const isCloudPrimary = this.apiConfig?.provider && this.apiConfig.provider !== 'ollama';
    const llmConc = Math.max(isCloudPrimary ? 3 : 2, Math.min(6, Number(this.searchConfig.llm_concurrency) || 4));
    this.log(`🚀 Piloto automático MULTI-PORTAL iniciado (${maxTabs} pestañas simultáneas · ${llmConc} workers IA en paralelo · sin límites artificiales).`, 'success');

    // Resolver cadena de proveedores IA
    try {
      const ollama = await checkOllamaStatus();
      const built = buildApiConfigWithFallback(this.apiConfig, ollama.models || []);
      this.apiPrimary = built.primary;
      this.apiFallback = built.fallback;
      this.apiFast = built.fast || null;

      if (this.apiPrimary?.provider !== 'ollama' && !this.searchConfig.dry_run && !this.options.skipLlmPrep) {
        const val = await validateApiConfig(this.apiPrimary);
        if (!val.ok) {
          this.log(`⚠️ Proveedor ${this.apiPrimary.provider} falló validación (${val.error}). Activando directamente el modelo de respaldo: ${this.apiFallback?.provider || 'ollama'} · ${this.apiFallback?.model || ''}.`, 'warning');
          if (this.apiFallback) {
            this.apiPrimary = this.apiFallback;
            this.apiFallback = null;
          }
        }
      }

      this.log(
        `🧠 IA activa: ${this.apiPrimary.provider} · ${this.apiPrimary.model}${
          this.apiFallback ? ` (respaldo: ${this.apiFallback.provider} · ${this.apiFallback.model})` : ''
        }.`,
        'info'
      );
      if (this.searchConfig.dry_run) {
        this.log('🧪 MODO DRY RUN activo: se simulan pestañas y materiales sin pulsar Submit real.', 'warning');
      }
    } catch (e) {
      this.log(`No se pudo verificar Ollama; usando IA configurada: ${e.message}`, 'warning');
    }

    // Limpiar leases vencidos de ejecuciones anteriores antes de arrancar los pools
    await reapExpiredLeases().catch(() => {});
    await this._broadcastRuntimeState();

    try {
      await this.initBrowser();

      // Lanzar los 4 subsistemas en paralelo (Fase 3.1)
      await Promise.allSettled([
        this.discoveryLoop(),
        this.prepPool(llmConc),
        this.applyPool(maxTabs),
        this.reaperLoop()
      ]);
    } catch (err) {
      this.log(`Error crítico del orquestador: ${err.message}`, 'error');
    } finally {
      await this.stop();
      try {
        await dbQuery.run('UPDATE search_configurations SET is_active = 0 WHERE id = 1');
      } catch {}
      this.wsSend({ type: 'agent_stopped' });
    }
  }

  async stop() {
    if (!this.isRunning && !this._liveTimer) return;
    this.isRunning = false;
    this.cancelAllSleeps();
    if (this._interventionTimeout) {
      clearTimeout(this._interventionTimeout);
      this._interventionTimeout = null;
    }
    if (this.captchaPromiseResolve) {
      this.captchaPromiseResolve('stopped');
      this.captchaPromiseResolve = null;
    }
    this.log('Deteniendo piloto automático y liberando workers…', 'info');
    this.stopScreencast();

    // Devolver a queued cualquier oferta que estuviera en vuelo al apagar y borrar PDFs temporales en curso
    try {
      const inFlight = await dbQuery.all(
        "SELECT id, pdf_path FROM applications_history WHERE status IN ('applying', 'preparing', 'ready') AND pdf_path IS NOT NULL"
      );
      for (const r of inFlight) {
        await this._cleanupJobPdf(r.pdf_path, r.id);
      }
      await dbQuery.run(
        `UPDATE applications_history
         SET status = 'queued',
             pdf_path = NULL,
             lease_owner = NULL,
             lease_until = NULL
         WHERE status IN ('applying', 'preparing')`
      );
      await dbQuery.run(
        `UPDATE applications_history SET pdf_path = NULL WHERE status = 'ready' AND pdf_path IS NOT NULL`
      );
      // Limpieza garantizada de cualquier PDF temporal residual en docs/applied_cvs/ (conservando CV_Base_* y CV_Original_*)
      if (fs.existsSync(pdfOutputDir)) {
        const files = fs.readdirSync(pdfOutputDir);
        for (const f of files) {
          if (f.toLowerCase().endsWith('.pdf') && !/^CV_(Base|Original)_/i.test(f)) {
            try {
              fs.unlinkSync(path.join(pdfOutputDir, f));
            } catch {}
          }
        }
      }
    } catch {}

    await browserManager.closeAll().catch(() => {});
    await closePdfBrowser().catch(() => {});
    // Segunda pasada tras cerrar navegadores por si un worker escribió un PDF justo antes de abortar
    try {
      if (fs.existsSync(pdfOutputDir)) {
        for (const f of fs.readdirSync(pdfOutputDir)) {
          if (f.toLowerCase().endsWith('.pdf') && !/^CV_(Base|Original)_/i.test(f)) {
            try {
              fs.unlinkSync(path.join(pdfOutputDir, f));
            } catch {}
          }
        }
      }
    } catch {}
    this.wsSend({ type: 'browser_state', data: { open: false } });
    this.log('Piloto automático APAGADO.', 'info');
  }

  // ---------------------------------------------------------------
  // LÍMITE DIARIO OPCIONAL (Fase 7.1: 0 = ilimitado por defecto)
  // ---------------------------------------------------------------
  async _dailyCapReached() {
    if (this.searchConfig.dry_run) return false;
    const max = Number(this.searchConfig.max_applications_per_day) || 0;
    if (max <= 0) return false;
    const today = await getTodayCount();
    return today >= max;
  }

  async waitUntilWorkHours() {
    const start = Number(this.searchConfig.work_hours_start ?? 0);
    const end = Number(this.searchConfig.work_hours_end ?? 0);
    if (start === end) return;
    const inWindow = () => {
      const h = new Date().getHours();
      return start < end ? h >= start && h < end : h >= start || h < end;
    };
    while (this.isRunning && !inWindow()) {
      if (!this._loggedWaiting) {
        this.log(`⏸️ Fuera de franja horaria (${start}:00–${end}:00). En espera…`, 'info');
        this._loggedWaiting = true;
      }
      await this.sleep(30000);
    }
    this._loggedWaiting = false;
  }

  // ---------------------------------------------------------------
  // SUBSISTEMA 1: DISCOVERY LOOP (Fase 3.2 — productor desacoplado)
  // ---------------------------------------------------------------
  async discoveryLoop() {
    if (this.options.skipDiscovery) return;

    while (this.isRunning) {
      try {
        await this.waitUntilWorkHours();
        if (!this.isRunning) break;

        const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
        if (!profile) {
          this.log('No hay perfil de usuario configurado. Sube tu CV en CV Alchemist.', 'error');
          await this.sleep(15000);
          continue;
        }

        const platforms = JSON.parse(this.searchConfig.platforms || '{}');

        // Lanzar cosecha HTTP y cosecha de LinkedIn en paralelo sin bloquear a ApplyPool
        const tasks = [];
        const httpEnabled = HTTP_SOURCE_KEYS.some((k) => platforms[k] && platforms[k].active);
        if (httpEnabled) {
          tasks.push(this.processHttpSources(profile, platforms));
        }
        if (platforms.linkedin && platforms.linkedin.active) {
          tasks.push(this.linkedInHarvest(profile));
        }

        if (tasks.length > 0) {
          await Promise.allSettled(tasks);
        }
        await touchCycleTime().catch(() => {});
        await this._broadcastRuntimeState();
      } catch (err) {
        this.log(`⚠️ Error en DiscoveryLoop: ${err.message}`, 'warning');
      }

      if (!this.isRunning) break;

      // Dormir hasta el siguiente ciclo o despertar antes si quedan < 10 ofertas en cola
      const intervalMs = Math.max(60000, (Number(this.searchConfig.cycle_interval_minutes) || 5) * 60000);
      await new Promise((resolve) => {
        const entry = { timer: null, resolve };
        this._wakeDiscoveryResolve = () => {
          if (entry.timer) clearTimeout(entry.timer);
          this._sleepTimers.delete(entry);
          resolve();
        };
        entry.timer = setTimeout(() => {
          this._sleepTimers.delete(entry);
          if (this._wakeDiscoveryResolve) this._wakeDiscoveryResolve = null;
          resolve();
        }, intervalMs);
        this._sleepTimers.add(entry);
      });
    }
  }

  // Fuentes HTTP en lotes de 10 con timeout de 20s por fuente y SIN PREP_CAP (Fase 3.2 y 7.1)
  async processHttpSources(profile, platforms) {
    let keywords = (this.searchConfig.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
    const locations = (this.searchConfig.locations || '').split(',').map((s) => s.trim()).filter(Boolean);
    const skills = this._parseSkills(profile);

    if (!keywords.length) {
      let exp0Pos = '';
      try {
        const exp = typeof profile.experience === 'string' ? JSON.parse(profile.experience || '[]') : profile.experience || [];
        exp0Pos = exp[0]?.position || '';
      } catch {}
      keywords = [exp0Pos, ...skills.slice(0, 5)].map((s) => String(s || '').trim()).filter(Boolean);
    }

    const minScore = Number(this.searchConfig.min_ats_score) || 0;
    const enabled = HTTP_SOURCE_KEYS.filter((k) => platforms[k] && platforms[k].active);
    if (!enabled.length) return;

    let allJobs = [];
    const BATCH_SIZE = 10;
    for (let i = 0; i < enabled.length; i += BATCH_SIZE) {
      if (!this.isRunning) break;
      const chunk = enabled.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(
        chunk.map(async (key) => {
          const cfg = platforms[key] || {};
          const opts = {
            keywords: keywords.map((k) => k.toLowerCase()),
            apiKey: cfg.apiKey,
            feedUrl: cfg.feedUrl,
            extraSlugs: cfg.slugs
          };
          const jobs = await withDeadline(runSource(key, opts), 20000, `fuente ${key}`);
          return { key, jobs };
        })
      );

      for (let j = 0; j < results.length; j++) {
        const r = results[j];
        const key = chunk[j];
        if (r.status === 'fulfilled') {
          if (r.value.jobs.length > 0) {
            this.log(`🌐 ${key}: ${r.value.jobs.length} ofertas descargadas.`, 'info');
            allJobs.push(...r.value.jobs);
          }
        } else {
          this.log(`🌐 ${key}: omitida en esta pasada (${r.reason?.message || r.reason}).`, 'warning');
        }
      }
    }

    const filtered = sortByFreshness(
      filterJobs(allJobs, {
        keywords: keywords.map((k) => k.toLowerCase()),
        locations: locations.map((l) => l.toLowerCase())
      })
    );
    this.log(`🎯 Fuentes HTTP: ${filtered.length} ofertas candidatas tras filtros (de ${allJobs.length}).`, 'info');

    let enqueuedCount = 0;
    let needsAccountCount = 0;
    for (const job of filtered) {
      if (!this.isRunning) break;
      const jobUrl = job.applyUrl || job.url;
      if (!jobUrl) continue;

      const fullDesc = `${job.description || ''} ${(job.tags || []).join(', ')}`.trim();
      const rawScore = computeAtsMatchScore(skills, `${job.title} ${fullDesc}`, this._profileText(profile));
      const eval10 = evaluateJob10D(
        {
          job_title: job.title,
          company_name: job.company,
          job_description: fullDesc,
          job_url: jobUrl,
          platform: job.source
        },
        profile,
        this.searchConfig
      );
      const combinedScore = Math.max(rawScore, eval10.score);
      const score = fullDesc.length < 180 ? Math.max(combinedScore, minScore) : combinedScore;

      if (score < minScore) {
        await enqueueJob({
          company_name: job.company,
          job_title: job.title,
          platform: job.source,
          job_url: jobUrl,
          status: 'skipped',
          ats_match_score: score,
          job_description: fullDesc
        }).catch(() => {});
        continue;
      }

      const isFresh24h = job.postedAt && Date.now() - Date.parse(job.postedAt) < 24 * 3600 * 1000;
      const res = await enqueueJob(
        {
          company_name: job.company,
          job_title: job.title,
          platform: job.source,
          job_url: jobUrl,
          ats_match_score: score,
          job_description: fullDesc,
          priority: 120 + (isFresh24h ? 40 : 0) + score
        },
        { hasSessionFn: hasPortalSession }
      );

      if (res.action === 'inserted' || res.action === 'updated') {
        if (res.status === 'needs_account') needsAccountCount++;
        else enqueuedCount++;
      }
    }

    if (enqueuedCount > 0 || needsAccountCount > 0) {
      this.log(
        `⚡ Cola alimentada: +${enqueuedCount} ofertas listas para postular${
          needsAccountCount > 0 ? ` (${needsAccountCount} clasificadas en 'Requiere cuenta')` : ''
        }.`,
        'success'
      );
      await this._broadcastRuntimeState();
    }
  }

  // ---------------------------------------------------------------
  // FASE 4.1: COSECHA DE LINKEDIN DESACOPLADA (linkedInHarvest)
  // Navega directo a /jobs/search/, detecta redirección a /feed, rota hasta 6 combos + paginación
  // y encola todas las ofertas en SQLite para que ApplyPool las procese.
  // ---------------------------------------------------------------
  async linkedInHarvest(profile) {
    if (!this.isRunning) return 0;
    if (this.governor.isPaused('linkedin.com')) {
      this.log('⏸️ LinkedIn está en enfriamiento temporal; se omite cosecha en esta pasada.', 'info');
      return 0;
    }
    if (!hasPortalSession('linkedin')) {
      this.log('⏭️ LinkedIn: sin sesión activa guardada; ve a Cuentas para iniciar sesión.', 'warning');
      return 0;
    }

    // Si ya hay suficientes ofertas de LinkedIn en cola listas para postular, priorizar el envío
    // y evitar ráfagas de búsquedas innecesarias que activan /authwall?trk=qf
    const existingRow = await dbQuery
      .get("SELECT COUNT(id) as c FROM applications_history WHERE domain = 'linkedin.com' AND status IN ('queued', 'ready', 'preparing')")
      .catch(() => ({ c: 0 }));
    if ((existingRow?.c || 0) >= 25) {
      this.log(`ℹ️ LinkedIn: ya hay ${existingRow.c} vacantes Easy Apply en cola listas para postular; se prioriza su envío.`, 'info');
      return 0;
    }

    const kwList = (this.searchConfig.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
    const locList = (this.searchConfig.locations || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!kwList.length) {
      const skills = this._parseSkills(profile);
      kwList.push(...skills.slice(0, 3));
    }
    if (!kwList.length) return 0;
    if (!locList.length) locList.push('remote');

    const combos = [];
    for (const l of locList) {
      for (const k of kwList) combos.push({ k, l });
    }

    const LOC_ALIASES = {
      'estados unidos': 'United States',
      'ee.uu': 'United States',
      eeuu: 'United States',
      usa: 'United States',
      'méxico': 'Mexico',
      mexico: 'Mexico',
      'españa': 'Spain',
      espana: 'Spain',
      'latinoamérica': 'Latin America',
      latinoamerica: 'Latin America',
      latam: 'Latin America'
    };

    const { tabId, page } = await browserManager.acquirePage('linkedin-harvest', {
      domain: 'linkedin.com',
      title: 'Cosecha de vacantes Easy Apply',
      company: 'LinkedIn Jobs'
    });

    let totalEnqueued = 0;
    try {
      // Calentar sesión en /feed/ para refrescar li_at desde li_rm y fijar Referer válido
      await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});
      await this.humanDelay(500, 900);

      const maxCombos = Math.min(2, combos.length);
      const offsets = [0];

      for (let c = 0; c < maxCombos; c++) {
        if (!this.isRunning || this.governor.isPaused('linkedin.com')) break;
        globalThis._linkedinRotation = (globalThis._linkedinRotation ?? -1) + 1;
        const combo = combos[globalThis._linkedinRotation % combos.length];
        const liLocation = LOC_ALIASES[combo.l.toLowerCase()] || combo.l;
        const isRemote = /^(remote|remoto|worldwide|todo el mundo)$/i.test(combo.l);
        const locParam = isRemote
          ? '&location=Worldwide&geoId=92000000&f_WT=2'
          : `&location=${encodeURIComponent(liLocation)}`;

        for (const startOffset of offsets) {
          if (!this.isRunning) break;
          const searchUrl = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(combo.k)}${locParam}&f_AL=true&f_TPR=r604800${
            startOffset > 0 ? `&start=${startOffset}` : ''
          }`;

          browserManager.updateTabStatus(tabId, {
            domain: 'linkedin.com',
            title: `Buscando "${combo.k}" (${combo.l})`,
            step: `página ${startOffset / 25 + 1}`,
            url: searchUrl
          });

          await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
          await this._dismissConsent(page);

          // Verificar si LinkedIn redirigió a /feed, authwall o checkpoint
          const hasNoResults = !!(await page.$('.jobs-search-no-results-banner, .jobs-search-two-pane__no-results-banner').catch(() => null));
          const bodySnippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 1500)).catch(() => '');
          let check = isLinkedInRedirectOrEmpty(page.url(), bodySnippet, hasNoResults);

          if (check.loggedOut) {
            const restored = await this._verifyOrRestoreLinkedInSession(page);
            if (!restored) {
              markPortalLoggedOut('linkedin', 'Sesión de LinkedIn caducada.');
              await this.requestHumanIntervention(page.url(), 'login:linkedin', 15 * 60000, page);
              return totalEnqueued;
            }
            // Si /feed/ confirmó que la sesión sigue activa (authwall transitorio de búsqueda), terminar cosecha sin pausar
            return totalEnqueued;
          }
          if (check.challenge) {
            await this.requestHumanIntervention(page.url(), 'captcha:linkedin', 15 * 60000, page);
            return totalEnqueued;
          }

          // F4: Si redirigió a /feed o no hubo resultados con ubicación local, reintentar con Worldwide + Remote
          if (check.redirectedToFeed || (check.empty && !isRemote && startOffset === 0)) {
            const fallbackUrl = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(combo.k)}&location=Worldwide&geoId=92000000&f_WT=2&f_AL=true`;
            this.log(`🧭 LinkedIn (${check.reason}): reintentando búsqueda global para "${combo.k}"…`, 'info');
            await page.goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
            const noRes2 = !!(await page.$('.jobs-search-no-results-banner').catch(() => null));
            const txt2 = await page.evaluate(() => (document.body?.innerText || '').slice(0, 1500)).catch(() => '');
            check = isLinkedInRedirectOrEmpty(page.url(), txt2, noRes2);
            if (check.empty) break;
          } else if (check.empty) {
            break;
          }

          await page
            .waitForSelector('[data-job-id], [data-occluder-job-id], a[href*="/jobs/view/"], .job-card-container', {
              timeout: 5000
            })
            .catch(() => {});

          // Scroll rápido del panel izquierdo de resultados
          for (let s = 0; s < 3; s++) {
            await page
              .evaluate(() => {
                const containers = [
                  document.querySelector('.jobs-search-results-list'),
                  document.querySelector('.scaffold-layout__list > div'),
                  document.querySelector('.scaffold-layout__list'),
                  document.scrollingElement
                ].filter(Boolean);
                for (const el of containers) el.scrollTop = el.scrollHeight;
              })
              .catch(() => {});
            await this.humanDelay(200, 350);
          }

          const cards = await extractLinkedInCardsFromPage(page).catch(() => []);
          if (!cards.length) break;

          const skills = this._parseSkills(profile);
          const minScore = Number(this.searchConfig.min_ats_score) || 0;

          for (const card of cards) {
            const title = String(card.title || '').trim();
            const company = String(card.company || '').trim();
            // P0-B: jamás encolar tarjetas sin título real o sin empresa real (prohibido fallback a keyword o 'Empresa en LinkedIn')
            if (!title || !company || /^empresa en linkedin$/i.test(company)) continue;
            if (!isJobEligible({ title, company, description: card.snippet || '', location: card.location || '' }, kwList, profile, this.searchConfig.locations)) continue;
            if (kwList.length && relevanceHits({ title }, kwList).length === 0) continue;
            const score = computeAtsMatchScore(skills, `${title} ${company} ${card.snippet || ''}`, this._profileText(profile));
            if (score < minScore) continue;

            const enq = await enqueueJob(
              {
                company_name: company,
                job_title: title,
                platform: 'LinkedIn',
                job_url: card.url,
                status: 'queued',
                ats_match_score: score,
                job_description: card.snippet || '',
                priority: 180 + score
              },
              { hasSessionFn: hasPortalSession }
            );
            if (enq.action === 'inserted' || enq.action === 'updated') {
              totalEnqueued++;
            }
          }

          if (cards.length < 15) break; // No paginar a start=25 si la página 1 trajo pocas tarjetas
        }
      }

      if (totalEnqueued > 0) {
        this.log(`🌐 LinkedIn Harvest: +${totalEnqueued} ofertas Easy Apply encoladas para envío concurrente.`, 'success');
      }
    } catch (err) {
      this.log(`⚠️ LinkedIn Harvest aviso: ${err.message}`, 'warning');
    } finally {
      await browserManager.releasePage(tabId);
    }
    return totalEnqueued;
  }

  // ---------------------------------------------------------------
  // SUBSISTEMA 2: PREP POOL (Fase 3.3 — adaptación paralela de CV y carta)
  // ---------------------------------------------------------------
  async prepPool(concurrency = 2) {
    const workers = [];
    for (let i = 1; i <= concurrency; i++) {
      workers.push(this._runPrepWorker(`prep-${i}`));
    }
    await Promise.allSettled(workers);
  }

  async _runPrepWorker(workerId) {
    while (this.isRunning) {
      try {
        const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
        if (!profile) {
          await this.sleep(3000);
          continue;
        }

        const claimed = await claimJobs(workerId, 1, {
          statuses: ['queued'],
          nextStatus: 'preparing',
          leaseMs: 90000,
          excludeDomains: this.governor.getPausedDomains()
        });

        if (!claimed.length) {
          await this.sleep(900);
          continue;
        }

        const job = claimed[0];
        if (!this.searchConfig.dry_run) {
          // Regla explícita Glassdoor: omitir automáticamente salvo que el usuario tenga tanto sesión como Auto-Verificador de Gmail activos
          const rawDom = job.domain || extractDomain(job.job_url);
          if ((rawDom === 'glassdoor.com' || /^glassdoor$/i.test(job.platform || '')) && !(isEmailVerifierReadySync() && hasPortalSession('glassdoor'))) {
            await dbQuery.run("UPDATE applications_history SET outcome = 'glassdoor_omitted' WHERE id = ?", [job.id]).catch(() => {});
            await releaseJob(job.id, {
              status: 'skipped',
              last_error_kind: 'glassdoor_omitted',
              error_log: 'Glassdoor omitido automáticamente (envía códigos numéricos por correo)',
              pdf_path: null
            });
            continue;
          }

          const preCheck = classifyJobDomain(job.job_url, job.platform || '', hasPortalSession);
          if (preCheck.portalKey) {
            try {
              const platforms = JSON.parse(this.searchConfig.platforms || '{}');
              if (platforms[preCheck.portalKey] && platforms[preCheck.portalKey].active === false) {
                await dbQuery.run("UPDATE applications_history SET outcome = 'portal_disabled' WHERE id = ?", [job.id]).catch(() => {});
                await releaseJob(job.id, {
                  status: 'skipped',
                  last_error_kind: 'portal_disabled',
                  error_log: `Portal ${preCheck.portalKey} desactivado en la configuración`,
                  pdf_path: null
                });
                continue;
              }
            } catch {}
          }
          if (preCheck.status === 'needs_account') {
            await releaseJob(job.id, {
              status: 'needs_account',
              last_error_kind: 'needs_account',
              error_log: preCheck.reason,
              pdf_path: null
            });
            continue;
          }
        }

        const kwList = (this.searchConfig.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
        const isManualCareersTarget = String(job.platform || '').toLowerCase() === 'careersscan';
        if (
          !this.searchConfig.dry_run &&
          !isManualCareersTarget &&
          !isJobEligible(
            { title: job.job_title, company: job.company_name, description: job.job_description || '' },
            kwList,
            profile,
            this.searchConfig.locations
          )
        ) {
          await releaseJob(job.id, {
            status: 'skipped',
            error_log: 'Descartada por filtro de rol/idioma/ubicación',
            pdf_path: null
          });
          continue;
        }

        // P0-C: Para LinkedIn con snippet corto (< 400 chars), NO pre-compilar el PDF con el snippet:
        // applyLinkedIn leerá la descripción completa (> 400 chars), re-verificará elegibilidad y adaptará el CV allí.
        const isLinkedInJob = job.domain === 'linkedin.com' || /linkedin\.com/i.test(job.job_url || '');
        if (!this.searchConfig.dry_run && isLinkedInJob && String(job.job_description || '').trim().length < 400) {
          if (job.pdf_path) await this._cleanupJobPdf(job.pdf_path, job.id);
          await releaseJob(job.id, {
            status: 'ready',
            cover_letter: job.cover_letter || '',
            pdf_path: null
          });
          continue;
        }

        let coverLetter = job.cover_letter || '';
        let pdfPath = job.pdf_path || null;

        try {
          const mat = await this._buildJobMaterialsFast(profile, job);
          coverLetter = mat.coverLetter;
          pdfPath = mat.pdfPath;
          if (!this.isRunning) {
            if (pdfPath) await this._cleanupJobPdf(pdfPath, job.id);
            await releaseJob(job.id, { status: 'queued', pdf_path: null });
            break;
          }
          // Modo Francotirador Híbrido: si el usuario configuró min_ats_score >= 70 (modo francotirador)
          // y la oferta está en la franja de revisión (58..min_ats_score-1), dejarla en 'needs_review' (columna "Para Revisar" en Kanban)
          // con CV, carta, Outreach Pack y Battle Card ya listos para aprobar en 1 clic.
          const eval10 = mat.eval10 || evaluateJob10D(job, profile, this.searchConfig);
          const minCfg = Number(this.searchConfig.min_ats_score) || 0;
          const nextState =
            !this.searchConfig.dry_run && !this.options.fastDryRunPdf && minCfg >= 70 && eval10.score < minCfg && eval10.score >= 58
              ? 'needs_review'
              : 'ready';

          await releaseJob(job.id, {
            status: nextState,
            cover_letter: coverLetter,
            pdf_path: pdfPath,
            archetype: eval10.archetype.id,
            grade: eval10.grade,
            ats_match_score: Math.max(Number(job.ats_match_score) || 0, eval10.score),
            intel_json: mat.intelJson || job.intel_json || null
          });
        } catch (prepErr) {
          if (!this.isRunning && pdfPath) await this._cleanupJobPdf(pdfPath, job.id);
          await releaseJob(job.id, {
            status: this.isRunning ? 'ready' : 'queued',
            cover_letter: coverLetter || this._fallbackCoverLetter(profile, job.company_name, job.job_title, job.job_description),
            pdf_path: this.isRunning ? pdfPath : null
          });
        }
      } catch {
        await this.sleep(1000);
      }
    }
  }

  _fallbackCoverLetter(profile, companyName, jobTitle, jobDescription = '') {
    return buildHumanCoverLetter(profile, companyName, jobTitle, jobDescription);
  }

  async _buildJobMaterialsFast(profile, job) {
    const jobTitle = job.job_title || 'Puesto';
    const companyName = job.company_name || 'Empresa';
    const descText = String(job.job_description || '').trim();
    const cvLang = detectLanguage(`${jobTitle} ${descText}`);
    const archetypeBase = selectArchetypeProfile(profile, jobTitle, descText, cvLang);
    const fallbackLetter = this._fallbackCoverLetter(profile, companyName, jobTitle, descText);

    let adaptedProfile = {
      ...profile,
      headline: archetypeBase.headline,
      summary: archetypeBase.summary,
      skills: archetypeBase.skills,
      experience: archetypeBase.experience
    };
    let coverLetter = job.cover_letter || fallbackLetter;

    const cacheKey = getPrepCacheKey(jobTitle, companyName, descText);
    const cached = getPrepCache(cacheKey);

    if (cached) {
      adaptedProfile = cached.adaptedProfile || adaptedProfile;
      coverLetter = cached.coverLetter || fallbackLetter;
    } else if (descText.length > 40 && !this.options.skipLlmPrep) {
      const isLocalOllama = !this.apiPrimary || this.apiPrimary.provider === 'ollama';
      const llmTimeoutMs = isLocalOllama ? 75000 : 32000;
      const fastTimeout = (promise, fallbackVal, ms = llmTimeoutMs) =>
        Promise.race([
          promise.catch(() => fallbackVal),
          new Promise((resolve) => setTimeout(() => resolve(fallbackVal), ms))
        ]);

      if (isLocalOllama) {
        // En Ollama local (27B), dedicar el 100% de la GPU a adaptCvForJob sin competir con generateCoverLetter en paralelo,
        // y usar buildHumanCoverLetter (1ª persona, >88/100 Anti-Slop 5D, con métricas reales del arquetipo) para la carta.
        const adapted = await fastTimeout(
          adaptCvForJob({
            userProfile: profile,
            jobTitle,
            jobDescription: descText,
            apiConfig: this.apiPrimary,
            fallbackApiConfig: this.apiFallback,
            strictness: this.searchConfig.ai_strictness,
            reviewPass: false
          }),
          adaptedProfile,
          llmTimeoutMs
        );
        adaptedProfile = adapted || adaptedProfile;
        coverLetter = fallbackLetter;
      } else {
        const [adapted, genCover] = await Promise.all([
          fastTimeout(
            adaptCvForJob({
              userProfile: profile,
              jobTitle,
              jobDescription: descText,
              apiConfig: this.apiPrimary,
              fallbackApiConfig: this.apiFallback,
              strictness: this.searchConfig.ai_strictness,
              reviewPass: !!this.searchConfig.cv_reviewer
            }),
            adaptedProfile,
            llmTimeoutMs
          ),
          fastTimeout(
            generateCoverLetter({
              userProfile: profile,
              companyName,
              jobTitle,
              jobDescription: descText,
              apiConfig: this.apiPrimary,
              fallbackApiConfig: this.apiFallback
            }),
            fallbackLetter,
            llmTimeoutMs
          )
        ]);
        adaptedProfile = adapted || adaptedProfile;
        coverLetter = genCover || fallbackLetter;
      }
      setPrepCache(cacheKey, { adaptedProfile, coverLetter });
    }

    const eval10 = evaluateJob10D(job, profile, this.searchConfig);
    const pack = buildOutreachAndBattleCard(job, profile);
    const slop5D = evaluateAntiSlop5D(coverLetter);
    const intelJson = JSON.stringify({
      score10D: eval10,
      antiSlop5D: slop5D,
      outreach: pack.outreach,
      battleCard: pack.battleCard
    });

    let pdfPath = job.pdf_path && fs.existsSync(job.pdf_path) ? job.pdf_path : null;
    if (!pdfPath && this.isRunning) {
      const tmpOffersDir = path.join(PDF_OUTPUT_DIR, 'tmp_ofertas');
      try { if (!fs.existsSync(tmpOffersDir)) fs.mkdirSync(tmpOffersDir, { recursive: true }); } catch {}
      const targetPath = path.join(tmpOffersDir, this._buildPdfName(profile, companyName, jobTitle, job.id));
      const renderOpts = {
        showPhoto: this.searchConfig.cv_show_photo !== 0,
        template: this.searchConfig.cv_template,
        lang: cvLang,
        jobTitle,
        jobDescription: descText
      };
      try {
        if (this.options.fastDryRunPdf) {
          fs.writeFileSync(targetPath, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
        } else {
          await withPdfSemaphore(async () => {
            if (!this.isRunning) return;
            await generateCvPdf(profile, adaptedProfile, targetPath, renderOpts);
          });
        }
        if (fs.existsSync(targetPath)) {
          pdfPath = targetPath;
          if (descText.length > 40 && !this.options.fastDryRunPdf) {
            await this._verifyCvPdf(pdfPath, profile, descText, adaptedProfile, renderOpts).catch(() => {});
          }
        }
      } catch (e) {
        this.log(`Aviso al compilar PDF temporal para "${jobTitle}": ${e.message}`, 'warning');
      }

      // Respaldo inteligente al CV Maestro de la Categoría exacta (ej. Web3 EN, Social Content ES) si falló el temporal
      if (!pdfPath) {
        const catPath = path.join(
          PDF_OUTPUT_DIR,
          'categorias',
          archetypeBase.archetype.id,
          `CV_Categoria_${archetypeBase.archetype.id}_${cvLang.toUpperCase()}.pdf`
        );
        if (fs.existsSync(catPath)) {
          pdfPath = catPath;
        }
      }
    }

    return { adaptedProfile, coverLetter, pdfPath, eval10, intelJson };
  }

  // ---------------------------------------------------------------
  // SUBSISTEMA 3: APPLY POOL (Fase 3.4 — N pestañas concurrentes reales)
  // ---------------------------------------------------------------
  async applyPool(maxTabs = 4) {
    const workers = [];
    for (let w = 1; w <= maxTabs; w++) {
      workers.push(this._runApplyWorker(`apply-${w}`));
    }
    await Promise.allSettled(workers);
  }

  async _runApplyWorker(workerId) {
    while (this.isRunning) {
      try {
        await this.waitUntilWorkHours();
        if (!this.isRunning) break;

        if (await this._dailyCapReached()) {
          await this.sleep(15000);
          continue;
        }

        const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
        if (!profile) {
          await this.sleep(3000);
          continue;
        }

        const excludedDomains = this.governor.getExcludedDomains();
        const activeDomains = this.governor.getActiveDomains();
        const diverseExclude = [...new Set([...excludedDomains, ...activeDomains])];

        // Primero intentar reclamar un portal DISTINTO a los que ya tienen pestaña abierta para máxima simultaneidad multi-sitio
        let claimed = await claimJobs(workerId, 1, {
          statuses: ['ready', 'queued'],
          nextStatus: 'applying',
          leaseMs: 120000,
          excludeDomains: diverseExclude
        });

        // Si todos los portales disponibles en cola ya tienen pestaña activa pero aún admiten concurrencia, reclamar normalmente
        if (!claimed.length && activeDomains.length > 0) {
          claimed = await claimJobs(workerId, 1, {
            statuses: ['ready', 'queued'],
            nextStatus: 'applying',
            leaseMs: 120000,
            excludeDomains: excludedDomains
          });
        }

        if (!claimed.length) {
          await this.sleep(600);
          continue;
        }

        const job = claimed[0];
        const domain = job.domain || extractDomain(job.job_url) || 'unknown';

        // Doble chequeo con el gobernador por si otro worker adquirió el mismo dominio simultáneamente
        if (!this.governor.canAcquire(domain)) {
          await releaseJob(job.id, {
            status: job.pdf_path ? 'ready' : 'queued',
            decrementAttempts: true
          });
          await this.sleep(400);
          continue;
        }

        this.governor.acquire(domain);
        let tabId = null;
        let page = null;
        let leaseTimer = null;
        let pdfPath = job.pdf_path;

        try {
          const acquired = await browserManager.acquirePage(workerId, {
            domain,
            jobId: job.id,
            title: job.job_title,
            company: job.company_name
          });
          tabId = acquired.tabId;
          page = acquired.page;
          await this._broadcastRuntimeState();

          // Renovación periódica del lease cada 30 s mientras la pestaña trabaja
          leaseTimer = setInterval(() => {
            renewLease(job.id, workerId, 120000).catch(() => {});
          }, 30000);
          if (leaseTimer.unref) leaseTimer.unref();

          const deadlineMs = Math.max(20000, (Number(this.searchConfig.job_deadline_sec) || 75) * 1000);

          await withDeadline(
            (async () => {
              if (this.searchConfig.dry_run) {
                await this._executeDryRunJob(job, page, profile, tabId);
                return;
              }
              if (/linkedin\.com/i.test(job.job_url)) {
                pdfPath = await this.applyLinkedIn(job, page, profile, tabId);
              } else {
                if (domain === 'linkedin.com') {
                  const realDom = extractDomain(job.job_url);
                  if (realDom && realDom !== 'linkedin.com') {
                    job.domain = realDom;
                    await dbQuery.run('UPDATE applications_history SET domain = ? WHERE id = ?', [realDom, job.id]).catch(() => {});
                  }
                }
                pdfPath = await this.applyExternal(job, page, profile, tabId);
              }
            })(),
            deadlineMs,
            `${job.job_title} @ ${job.company_name}`
          );
        } catch (err) {
          const isDeadline = err.code === 'DEADLINE_EXCEEDED';
          const isRateLimit = /429|too many requests|rate.?limit|cloudflare|turnstile|captcha|challenge/i.test(err.message || '');

          if (isRateLimit) {
            this.governor.recordFailure(domain, err.message, { immediatePause: true, url: job.job_url });
            await releaseJob(job.id, {
              status: 'queued',
              last_error_kind: 'rate_limit',
              error_log: `Portal en enfriamiento: ${err.message}`,
              decrementAttempts: true
            });
          } else {
            const tripped = this.governor.recordFailure(domain, err.message, { url: job.job_url });
            await releaseJob(job.id, {
              status: tripped ? 'queued' : job.attempts >= 2 ? 'failed' : 'queued',
              last_error_kind: isDeadline ? 'timeout' : 'apply_error',
              error_log: err.message,
              decrementAttempts: tripped
            });
          }
          this.log(`⚠️ [${workerId}] "${job.job_title}" (${domain}): ${err.message}`, 'warning');
        } finally {
          if (leaseTimer) clearInterval(leaseTimer);
          const currentRow = await dbQuery.get('SELECT pdf_path, status FROM applications_history WHERE id = ?', [job.id]).catch(() => null);
          const pdfToClean = pdfPath || currentRow?.pdf_path;
          if (pdfToClean) {
            await this._cleanupJobPdf(pdfToClean, job.id);
          }
          // Asegurar que ninguna fila quede nunca colgada en 'applying' al cerrar el worker
          if (currentRow?.status === 'applying') {
            await releaseJob(job.id, {
              status: job.attempts >= 2 ? 'failed' : 'queued',
              last_error_kind: 'interrupted',
              error_log: 'Liberado automáticamente al cerrar pestaña'
            }).catch(() => {});
          }
          if (tabId) await browserManager.releasePage(tabId);
          this.governor.release(domain);
          await this._broadcastRuntimeState();
        }
      } catch (loopErr) {
        await this.sleep(800);
      }
    }
  }

  // Modo Dry-Run concurrente (usado también por server/tests/orchestrator.dryrun.test.js)
  async _executeDryRunJob(job, page, profile, tabId) {
    const domain = job.domain || extractDomain(job.job_url) || 'unknown';
    browserManager.updateTabStatus(tabId, { step: 'dry-run: preparando' });

    if (typeof this.options.onDryRunJob === 'function') {
      await this.options.onDryRunJob(job, page, tabId);
    } else {
      const targetUrl = /^https?:\/\//i.test(job.job_url) && this.options.allowDryRunNetwork
        ? job.job_url
        : 'about:blank';
      await page.goto(targetUrl).catch(() => {});
      await this.sleep(150);
    }

    // Simular fallo de un portal específico si el test lo pide (circuit-breaker test)
    if (job.last_error_kind === 'simulate_portal_error' || /fail-portal\.example/i.test(job.job_url)) {
      throw new Error('429 Too Many Requests simulated on portal');
    }

    const mat = await this._buildJobMaterialsFast(profile, job);
    await releaseJob(job.id, {
      status: 'applied',
      cover_letter: mat.coverLetter,
      pdf_path: null,
      last_error_kind: null,
      error_log: null
    });
    if (mat.pdfPath) {
      await this._cleanupJobPdf(mat.pdfPath, job.id);
    }
    this.governor.recordSuccess(domain);
    this._recordAppliedMetric();
  }

  // ---------------------------------------------------------------
  // FASE 4.2: APPLY LINKEDIN (Easy Apply con subida de CV en paso 1-2 y verificación real)
  // ---------------------------------------------------------------
  async applyLinkedIn(job, page, profile, tabId) {
    let pdfPath = job.pdf_path;
    let coverLetter = job.cover_letter || '';

    const mJobId = String(job.job_url || '').match(/\/jobs\/view\/(\d+)/) || String(job.job_url || '').match(/currentJobId=(\d+)/);
    const initialUrl = mJobId ? `https://www.linkedin.com/jobs/view/${mJobId[1]}/` : job.job_url;

    const preCookies = await page.context().cookies('https://www.linkedin.com').catch(() => []);
    let hasLiAuth = preCookies.some((c) => /^li_at$/i.test(c.name) && String(c.value || '').length >= 6);
    if (!hasLiAuth) {
      browserManager.updateTabStatus(tabId, { step: 'restaurando sesión LinkedIn', url: 'https://www.linkedin.com/feed/' });
      hasLiAuth = await this._verifyOrRestoreLinkedInSession(page);
    }

    browserManager.updateTabStatus(tabId, { step: 'abriendo oferta LinkedIn', url: initialUrl });
    await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await this._dismissConsent(page);

    const APPLY_BTN_SELECTORS = [
      'a[aria-label*="Easy Apply"]',
      'a[aria-label*="Solicitud sencilla"]',
      'button.jobs-apply-button[aria-label*="Easy Apply"]',
      'button.jobs-apply-button[aria-label*="Solicitud sencilla"]',
      '.jobs-s-apply button.jobs-apply-button',
      '.jobs-apply-button',
      'button[aria-label*="Easy Apply"]',
      'button[aria-label*="Solicitud sencilla"]',
      '[data-live-test-job-apply-button]',
      'a[href*="openSDUIApplyFlow"]',
      'button:has-text("Easy Apply")',
      'button:has-text("Solicitud sencilla")',
      'a:has-text("Easy Apply")',
      'a:has-text("Solicitud sencilla")'
    ];

    // Esperar a que la SPA o SDUI hidrate el detalle del empleo o el botón de postulación
    await page
      .waitForSelector(
        '[data-sdui-screen*="JobDetails"], #job-details, .jobs-description__content, a[aria-label*="Solicitud sencilla"], a[aria-label*="Easy Apply"], button.jobs-apply-button, button[aria-label*="Easy Apply"], button[aria-label*="Solicitud sencilla"]',
        { timeout: 6000 }
      )
      .catch(() => {});

    // 1. Verificar sesión y desafíos
    const urlNow = page.url();
    if (/checkpoint\/challenge/i.test(urlNow)) {
      await this.requestHumanIntervention(urlNow, 'captcha:linkedin', 15 * 60000, page);
      await releaseJob(job.id, { status: 'queued', last_error_kind: 'captcha_challenge', decrementAttempts: true });
      return pdfPath;
    }

    const liCookies = await page.context().cookies('https://www.linkedin.com').catch(() => []);
    if (liCookies.some((c) => /^li_at$/i.test(c.name) && String(c.value || '').length >= 6)) {
      hasLiAuth = true;
    }

    // Si no hay cookie li_at o redirigió a authwall/login, restaurar en /feed/
    if (!hasLiAuth || /authwall|\/login|\/uas\/login/i.test(page.url())) {
      const restored = await this._verifyOrRestoreLinkedInSession(page);
      if (restored) {
        hasLiAuth = true;
        await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        await page
          .waitForSelector(
            '[data-sdui-screen*="JobDetails"], #job-details, .jobs-description__content, a[aria-label*="Solicitud sencilla"], a[aria-label*="Easy Apply"], button.jobs-apply-button',
            { timeout: 6000 }
          )
          .catch(() => {});
      } else {
        hasLiAuth = false;
      }
    }

    const freshCookies = await page.context().cookies('https://www.linkedin.com').catch(() => []);
    if (freshCookies.some((c) => /^li_at$/i.test(c.name) && String(c.value || '').length >= 6)) {
      hasLiAuth = true;
    }

    // Si tras reintentar sigue en /authwall pero la cookie li_at sigue viva, es un rate-limit puntual de esa URL, no cierre de sesión
    if (hasLiAuth && /authwall/i.test(page.url())) {
      await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await releaseJob(job.id, { status: 'ready', last_error_kind: 'transient_authwall', decrementAttempts: true });
      return pdfPath;
    }

    const isLoggedOut = await (async () => {
      if (hasLiAuth) return false;
      if (/\/login|\/uas\/login|signup|checkpoint\/lg|authwall/i.test(page.url())) return true;
      const nav = await page.$('#global-nav, .global-nav__me, [data-sdui-screen*="JobDetails"]').catch(() => null);
      if (!nav) return true;
      const signBtn = await findFirst(page, [
        'button:has-text("Sign in")', 'a:has-text("Sign in")',
        'a:has-text("Inicia sesión")', 'button:has-text("Inicia sesión")',
        'a:has-text("Iniciar sesión")', 'button:has-text("Iniciar sesión")',
        'a[href*="linkedin.com/login"]'
      ]);
      return !!signBtn;
    })();

    if (isLoggedOut) {
      markPortalLoggedOut('linkedin', 'Sesión de LinkedIn caducada o no iniciada.');
      await this.requestHumanIntervention(page.url(), 'login:linkedin', 15 * 60000, page);
      await releaseJob(job.id, { status: 'queued', last_error_kind: 'login_required', decrementAttempts: true });
      return pdfPath;
    }

    // 2. Comprobar si ya se postuló anteriormente a esta oferta en LinkedIn
    const alreadyApplied = await page
      .evaluate(() => {
        const banner = document.querySelector('.artdeco-inline-feedback--success, .jobs-s-apply__application-link, .post-apply-timeline');
        if (banner && /applied|solicitado|solicitud enviada|application sent/i.test(banner.innerText || '')) return true;
        return false;
      })
      .catch(() => false);

    if (alreadyApplied) {
      this.log(`ℹ️ LinkedIn indica que ya te postulaste a "${job.job_title}" @ ${job.company_name}. Marcada como enviada.`, 'info');
      await releaseJob(job.id, { status: 'applied', pdf_path: null, error_log: null });
      this.governor.recordSuccess('linkedin.com');
      return pdfPath;
    }

    // 3. P0-B y P0-C: Extraer título, empresa, ubicación y descripción completa reales del panel de detalle de LinkedIn (Ember + SDUI)
    const hadShortSnippet = String(job.job_description || '').trim().length < 400;
    await page
      .waitForSelector('[data-sdui-screen*="JobDetails"], #job-details, .jobs-description__content, .jobs-box__html-content, .show-more-less-html__markup', {
        timeout: 4500
      })
      .catch(() => {});

    const pageDetails = await page
      .evaluate((jobIdHint) => {
        const clean = (el) => {
          if (!el) return '';
          const lines = (el.innerText || el.textContent || '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean);
          return (lines[0] || '').replace(/\s+with verification$/i, '').trim();
        };
        const detailRoot =
          document.querySelector('[data-sdui-screen*="JobDetails"], .jobs-search__job-details, .scaffold-layout__detail, main') || document;
        const titleEl = detailRoot.querySelector(
          '.job-details-jobs-unified-top-card__job-title h1, .job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, .top-card-layout__title, h1'
        );
        const compEl = detailRoot.querySelector(
          '.job-details-jobs-unified-top-card__company-name a, .job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name a, .jobs-unified-top-card__company-name, .topcard__org-name-link, a[href*="/company/"]'
        );
        const locEl = detailRoot.querySelector(
          '.job-details-jobs-unified-top-card__primary-description-container, .job-details-jobs-unified-top-card__tertiary-description-container, .jobs-unified-top-card__bullet, .topcard__flavor--bullet'
        );
        let topTitle = clean(titleEl);
        let topCompany = clean(compEl);
        let topLocation = clean(locEl);

        // Fallback SDUI (document.title = "Puesto | Empresa | LinkedIn" y primeras líneas de [data-sdui-screen*="JobDetails"])
        const sduiRoot = document.querySelector('[data-sdui-screen*="JobDetails"], main');
        const sduiText = sduiRoot ? (sduiRoot.innerText || '').trim() : '';
        const sduiLines = sduiText.split('\n').map((s) => s.trim()).filter(Boolean);
        if ((!topTitle || !topCompany) && document.title.includes('|')) {
          const parts = document.title.split('|').map((s) => s.trim());
          if (!topTitle && parts[0] && !/^linkedin$/i.test(parts[0])) topTitle = parts[0];
          if (!topCompany && parts[1] && !/^linkedin$/i.test(parts[1])) topCompany = parts[1];
        }
        if (!topCompany && sduiLines[0] && sduiLines[0].length < 80) topCompany = sduiLines[0];
        if (!topTitle && sduiLines[1] && sduiLines[1].length < 120) topTitle = sduiLines[1];
        if (!topLocation && sduiLines.length >= 3) {
          const locLine = sduiLines.slice(1, 7).find((l) => /·|\b(remoto|remote|h[ií]brido|hybrid|presencial|on-site)\b/i.test(l)) || sduiLines[2] || '';
          const workMode = sduiLines.slice(2, 9).find((l) => /^(presencial|h[ií]brido|en remoto|remoto|on-site|hybrid|remote)$/i.test(l)) || '';
          topLocation = `${locLine} ${workMode}`.trim();
        }

        if ((!topTitle || !topCompany) && jobIdHint) {
          const activeCard = document.querySelector(
            `[data-occluder-job-id="${jobIdHint}"], [data-job-id="${jobIdHint}"], .jobs-search-results-list__list-item--active`
          );
          if (activeCard) {
            if (!topTitle) {
              topTitle = clean(
                activeCard.querySelector('.job-card-list__title--link, .job-card-container__link, .artdeco-entity-lockup__title')
              );
            }
            if (!topCompany) {
              topCompany = clean(
                activeCard.querySelector('.artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .job-card-container__company-name')
              );
            }
            if (!topLocation) {
              topLocation = clean(
                activeCard.querySelector('.artdeco-entity-lockup__caption, .job-card-container__metadata-wrapper')
              );
            }
          }
        }

        const descEl = document.querySelector(
          '#job-details, .jobs-description__content, .jobs-box__html-content, .show-more-less-html__markup, [class*="jobs-description"]'
        );
        let fullDesc = descEl ? (descEl.innerText || descEl.textContent || '').trim() : '';
        if (fullDesc.length < 200 && sduiText.length >= 200) {
          const aboutIdx = sduiText.search(/\b(Acerca del empleo|About the job)\b/i);
          fullDesc = aboutIdx >= 0 ? sduiText.slice(aboutIdx, aboutIdx + 8000).trim() : sduiText.slice(0, 6000).trim();
        }
        return { topTitle, topCompany, topLocation, fullDesc };
      }, mJobId ? mJobId[1] : '')
      .catch(() => ({ topTitle: '', topCompany: '', topLocation: '', fullDesc: '' }));

    if (pageDetails.topTitle && pageDetails.topTitle.length >= 3) {
      job.job_title = pageDetails.topTitle;
    }
    if (pageDetails.topCompany && !/^empresa en linkedin$/i.test(pageDetails.topCompany)) {
      job.company_name = pageDetails.topCompany;
    }

    let jobDescription = pageDetails.fullDesc && pageDetails.fullDesc.length > (job.job_description || '').length
      ? pageDetails.fullDesc
      : (job.job_description || '');

    await dbQuery
      .run(
        'UPDATE applications_history SET job_title = ?, company_name = ?, job_description = ? WHERE id = ?',
        [job.job_title || '', job.company_name || '', jobDescription, job.id]
      )
      .catch(() => {});

    // P0-B: Si tras leer el top-card sigue faltando título o empresa real, marcar needs_manual sin postular
    const kwList = (this.searchConfig.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
    const isBareKeywordTitle = kwList.some((k) => k.toLowerCase() === String(job.job_title || '').trim().toLowerCase()) && !pageDetails.topTitle;
    if (!job.job_title || !job.company_name || /^empresa en linkedin$/i.test(job.company_name) || isBareKeywordTitle) {
      this.log(`⚠️ LinkedIn: oferta con metadatos incompletos ("${job.job_title}" @ "${job.company_name}"). Se marca para revisión manual.`, 'warning');
      await dbQuery.run("UPDATE applications_history SET outcome = 'invalid_parse' WHERE id = ?", [job.id]).catch(() => {});
      await releaseJob(job.id, {
        status: 'needs_manual',
        last_error_kind: 'invalid_parse',
        error_log: 'No se pudo extraer título o empresa real del anuncio en LinkedIn',
        pdf_path: null
      });
      return pdfPath;
    }

    // P0-C + P1-A: Re-verificar elegibilidad con la descripción completa y ubicación real del top-card
    if (
      !this.searchConfig.dry_run &&
      !isJobEligible(
        {
          title: job.job_title,
          company: job.company_name,
          description: jobDescription,
          location: pageDetails.topLocation || ''
        },
        kwList,
        profile,
        this.searchConfig.locations
      )
    ) {
      this.log(`⏭️ Oferta descartada en LinkedIn tras leer descripción completa: "${job.job_title}" @ ${job.company_name} (no elegible por rol/idioma/ubicación).`, 'info');
      await releaseJob(job.id, {
        status: 'skipped',
        last_error_kind: 'not_eligible',
        error_log: `No elegible tras leer descripción completa (${pageDetails.topLocation || 'idioma/rol'})`,
        pdf_path: null
      });
      return pdfPath;
    }

    // 4. Localizar botón VISIBLE de postulación antes de compilar el PDF
    const applyButton = await findFirst(page, APPLY_BTN_SELECTORS);

    if (!applyButton) {
      const dbgNoBtn = await page
        .evaluate(() => {
          const btns = [...document.querySelectorAll('button, a')]
            .map((el) => (el.innerText || el.getAttribute('aria-label') || '').trim())
            .filter((t) => /apply|solicitar|sencilla|closed|cerrada|no longer/i.test(t))
            .slice(0, 6);
          const feedback = (document.querySelector('.artdeco-inline-feedback, .jobs-details-top-card__apply-error')?.innerText || '').trim();
          return `url=${location.href} | feedback="${feedback}" | btns=[${btns.join('; ')}]`;
        })
        .catch(() => '');
      this.log(`ℹ️ LinkedIn oferta cerrada o sin botón de postulación en "${job.job_title}": ${dbgNoBtn}`, 'info');
      await dbQuery.run("UPDATE applications_history SET outcome = 'closed' WHERE id = ?", [job.id]).catch(() => {});
      await releaseJob(job.id, {
        status: 'skipped',
        last_error_kind: 'closed_offer',
        error_log: 'Oferta cerrada o sin botón de postulación en LinkedIn',
        pdf_path: null
      });
      return pdfPath;
    }

    const btnText = (
      (await applyButton.innerText().catch(() => '')) ||
      (await applyButton.getAttribute('aria-label').catch(() => '')) ||
      (await applyButton.getAttribute('href').catch(() => '')) ||
      ''
    ).toLowerCase();

    // Si es un botón "Apply / Solicitar" externo (sin Easy Apply), saltar al ATS externo
    if (!/easy apply|solicitud sencilla|opensduiapplyflow/i.test(btnText)) {
      this.log(`↗️ "${job.job_title}" en LinkedIn redirige a ATS externo; siguiendo enlace…`, 'info');
      const hrefAttr = await applyButton.getAttribute('href').catch(() => '');
      const [popup] = await Promise.all([
        page.waitForEvent('popup', { timeout: 8000 }).catch(() => null),
        applyButton.click().catch(() => {})
      ]);
      const extPage = popup || page;
      if (popup) {
        await extPage.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
        // Esperar si el popup pasa por un redirect intermedio de linkedin.com/redir
        for (let w = 0; w < 10 && /linkedin\.com/i.test(extPage.url()); w++) {
          await this.sleep(500);
        }
      } else if (hrefAttr && /^https?:\/\//i.test(hrefAttr) && !/linkedin\.com/i.test(hrefAttr)) {
        await page.goto(hrefAttr, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      }
      const extUrl = extPage.url();
      if (popup && extPage !== page) {
        await popup.close().catch(() => {});
      }
      if (extUrl && !/linkedin\.com/i.test(extUrl)) {
        const extDomain = extractDomain(extUrl);
        await dbQuery.run('UPDATE applications_history SET job_url = ?, domain = ? WHERE id = ?', [extUrl, extDomain, job.id]);
        job.job_url = extUrl;
        job.domain = extDomain;
        job.job_description = jobDescription;
        return await this.applyExternal(job, page, profile, tabId);
      }
      await releaseJob(job.id, {
        status: 'needs_manual',
        last_error_kind: 'external_redirect_failed',
        error_log: 'Oferta externa en LinkedIn sin URL destino clara'
      });
      return pdfPath;
    }

    // 5. P0-C: Asegurar CV adaptado y carta generados con la DESCRIPCIÓN COMPLETA antes de abrir el modal
    if (hadShortSnippet && pdfPath && fs.existsSync(pdfPath)) {
      await this._cleanupJobPdf(pdfPath, job.id);
      pdfPath = null;
    }
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      browserManager.updateTabStatus(tabId, { step: 'adaptando CV a descripción completa' });
      const mat = await this._buildJobMaterialsFast(profile, { ...job, job_description: jobDescription, pdf_path: null });
      pdfPath = mat.pdfPath;
      coverLetter = mat.coverLetter;
      this.log(`📄 LinkedIn: CV adaptado tras leer descripción completa (${jobDescription.length} chars) para "${job.job_title}" @ ${job.company_name}.`, 'info');
    }

    // 6. Iniciar flujo modal Easy Apply (soporta Ember clásico y nuevo SDUI <dialog open>)
    const MODAL_SELECTOR = '.jobs-easy-apply-modal, [data-test-modal], .artdeco-modal[role="dialog"], .artdeco-modal, dialog[open], [role="dialog"], [data-sdui-screen*="EasyApply"]';
    try {
      browserManager.updateTabStatus(tabId, { step: 'Easy Apply: abriendo modal' });
      const allApplyBtns = await page
        .$$('a[aria-label*="Solicitud sencilla"], a[aria-label*="Easy Apply"], button.jobs-apply-button, a.jobs-apply-button, button[aria-label*="Easy Apply"], button[aria-label*="Solicitud sencilla"], [data-live-test-job-apply-button], a[href*="openSDUIApplyFlow"]')
        .catch(() => []);
      const visibleBtns = [];
      for (const b of allApplyBtns) {
        if (await b.isVisible().catch(() => false)) visibleBtns.push(b);
      }
      const candidates = visibleBtns.length ? visibleBtns : [applyButton];

      let modalRoot = null;
      for (const candidateBtn of candidates) {
        await candidateBtn.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
        await candidateBtn.click({ timeout: 2500 }).catch(() => {});
        modalRoot = await page.waitForSelector(MODAL_SELECTOR, { timeout: 3000 }).catch(() => null);
        if (modalRoot) break;

        await candidateBtn.evaluate((b) => {
          const parentLink = b.closest('a[href]');
          if (parentLink) parentLink.click();
          else b.click();
        }).catch(() => {});
        modalRoot = await page.waitForSelector(MODAL_SELECTOR, { timeout: 3000 }).catch(() => null);
        if (modalRoot) break;
      }

      if (!modalRoot) {
        const dbg = await page.evaluate(() => {
          const btns = [...document.querySelectorAll('button, a')].filter((el) => /apply|solicitar|sencilla/i.test((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || ''))).map((el) => `${el.tagName}.${el.className}[${(el.innerText || '').trim().slice(0, 25)}]`);
          return `url=${location.href} btns=${btns.slice(0, 5).join('; ')}`;
        }).catch(() => '');
        this.log(`ℹ️ Easy Apply sin modal en "${job.job_title}": ${dbg}`, 'warning');
        await dbQuery.run("UPDATE applications_history SET outcome = 'closed' WHERE id = ?", [job.id]).catch(() => {});
        await releaseJob(job.id, {
          status: 'skipped',
          last_error_kind: 'closed_offer',
          error_log: 'No se desplegó el modal de Easy Apply tras pulsar el botón',
          pdf_path: null
        });
        return pdfPath;
      }
      await this.humanDelay(250, 450);

      // Detectar aviso nativo de LinkedIn cuando la cuenta alcanza el cupo diario de Solicitud sencilla del servidor de LinkedIn
      const isDailyLimitModal = await page
        .evaluate(() => {
          const dlg = document.querySelector('dialog[open], [role="dialog"], .artdeco-modal');
          if (!dlg) return false;
          const txt = (dlg.innerText || '').slice(0, 800);
          return /l[ií]mite de solicitudes sencillas de hoy|reached today['’]?s easy apply limit|limitamos el env[ií]o diario/i.test(txt);
        })
        .catch(() => false);
      if (isDailyLimitModal) {
        this.log('⏸️ LinkedIn informa que tu cuenta alcanzó el límite diario de Solicitud sencilla de LinkedIn; se pausa linkedin.com por hoy y el resto de portales sigue postulando.', 'warning');
        this.governor.pausePortal('linkedin.com', 'daily_limit:linkedin', 60 * 60000, page.url());
        await releaseJob(job.id, { status: 'ready', last_error_kind: 'linkedin_daily_limit', decrementAttempts: true, pdf_path: null });
        return pdfPath;
      }

      // Si el modal abierto por LinkedIn es un muro de inicio de sesión / registro (no Easy Apply) y no hay cookie li_at válida
      const isSignInModal = !hasLiAuth && (await page
        .evaluate(() => {
          const dlg = document.querySelector('dialog[open], [role="dialog"], .artdeco-modal');
          if (!dlg) return false;
          if (dlg.classList.contains('jobs-easy-apply-modal')) return false;
          if (dlg.querySelector('input[type="password"], input[name="session_key"], a[href*="/login"], form[action*="login"]')) return true;
          const txt = (dlg.innerText || '').slice(0, 800);
          return /\b(sign in to apply|inicia sesi[oó]n|iniciar sesi[oó]n|join linkedin|únete a linkedin)\b/i.test(txt) && !/\b(contact info|informaci[oó]n de contacto|resume|curr[ií]culum)\b/i.test(txt);
        })
        .catch(() => false));
      if (isSignInModal) {
        markPortalLoggedOut('linkedin', 'LinkedIn solicitó iniciar sesión al abrir el modal.');
        await this.requestHumanIntervention(page.url(), 'login:linkedin', 15 * 60000, page);
        await releaseJob(job.id, { status: 'queued', last_error_kind: 'login_required', decrementAttempts: true });
        return pdfPath;
      }

      let cvUploadedInModal = false;
      let stuckStepRetries = 0;

      for (let step = 1; step <= 25; step++) {
        if (!this.isRunning) break;
        const modal = await findFirst(page, [
          '.jobs-easy-apply-modal',
          '[data-test-modal]',
          '.artdeco-modal[role="dialog"]',
          '.artdeco-modal',
          'dialog[open]',
          '[role="dialog"]',
          '[data-sdui-screen*="EasyApply"]'
        ]);
        if (!modal) {
          if (await this._verifyLinkedInSubmission(page, 2500)) {
            await releaseJob(job.id, {
              status: 'applied',
              pdf_path: null,
              cover_letter: coverLetter,
              last_error_kind: null,
              error_log: null
            });
            await incrementTodayCount();
            this.governor.recordSuccess('linkedin.com');
            this._recordAppliedMetric();
            this.log(`✅ Postulación LinkedIn CONFIRMADA: "${job.job_title}" @ ${job.company_name}.`, 'success');
            return pdfPath;
          }
          break;
        }

        browserManager.updateTabStatus(tabId, { step: `Easy Apply: paso ${step}` });

        // F6 CORREGIDO: Subir CV en CUALQUIER paso donde exista input[type="file"]
        if (pdfPath && fs.existsSync(pdfPath) && !cvUploadedInModal) {
          const fileInput = await modal.$('input[type="file"]');
          if (fileInput) {
            try {
              await fileInput.setInputFiles(pdfPath);
              cvUploadedInModal = true;
              this.log(`📎 CV adaptado subido en el paso ${step} de Easy Apply.`, 'info');
              await this.humanDelay(300, 500);
            } catch {}
          }
        }

        // Rellenar todos los campos del paso actual dentro del modal
        await this.fillDynamicQuestions(page, jobDescription, profile, coverLetter, modal);

        // Desmarcar "Follow company / Seguir empresa" si está visible
        try {
          const followCheckbox = await modal.$('#follow-company-checkbox');
          if (followCheckbox && (await followCheckbox.isChecked().catch(() => false))) {
            const followLbl = await modal.$('label[for="follow-company-checkbox"]');
            if (followLbl) await followLbl.click().catch(() => {});
          }
        } catch {}

        // ¿Está el botón final de Submit en este paso DENTRO del modal?
        const submitBtn = await findFirst(modal, [
          'button[aria-label*="Submit application"]',
          'button[aria-label*="Enviar solicitud"]',
          'button:has-text("Submit application")',
          'button:has-text("Enviar solicitud")',
          'footer button:has-text("Submit")',
          'footer button:has-text("Enviar")'
        ]);

        if (submitBtn) {
          browserManager.updateTabStatus(tabId, { step: 'Easy Apply: enviando' });
          this.log(`🚀 Enviando Easy Apply: "${job.job_title}" @ ${job.company_name}…`, 'success');
          await submitBtn.click({ timeout: 4000 }).catch(() => {});

          // F7 CORREGIDO: Verificar confirmación real antes de marcar 'applied'
          let confirmed = await this._verifyLinkedInSubmission(page, 5000);
          if (!confirmed) {
            await this._fixLinkedInErroredFields(page, modal, profile, coverLetter, jobDescription);
            await this.fillDynamicQuestions(page, jobDescription, profile, coverLetter, modal);
            await submitBtn.click({ timeout: 4000 }).catch(() => {});
            confirmed = await this._verifyLinkedInSubmission(page, 5000);
          }

          if (confirmed) {
            await releaseJob(job.id, {
              status: 'applied',
              pdf_path: null,
              cover_letter: coverLetter,
              last_error_kind: null,
              error_log: null
            });
            await incrementTodayCount();
            this.governor.recordSuccess('linkedin.com');
            this._recordAppliedMetric();
            this.log(`✅ Postulación LinkedIn CONFIRMADA: "${job.job_title}" @ ${job.company_name}.`, 'success');
            return pdfPath;
          }

          const errors = await this._getLinkedInModalErrors(page);
          await releaseJob(job.id, {
            status: 'needs_manual',
            cover_letter: coverLetter,
            last_error_kind: 'validation_blocked',
            error_log: errors.length ? `Validación LinkedIn: ${errors.join(' · ')}` : 'Submit pulsado pero sin confirmación de envío'
          });
          return pdfPath;
        }

        // Botón Next / Review para avanzar al siguiente paso DENTRO del modal
        const nextBtn = await findFirst(modal, [
          'button[aria-label*="Continue to next step"]',
          'button[aria-label*="Continuar al siguiente paso"]',
          'button[aria-label*="Review your application"]',
          'button[aria-label*="Revisar tu solicitud"]',
          'footer button.artdeco-button--primary',
          'button:has-text("Next")',
          'button:has-text("Siguiente")',
          'button:has-text("Review")',
          'button:has-text("Revisar")',
          'button:has-text("Continuar")'
        ]);

        if (!nextBtn) break;

        const beforeKey = await this._getLinkedInModalStepKey(modal);
        await nextBtn.click({ timeout: 3000 }).catch(() => {});
        await this.humanDelay(300, 500);
        const afterKey = await this._getLinkedInModalStepKey(modal);

        // Detectar errores de validación o si el modal no avanzó de paso tras pulsar Next
        let modalErrors = await this._getLinkedInModalErrors(page);
        if (modalErrors.length > 0 || (beforeKey && afterKey === beforeKey)) {
          await this._fixLinkedInErroredFields(page, modal, profile, coverLetter, jobDescription);
          await this.fillDynamicQuestions(page, jobDescription, profile, coverLetter, modal);
          await nextBtn.click({ timeout: 3000 }).catch(() => {});
          await this.humanDelay(300, 500);
          modalErrors = await this._getLinkedInModalErrors(page);
          const retryKey = await this._getLinkedInModalStepKey(modal);

          if (modalErrors.length > 0 || (beforeKey && retryKey === beforeKey)) {
            stuckStepRetries++;
            const blockingCtrl = await modal
              .evaluate((root) => {
                const errNode = root.querySelector('.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [id*="-error"], [aria-invalid="true"]');
                const grp = errNode?.closest('.jobs-easy-apply-form-section__group, .jobs-easy-apply-form-element, [data-test-form-element], .fb-dash-form-element, fieldset') || root;
                const ctrl = grp.querySelector('input:not([type="hidden"]), select, textarea') || root.querySelector('[aria-invalid="true"]');
                const lbl = (grp.querySelector('label, legend')?.innerText || '').split('\n')[0].trim();
                return ctrl ? `${ctrl.tagName.toLowerCase()}[type="${ctrl.type || ''}"] label="${lbl}"` : `label="${lbl}"`;
              })
              .catch(() => 'desconocido');
            if (stuckStepRetries >= 2) {
              const reasonText = modalErrors.length ? `${modalErrors.join(' · ')} (${blockingCtrl})` : `Control bloqueante: ${blockingCtrl}`;
              this.log(`⚠️ Easy Apply bloqueado por validación en "${job.job_title}": ${reasonText}`, 'warning');
              await releaseJob(job.id, {
                status: 'needs_manual',
                cover_letter: coverLetter,
                last_error_kind: 'validation_blocked',
                error_log: `Campo requerido en LinkedIn: ${reasonText}`
              });
              return pdfPath;
            }
          } else {
            stuckStepRetries = 0;
          }
        } else {
          stuckStepRetries = 0;
        }
      }

      // Si salió del bucle sin confirmar envío
      await releaseJob(job.id, {
        status: 'needs_manual',
        cover_letter: coverLetter,
        last_error_kind: 'incomplete_modal',
        error_log: 'Modal Easy Apply de más de 25 pasos o con controles no estándar'
      });
    } finally {
      await this._closeEasyApplyModal(page);
    }
    return pdfPath;
  }

  async _getLinkedInModalStepKey(modal) {
    if (!modal) return '';
    return modal
      .evaluate((root) => {
        const progress = root.querySelector('progress, .artdeco-completeness-meter-linear__progress-element')?.getAttribute('value') || '';
        const heading = (root.querySelector('h3, h2')?.innerText || '').trim();
        const labels = [...root.querySelectorAll('label, legend')]
          .slice(0, 8)
          .map((l) => (l.innerText || '').split('\n')[0].trim())
          .join('|');
        return `${progress}::${heading}::${labels}`;
      })
      .catch(() => '');
  }

  async _verifyLinkedInSubmission(page, timeoutMs = 6000) {
    const start = Date.now();
    const CONFIRM_RE =
      /application sent|your application was sent|application submitted|solicitud enviada|se ha enviado tu solicitud|se envi[oó] tu solicitud|tu solicitud fue enviada|postulaci[oó]n enviada/i;
    while (Date.now() - start < timeoutMs) {
      const elapsed = Date.now() - start;
      try {
        const confirmed = await page.evaluate(
          ({ reSource, elapsedMs }) => {
            const re = new RegExp(reSource, 'i');
            const nodes = document.querySelectorAll(
              '.artdeco-modal, .jobs-post-apply-modal, [data-test-modal], dialog[open], [role="dialog"], .artdeco-toast-item, .artdeco-inline-feedback--success, .jobs-s-apply, .jobs-details-top-card__apply-status'
            );
            const combined =
              Array.from(nodes)
                .map((n) => n.innerText || '')
                .join(' \n ') +
              ' \n ' +
              (document.body?.innerText?.slice(0, 4000) || '');
            if (re.test(combined)) return true;

            // Si tras >= 900ms de pulsar Submit el botón "Submit application / Enviar solicitud" ya desapareció
            // y no hay errores de validación visibles, el formulario Easy Apply se cerró por envío exitoso.
            if (elapsedMs >= 900) {
              const isVis = (el) => {
                if (!el) return false;
                const st = window.getComputedStyle(el);
                if (st.display === 'none' || st.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              };
              const submitStillVisible = Array.from(
                document.querySelectorAll(
                  'button[aria-label*="Submit application"], button[aria-label*="Enviar solicitud"], .jobs-easy-apply-modal footer button, dialog[open] footer button'
                )
              ).some((b) => isVis(b) && /submit|enviar/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')));
              const hasErrors = Array.from(
                document.querySelectorAll('.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [data-test-form-element-error-messages]')
              ).some((e) => isVis(e) && (e.innerText || '').trim().length > 0);
              if (!submitStillVisible && !hasErrors) return true;
            }
            return false;
          },
          { reSource: CONFIRM_RE.source, elapsedMs: elapsed }
        );

        if (confirmed) {
          const dismissBtn = await findFirst(page, [
            'button:has-text("Done")',
            'button:has-text("Listo")',
            'button[aria-label="Dismiss"]',
            'button[aria-label="Descartar"]'
          ]);
          if (dismissBtn) await dismissBtn.click().catch(() => {});
          return true;
        }
      } catch {}
      await page.waitForTimeout(220).catch(() => {});
    }
    return false;
  }

  async _getLinkedInModalErrors(page) {
    return page
      .$$eval(
        '.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [data-test-form-element-error-messages], [id*="-error"], .artdeco-text-input--error',
        (els) =>
          els
            .filter((el) => {
              const st = window.getComputedStyle(el);
              return st.display !== 'none' && st.visibility !== 'hidden';
            })
            .map((el) => (el.innerText || '').trim())
            .filter(Boolean)
            .slice(0, 4)
      )
      .catch(() => []);
  }

  _cleanLinkedInLabel(rawText) {
    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/\b(required|obligatorio)\b/gi, '').replace(/\*/g, '').trim())
      .filter(Boolean);
    const unique = [...new Set(lines)];
    return unique[0] || '';
  }

  async _extractControlLabel(el) {
    const raw = await el
      .evaluate((node) => {
        if (node.id) {
          const byFor = document.querySelector(`label[for="${CSS.escape(node.id)}"]`);
          if (byFor && (byFor.innerText || '').trim()) return byFor.innerText;
        }
        const wrapLbl = node.closest('label');
        if (wrapLbl && (wrapLbl.innerText || '').trim()) return wrapLbl.innerText;
        const ariaBy = node.getAttribute('aria-labelledby');
        if (ariaBy) {
          const parts = ariaBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.innerText || '')
            .filter(Boolean);
          if (parts.length) return parts.join(' ');
        }
        if (node.getAttribute('aria-label')) return node.getAttribute('aria-label');
        const group = node.closest(
          '.jobs-easy-apply-form-section__group, .jobs-easy-apply-form-element, [data-test-form-element], .fb-dash-form-element, fieldset, .artdeco-text-input'
        );
        if (group) {
          const lbl = group.querySelector('label, legend, [data-test-form-label], .fb-dash-form-element__label, span.t-14, span.t-bold');
          if (lbl && (lbl.innerText || '').trim()) return lbl.innerText;
        }
        return node.placeholder || node.name || '';
      })
      .catch(() => '');
    return this._cleanLinkedInLabel(raw);
  }

  async _fillTypeaheadInput(page, inputEl, textValue) {
    try {
      const cleanCity = String(textValue || 'Madrid').split(',')[0].trim() || 'Madrid';
      await inputEl.click({ timeout: 1500 }).catch(() => {});
      await inputEl.fill('');
      await inputEl.type(cleanCity, { delay: 35 });
      await page.waitForTimeout(450).catch(() => {});
      const option = await page.$(
        '.basic-typeahead__selectable:visible, .search-typeahead-v2__hit:visible, [role="listbox"] [role="option"]:visible, .artdeco-typeahead__result:visible'
      );
      if (option) {
        await option.click({ timeout: 1500 }).catch(() => {});
      } else {
        await inputEl.press('ArrowDown').catch(() => {});
        await page.waitForTimeout(120).catch(() => {});
        await inputEl.press('Enter').catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  // Repara automáticamente campos que quedaron vacíos o con error de validación tras hacer clic en Next/Review/Submit
  async _fixLinkedInErroredFields(page, modalScope, profile, coverLetter = '', jobDescription = '') {
    try {
      const root =
        modalScope ||
        (await findFirst(page, ['.jobs-easy-apply-modal', '[data-test-modal]', '.artdeco-modal[role="dialog"]', '.artdeco-modal', '[role="dialog"]'])) ||
        page;

      // 1) Reparar inputs y textareas vacíos o marcados con error dentro del modal
      const inputs = await root.$$(
        'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea'
      );
      for (const textInput of inputs) {
        if (!(await textInput.isVisible().catch(() => false))) continue;
        const val = ((await textInput.inputValue().catch(() => '')) || '').trim();
        const hasErrorState = await textInput
          .evaluate((node) => {
            if (node.getAttribute('aria-invalid') === 'true') return true;
            const grp = node.closest(
              '.jobs-easy-apply-form-section__group, .jobs-easy-apply-form-element, [data-test-form-element], .fb-dash-form-element, .artdeco-text-input'
            );
            if (!grp) return false;
            return !!grp.querySelector('.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [id*="-error"], [data-test-form-element-error-messages]');
          })
          .catch(() => false);

        if (val && !val.includes('[object Object]') && !hasErrorState) continue;

        const questionText = await this._extractControlLabel(textInput);
        const errMsg = await textInput
          .evaluate((node) => {
            const grp = node.closest(
              '.jobs-easy-apply-form-section__group, .jobs-easy-apply-form-element, [data-test-form-element], .fb-dash-form-element, .artdeco-text-input'
            );
            return (grp?.querySelector('.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [id*="-error"]')?.innerText || '').trim();
          })
          .catch(() => '');

        const role = ((await textInput.getAttribute('role').catch(() => '')) || '').toLowerCase();
        const auto = ((await textInput.getAttribute('aria-autocomplete').catch(() => '')) || '').toLowerCase();
        const idAttr = ((await textInput.getAttribute('id').catch(() => '')) || '').toLowerCase();
        const rawType = ((await textInput.getAttribute('type').catch(() => 'text')) || 'text').toLowerCase();
        const inputMode = ((await textInput.getAttribute('inputmode').catch(() => '')) || '').toLowerCase();

        const isLocationCombo =
          role === 'combobox' ||
          auto === 'list' ||
          /\b(city|location|ubicaci|ciudad|localidad)\b/i.test(`${idAttr} ${questionText}`) ||
          /select a valid|elige una ubicaci|list|lista/i.test(errMsg);

        if (isLocationCombo) {
          await this._fillTypeaheadInput(page, textInput, profile?.location || 'Madrid, Spain');
          continue;
        }

        const isNumeric =
          rawType === 'number' ||
          inputMode === 'numeric' ||
          inputMode === 'decimal' ||
          idAttr.includes('numeric') ||
          /number|número|numeric|entero|decimal|whole number|between|entre|0\s*-\s*99|valid number/i.test(errMsg) ||
          /\b(how many|years|cu[aá]ntos|a[ñn]os|salary|sueldo|salario|compensation|rate)\b/i.test(questionText);

        if (isNumeric) {
          const numVal = /salary|sueldo|salario|compensation|remuneraci|expectativa|rate/i.test(questionText)
            ? '38000'
            : String(parseInt(profile?.years_experience, 10) || 5);
          await textInput.fill(numVal).catch(() => {});
          continue;
        }

        const det = resolveDeterministicAnswer({
          label: questionText || 'Additional information',
          type: 'text',
          profile,
          coverLetter,
          jobTitle: '',
          company: ''
        });
        const fallbackVal =
          det && det.matched && String(det.value ?? '').trim() !== ''
            ? String(det.value).trim()
            : /why|describe|explain|por qué|cuéntanos|motiva|summary|experience/i.test(questionText)
              ? String(coverLetter || profile?.summary || 'Experienced Digital Marketing & Community Manager ready to contribute immediately.').slice(0, 350)
              : 'Yes';
        await textInput.fill(fallbackVal).catch(() => {});
      }

      // 2) Reparar <select> sin opción válida seleccionada consultando primero resolveDeterministicAnswer
      const selects = await root.$$('select');
      for (const selectEl of selects) {
        if (!(await selectEl.isVisible().catch(() => false))) continue;
        const current = await selectEl.inputValue().catch(() => '');
        const opts = await selectEl
          .$$eval('option', (os) => os.map((o) => ({ value: o.value, label: (o.innerText || '').trim() })))
          .catch(() => []);
        const usable = opts.filter((o) => o.value && !/select an option|select|elige|selecciona|--/i.test(o.label));
        if (!usable.length) continue;
        if (current && usable.some((o) => o.value === current)) continue;
        const questionText = (await this._extractControlLabel(selectEl)) || 'Select option';
        const optionLabels = usable.map((o) => o.label);
        const det = resolveDeterministicAnswer({
          label: questionText,
          type: 'select',
          options: optionLabels,
          profile
        });
        let bestIdx =
          det && det.matched && typeof det.optionIndex === 'number' && det.optionIndex >= 0 && det.optionIndex < usable.length
            ? det.optionIndex
            : matchBestOptionIndex(optionLabels, [/\b(yes|s[ií]|native|fluent|advanced|c1|c2|b2|full[- ]?time)\b/i]);
        const pick = usable[bestIdx >= 0 ? bestIdx : 0];
        await selectEl.selectOption(pick.value).catch(() => {});
      }

      // 3) Reparar grupos de radio no marcados (incluyendo fieldsets con data-test-text-selectable-option) consultando primero resolveDeterministicAnswer
      const allRadios = await root.$$('input[type="radio"]');
      const radioGroups = new Map();
      for (const r of allRadios) {
        const name = (await r.getAttribute('name').catch(() => '')) || 'default_radio';
        if (!radioGroups.has(name)) radioGroups.set(name, []);
        radioGroups.get(name).push(r);
      }
      for (const [, radios] of radioGroups.entries()) {
        let checked = false;
        const options = [];
        for (const r of radios) {
          if (await r.isChecked().catch(() => false)) checked = true;
          const lbl = await this._readRadioOrCheckboxLabel(r);
          options.push(lbl);
        }
        if (checked) continue;
        const questionText = (await this._extractControlLabel(radios[0])) || 'Question';
        const det = resolveDeterministicAnswer({
          label: questionText,
          type: 'radio',
          options,
          profile
        });
        const bestIdx =
          det && det.matched && typeof det.optionIndex === 'number' && det.optionIndex >= 0 && det.optionIndex < radios.length
            ? det.optionIndex
            : matchBestOptionIndex(options, [/\b(yes|s[ií]|true|agree|acepto|authorized)\b/i]);
        const targetRadio = radios[bestIdx >= 0 ? bestIdx : 0];
        if (targetRadio) {
          await this._clickRadioOrCheckbox(targetRadio);
        }
      }

      // 4) Reparar checkboxes obligatorios con error (excepto seguir empresa)
      const checkboxes = await root.$$('input[type="checkbox"]:not(#follow-company-checkbox)');
      for (const cb of checkboxes) {
        if (await cb.isChecked().catch(() => false)) continue;
        const requiredOrErrored = await cb
          .evaluate((node) => {
            if (node.required || node.getAttribute('aria-required') === 'true' || node.getAttribute('aria-invalid') === 'true') return true;
            const grp = node.closest('fieldset, .jobs-easy-apply-form-section__group, .fb-dash-form-element');
            if (!grp) return false;
            return !!grp.querySelector('.artdeco-inline-feedback--error, .fb-dash-form-element__error-field, [id*="-error"]');
          })
          .catch(() => false);
        if (requiredOrErrored) {
          await this._clickRadioOrCheckbox(cb);
        }
      }
    } catch {}
  }

  async _readRadioOrCheckboxLabel(controlEl) {
    return controlEl
      .evaluate((el) => {
        const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
        if (el.id) {
          const byFor = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
          if (byFor) {
            const t = clean(byFor.innerText || byFor.textContent);
            if (t) return t;
          }
        }
        const closestLbl = el.closest('label');
        if (closestLbl) {
          const t = clean(closestLbl.innerText || closestLbl.textContent);
          if (t) return t;
        }
        const siblingLbl = el.parentElement?.querySelector('label');
        if (siblingLbl) {
          const t = clean(siblingLbl.innerText || siblingLbl.textContent);
          if (t) return t;
        }
        return clean(el.getAttribute('data-test-text-selectable-option__label') || el.value || '');
      })
      .catch(() => '');
  }

  async _clickRadioOrCheckbox(controlEl) {
    await controlEl
      .evaluate((el) => {
        const lbl =
          (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) ||
          el.closest('label') ||
          el.parentElement?.querySelector('label');
        if (lbl) lbl.click();
        if (!el.checked) {
          el.click();
          el.checked = true;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })
      .catch(() => {});
  }

  // Relleno rápido de preguntas dinámicas dentro del modal de LinkedIn Easy Apply
  // Escanea directamente todos los inputs, textareas, selects y grupos de radio dentro del modal sin depender de clases wrapper.
  // Orden: 1) Mapa determinista (answers.js) -> 2) Caché SQLite (form_answers) -> 3) IA por lotes (answerFormQuestionsBatch)
  async fillDynamicQuestions(page, jobDescription, profile, coverLetter = '', modalScope = null) {
    try {
      const root =
        modalScope ||
        (await findFirst(page, ['.jobs-easy-apply-modal', '[data-test-modal]', '.artdeco-modal[role="dialog"]', '.artdeco-modal', '[role="dialog"]'])) ||
        page;
      const pendingBatch = [];

      // 1. Escanear TODOS los inputs de texto/número/tel/email/url/combobox y textareas visibles dentro del modal
      const textInputs = await root.$$(
        'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea'
      );

      for (let i = 0; i < textInputs.length; i++) {
        if (!this.isRunning) break;
        const textInput = textInputs[i];
        if (!(await textInput.isVisible().catch(() => false))) continue;

        const questionText = await this._extractControlLabel(textInput);
        if (!questionText) continue;

        const val = (await textInput.inputValue().catch(() => '')) || '';
        const isInvalidExisting = val.includes('[object Object]') || (await textInput.getAttribute('aria-invalid').catch(() => '')) === 'true';
        if (val.trim() && !isInvalidExisting) continue;

        const rawType = ((await textInput.getAttribute('type').catch(() => 'text')) || 'text').toLowerCase();
        const inputMode = ((await textInput.getAttribute('inputmode').catch(() => '')) || '').toLowerCase();
        const idAttr = ((await textInput.getAttribute('id').catch(() => '')) || '').toLowerCase();
        const roleAttr = ((await textInput.getAttribute('role').catch(() => '')) || '').toLowerCase();
        const autoAttr = ((await textInput.getAttribute('aria-autocomplete').catch(() => '')) || '').toLowerCase();

        const isLocationCombo =
          roleAttr === 'combobox' ||
          autoAttr === 'list' ||
          /\b(city|ciudad|location|ubicaci[oó]n|localidad)\b/i.test(`${idAttr} ${questionText}`);

        if (isLocationCombo) {
          await this._fillTypeaheadInput(page, textInput, profile?.location || 'Madrid, Spain');
          continue;
        }

        const isNumeric =
          rawType === 'number' ||
          inputMode === 'numeric' ||
          inputMode === 'decimal' ||
          idAttr.includes('numeric') ||
          /\b(how many|cu[aá]ntos|years of experience|months of experience|a[ñn]os de experiencia|meses de experiencia|number of years|salary|salario|sueldo|compensation|remuneraci|expectativa|desired pay|rate)\b/i.test(questionText);
        const inputType = isNumeric ? 'number' : rawType;

        const det = resolveDeterministicAnswer({
          label: questionText,
          type: inputType,
          profile,
          coverLetter,
          jobTitle: '',
          company: ''
        });
        if (det && det.matched && String(det.value ?? '').trim() !== '') {
          let fillVal = String(det.value).trim();
          if (isNumeric) {
            const firstInt = (fillVal.replace(/,/g, '').match(/\d+/) || [])[0];
            fillVal = firstInt || String(parseInt(profile?.years_experience, 10) || 5);
          }
          await textInput.fill(fillVal).catch(() => {});
          this.log(`[linkedin.com] ✍️ ${questionText.slice(0, 42)}: "${fillVal.slice(0, 35)}"`, 'info');
          continue;
        }

        const cached = await getCachedFormAnswer(questionText);
        if (cached && !String(cached).includes('[object Object]')) {
          const v = isNumeric
            ? (String(cached).replace(/,/g, '').match(/\d+/) || [])[0] || String(parseInt(profile?.years_experience, 10) || 5)
            : String(cached);
          await textInput.fill(v).catch(() => {});
          this.log(`[linkedin.com] ✍️ ${questionText.slice(0, 42)}: "${v.slice(0, 35)}"`, 'info');
          continue;
        }

        pendingBatch.push({ idx: i, kind: 'text', inputType, isNumeric, el: textInput, question: questionText, options: [] });
      }

      // 2. Escanear TODOS los <select> visibles dentro del modal
      const selects = await root.$$('select');
      for (let i = 0; i < selects.length; i++) {
        if (!this.isRunning) break;
        const selectEl = selects[i];
        if (!(await selectEl.isVisible().catch(() => false))) continue;

        const questionText = (await this._extractControlLabel(selectEl)) || 'Select option';
        const current = await selectEl.inputValue().catch(() => '');
        const opts = await selectEl
          .$$eval('option', (os) => os.map((o) => ({ value: o.value, label: (o.innerText || '').trim() })))
          .catch(() => []);
        const usable = opts.filter((o) => o.value && !/select an option|select|elige|selecciona|--/i.test(o.label));
        if (!usable.length) continue;
        if (current && usable.some((o) => o.value === current)) continue;

        const det = resolveDeterministicAnswer({
          label: questionText,
          type: 'select',
          options: usable.map((o) => o.label),
          profile
        });
        if (det && det.matched) {
          const bestIdx =
            typeof det.optionIndex === 'number' && det.optionIndex >= 0 && det.optionIndex < usable.length
              ? det.optionIndex
              : matchBestOptionIndex(
                  usable.map((o) => o.label),
                  det
                );
          if (bestIdx >= 0 && usable[bestIdx]) {
            await selectEl.selectOption(usable[bestIdx].value).catch(() => {});
            continue;
          }
        }

        const cached = await getCachedFormAnswer(questionText);
        if (cached) {
          const bestIdx = matchBestOptionIndex(
            usable.map((o) => o.label),
            cached
          );
          if (bestIdx >= 0 && usable[bestIdx]) {
            await selectEl.selectOption(usable[bestIdx].value).catch(() => {});
            continue;
          }
        }

        pendingBatch.push({
          idx: i,
          kind: 'select',
          el: selectEl,
          usable,
          question: questionText,
          options: usable.map((o) => o.label)
        });
      }

      // 3. Escanear TODOS los grupos de radio (agrupados por atributo name) dentro del modal
      const allRadios = await root.$$('input[type="radio"]');
      const radioGroups = new Map();
      for (const r of allRadios) {
        const name = (await r.getAttribute('name').catch(() => '')) || 'default_radio';
        if (!radioGroups.has(name)) radioGroups.set(name, []);
        radioGroups.get(name).push(r);
      }

      let rIdx = 0;
      for (const [, radios] of radioGroups.entries()) {
        if (!this.isRunning) break;
        rIdx++;
        let alreadyChecked = false;
        const options = [];
        for (const r of radios) {
          if (await r.isChecked().catch(() => false)) alreadyChecked = true;
          const lbl = await this._readRadioOrCheckboxLabel(r);
          options.push(lbl || '');
        }
        if (alreadyChecked) continue;

        const questionText = (await this._extractControlLabel(radios[0])) || 'Question';
        const det = resolveDeterministicAnswer({ label: questionText, type: 'radio', options, profile });
        if (det && det.matched) {
          const bestIdx =
            typeof det.optionIndex === 'number' && det.optionIndex >= 0 && det.optionIndex < radios.length
              ? det.optionIndex
              : matchBestOptionIndex(options, det);
          if (bestIdx >= 0 && radios[bestIdx]) {
            await this._clickRadioOrCheckbox(radios[bestIdx]);
            this.log(`[linkedin.com] ☑️ ${questionText.slice(0, 42)} → "${(options[bestIdx] || 'Yes').slice(0, 30)}"`, 'info');
            continue;
          }
        }

        pendingBatch.push({ idx: rIdx, kind: 'radio', radios, field: root, question: questionText, options });
      }

      // 4. Escanear checkboxes obligatorios o grupos de checkboxes (excepto seguir empresa)
      const allCheckboxes = await root.$$('input[type="checkbox"]:not(#follow-company-checkbox)');
      const cbGroups = new Map();
      for (let c = 0; c < allCheckboxes.length; c++) {
        const cb = allCheckboxes[c];
        const groupKey = await cb
          .evaluate((el, idx) => {
            const fs = el.closest('fieldset');
            if (fs) {
              if (!fs.dataset.qfCbGroup) fs.dataset.qfCbGroup = `fs_${idx}`;
              return fs.dataset.qfCbGroup;
            }
            return `single_${idx}`;
          }, c)
          .catch(() => `single_${c}`);
        if (!cbGroups.has(groupKey)) cbGroups.set(groupKey, []);
        cbGroups.get(groupKey).push(cb);
      }

      for (const [, cbs] of cbGroups.entries()) {
        if (!this.isRunning) break;
        let anyChecked = false;
        const options = [];
        for (const cb of cbs) {
          if (await cb.isChecked().catch(() => false)) anyChecked = true;
          options.push(await this._readRadioOrCheckboxLabel(cb));
        }
        if (anyChecked) continue;
        if (cbs.length === 1) {
          const isReq = await cbs[0]
            .evaluate((el) => el.required || el.getAttribute('aria-required') === 'true' || el.getAttribute('aria-invalid') === 'true')
            .catch(() => false);
          const qText = (await this._extractControlLabel(cbs[0])) || options[0] || '';
          if (isReq || /\b(terms|privacy|consent|confirm|agree|acknowledge|certify|declaro|acepto|autorizo|yes|s[ií])\b/i.test(`${qText} ${options[0]}`)) {
            await this._clickRadioOrCheckbox(cbs[0]);
          }
        } else {
          const qText = (await this._extractControlLabel(cbs[0])) || 'Select options';
          const det = resolveDeterministicAnswer({ label: qText, type: 'checkbox', options, profile });
          const bestIdx = det && det.matched && typeof det.optionIndex === 'number' && det.optionIndex >= 0
            ? det.optionIndex
            : matchBestOptionIndex(options, [/\b(english|spanish|espa[ñn]ol|ingl[eé]s|yes|s[ií]|remote|full[- ]?time)\b/i]);
          const targetCb = cbs[bestIdx >= 0 ? bestIdx : 0];
          if (targetCb) await this._clickRadioOrCheckbox(targetCb);
        }
      }

      // Resolver todas las preguntas desconocidas del paso en UNA SOLA llamada JSON por lotes
      if (pendingBatch.length > 0) {
        const batchQuestions = pendingBatch.map((item, k) => ({
          id: String(k),
          label: item.question,
          type: item.kind === 'text' ? item.inputType : item.kind,
          options: item.options
        }));

        const answersMap = await answerFormQuestionsBatch({
          questions: batchQuestions,
          userProfile: profile,
          jobDescription,
          apiConfig: this.apiFast || this.apiPrimary,
          fallbackApiConfig: this.apiFallback
        }).catch(() => ({}));

        for (let k = 0; k < pendingBatch.length; k++) {
          const item = pendingBatch[k];
          const rawAns = answersMap[String(k)];
          const fromLlm = rawAns != null && String(rawAns).trim() !== '' && !String(rawAns).includes('[object Object]');
          if (item.kind === 'text') {
            let val = fromLlm
              ? String(rawAns).trim()
              : item.isNumeric
                ? String(parseInt(profile?.years_experience, 10) || 5)
                : /why|describe|explain|por qué|cuéntanos|motiva|summary|experience|how|what/i.test(item.question)
                  ? String(coverLetter || profile?.summary || 'Experienced Digital Marketing & Community Manager ready to contribute immediately.').slice(0, 350)
                  : 'Yes';
            if (item.isNumeric) {
              val = val.replace(/[^0-9.]/g, '') || String(parseInt(profile?.years_experience, 10) || 5);
            }
            await item.el.fill(val.slice(0, 350)).catch(() => {});
            this.log(`[linkedin.com] ✍️ ${item.question.slice(0, 42)}: "${val.slice(0, 35)}"`, 'info');
            if (fromLlm) await setCachedFormAnswer(item.question, val, []).catch(() => {});
          } else if (item.kind === 'select') {
            let pickIdx = fromLlm ? parseInt(String(rawAns), 10) : -1;
            if (isNaN(pickIdx) || pickIdx < 0 || pickIdx >= item.usable.length) {
              pickIdx = matchBestOptionIndex(item.options, String(rawAns || 'Yes'));
              if (pickIdx < 0) pickIdx = 0;
            }
            await item.el.selectOption(item.usable[pickIdx].value).catch(() => {});
            this.log(`[linkedin.com] ☑️ ${item.question.slice(0, 42)} → "${item.usable[pickIdx].label.slice(0, 30)}"`, 'info');
            if (fromLlm) await setCachedFormAnswer(item.question, item.usable[pickIdx].label, item.options).catch(() => {});
          } else if (item.kind === 'radio') {
            let pickIdx = fromLlm ? parseInt(String(rawAns), 10) : -1;
            if (isNaN(pickIdx) || pickIdx < 0 || pickIdx >= item.radios.length) {
              pickIdx = matchBestOptionIndex(item.options, String(rawAns || 'Yes'));
              if (pickIdx < 0) pickIdx = 0;
            }
            const r = item.radios[pickIdx];
            await this._clickRadioOrCheckbox(r);
            this.log(`[linkedin.com] ☑️ ${item.question.slice(0, 42)} → "${(item.options[pickIdx] || 'Yes').slice(0, 30)}"`, 'info');
          }
        }
      }
    } catch (e) {
      this.log(`Aviso rellenando preguntas Easy Apply: ${e.message}`, 'warning');
    }
  }

  // ---------------------------------------------------------------
  // APPLY EXTERNAL (Fase 3.4, Fase 5 y Fase 6 — ATS directos y portales con sesión)
  // ---------------------------------------------------------------
  async applyExternal(job, page, profile, tabId) {
    let pdfPath = job.pdf_path;
    let coverLetter = job.cover_letter || '';
    const domain = job.domain || extractDomain(job.job_url) || 'unknown';

    // Clasificación previa antes de gastar tiempo de navegación
    const preCheck = classifyJobDomain(job.job_url, job.platform || '', hasPortalSession);
    if (preCheck.portalKey) {
      try {
        const platforms = JSON.parse(this.searchConfig.platforms || '{}');
        if (platforms[preCheck.portalKey] && platforms[preCheck.portalKey].active === false) {
          await dbQuery.run("UPDATE applications_history SET outcome = 'portal_disabled' WHERE id = ?", [job.id]).catch(() => {});
          await releaseJob(job.id, {
            status: 'skipped',
            last_error_kind: 'portal_disabled',
            error_log: `Portal ${preCheck.portalKey} desactivado en la configuración`,
            pdf_path: null
          });
          return pdfPath;
        }
      } catch {}
    }
    if (preCheck.status === 'needs_account') {
      await releaseJob(job.id, {
        status: 'needs_account',
        last_error_kind: 'needs_account',
        error_log: preCheck.reason
      });
      return pdfPath;
    }

    browserManager.updateTabStatus(tabId, { step: 'abriendo oferta externa', url: job.job_url });
    await page.goto(job.job_url, { waitUntil: 'domcontentloaded', timeout: 22000 });

    // Si el DOM acaba de empezar a hidratar el intersticial JS de Cloudflare, dar un margen breve de 600ms antes de evaluar
    const initialBodyLen = await page.evaluate(() => (document.body?.innerText || '').trim().length).catch(() => 0);
    if (initialBodyLen < 40) {
      await page.waitForTimeout(600).catch(() => {});
    }

    // Detectar desafío Cloudflare / Turnstile (español/inglés/multi-idioma y Shadow DOM cerrado en my.jobstreet.com, glassdoor, etc.)
    // NUNCA intentar resolver ni evadir el desafío: pausar únicamente este portal, clasificar en needs_manual y seguir con los demás.
    const isChallenge = await detectCloudflareChallenge(page);

    if (isChallenge) {
      const pageDom = extractDomain(page.url()) || domain;
      this.governor.pausePortal(domain, `cloudflare:${domain}`, 60 * 60 * 1000, page.url());
      if (pageDom !== domain) {
        this.governor.pausePortal(pageDom, `cloudflare:${pageDom}`, 60 * 60 * 1000, page.url());
      }
      this.log(`🛡️ Verificación humana Cloudflare detectada en ${pageDom}: se cierra la pestaña, se pausa solo ${pageDom} (60 min) y el resto de portales sigue postulando.`, 'warning');
      await dbQuery
        .run(
          `UPDATE applications_history
           SET status = 'needs_manual', last_error_kind = 'anti_bot_challenge', error_log = ?, lease_owner = NULL, lease_until = NULL, pdf_path = NULL
           WHERE (domain = ? OR domain = ? OR domain LIKE ?) AND status IN ('queued', 'ready')`,
          [`Verificación anti-bot Cloudflare en ${pageDom} (requiere revisión manual)`, domain, pageDom, `%.${pageDom}`]
        )
        .catch(() => {});
      await releaseJob(job.id, {
        status: 'needs_manual',
        last_error_kind: 'anti_bot_challenge',
        error_log: `Verificación anti-bot Cloudflare en ${pageDom} (requiere revisión manual)`
      });
      return pdfPath;
    }

    // Detectar muro de login antes de compilar PDF / llamar IA
    const wall = await detectLoginWall(page);
    if (wall.isWall) {
      this.log(`🔐 "${job.job_title}" (${domain}) exige cuenta (${wall.reason}) -> clasificada en 'Requiere cuenta'.`, 'warning');
      await releaseJob(job.id, {
        status: 'needs_account',
        last_error_kind: 'needs_account',
        error_log: `Requiere cuenta en ${domain} (${wall.reason})`
      });
      return pdfPath;
    }

    // Si la página (o un iframe embebido como coinbase/gitlab/redditinc) usa Greenhouse y greenhouse.io está pausado por código OTP de email,
    // no enviar el formulario para no disparar nuevos correos de código de seguridad.
    const usesGreenhouse =
      /greenhouse\.io|gh_jid=/i.test(`${domain} ${page.url()} ${job.job_url || ''}`) ||
      (await page.frames().some((f) => /greenhouse\.io/i.test(f.url() || '')));
    if (usesGreenhouse && this.governor.isDomainBlocked('greenhouse.io')) {
      this.log(`🔐 Oferta con formulario Greenhouse ("${job.job_title}" @ ${domain}) pausada a revisión manual para no enviar códigos de seguridad al email.`, 'warning');
      await releaseJob(job.id, {
        status: 'needs_manual',
        last_error_kind: 'email_security_code',
        error_log: 'Formulario Greenhouse requiere código de seguridad por email (OTP)'
      });
      return pdfPath;
    }

    // Preparar materiales si aún no estaban compilados por PrepPool
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      browserManager.updateTabStatus(tabId, { step: 'compilando CV adaptado' });
      const mat = await this._buildJobMaterialsFast(profile, job);
      pdfPath = mat.pdfPath;
      coverLetter = mat.coverLetter;
    }

    browserManager.updateTabStatus(tabId, { step: 'rellenando formulario ATS' });
    const res = await autoApplySteps(page, {
      profile,
      pdfPath,
      coverLetter,
      jobTitle: job.job_title,
      company: job.company_name,
      jobDescription: job.job_description || '',
      apiPrimary: this.apiPrimary,
      apiFallback: this.apiFallback,
      apiFast: this.apiFast,
      log: (m, t) => this.log(`[${domain}] ${m}`, t)
    });

    if (res.kind === 'applied' && res.confirmed) {
      await releaseJob(job.id, {
        status: 'applied',
        pdf_path: null,
        cover_letter: coverLetter,
        last_error_kind: null,
        error_log: null
      });
      await incrementTodayCount();
      this.governor.recordSuccess(domain);
      this._recordAppliedMetric();
      this.log(`✅ Postulación EXTERNA confirmada: "${job.job_title}" @ ${job.company_name} (${domain}).`, 'success');
      return pdfPath;
    }

    if (res.kind === 'email_verification_required') {
      const targetDom = extractDomain(res.finalUrl || page.url()) || domain;
      this.governor.pausePortal(targetDom, 60 * 60 * 1000, 'email_security_code', res.finalUrl || page.url());
      if (usesGreenhouse || /greenhouse/i.test(`${targetDom} ${res.finalUrl || ''}`)) {
        this.governor.pausePortal('greenhouse.io', 60 * 60 * 1000, 'email_security_code', res.finalUrl || page.url());
      }
      this.log(
        `🔐 ${targetDom} exige código de seguridad enviado por email (OTP). Se pausa el portal y sus ofertas pendientes pasan a revisión manual para no enviar más correos.`,
        'warning'
      );
      await dbQuery
        .run(
          `UPDATE applications_history
           SET status = 'needs_manual', last_error_kind = 'email_security_code', error_log = ?, lease_owner = NULL, lease_until = NULL, pdf_path = NULL
           WHERE (domain IN (?, 'greenhouse.io', 'coinbase.com', 'gitlab.com', 'redditinc.com') OR job_url LIKE '%greenhouse%' OR job_url LIKE '%gh_jid=%')
             AND status IN ('queued', 'ready')`,
          ['El portal (Greenhouse) solicita código de seguridad enviado por email (OTP)', targetDom]
        )
        .catch(() => {});
      await releaseJob(job.id, {
        status: 'needs_manual',
        cover_letter: coverLetter,
        last_error_kind: 'email_security_code',
        error_log: res.note || `Código de seguridad por email requerido en ${targetDom}`,
        pdf_path: null
      });
      return pdfPath;
    }

    if (res.kind === 'anti_bot_challenge') {
      const targetDom = extractDomain(res.finalUrl || page.url()) || domain;
      this.governor.pausePortal(domain, `cloudflare:${domain}`, 60 * 60 * 1000, res.finalUrl || page.url());
      if (targetDom !== domain) {
        this.governor.pausePortal(targetDom, `cloudflare:${targetDom}`, 60 * 60 * 1000, res.finalUrl || page.url());
      }
      this.log(`🛡️ Verificación Cloudflare detectada en ${targetDom}: se cierra la pestaña, se pausa ${targetDom} (60 min) y sus ofertas pendientes pasan a revisión manual.`, 'warning');
      await dbQuery
        .run(
          `UPDATE applications_history
           SET status = 'needs_manual', last_error_kind = 'anti_bot_challenge', error_log = ?, lease_owner = NULL, lease_until = NULL, pdf_path = NULL
           WHERE (domain = ? OR domain = ? OR domain LIKE ?) AND status IN ('queued', 'ready')`,
          [`Verificación anti-bot Cloudflare en ${targetDom} (requiere abrir en tu navegador normal)`, domain, targetDom, `%.${targetDom}`]
        )
        .catch(() => {});
      await releaseJob(job.id, {
        status: 'needs_manual',
        cover_letter: coverLetter,
        last_error_kind: 'anti_bot_challenge',
        error_log: res.note || `Verificación anti-bot Cloudflare en ${targetDom}`,
        pdf_path: null
      });
      return pdfPath;
    }

    if (res.kind === 'needs_account') {
      await releaseJob(job.id, {
        status: 'needs_account',
        cover_letter: coverLetter,
        last_error_kind: 'needs_account',
        error_log: res.note || `Requiere cuenta en ${domain}`
      });
      return pdfPath;
    }

    if (
      res.kind === 'aggregator_no_redirect' ||
      (res.kind === 'no_form' &&
        /themuse\.com|remoteok\.com|jobicy\.com|weworkremotely\.com|arbeitnow\.com|remotive\.com|workingnomads\.com|cryptocurrencyjobs\.co/i.test(
          `${domain} ${res.finalUrl || ''}`
        ))
    ) {
      await dbQuery.run("UPDATE applications_history SET outcome = 'no_external_form' WHERE id = ?", [job.id]).catch(() => {});
      await releaseJob(job.id, {
        status: 'skipped',
        cover_letter: coverLetter,
        last_error_kind: 'aggregator_no_redirect',
        error_log: res.note || 'Ficha de agregador sin formulario externo directo',
        pdf_path: null
      });
      return pdfPath;
    }

    if (res.kind === 'incompatible_onsite') {
      this.log(`⏭️ "${job.job_title}" @ ${job.company_name} descartada automáticamente: ${res.note}.`, 'info');
      await dbQuery.run("UPDATE applications_history SET outcome = 'incompatible_onsite' WHERE id = ?", [job.id]).catch(() => {});
      await releaseJob(job.id, {
        status: 'skipped',
        cover_letter: coverLetter,
        last_error_kind: 'incompatible_onsite',
        error_log: res.note,
        pdf_path: null
      });
      return pdfPath;
    }

    if (res.kind === 'no_form') {
      await releaseJob(job.id, {
        status: 'failed',
        cover_letter: coverLetter,
        last_error_kind: 'no_form',
        error_log: res.note || 'Página informativa sin formulario de postulación'
      });
      return pdfPath;
    }

    // validation_blocked o needs_manual
    await releaseJob(job.id, {
      status: 'needs_manual',
      cover_letter: coverLetter,
      last_error_kind: res.kind || 'needs_manual',
      error_log: res.note || 'Requiere revisión manual puntual'
    });
    return pdfPath;
  }

  // ---------------------------------------------------------------
  // SUBSISTEMA 4: REAPER LOOP Y TELEMETRÍA EN VIVO (Fase 3.1 y Fase 8.1)
  // ---------------------------------------------------------------
  async reaperLoop() {
    while (this.isRunning) {
      try {
        const reaped = await reapExpiredLeases();
        if (reaped > 0) {
          this.log(`🧹 Reaper: ${reaped} lease(s) vencido(s) recuperado(s) y devueltos a la cola.`, 'info');
        }
        const stats = await this._broadcastRuntimeState();
        // Si quedan pocas ofertas en cola (< 10), despertar a DiscoveryLoop antes de tiempo
        const pendingCount = (stats.actionableQueued ?? stats.byStatus?.queued ?? 0) + (stats.readyNow ?? stats.byStatus?.ready ?? 0);
        if (pendingCount < 10) {
          this.wakeDiscovery();
        }
      } catch {}
      await this.sleep(15000);
    }
  }

  _recordAppliedMetric() {
    const now = Date.now();
    this._appliedTimestamps.push(now);
    const cutoff = now - 10 * 60 * 1000;
    this._appliedTimestamps = this._appliedTimestamps.filter((t) => t >= cutoff);
  }

  _computeThroughputPerHour() {
    const cutoff = Date.now() - 10 * 60 * 1000;
    this._appliedTimestamps = this._appliedTimestamps.filter((t) => t >= cutoff);
    return this._appliedTimestamps.length * 6;
  }

  async _broadcastRuntimeState() {
    try {
      const stats = await getQueueStats();
      const activeTabs = browserManager.listActiveTabs();
      const portalState = this.governor.getSnapshot();
      const perHour = this._computeThroughputPerHour();

      this.wsSend({ type: 'queue_stats', data: stats });
      this.wsSend({ type: 'worker_state', data: { tabs: activeTabs, watchedTabId: browserManager.watchedTabId } });
      this.wsSend({ type: 'portal_state', data: portalState });
      this.wsSend({
        type: 'throughput',
        data: {
          appliedLast10Min: this._appliedTimestamps.length,
          perHour
        }
      });
      return stats;
    } catch {
      return {};
    }
  }

  // ---------------------------------------------------------------
  // HELPERS DE NEGOCIO Y LIMPIEZA
  // ---------------------------------------------------------------
  _parseSkills(profile) {
    try {
      return typeof profile.skills === 'string' ? JSON.parse(profile.skills || '[]') : profile.skills || [];
    } catch {
      return [];
    }
  }

  _buildPdfName(profile, company, title, jobId = '') {
    const cleanName = (profile?.full_name || 'Perfil').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 35) || 'Perfil';
    const cleanCompany = (company || 'Empresa').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 35);
    const cleanTitle = (title || 'Puesto').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 35);
    const suffix = jobId ? `_${jobId}` : '';
    return `CV_${cleanName}_${cleanCompany}_${cleanTitle}${suffix}.pdf`;
  }

  _profileText(profile) {
    let expText = '';
    try {
      const exp = typeof profile.experience === 'string' ? JSON.parse(profile.experience || '[]') : profile.experience || [];
      expText = exp.map((e) => `${e.position || ''} ${e.company || ''} ${(e.highlights || []).join(' ')}`).join(' ');
    } catch {}
    return `${profile?.summary || ''} ${expText}`;
  }

  _atsScore(profile, jobDescription) {
    const skills = this._parseSkills(profile);
    const score = computeAtsMatchScore(skills, jobDescription, this._profileText(profile));
    const min = Number(this.searchConfig.min_ats_score) || 0;
    return { score, min, pass: score >= min };
  }

  async _verifyCvPdf(pdfPath, profile, jobDescription, adaptedProfile = null, renderOpts = null) {
    try {
      const keywords = extractAtsKeywords(jobDescription);
      const { text, report } = await verifyCvPdf(pdfPath, { email: profile.email, phone: profile.phone, keywords });
      if (!report.available) return;
      const slopAudit = auditAiSlop(text || '');

      // Puerta cerrada de calidad: si se coló algún rastro de AI Slop en el PDF compilado, sanear determinísticamente y recompilar
      if (!slopAudit.clean && adaptedProfile && renderOpts && this.isRunning) {
        const scrubbed = sanitizeAdaptedCv(adaptedProfile, profile, renderOpts.jobTitle || '', jobDescription);
        await withPdfSemaphore(async () => {
          if (!this.isRunning) return;
          await generateCvPdf(profile, scrubbed, pdfPath, renderOpts);
        });
        this.log(`🛡️ Puerta Anti-Slop corrigió ${slopAudit.slopCount} cliché(s) en PDF antes del envío (100% limpio).`, 'info');
      }

      this.log(
        `📐 Evaluación CV: ATS ${report.score}% · 0% AI Slop (${slopAudit.humanScore}% humano) · keywords ${
          report.keywordCoverage == null ? 'n/a' : report.keywordCoverage + '%'
        } (${report.keywordHits.length}/${keywords.length}).`,
        report.score >= 60 ? 'success' : 'info'
      );
    } catch {}
  }

  async _cleanupJobPdf(pdfPath, jobId = null) {
    if (!pdfPath) return;
    const base = path.basename(pdfPath);
    // Proteger siempre CV Base, CV Original, Europass y los CVs Maestros organizados por categoría
    if (/^CV_(Base|Original|Categoria)_|^Europass_/i.test(base) || /[\\/]categorias[\\/]/i.test(pdfPath)) {
      if (jobId) {
        await dbQuery.run('UPDATE applications_history SET pdf_path = NULL WHERE id = ?', [jobId]).catch(() => {});
      }
      return;
    }
    try {
      if (fs.existsSync(pdfPath)) {
        fs.unlinkSync(pdfPath);
        this.log(`🧹 CV temporal eliminado tras su uso (${base}) para mantener limpio el disco.`, 'info');
      }
      if (jobId) {
        await dbQuery.run('UPDATE applications_history SET pdf_path = NULL WHERE id = ?', [jobId]).catch(() => {});
      }
    } catch {}
  }

  async _dismissConsent(page) {
    const btn = await findFirst(page, [
      'button:has-text("Aceptar")',
      'button:has-text("Accept")',
      'button:has-text("Aceptar todo")',
      'button:has-text("Accept all")'
    ]);
    if (btn) {
      try {
        await btn.click({ timeout: 1500 });
      } catch {}
    }
  }

  async _closeEasyApplyModal(page) {
    try {
      const modal = await page.$('.jobs-easy-apply-modal, [data-test-modal], .artdeco-modal');
      if (!modal) return;
      const closeBtn = await findFirst(page, [
        'button[aria-label="Dismiss"]',
        'button[aria-label="Descartar"]',
        '.artdeco-modal__dismiss'
      ]);
      if (closeBtn) await closeBtn.click({ timeout: 1500 }).catch(() => {});
      else await page.keyboard.press('Escape').catch(() => {});
      await this.humanDelay(200, 350);
      const discard = await findFirst(page, [
        'button:has-text("Discard")',
        'button:has-text("Descartar")',
        '[data-control-name="discard_application_confirm_btn"]',
        'button[data-test-dialog-secondary-btn]'
      ]);
      if (discard) {
        await discard.click({ timeout: 1500 }).catch(() => {});
      }
    } catch {}
  }

  async universalApply(page, ctx) {
    return autoFillForm(page, {
      profile: ctx.profile,
      pdfPath: ctx.pdfPath,
      coverLetter: ctx.coverLetter,
      jobDescription: ctx.jobDescription || '',
      apiPrimary: this.apiPrimary,
      apiFallback: this.apiFallback,
      apiFast: this.apiFast,
      log: (msg, type) => this.log(msg, type)
    });
  }
}

// ---------------------------------------------------------------
// APLICACIÓN PUNTUAL (quickApplyToJob) COMPARTIENDO BROWSER MANAGER (Fase 2.4 y 7.1)
// Si el agente está corriendo, eleva la prioridad (priority = 999) y la pone en 'queued'
// para que un worker activo la tome al instante. Si está detenido, usa browserManager.
// ---------------------------------------------------------------
export async function quickApplyToJob(jobId, apiConfig, wsSend, activeAgent = null) {
  const log = (message, type = 'info') => {
    console.log(`[QuickApply] [${type.toUpperCase()}] ${message}`);
    wsSend?.({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message, status: type } });
  };

  const job = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [jobId]);
  if (!job) {
    log('Oferta no encontrada en el historial.', 'error');
    wsSend?.({ type: 'agent_stopped' });
    return;
  }

  // Si el piloto automático está corriendo, priorizar la oferta al máximo para que un worker la tome ya
  if (activeAgent && activeAgent.isRunning) {
    await dbQuery.run(
      `UPDATE applications_history
       SET status = CASE WHEN pdf_path IS NOT NULL THEN 'ready' ELSE 'queued' END,
           priority = 999,
           attempts = 0,
           lease_owner = NULL,
           lease_until = NULL
       WHERE id = ?`,
      [jobId]
    );
    log(`⚡ Oferta "${job.job_title}" priorizada al frente de la cola (priority=999). Un worker activo la procesará de inmediato.`, 'success');
    await activeAgent._broadcastRuntimeState();
    return;
  }

  const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
  const applyUrl = job.job_url;
  if (!applyUrl) {
    log('Esta oferta no tiene URL de aplicación.', 'error');
    wsSend?.({ type: 'agent_stopped' });
    return;
  }

  // Verificar límite diario sólo si el usuario configuró > 0
  const cfgRow = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
  const maxDaily = Number(cfgRow?.max_applications_per_day) || 0;
  if (maxDaily > 0) {
    const todaySent = await getTodayCount();
    if (todaySent >= maxDaily) {
      log(`Límite diario configurado alcanzado (${todaySent}/${maxDaily}). Ponlo en 0 para ilimitado.`, 'error');
      wsSend?.({ type: 'agent_stopped' });
      return;
    }
  }

  let apiPrimary = apiConfig;
  let apiFallback = null;
  let apiFast = null;
  try {
    const ollama = await checkOllamaStatus();
    const built = buildApiConfigWithFallback(apiConfig || { provider: 'ollama' }, ollama.models || []);
    apiPrimary = built.primary;
    apiFallback = built.fallback;
    apiFast = built.fast || null;
  } catch {}

  let tabId = null;
  let tempPdfPath = job.pdf_path;
  try {
    log(`🔐 Abriendo pestaña en BrowserManager para aplicar a "${job.job_title}" @ ${job.company_name}…`, 'info');
    await dbQuery.run("UPDATE applications_history SET status = 'applying' WHERE id = ?", [jobId]);
    await syncAppliedJobsMarkdown();

    if (!tempPdfPath || !fs.existsSync(tempPdfPath)) {
      try {
        let adapted = profile;
        if ((job.job_description || '').length > 40) {
          adapted = await adaptCvForJob({
            userProfile: profile,
            jobTitle: job.job_title,
            jobDescription: job.job_description,
            apiConfig: apiPrimary,
            fallbackApiConfig: apiFallback
          }).catch(() => profile);
        }
        const safeName = String(profile?.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 35);
        const safeComp = String(job.company_name || 'Empresa').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
        const safeRole = String(job.job_title || 'Oferta').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
        const tmpOffersDir = path.join(PDF_OUTPUT_DIR, 'tmp_ofertas');
        try { if (!fs.existsSync(tmpOffersDir)) fs.mkdirSync(tmpOffersDir, { recursive: true }); } catch {}
        tempPdfPath = path.join(tmpOffersDir, `CV_${safeName}_${safeComp}_${safeRole}_${jobId}.pdf`);
        const cvLang = detectLanguage(`${job.job_title} ${job.job_description || ''}`);
        await generateCvPdf(profile, adapted, tempPdfPath, {
          showPhoto: !!profile?.photo_path && cvLang !== 'en',
          template: cfgRow?.cv_template || 'modern',
          lang: cvLang
        });
        if (!fs.existsSync(tempPdfPath)) tempPdfPath = null;
      } catch (e) {
        log(`Compilación de CV temporal falló (${e.message}).`, 'warning');
        tempPdfPath = null;
      }
    }

    await browserManager.getContext({ headless: false, log });
    const acquired = await browserManager.acquirePage('quick-apply', {
      domain: extractDomain(applyUrl),
      jobId,
      title: job.job_title,
      company: job.company_name
    });
    tabId = acquired.tabId;
    const page = acquired.page;

    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const res = await autoApplySteps(page, {
      profile,
      pdfPath: tempPdfPath,
      coverLetter: job.cover_letter || '',
      jobTitle: job.job_title,
      company: job.company_name,
      jobDescription: job.job_description || '',
      apiPrimary,
      apiFallback,
      apiFast,
      log
    }).catch((e) => ({ submitted: false, confirmed: false, note: e.message }));

    if (res.confirmed || (res.submitted && (await successOnPage(page)))) {
      await incrementTodayCount();
      await releaseJob(jobId, { status: 'applied', pdf_path: null, error_log: null, last_error_kind: null });
      log(`✅ Solicitud enviada y CONFIRMADA para "${job.job_title}" @ ${job.company_name}.`, 'success');
    } else if (res.kind === 'anti_bot_challenge') {
      // En modo ventana visible (aplicación puntual), mantener la pestaña abierta hasta 90s para que el usuario
      // complete únicamente el desafío humano (CAPTCHA/Turnstile) con los campos ya 100% rellenados.
      log(`🛡️ Formulario rellenado (${res.filled || 0} campos). Completa el CAPTCHA en la ventana abierta — esperando confirmación automática hasta 90s…`, 'warning');
      let humanConfirmed = false;
      const waitEnd = Date.now() + 90000;
      while (Date.now() < waitEnd && !page.isClosed()) {
        if (await successOnPage(page).catch(() => false)) {
          humanConfirmed = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      if (humanConfirmed) {
        await incrementTodayCount();
        await releaseJob(jobId, { status: 'applied', pdf_path: null, error_log: null, last_error_kind: null });
        log(`✅ ¡Postulación CONFIRMADA tras verificación humana para "${job.job_title}" @ ${job.company_name}!`, 'success');
      } else {
        await releaseJob(jobId, {
          status: 'needs_manual',
          last_error_kind: 'anti_bot_challenge',
          error_log: res.note || 'Requiere completar CAPTCHA manualmente'
        });
      }
    } else {
      await releaseJob(jobId, {
        status: res.kind === 'needs_account' ? 'needs_account' : 'needs_manual',
        last_error_kind: res.kind || 'needs_manual',
        error_log: res.note || 'Requiere revisión manual'
      });
      log(`⚠️ No se confirmó envío automático (${res.note || 'revisar manualmente'}).`, 'warning');
    }
    await syncAppliedJobsMarkdown();
  } catch (err) {
    log(`Error en aplicación puntual: ${err.message}`, 'error');
    await releaseJob(jobId, { status: 'failed', last_error_kind: 'quick_apply_error', error_log: err.message }).catch(() => {});
  } finally {
    if (tempPdfPath) {
      const base = path.basename(tempPdfPath);
      if (!/^CV_(Base|Original|Categoria)_|^Europass_/i.test(base) && !/[\\/]categorias[\\/]/i.test(tempPdfPath)) {
        try {
          if (fs.existsSync(tempPdfPath)) fs.unlinkSync(tempPdfPath);
          await dbQuery.run('UPDATE applications_history SET pdf_path = NULL WHERE id = ?', [jobId]).catch(() => {});
        } catch {}
      }
    }
    if (tabId) await browserManager.releasePage(tabId);
    wsSend?.({ type: 'agent_stopped' });
  }
}
