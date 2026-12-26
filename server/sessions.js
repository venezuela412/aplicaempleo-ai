// Gestor de sesiones / logins por portal.
// Abre el navegador persistente (mismo perfil que usa el agente) para que el usuario
// inicie sesión una vez en cada site; las cookies se guardan a disco automáticamente y
// el agente las reutiliza en futuras automatizaciones.

import { chromium } from 'playwright';
import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { CHROME_SESSION_DIR, SESSIONS_STATE_FILE } from './paths.js';

// Mismo directorio que usa JobApplierAgent → sesiones compartidas
const SESSION_DIR = CHROME_SESSION_DIR;
const STATE_FILE = SESSIONS_STATE_FILE;

// Detectar si el usuario tiene Brave Browser (o Chrome) instalado para usarlo como
// motor nativo, además del Chromium interno de Playwright.
export function detectInstalledBrowser() {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const progFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    { name: 'Brave Browser', id: 'brave', exe: path.join(progFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), userData: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
    { name: 'Brave Browser', id: 'brave', exe: path.join(progFiles86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), userData: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
    { name: 'Brave Browser', id: 'brave', exe: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), userData: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
    { name: 'Google Chrome', id: 'chrome', exe: path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), userData: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
    { name: 'Google Chrome', id: 'chrome', exe: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), userData: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
    { name: 'Microsoft Edge', id: 'edge', exe: path.join(progFiles86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), userData: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') },
    { name: 'Microsoft Edge', id: 'edge', exe: path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), userData: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') }
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.exe)) return c;
  }
  return { name: 'Playwright Chromium (integrado)', id: 'chromium', exe: null, userData: null };
}

// Parsear texto de cookies en cualquier formato habitual:
// 1) JSON exportado de Cookie-Editor / EditThisCookie / DevTools
// 2) Formato Netscape cookies.txt (líneas separadas por tabulador)
// 3) Cabecera HTTP "Cookie: a=b; c=d" o "a=b; c=d"
// 4) Valor directo de token de sesión (p. ej. pegar directamente el valor de li_at de LinkedIn)
export function parseFlexibleCookies(rawInput, defaultUrl = 'https://www.linkedin.com', platform = 'linkedin') {
  const text = String(rawInput || '').trim();
  if (!text) return [];
  let defaultDomain = '.linkedin.com';
  try {
    const u = new URL(defaultUrl);
    defaultDomain = '.' + u.hostname.replace(/^www\./i, '');
  } catch {}

  // 1) Intentar JSON
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.cookies) ? parsed.cookies : [parsed]);
      return arr
        .filter((c) => c && c.name && c.value !== undefined)
        .map((c) => ({
          name: String(c.name).trim(),
          value: String(c.value).replace(/^"|"$/g, ''),
          domain: c.domain || defaultDomain,
          path: c.path || '/',
          secure: c.secure !== undefined ? !!c.secure : true,
          httpOnly: !!c.httpOnly,
          sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax'
        }));
    } catch {}
  }

  // 2) Formato Netscape cookies.txt (7 columnas separadas por \t)
  if (text.includes('\t') && text.split('\n').some((l) => l.split('\t').length >= 7)) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const cols = t.split('\t');
      if (cols.length >= 7) {
        out.push({
          domain: cols[0],
          path: cols[2] || '/',
          secure: /true/i.test(cols[3]),
          name: cols[5],
          value: cols[6]
        });
      }
    }
    if (out.length) return out;
  }

  // 3) Cabecera "Cookie: k1=v1; k2=v2"
  const cleanHeader = text.replace(/^cookie\s*:\s*/i, '').trim();
  if (cleanHeader.includes('=')) {
    const out = [];
    for (const pair of cleanHeader.split(/;|\r?\n/)) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (!name || !value) continue;
      out.push({ name, value, domain: defaultDomain, path: '/', secure: true });
    }
    if (out.length) return out;
  }

  // 4) Token único pegado directamente (p. ej. el valor de li_at en LinkedIn)
  const fallbackName = platform === 'linkedin' ? 'li_at' : 'session_id';
  return [{ name: fallbackName, value: text, domain: defaultDomain, path: '/', secure: true }];
}

// Traer al frente en Windows la ventana de navegador lanzada por el gestor de sesiones
function bringChromeSessionToFront() {
  if (process.platform !== 'win32') return;
  const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32Focus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@
$procs = Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'brave.exe') -and $_.CommandLine -like '*chrome_user_session*' -and $_.CommandLine -notlike '*--type=*' }
foreach ($p in $procs) {
  $proc = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($proc -and $proc.MainWindowHandle -ne 0) {
    [Win32Focus]::ShowWindowAsync($proc.MainWindowHandle, 3) | Out-Null
    [Win32Focus]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
  }
}
`;
  try {
    execFile('powershell', ['-NoProfile', '-Command', psScript], { timeout: 5000 }, () => {});
  } catch {}
}

// Catálogo de portales que requieren cuenta de candidato (los portales públicos como
// RemoteOK, Remotive, Remote3, CryptocurrencyJobs, BeInCrypto, SmartShanghai o Pivots
// NO requieren cuenta y aplican directamente a los formularios externos).
export const KNOWN_SITES = [
  { key: 'linkedin', label: 'LinkedIn', url: 'https://www.linkedin.com/login', checkUrl: 'https://www.linkedin.com/feed/', authCookies: /^(li_at|li_rm)$/i, loginUrlRe: /\/login|\/uas\/login|\/authwall|\/checkpoint|\/signup/i },
  { key: 'infojobs', label: 'InfoJobs', url: 'https://www.infojobs.net/acceso-candidatos/', checkUrl: 'https://www.infojobs.net/candidate/my-infojobs.xhtml', loginUrlRe: /acceso-candidatos|\/login|security\/login/i },
  { key: 'glassdoor', label: 'Glassdoor', url: 'https://www.glassdoor.com/profile/login_input.htm', checkUrl: 'https://www.glassdoor.com/member/home/index.htm', loginUrlRe: /login_input|profile\/login|\/signin/i },
  { key: 'indeed', label: 'Indeed', url: 'https://secure.indeed.com/account/login', checkUrl: 'https://myjobs.indeed.com/', authCookies: /^(PPID|SHOE)$/i, loginUrlRe: /secure\.indeed\.com\/account\/login|\/auth\b/i },
  { key: 'bumeran', label: 'Bumeran (PY/LATAM)', url: 'https://www.bumeran.com.py/login', checkUrl: 'https://www.bumeran.com.py/candidatos/curriculum', loginUrlRe: /\/login|\/ingresar/i },
  { key: 'computrabajo', label: 'Computrabajo', url: 'https://www.computrabajo.com/usuarios/entrar', checkUrl: 'https://www.computrabajo.com/candidatos/', loginUrlRe: /usuarios\/entrar|\/login/i },
  { key: 'getonboard', label: 'GetOnBoard', url: 'https://www.getonbrd.com/login', checkUrl: 'https://www.getonbrd.com/webpros/edit', loginUrlRe: /\/login|\/users\/sign_in|\/entrar/i },
  { key: 'weworkremotely', label: 'WeWorkRemotely', url: 'https://weworkremotely.com/login', checkUrl: 'https://weworkremotely.com/Job_Seekers/dashboard', loginUrlRe: /\/login|\/sign_in/i },
  { key: 'gupy', label: 'Gupy (Brasil)', url: 'https://login.gupy.io/', checkUrl: 'https://portal.gupy.io/candidates/applications', loginUrlRe: /login\.gupy\.io|\/signin|\/login/i },
  { key: 'vagas', label: 'Vagas.com.br', url: 'https://www.vagas.com.br/login-candidatos', checkUrl: 'https://www.vagas.com.br/meu-vagas', loginUrlRe: /login-candidatos|\/login/i },
  { key: 'jobstreet', label: 'JobStreet (Malasia)', url: 'https://my.jobstreet.com/oauth/login', checkUrl: 'https://my.jobstreet.com/profile', loginUrlRe: /oauth\/login|login\.seek\.com|\/login/i },
  { key: 'hiredly', label: 'Hiredly (Malasia)', url: 'https://my.hiredly.com/login', checkUrl: 'https://my.hiredly.com/profile', loginUrlRe: /\/login|\/signin/i },
  { key: 'jobscz', label: 'Jobs.cz (Chequia)', url: 'https://www.jobs.cz/prihlasit-se/', checkUrl: 'https://www.jobs.cz/moje-jobs/', loginUrlRe: /prihlasit-se|login\.lmc\.eu|\/login/i },
  { key: 'expatscz', label: 'Expats.cz (Chequia)', url: 'https://www.expats.cz/login', checkUrl: 'https://www.expats.cz/my-account', loginUrlRe: /\/login|\/sign-in/i },
  { key: 'jobspin', label: 'Jobspin.cz (Chequia)', url: 'https://www.jobspin.cz/my-account/', checkUrl: 'https://www.jobspin.cz/my-account/', loginUrlRe: /\/wp-login/i },
  { key: 'hiredchina', label: 'HiredChina', url: 'https://www.hiredchina.com/en/login', checkUrl: 'https://www.hiredchina.com/en/candidate', loginUrlRe: /\/login/i },
  { key: 'echinacities', label: 'eChinacities', url: 'https://www.echinacities.com/login?lang=en', checkUrl: 'https://www.echinacities.com/userCenter', loginUrlRe: /\/login/i },
  { key: 'zhipin', label: 'BOSS Zhipin (China)', url: 'https://www.zhipin.com/web/user/?ka=header-login', checkUrl: 'https://www.zhipin.com/web/geek/job', authCookies: /^(wt2)$/i, loginUrlRe: /\/web\/user\/|header-login/i },
  { key: 'liepin', label: 'Liepin (China)', url: 'https://www.liepin.com/', checkUrl: 'https://c.liepin.com/', loginUrlRe: /passport\.liepin\.com|\/login/i },
  { key: 'web3career', label: 'Web3.career', url: 'https://web3.career/users/sign_in', checkUrl: 'https://web3.career/users/edit', loginUrlRe: /\/login|\/users\/sign_in/i },
  { key: 'jobicy', label: 'Jobicy', url: 'https://jobicy.com/my-profile', checkUrl: 'https://jobicy.com/my-profile', loginUrlRe: /\/login|\/sign-in/i }
];

// Cookies puramente analíticas o de consentimiento que NO implican una sesión autenticada
const TRACKING_COOKIE_RE = /^(_ga|_gid|_gat|_fbp|_gcl|_uetsid|_uetvid|__cf_bm|cf_clearance|Optanon|CookieConsent|euconsent|bcookie|bscookie|lidc|lang|AMCV_|s_cc|s_sq|_hj|_clck|_clsk|mp_|intercom|g_state)$/i;

const GENERIC_LOGIN_URL_RE = /\/(login|signin|sign_in|sign-in|authwall|acceso-candidatos|prihlasit-se|usuarios\/entrar|oauth\/login|login-candidatos|wp-login)(\b|\/|\?|$)/i;

// Verificar de verdad si el navegador tiene una sesión autenticada válida en el portal
async function evaluatePortalAuth(context, page, site, { navigateToCheck = false } = {}) {
  const targetUrl = site?.checkUrl || site?.url || '';
  const loginUrl = site?.url || '';
  const loginRe = site?.loginUrlRe || GENERIC_LOGIN_URL_RE;

  if (navigateToCheck && targetUrl) {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
  }

  let currentUrl = page.url() || '';
  // Si el usuario pulsó "Guardar sesión" mientras sigue en la URL de login, probar a navegar
  // a checkUrl para ver si el portal redirige a su panel autenticado o lo devuelve al login
  if (!navigateToCheck && site?.checkUrl && (loginRe.test(currentUrl) || GENERIC_LOGIN_URL_RE.test(currentUrl) || currentUrl === loginUrl)) {
    await page.goto(site.checkUrl, { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    currentUrl = page.url() || '';
  }

  // 1) Comprobar cookies almacenadas en el dominio
  const urlsToQuery = [site?.url, site?.checkUrl, currentUrl].filter((u) => u && /^https?:\/\//i.test(u));
  let domainCookies = [];
  try {
    domainCookies = urlsToQuery.length ? await context.cookies(urlsToQuery) : await context.cookies();
  } catch {
    domainCookies = [];
  }
  const meaningfulCookies = domainCookies.filter((c) => c && c.name && c.value && !TRACKING_COOKIE_RE.test(c.name));

  if (site?.authCookies) {
    const hasAuthCookie = domainCookies.some((c) => site.authCookies.test(c.name) && String(c.value || '').length >= 6);
    if (!hasAuthCookie) {
      return {
        ok: false,
        cookieCount: meaningfulCookies.length,
        finalUrl: currentUrl,
        reason: `No se detecta la cookie de autenticación de ${site.label} (aún no has iniciado sesión).`
      };
    }
  }

  // 2) Comprobar si la URL actual sigue siendo de login
  if (loginRe.test(currentUrl) || GENERIC_LOGIN_URL_RE.test(currentUrl)) {
    return {
      ok: false,
      cookieCount: meaningfulCookies.length,
      finalUrl: currentUrl,
      reason: `El portal sigue en la pantalla de acceso (${currentUrl}). Inicia sesión antes de guardar.`
    };
  }

  // 3) Inspeccionar el DOM real de la página:
  //    - Formularios de login de 1 o 2 pasos (email/usuario o contraseña)
  //    - Pantallas anti-bot / Cloudflare reales (sin falsos positivos por avisos de privacidad tipo "tómate un momento")
  //    - Indicadores reales de sesión autenticada (menú de usuario, enlaces de logout incluso ocultos en dropdown, paneles de candidato)
  const domState = await page.evaluate(() => {
    const isVis = (el) => {
      if (!el) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 10 && r.height > 10;
    };
    const passInputs = Array.from(document.querySelectorAll('input[type="password"]')).filter(isVis);
    const loginInputs = Array.from(document.querySelectorAll(
      'input[type="email"], input[name*="email" i], input[name*="login" i], input[id*="email" i], input[id*="login" i], input[autocomplete="username"]'
    )).filter(isVis);

    const title = (document.title || '').trim();
    const bodyText = (document.body?.innerText || '').slice(0, 10000);

    // Detectar únicamente pantallas intersticiales reales de bloqueo anti-bot / Cloudflare (incluyendo español e inglés)
    // sin falsos positivos cuando el texto de una página normal dice "tómate un momento para revisar nuestra Política de Privacidad"
    const isChallengeTitle = /^(just a moment|un momento|um momento|un instant|attention required|verificaci[oó]n de seguridad|verify you are human|checking your browser|security check|access denied|ddos-guard|pardon our interruption)/i.test(title);
    const hasChallengeWidget = !!document.querySelector(
      'iframe[src*="challenges.cloudflare.com"], script[src*="challenges.cloudflare.com"], script[src*="/cdn-cgi/challenge-platform/"], #challenge-running, #cf-challenge-running, #challenge-stage, .cf-turnstile, [name="cf-turnstile-response"], #cf-wrapper'
    );
    const hasSpanishOrEnglishChallengeCopy =
      /verificaci[oó]n de seguridad en curso|protegerse contra bots maliciosos|verifica que t[uú] no eres un bot|verifique que es un ser humano|verify you are human|enable javascript and cookies to continue/i.test(
        bodyText.slice(0, 2200)
      ) && bodyText.length < 2500;
    const isCloudflareOrCaptcha = isChallengeTitle || hasSpanishOrEnglishChallengeCopy || (hasChallengeWidget && bodyText.length < 1800);

    // Indicadores inequívocos de que HAY una sesión iniciada:
    // 1) Texto visible en enlaces/botones/página
    const clickableText = Array.from(document.querySelectorAll('a, button, [role="button"], [role="menuitem"], nav, header'))
      .map((el) => (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim())
      .filter(Boolean)
      .join(' | ');

    // 2) Enlaces o formularios de cierre de sesión en el DOM (incluso dentro de menús desplegables cerrados)
    const hasLogoutDomNode = !!document.querySelector(
      'a[href*="logout" i], a[href*="sign_out" i], a[href*="signout" i], a[href*="cerrar-sesion" i], a[href*="desconectar" i], a[href*="sair" i], a[href*="odhlasit" i], form[action*="sign_out" i], form[action*="logout" i]'
    );

    const hasSignOutText = /\b(log\s*out|sign\s*out|cerrar\s+sesi[oó]n|desconectar|sair\s+da\s+conta|sair|odhl[aá]sit|keluar|退出登录|退出)\b/i.test(`${clickableText} | ${bodyText}`);

    // 3) Secciones propias de cuenta de candidato autenticada
    const hasCandidateDashboardUi = /\b(tus postulaciones|mis postulaciones|editar mi perfil|completa tu perfil profesional|tus cvs|empleos para ti|mi perfil|my profile|my applications|my jobs|mi cuenta|my account|moje jobs|meu vagas|minhas vagas|mis candidaturas|candidate dashboard|edit profile)\b/i.test(`${title} | ${clickableText} | ${bodyText}`);

    const hasSignOut = hasLogoutDomNode || hasSignOutText || hasCandidateDashboardUi;
    const hasGuestSignInCta = /\b(sign\s*in|log\s*in|iniciar\s+sesi[oó]n|acceso\s+candidatos|p[rř]ihl[aá]sit\s+se|entrar\s+na\s+conta)\b/i.test(clickableText);

    return {
      visiblePasswordInputs: passInputs.length,
      visibleLoginInputs: loginInputs.length,
      isCloudflareOrCaptcha,
      hasSignOut,
      hasLogoutDomNode,
      hasCandidateDashboardUi,
      hasGuestSignInCta,
      title
    };
  }).catch(() => ({
    visiblePasswordInputs: 0,
    visibleLoginInputs: 0,
    isCloudflareOrCaptcha: false,
    hasSignOut: false,
    hasLogoutDomNode: false,
    hasCandidateDashboardUi: false,
    hasGuestSignInCta: false,
    title: ''
  }));

  const isAuthenticatedUrlPath = /\/(webpros\/edit|users\/edit|myjobs|feed|candidate|candidatos|candidates|meu-vagas|moje-jobs|my-account|my-profile|userCenter|web\/geek|Job_Seekers\/dashboard|member\/home|profile)(\b|\/|\?|$)/i.test(currentUrl);
  const hasAuthenticatedSession = domState.hasSignOut || (isAuthenticatedUrlPath && meaningfulCookies.length > 0 && domState.visiblePasswordInputs === 0);

  if (domState.isCloudflareOrCaptcha && !hasAuthenticatedSession) {
    return {
      ok: false,
      cookieCount: meaningfulCookies.length,
      finalUrl: currentUrl,
      reason: `${site?.label || 'El portal'} muestra una verificación anti-bot/Cloudflare o requiere iniciar sesión manualmente.`
    };
  }

  if (domState.visiblePasswordInputs > 0 && !hasAuthenticatedSession) {
    return {
      ok: false,
      cookieCount: meaningfulCookies.length,
      finalUrl: currentUrl,
      reason: `Sigue visible el formulario de contraseña en ${site?.label || 'el portal'}. Introduce tus credenciales y entra antes de guardar.`
    };
  }

  if (domState.visibleLoginInputs > 0 && !hasAuthenticatedSession) {
    return {
      ok: false,
      cookieCount: meaningfulCookies.length,
      finalUrl: currentUrl,
      reason: `Sigue visible el formulario de acceso (email/usuario) en ${site?.label || 'el portal'}. Completa el login antes de guardar.`
    };
  }

  // Si no hay cookie de autenticación específica (como li_at) y la página muestra botones de "Sign in / Iniciar sesión" sin opción de "Sign out / Cerrar sesión", es vista de invitado
  const hasExplicitAuthCookie = !!(site?.authCookies && domainCookies.some((c) => site.authCookies.test(c.name) && String(c.value || '').length >= 6));
  if (!hasExplicitAuthCookie && !hasAuthenticatedSession) {
    return {
      ok: false,
      cookieCount: meaningfulCookies.length,
      finalUrl: currentUrl,
      reason: domState.hasGuestSignInCta
        ? `${site?.label || 'El portal'} muestra la vista de invitado («Iniciar sesión / Sign in»). Aún no has entrado en tu cuenta.`
        : `No se detecta una sesión autenticada activa en ${site?.label || 'el portal'}.`
    };
  }

  return {
    ok: true,
    cookieCount: meaningfulCookies.length,
    finalUrl: currentUrl,
    title: domState.title
  };
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function writeState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

// Normalizar una entrada de estado (soporta tanto string ISO heredado como objeto verificado)
function normalizeEntry(entry) {
  if (!entry) return { lastLogin: null, verified: false, verifiedAt: null, cookieCount: 0, lastError: null };
  if (typeof entry === 'string') {
    return { lastLogin: entry, verified: false, verifiedAt: null, cookieCount: 0, lastError: 'Sin verificar aún (pulsa «Comprobar»)' };
  }
  return {
    lastLogin: entry.lastLogin || null,
    verified: !!entry.verified,
    verifiedAt: entry.verifiedAt || null,
    cookieCount: entry.cookieCount || 0,
    lastError: entry.lastError || null
  };
}

// ¿Este portal ya tiene una sesión guardada y válida?
export function hasPortalSession(platform) {
  const norm = normalizeEntry(readState()[platform]);
  return !!(norm.lastLogin && norm.verified);
}

// Registrar que el login de un portal se ha verificado de verdad y reactivar sus ofertas en cola
export function markPortalLoggedIn(platform, meta = {}) {
  const state = readState();
  const now = new Date().toISOString();
  state[platform] = {
    lastLogin: now,
    verified: true,
    verifiedAt: now,
    cookieCount: meta.cookieCount || 1,
    checkedUrl: meta.finalUrl || null,
    lastError: null
  };
  writeState(state);
  // Fase 6.2: Al iniciar sesión en un portal, devolver automáticamente sus ofertas 'needs_account' a 'queued'
  import('./database.js').then((m) => m.requeueDomainJobs?.(platform)).catch(() => {});
}

// Invalidar la marca de sesión de un portal cuando falla la verificación o caduca
export function markPortalLoggedOut(platform, reason = null) {
  const state = readState();
  if (reason) {
    state[platform] = {
      lastLogin: null,
      verified: false,
      verifiedAt: new Date().toISOString(),
      cookieCount: 0,
      lastError: reason
    };
  } else {
    delete state[platform];
  }
  writeState(state);
}

class SessionManager {
  constructor() {
    this.context = null;
    this.page = null;
    this.active = null; // { platform, url, since }
    this.onChange = null; // callback opcional: se invoca cuando cambia el estado de sesiones
  }

  _notify() {
    try { this.onChange?.(this.getStatus()); } catch { /* listener roto: ignorar */ }
  }

  isOpen() { return !!this.context; }

  async open(platform, url, onLog) {
    if (!url) throw new Error('Falta la URL del portal');
    const detected = detectInstalledBrowser();
    const { browserManager } = await import('./browser.js');

    // Si el BrowserManager ya tiene abierto el perfil persistente (ej. el robot está corriendo),
    // abrimos una pestaña compartida en ese mismo contexto para evitar bloqueo del perfil (Fase 2.6).
    if (browserManager.isOpen() && !this.context) {
      this._sharedWithManager = true;
      this.context = await browserManager.getContext();
      this.page = await browserManager.acquirePage({
        purpose: 'session',
        label: `Login: ${platform}`,
        portal: platform,
        lightweight: false,
        priority: true
      });
      this._attachPageListeners(this.page, onLog);
      await this.page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
      await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      this.active = { platform, url, since: new Date().toISOString(), browser: `${detected.name} (compartido con el robot)` };
      onLog?.(`✅ Pestaña de sesión abierta para ${platform} (compartiendo navegador con el robot en marcha).`, 'success');
      this._notify();
      return;
    }

    if (this.context) {
      try {
        const existingPages = this.context.pages();
        const page = (this.page && !this.page.isClosed())
          ? this.page
          : (existingPages.length ? existingPages[existingPages.length - 1] : await this.context.newPage());
        this.page = page;
        await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
        await page.bringToFront().catch(() => {});
        bringChromeSessionToFront();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await page.bringToFront().catch(() => {});
        bringChromeSessionToFront();
        this.active = { platform, url, since: new Date().toISOString(), browser: detected.name };
        onLog?.(`📂 Navegador de login (${detected.name}) enfocado en ${platform}.`, 'info');
        this._notify();
        return;
      } catch {
        this.context = null;
        this.page = null;
        this.active = null;
        this._sharedWithManager = false;
      }
    }
    this._sharedWithManager = false;
    onLog?.(`🔐 Abriendo sesión en ${platform} con ${detected.name} (visor integrado activo)…`, 'info');
    const launchOpts = {
      headless: false,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--window-size=1280,860',
        '--new-window'
      ],
      viewport: { width: 1280, height: 800 }
    };
    if (detected.exe) launchOpts.executablePath = detected.exe;

    try {
      this.context = await chromium.launchPersistentContext(SESSION_DIR, launchOpts);
    } catch {
      // Fallback al Chromium interno de Playwright si el ejecutable externo falla
      delete launchOpts.executablePath;
      this.context = await chromium.launchPersistentContext(SESSION_DIR, launchOpts);
    }

    this.context.on('close', () => {
      this.context = null;
      this.page = null;
      this.active = null;
      this._notify();
    });
    this.context.on('page', async (newPage) => {
      this.page = newPage;
      this._attachPageListeners(newPage, onLog);
      await newPage.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
    });
    await this.context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
    const page = this.context.pages()[0] || await this.context.newPage();
    this.page = page;
    this._attachPageListeners(page, onLog);
    page.on('close', () => {
      try {
        if (this.context && this.context.pages().length === 0) {
          this.close().catch(() => {});
        }
      } catch {}
    });
    await page.bringToFront().catch(() => {});
    bringChromeSessionToFront();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    await page.bringToFront().catch(() => {});
    bringChromeSessionToFront();
    this.active = { platform, url, since: new Date().toISOString(), browser: detected.name };
    onLog?.(`✅ Sesión lista para ${platform}. Puedes iniciar sesión directamente en el visor integrado de esta página o pegar tus cookies.`, 'success');
    this._notify();
  }

  // Abrir una ventana NATIVA REAL del navegador del sistema (Brave / Chrome / Edge) SIN Playwright ni CDP
  // apuntando al perfil persistente CHROME_SESSION_DIR para que el propio usuario complete inicios de sesión
  // donde Cloudflare Turnstile rechaza navegadores automatizados (ej. Web3.career, WeWorkRemotely, Indeed).
  async openNativeWindow(platform, url, { agentRunning = false } = {}, onLog = null) {
    const site = KNOWN_SITES.find((s) => s.key === platform);
    const targetUrl = url || site?.url || 'https://web3.career/users/sign_in';
    const detected = detectInstalledBrowser();
    if (!detected.exe) {
      throw new Error('No se encontró Brave, Chrome ni Edge instalado en el sistema. Usa la opción de pegar cookies abajo.');
    }
    if (agentRunning) {
      throw new Error('Apaga un momento el robot en el panel principal antes de abrir la ventana nativa (para liberar el perfil de cookies), o pega tus cookies directamente abajo.');
    }

    // Cerrar cualquier sesión Playwright previa para liberar el bloqueo de SQLite Cookies en SESSION_DIR
    await this.close().catch(() => {});
    const { browserManager } = await import('./browser.js');
    await browserManager.closeAll().catch(() => {});
    await new Promise((r) => setTimeout(r, 450));

    if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });

    const child = spawn(
      detected.exe,
      [
        `--user-data-dir=${SESSION_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        targetUrl
      ],
      { detached: true, stdio: 'ignore' }
    );
    child.unref();
    this.nativeProc = child;
    this.nativeActive = {
      platform,
      label: site?.label || platform,
      url: targetUrl,
      browser: detected.name,
      pid: child.pid,
      since: new Date().toISOString()
    };
    child.on('exit', () => {
      if (this.nativeProc === child) {
        this.nativeProc = null;
      }
    });
    setTimeout(() => bringChromeSessionToFront(), 700);
    onLog?.(`🖥️ Ventana nativa real de ${detected.name} abierta para ${site?.label || platform} (sin Playwright). Inicia sesión allí, cierra esa ventana y pulsa «Ya inicié sesión → Verificar».`, 'info');
    this._notify();
    return { ok: true, native: this.nativeActive };
  }

  async finishNativeWindowAndVerify(platform, onLog = null) {
    const key = platform || this.nativeActive?.platform;
    if (!key) throw new Error('Indica el portal a verificar.');

    // Cerrar suavemente cualquier proceso nativo que siga bloqueando SESSION_DIR antes de verificar con Playwright
    if (process.platform === 'win32') {
      await new Promise((resolve) => {
        const ps = `
          $procs = Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('chrome.exe','brave.exe','msedge.exe')) -and $_.CommandLine -like '*chrome_user_session*' -and $_.CommandLine -notlike '*--type=*' }
          foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        `;
        execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 5000 }, () => resolve());
      });
      await new Promise((r) => setTimeout(r, 650));
    }
    this.nativeProc = null;
    this.nativeActive = null;
    return await this.verify(key, onLog);
  }

  // Capturar el fotograma actual del navegador de login para mostrarlo e interactuar
  // directamente desde dentro de Mullvad Browser sin depender de ventanas externas.
  async getFrame() {
    if (!this.context) return { open: false };
    const pages = this.context.pages();
    const page = (this.page && !this.page.isClosed()) ? this.page : pages[pages.length - 1];
    if (!page) return { open: false };
    this.page = page;
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 65 });
      const size = page.viewportSize() || { width: 1280, height: 800 };
      const title = await page.title().catch(() => '');
      const challengeInfo = await page
        .evaluate(() => {
          const t = (document.title || '').trim();
          const b = (document.body?.innerText || '').slice(0, 2200);
          const interstitial =
            /^(just a moment|un momento|verificaci[oó]n de seguridad|attention required|security verification)/i.test(t) ||
            /verificaci[oó]n de seguridad en curso|protegerse contra bots maliciosos|verifique que es un ser humano|verify you are human/i.test(b);
          const embeddedTurnstile = !!document.querySelector(
            'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [name="cf-turnstile-response"], [data-sitekey][class*="cf-"], iframe[src*="hcaptcha.com"]'
          );
          return { isChallenge: interstitial || embeddedTurnstile, hasTurnstile: embeddedTurnstile };
        })
        .catch(() => ({ isChallenge: false, hasTurnstile: false }));
      return {
        open: true,
        platform: this.active?.platform || 'custom',
        url: page.url(),
        title,
        isChallenge: challengeInfo.isChallenge,
        hasTurnstile: challengeInfo.hasTurnstile,
        img: `data:image/jpeg;base64,${buf.toString('base64')}`,
        vw: size.width || 1280,
        vh: size.height || 800
      };
    } catch (e) {
      return { open: true, platform: this.active?.platform, url: page.url(), error: e.message };
    }
  }

  // Enviar clics, escritura, códigos OTP, enlaces mágicos o teclas desde el visor integrado en Mullvad
  async sendInput(ev = {}) {
    if (!this.context) throw new Error('El navegador de login no está abierto.');
    const pages = this.context.pages();
    const page = (this.page && !this.page.isClosed()) ? this.page : pages[pages.length - 1];
    if (!page) throw new Error('No hay pestaña activa.');
    this.page = page;

    const rawText = String(ev.text || '').trim();
    // Si el usuario pega un enlace de verificación de correo (https://...) en cualquier barra, navegar a él en esta misma sesión
    if ((ev.kind === 'goto' && ev.url) || (ev.kind === 'type' && /^https?:\/\/\S+$/i.test(rawText))) {
      const targetUrl = String(ev.url || rawText).trim();
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 900));
      return await this.getFrame();
    }

    if (ev.kind === 'click') {
      await page.mouse.click(Math.round(ev.x || 0), Math.round(ev.y || 0));
    } else if (ev.kind === 'type' || ev.kind === 'otp') {
      const textToType = String(ev.text || '');
      // Auto-enfocar casillas de código OTP (incluso si son 6 cajitas separadas maxlength="1")
      // o el primer campo visible si el usuario no hizo clic antes en la imagen
      const otpHandled = await page.evaluate((val) => {
        const isVis = (el) => {
          if (!el) return false;
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 8 && r.height > 8;
        };
        // 1) ¿Hay múltiples cajitas de 1 dígito (OTP de 4 a 8 casillas)?
        const singleCharBoxes = Array.from(document.querySelectorAll('input[maxlength="1"], input[data-input-otp]')).filter(isVis);
        const cleanVal = val.trim();
        if (singleCharBoxes.length >= 4 && cleanVal.length >= 4 && cleanVal.length <= singleCharBoxes.length) {
          singleCharBoxes[0].focus();
          for (let i = 0; i < cleanVal.length && i < singleCharBoxes.length; i++) {
            const box = singleCharBoxes[i];
            box.focus();
            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            if (nativeSetter) nativeSetter.call(box, cleanVal[i]);
            else box.value = cleanVal[i];
            box.dispatchEvent(new Event('input', { bubbles: true }));
            box.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return 'multi-box-filled';
        }

        // 2) Si no hay ningún input enfocado ahora mismo, enfocar el campo de código/email/password visible
        const active = document.activeElement;
        const isInputFocused = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
        if (!isInputFocused) {
          const candidates = Array.from(document.querySelectorAll(
            'input[autocomplete="one-time-code"], input[name*="code" i], input[name*="otp" i], input[name*="pin" i], input[name*="token" i], input[id*="code" i], input[id*="otp" i], input[placeholder*="código" i], input[placeholder*="codigo" i], input[placeholder*="code" i], input[type="tel"], input[type="number"], input[type="email"], input[type="text"], input[type="password"]'
          )).filter(isVis);
          if (candidates.length > 0) {
            candidates[0].focus();
            candidates[0].click();
            return 'auto-focused';
          }
        }
        return 'focused-existing';
      }, textToType).catch(() => 'fallback');

      if (otpHandled !== 'multi-box-filled') {
        await page.keyboard.type(textToType, { delay: 18 });
      }
      if (ev.submitAfter) {
        await new Promise((r) => setTimeout(r, 150));
        await page.keyboard.press('Enter').catch(() => {});
      }
    } else if (ev.kind === 'key') {
      await page.keyboard.press(String(ev.key || 'Enter'));
    } else if (ev.kind === 'scroll') {
      await page.mouse.move(Math.round(ev.x || 640), Math.round(ev.y || 400));
      await page.mouse.wheel(0, Math.round(ev.deltaY || 260));
    }
    await new Promise((r) => setTimeout(r, 250));
    return await this.getFrame();
  }

  // Interceptar diálogos nativos de subida de archivos (filechooser) para que si el usuario
  // hace clic en un botón de "Subir CV / Upload Resume" dentro del visor integrado, se adjunte
  // automáticamente su CV sin abrir ventanas invisibles del sistema operativo.
  _attachPageListeners(page, onLog) {
    if (!page || page._aplicaListenersAttached) return;
    page._aplicaListenersAttached = true;
    page.on('filechooser', async (fileChooser) => {
      try {
        if (this.lastCvPath && fs.existsSync(this.lastCvPath)) {
          await fileChooser.setFiles(this.lastCvPath);
          onLog?.(`📎 CV adjuntado automáticamente al diálogo de archivo (${path.basename(this.lastCvPath)}).`, 'success');
        }
      } catch (e) {
        onLog?.(`⚠️ No se pudo adjuntar el CV al selector de archivos: ${e.message}`, 'warning');
      }
    });
  }

  // Subir un archivo CV (PDF generado por la app o PDF subido por el usuario desde su PC)
  // directamente a cualquier <input type="file"> de la página abierta en el visor.
  async uploadCvToOpenPage(pdfPath, onLog) {
    if (!this.context) throw new Error('Abre primero el visor del portal para subir el CV.');
    const pages = this.context.pages();
    const page = (this.page && !this.page.isClosed()) ? this.page : pages[pages.length - 1];
    if (!page) throw new Error('No hay pestaña activa en el visor.');
    this.page = page;
    this.lastCvPath = pdfPath;
    this._attachPageListeners(page, onLog);

    let uploadedCount = 0;
    const scopes = [page, ...page.frames().filter((f) => f !== page.mainFrame())];

    for (const scope of scopes) {
      try {
        const inputs = await scope.$$('input[type="file"]');
        // Primero intentar campos que NO sean de foto/avatar
        const cvInputs = [];
        const fallbackInputs = [];
        for (const fi of inputs) {
          const meta = await fi.evaluate((el) => {
            const label = el.closest('label')?.innerText || '';
            return `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''} ${el.accept || ''} ${label}`.toLowerCase();
          }).catch(() => '');
          if (/photo|avatar|image\/(jpeg|png|webp)|foto|picture|logo/i.test(meta) && !/pdf|cv|resume|curr/i.test(meta)) {
            fallbackInputs.push(fi);
          } else {
            cvInputs.push(fi);
          }
        }
        const targets = cvInputs.length ? cvInputs : fallbackInputs;
        for (const fi of targets) {
          try {
            await fi.setInputFiles(pdfPath);
            uploadedCount++;
          } catch {}
        }
      } catch {}
    }

    // Si la página crea el <input type="file"> dinámicamente al pulsar un botón ("Subir CV / Upload Resume"),
    // buscamos ese botón y lo pulsamos con el interceptor filechooser ya preparado.
    if (uploadedCount === 0) {
      try {
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 2500 }).catch(() => null),
          page.evaluate(() => {
            const btns = Array.from(document.querySelectorAll('button, a, label, [role="button"]'));
            const target = btns.find((b) => /subir\s*(cv|curr|archivo)|adjuntar\s*(cv|curr)|cargar\s*(cv|curr)|upload\s*(cv|resume|file)|seleccionar\s*archivo|choose\s*file|add\s*(cv|resume)/i.test((b.innerText || b.textContent || '').trim()));
            if (target) { target.click(); return true; }
            return false;
          }).catch(() => false)
        ]);
        if (chooser) {
          await chooser.setFiles(pdfPath);
          uploadedCount++;
        }
      } catch {}
    }

    await new Promise((r) => setTimeout(r, 600));
    const frame = await this.getFrame();
    if (uploadedCount > 0) {
      onLog?.(`📎 CV (${path.basename(pdfPath)}) inyectado en ${uploadedCount} campo(s) de archivo del portal.`, 'success');
    } else {
      onLog?.(`📎 CV (${path.basename(pdfPath)}) preparado en memoria. Si ahora haces clic en el botón «Subir CV / Seleccionar archivo» dentro del visor, se adjuntará automáticamente.`, 'info');
    }
    return { uploadedCount, fileName: path.basename(pdfPath), frame };
  }

  // Autocompletar el formulario o perfil del portal abierto en el visor usando Mi CV Base + IA
  async autoFillOpenPage({ profile, pdfPath, autoFillFormFn, apiPrimary, apiFallback, onLog }) {
    if (!this.context) throw new Error('Abre primero el visor del portal para autocompletar.');
    const pages = this.context.pages();
    const page = (this.page && !this.page.isClosed()) ? this.page : pages[pages.length - 1];
    if (!page) throw new Error('No hay pestaña activa en el visor.');
    this.page = page;
    if (pdfPath) this.lastCvPath = pdfPath;
    this._attachPageListeners(page, onLog);

    let uploadedCount = 0;
    if (pdfPath && fs.existsSync(pdfPath)) {
      const up = await this.uploadCvToOpenPage(pdfPath, onLog).catch(() => ({ uploadedCount: 0 }));
      uploadedCount = up.uploadedCount || 0;
    }

    const res = await autoFillFormFn(page, {
      profile,
      pdfPath,
      coverLetter: profile?.summary || '',
      jobDescription: 'Completar perfil profesional de candidato en el portal de empleo',
      apiPrimary,
      apiFallback,
      log: onLog
    });

    await new Promise((r) => setTimeout(r, 500));
    const frame = await this.getFrame();
    return {
      filled: (res?.filled || 0) + uploadedCount,
      uploadedCount,
      frame
    };
  }

  // Importar cookies pegadas por el usuario y VERIFICAR en vivo si el portal acepta la sesión
  async importCookies(platform, rawCookies, targetUrl, onLog) {
    const site = KNOWN_SITES.find((s) => s.key === platform) || { key: platform, label: platform, url: targetUrl || 'https://www.linkedin.com' };
    const url = targetUrl || site.url;
    const cookies = parseFlexibleCookies(rawCookies, url, platform);
    if (!cookies.length) {
      throw new Error('No se detectaron cookies válidas en el texto pegado.');
    }

    const { browserManager } = await import('./browser.js');
    const managerWasOpen = browserManager.isOpen();
    const wasOpen = !!this.context;
    let ctx = this.context;
    let tempPage = null;

    if (!ctx) {
      ctx = await browserManager.getContext({ headless: true });
    }

    let checkRes;
    try {
      await ctx.addCookies(cookies);
      if (wasOpen && this.page && !this.page.isClosed()) {
        checkRes = await evaluatePortalAuth(ctx, this.page, site, { navigateToCheck: true });
      } else {
        tempPage = await browserManager.acquirePage({ purpose: 'session-verify', label: `Cookies: ${site.label}`, portal: platform, lightweight: false, priority: true });
        checkRes = await evaluatePortalAuth(ctx, tempPage, site, { navigateToCheck: true });
      }
    } finally {
      if (tempPage) {
        await browserManager.releasePage(tempPage).catch(() => {});
      }
      if (!wasOpen && !managerWasOpen) {
        await browserManager.closeAll().catch(() => {});
      }
    }

    if (!checkRes.ok) {
      markPortalLoggedOut(platform, checkRes.reason);
      onLog?.(`❌ Cookies rechazadas en ${site.label}: ${checkRes.reason}`, 'warning');
      this._notify();
      throw new Error(`Las cookies se inyectaron pero ${site.label} NO reconoce una sesión iniciada: ${checkRes.reason}`);
    }

    markPortalLoggedIn(platform, checkRes);
    onLog?.(`✅ ${cookies.length} cookie(s) verificadas y sesión activa en ${site.label}.`, 'success');
    this._notify();
    return { count: cookies.length, platform, verified: true };
  }

  // Guardar sesión SOLO tras verificar que realmente se ha iniciado sesión en la página abierta
  async save(platform, onLog) {
    const key = platform || this.active?.platform;
    const site = KNOWN_SITES.find((s) => s.key === key) || { key, label: key, url: this.active?.url || '' };
    if (!this.context) {
      throw new Error('No hay ningún navegador de login abierto para guardar.');
    }
    const pages = this.context.pages();
    const page = (this.page && !this.page.isClosed()) ? this.page : pages[pages.length - 1];
    if (!page) {
      throw new Error('La pestaña de login se cerró antes de poder verificar la sesión.');
    }

    const checkRes = await evaluatePortalAuth(this.context, page, site, { navigateToCheck: false });
    if (!checkRes.ok) {
      markPortalLoggedOut(key, checkRes.reason);
      onLog?.(`❌ No se guardó ${site.label}: ${checkRes.reason}`, 'warning');
      this._notify();
      throw new Error(checkRes.reason);
    }

    markPortalLoggedIn(key, checkRes);
    onLog?.(`✅ Sesión de ${site.label} VERIFICADA (${checkRes.cookieCount} cookies activas) y guardada.`, 'success');
    await this.close(onLog);
    return { verified: true, cookieCount: checkRes.cookieCount };
  }

  // Verificar en vivo si una sesión existente (o cualquier portal) sigue funcionando de verdad
  async verify(platform, onLog) {
    const site = KNOWN_SITES.find((s) => s.key === platform);
    if (!site) throw new Error(`Portal desconocido: ${platform}`);

    const { browserManager } = await import('./browser.js');
    const managerWasOpen = browserManager.isOpen();
    const wasOpen = !!this.context;
    let ctx = this.context;
    let tempPage = null;
    if (!ctx) {
      ctx = await browserManager.getContext({ headless: true });
    }

    let checkRes;
    try {
      tempPage = await browserManager.acquirePage({ purpose: 'session-verify', label: `Verificar: ${site.label}`, portal: platform, lightweight: false, priority: true });
      checkRes = await evaluatePortalAuth(ctx, tempPage, site, { navigateToCheck: true });
    } finally {
      if (tempPage) await browserManager.releasePage(tempPage).catch(() => {});
      if (!wasOpen && !managerWasOpen) await browserManager.closeAll().catch(() => {});
    }

    if (checkRes.ok) {
      markPortalLoggedIn(platform, checkRes);
      onLog?.(`✅ Sesión de ${site.label} verificada: ACTIVA (${checkRes.cookieCount} cookies).`, 'success');
    } else {
      markPortalLoggedOut(platform, checkRes.reason);
      onLog?.(`❌ Sesión de ${site.label} NO activa: ${checkRes.reason}`, 'warning');
    }
    this._notify();
    return { platform, label: site.label, ...checkRes };
  }

  // Verificar todas las sesiones que figuran en el estado (limpia las falsas o caducadas)
  async verifyAll(onLog) {
    const state = readState();
    const keysToCheck = Object.keys(state).filter((k) => state[k] && (typeof state[k] === 'string' || state[k].lastLogin));
    if (!keysToCheck.length) return [];

    const { browserManager } = await import('./browser.js');
    const managerWasOpen = browserManager.isOpen();
    const wasOpen = !!this.context;
    let ctx = this.context;
    if (!ctx) {
      ctx = await browserManager.getContext({ headless: true });
    }

    const results = [];
    let page = null;
    try {
      page = await browserManager.acquirePage({ purpose: 'session-verify', label: 'Verificar todas', portal: 'all', lightweight: false, priority: true });
      for (const key of keysToCheck) {
        const site = KNOWN_SITES.find((s) => s.key === key);
        if (!site) continue;
        const checkRes = await evaluatePortalAuth(ctx, page, site, { navigateToCheck: true });
        if (checkRes.ok) {
          markPortalLoggedIn(key, checkRes);
        } else {
          markPortalLoggedOut(key, checkRes.reason);
        }
        results.push({ platform: key, label: site.label, ...checkRes });
      }
    } finally {
      if (page) await browserManager.releasePage(page).catch(() => {});
      if (!wasOpen && !managerWasOpen) await browserManager.closeAll().catch(() => {});
    }
    this._notify();
    onLog?.(`🔍 Verificación completada: ${results.filter((r) => r.ok).length}/${results.length} sesiones activas reales.`, 'info');
    return results;
  }

  async close(onLog) {
    if (this._sharedWithManager) {
      try {
        const { browserManager } = await import('./browser.js');
        if (this.page) await browserManager.releasePage(this.page);
      } catch { /* ignore */ }
      this._sharedWithManager = false;
    } else {
      try { if (this.context) { await this.context.close(); } } catch { /* ya cerrado */ }
    }
    this.context = null;
    this.page = null;
    if (this.active) onLog?.(`🔒 Navegador de login cerrado.`, 'info');
    this.active = null;
    this._notify();
  }

  // Borra TODAS las sesiones guardadas (elimina el perfil persistente). Requiere confirmación en UI.
  async wipeAll(onLog) {
    await this.close(onLog);
    try {
      fs.rmSync(SESSION_DIR, { recursive: true, force: true });
      writeState({});
      onLog?.(`🗑️ Todas las sesiones guardadas han sido borradas.`, 'success');
      this._notify();
      return true;
    } catch (e) {
      onLog?.(`No se pudieron borrar las sesiones: ${e.message}`, 'error');
      return false;
    }
  }

  getStatus() {
    const state = readState();
    const detected = detectInstalledBrowser();
    return {
      open: this.active,
      nativeOpen: this.nativeActive || null,
      browser: detected,
      sites: KNOWN_SITES.map((s) => {
        const norm = normalizeEntry(state[s.key]);
        return {
          key: s.key,
          label: s.label,
          url: s.url,
          checkUrl: s.checkUrl,
          lastLogin: norm.lastLogin,
          verified: norm.verified,
          verifiedAt: norm.verifiedAt,
          cookieCount: norm.cookieCount,
          lastError: norm.lastError
        };
      })
    };
  }
}

export const sessionManager = new SessionManager();
