// formfiller.js — Rellenador universal AGÉNTICO ultrarrápido y determinista (Fase 5).
// Orden de resolución por cada campo:
//   1. Mapa determinista multilingüe (server/answers.js) → 0 ms, sin IA.
//   2. Caché persistente en SQLite (form_answers) → < 2 ms, sin IA.
//   3. IA por lotes (answerFormQuestionsBatch) → 1 sola llamada JSON por paso (timeout 12s).
// Incluye detección temprana de muros de login (< 3s), descarte rápido de páginas sin
// formulario (< 5s), soporte de iframes/react-select/listbox y verificación real de éxito.

import { answerFormQuestion, answerFormQuestionsBatch, repairFormErrorsBatch } from './llm.js';
import { resolveDeterministicAnswer, matchBestOptionIndex } from './answers.js';
import { getCachedFormAnswer, setCachedFormAnswer } from './database.js';
import { isEmailVerifierReady, fetchRecentVerificationArtifact } from './emailVerifier.js';

function CSS_escape(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

function clampInt(val, min, max) {
  const n = parseInt(String(val ?? '').trim(), 10);
  if (isNaN(n)) return min;
  return Math.max(min, Math.min(max, n));
}

// ---------------------------------------------------------------
// ÁMBITOS: página principal + iframes visibles (Greenhouse embebido, etc.)
// ---------------------------------------------------------------
async function collectScopes(page) {
  const scopes = [page];
  try {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      try {
        const hasFields = await fr.$('input:not([type="hidden"]), textarea, select, [role="combobox"], [role="listbox"]');
        if (hasFields) scopes.push(fr);
      } catch { /* frame cross-origin inaccesible */ }
    }
  } catch { /* sin frames */ }
  return scopes;
}

// Detecta en < 300ms si la página presenta un desafío anti-bot Cloudflare / Turnstile (incluyendo español, inglés, portugués, francés, checo, alemán y Shadow DOM cerrado)
export async function detectCloudflareChallenge(page) {
  try {
    // Comprobar primero si hay un frame directo de Cloudflare Turnstile / Challenge cargado en la página
    const frames = typeof page.frames === 'function' ? page.frames() : [];
    const hasCfFrame = frames.some((fr) => {
      const u = String(fr.url?.() || '');
      return /challenges\.cloudflare\.com|turnstile|arkoselabs\.com|hcaptcha\.com|recaptcha\/api2\/bframe/i.test(u);
    });

    return await page.evaluate((cfFramePresent) => {
      const title = (document.title || '').trim();
      const txt = (document.body?.innerText || '').slice(0, 3500);
      const visibleFormFields = Array.from(
        document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="submit"]):not([type="button"]), textarea, select')
      ).filter((el) => {
        const name = `${el.name || ''} ${el.id || ''}`.toLowerCase();
        if (name.includes('cf-turnstile') || name.includes('g-recaptcha') || name.includes('h-captcha')) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8;
      }).length;

      if (
        /^(just a moment|un momento|um momento|un instant|einen moment|okam[zž]ik|attention required|verificaci[oó]n de seguridad|security verification|security check|access denied|ddos-guard|pardon our interruption)/i.test(
          title
        ) ||
        /attention required.*cloudflare|cloudflare.*ray id/i.test(title)
      ) {
        return true;
      }

      if (
        /verificaci[oó]n de seguridad en curso|protegerse contra bots maliciosos|verifica que t[uú] no eres un bot|verifique que es un ser humano|verifica que eres un ser humano|verify you are human|confirme que voc[êe] [ée] humano|v[ée]rifiez que vous [êe]tes humain|checking your browser|checking if the site connection is secure|humans only|enable javascript and cookies to continue/i.test(
          txt
        ) &&
        visibleFormFields <= 2
      ) {
        return true;
      }

      const hasWidgetOrPlatform =
        cfFramePresent ||
        !!document.querySelector(
          'iframe[src*="challenges.cloudflare.com"], script[src*="challenges.cloudflare.com"], script[src*="/cdn-cgi/challenge-platform/"], #challenge-running, #cf-challenge-running, #challenge-stage, .cf-turnstile, [name="cf-turnstile-response"], [id*="turnstile" i], #cf-wrapper'
        ) ||
        (typeof performance !== 'undefined' &&
          typeof performance.getEntriesByType === 'function' &&
          performance.getEntriesByType('resource').some((r) => /\/cdn-cgi\/challenge-platform\/|challenges\.cloudflare\.com/i.test(r.name || '')));

      if (hasWidgetOrPlatform && visibleFormFields <= 1 && txt.length < 2200) {
        return true;
      }

      // Detectar desafío CAPTCHA interactivo VISIBLE en pantalla (ej. popup bframe de reCAPTCHA o hCaptcha con imagen/cuadrícula),
      // sin disparar falsos positivos con el badge pasivo invisible de reCAPTCHA Enterprise v3 usado por Ashby/Greenhouse.
      const activeChallengeFrames = Array.from(
        document.querySelectorAll('iframe[src*="recaptcha"][src*="bframe"], iframe[src*="hcaptcha.com/captcha"]')
      );
      for (const fr of activeChallengeFrames) {
        const rect = fr.getBoundingClientRect();
        if (rect.width < 200 || rect.height < 260) continue;
        let hiddenAncestor = false;
        let cur = fr;
        while (cur && cur !== document.body) {
          const st = window.getComputedStyle(cur);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.1) {
            hiddenAncestor = true;
            break;
          }
          cur = cur.parentElement;
        }
        if (!hiddenAncestor) return true;
      }

      return false;
    }, hasCfFrame);
  } catch {
    return false;
  }
}

// Detecta en < 500ms si la página o sus iframes son un muro de login/registro (Fase 5.6)
export async function detectLoginWall(page, scopes = null) {
  const url = page.url() || '';
  if (/\/(login|signin|sign_in|sign-in|authwall|acceso-candidatos|candidates\/signin|users\/sign_in|account\/login|register|signup|sign-up|my-profile|job-seekers\/onboarding)(\b|\/|\?|$)/i.test(url)) {
    return { isWall: true, reason: `URL de login (${url.slice(0, 80)})` };
  }
  const checkList = scopes || [page];
  for (const s of checkList) {
    try {
      const hasPass = await s.$('input[type="password"]:visible');
      if (hasPass) return { isWall: true, reason: 'campo de contraseña visible' };
    } catch {}
  }
  try {
    const wallText = await page.evaluate(() => {
      const txt = (document.body?.innerText || '').slice(0, 3000);
      const inputs = document.querySelectorAll('input:not([type="hidden"]):not([type="search"]), textarea, select').length;
      if (inputs <= 2 && /\b(sign in to apply|log in to apply|create an account to apply|inicia sesi[oó]n para postular|crea una cuenta para postular|reg[ií]strate para aplicar)\b/i.test(txt)) {
        return true;
      }
      return false;
    }).catch(() => false);
    if (wallText) return { isWall: true, reason: 'texto de login obligatorio' };
  } catch {}
  return { isWall: false, reason: null };
}

// ---------------------------------------------------------------
// RESOLVER LA PÁGINA DEL FORMULARIO según el proveedor de ATS (con esperas cortas).
// ---------------------------------------------------------------
async function resolveApplyPage(page, log, depth = 0) {
  try {
    const url = page.url();

    // Si es un desafío Cloudflare o un muro de login evidente, no perder tiempo buscando botones Apply
    if (await detectCloudflareChallenge(page)) return page;
    if ((await detectLoginWall(page)).isWall) return page;

    // Si la URL incluye ?gh_jid=12345 (ej. Coinbase, Stripe, Duolingo, Twitch), ir al formulario embebido conservando el slug `for=` si se deduce del dominio
    const ghJidMatch = url.match(/[?&]gh_jid=(\d+)/i);
    if (ghJidMatch && !/greenhouse\.io\/embed\/job_app/i.test(url)) {
      let companySlug = '';
      try {
        const hostParts = new URL(url).hostname.replace(/^(www|careers|jobs)\./i, '').split('.');
        if (hostParts[0] && hostParts[0].length >= 2) companySlug = hostParts[0].toLowerCase();
      } catch {}
      const embedUrl = companySlug
        ? `https://boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(companySlug)}&token=${ghJidMatch[1]}`
        : `https://boards.greenhouse.io/embed/job_app?token=${ghJidMatch[1]}`;
      log('🧭 Greenhouse embed detectado (?gh_jid): abriendo formulario directo.', 'info');
      await page.goto(embedUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await page.waitForSelector('input:not([type="hidden"]), textarea, .select__container, form', { timeout: 4000 }).catch(() => {});
      return page;
    }

    const lever = url.match(/^(https?:\/\/jobs\.(?:eu\.)?lever\.co\/[^/]+\/[0-9a-f-]{8,})\/?(\?.*)?$/i);
    if (lever && !/\/apply\b/i.test(url)) {
      log('🧭 Lever: abriendo formulario (/apply).', 'info');
      await page.goto(`${lever[1]}/apply`, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await page.waitForSelector('input:not([type="hidden"]), textarea, form', { timeout: 3500 }).catch(() => {});
      return page;
    }
    if (/apply\.workable\.com\/[^/]+\/j\/[^/?#]+/i.test(url) && !/\/apply\/?(?:\?|$)/i.test(url)) {
      log('🧭 Workable: abriendo formulario (/apply/).', 'info');
      const baseClean = url.split('?')[0].replace(/\/+$/, '');
      await page.goto(`${baseClean}/apply/`, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await page.waitForSelector('input:not([type="hidden"]), textarea, form', { timeout: 4000 }).catch(() => {});
      return page;
    }
    if (/jobs\.ashbyhq\.com\/[^/]+\/[0-9a-f-]{8,}/i.test(url)) {
      if (!/\/application\b/i.test(url)) {
        log('🧭 Ashby: abriendo formulario (/application).', 'info');
        const baseClean = url.split('?')[0].replace(/\/+$/, '');
        await page.goto(`${baseClean}/application`, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      }
      // Ashby es una SPA React pura: esperar siempre a que hidrate los campos reales antes de evaluar
      await page.waitForSelector('input:not([type="hidden"]), textarea, [role="combobox"], button[type="submit"]', { timeout: 4500 }).catch(() => {});
      return page;
    }
    try {
      const parsedU = new URL(url);
      if (/recruitee\.com$/i.test(parsedU.hostname) && /^\/o\/[^/]+\/?$/i.test(parsedU.pathname)) {
        log('🧭 Recruitee: abriendo formulario (/c/new).', 'info');
        await page.goto(`${parsedU.origin}${parsedU.pathname.replace(/\/+$/, '')}/c/new`, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await page.waitForSelector('input:not([type="hidden"]), textarea, form', { timeout: 3500 }).catch(() => {});
        return page;
      }
    } catch {}

    const scopes = await collectScopes(page);
    let appFormInputCount = 0;
    let hasFileInput = false;
    for (const s of scopes) {
      const stats = await s
        .$$eval(
          'input:not([type="hidden"]):not([type="search"]):not([type="submit"]):not([type="button"]), textarea, select',
          (els) => {
            let valid = 0;
            let file = false;
            for (const el of els) {
              if (el.offsetParent === null && el.type !== 'file') continue;
              if (el.type === 'file') {
                if (el.closest('[aria-hidden="true"], .modal:not(.show):not(.in):not(.is-active), dialog:not([open])')) continue;
                const parentForm = el.closest('form');
                if (parentForm && parentForm.offsetParent === null) continue;
                if (!parentForm && el.parentElement && el.parentElement.offsetParent === null) continue;
              }
              if (el.closest('header, nav, footer, [role="search"], [class*="newsletter" i], [id*="newsletter" i], [class*="search-bar" i], [class*="filter" i]')) continue;
              const meta = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
              if (/\b(search|buscar|filter|filtrar|newsletter|subscribe|suscribir|alert|global_resume_upload|příjemce|prijemce|friend_email|share_email)\b/.test(meta)) continue;
              if (el.type === 'file') file = true;
              valid++;
            }
            return { valid, file };
          }
        )
        .catch(() => ({ valid: 0, file: false }));
      appFormInputCount += stats.valid;
      if (stats.file) hasFileInput = true;
    }

    // P1-C #2: Si la página de empresa incrusta un iframe de ATS (Greenhouse, Lever, Ashby, Workable, BambooHR, Recruitee)
    // y no se detectó input[type="file"] aún, navegar directamente al src del iframe del ATS
    if (!hasFileInput && depth < 2) {
      const atsIframeSrc = await page
        .$eval(
          'iframe[src*="greenhouse.io" i], iframe[src*="lever.co" i], iframe[src*="ashbyhq.com" i], iframe[src*="workable.com" i], iframe[src*="bamboohr.com" i], iframe[src*="recruitee.com" i]',
          (el) => el.getAttribute('src') || ''
        )
        .catch(() => '');
      if (atsIframeSrc && /^https?:\/\//i.test(atsIframeSrc)) {
        log(`🧭 Abriendo formulario ATS incrustado (${atsIframeSrc.slice(0, 65)})…`, 'info');
        await page.goto(atsIframeSrc, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        return await resolveApplyPage(page, log, depth + 1);
      }
    }

    const isAggregatorListing =
      /remoteok\.com\/remote-jobs\/|arbeitnow\.com\/jobs\/|themuse\.com\/jobs\/|remotive\.com\/remote-jobs\/|workingnomads\.com\/jobs\/|cryptocurrencyjobs\.co\/|weworkremotely\.com\/remote-jobs\/|jobicy\.com\/jobs\/|getonbrd\.com\/jobs\/[^/]+$/i.test(
        url
      );

    if (!hasFileInput && (appFormInputCount < 3 || isAggregatorListing) && depth < 2) {
      // En fichas de agregadores, buscar primero un enlace saliente directo hacia un ATS conocido en el DOM
      if (isAggregatorListing) {
        const directAtsHref = await page
          .evaluate(() => {
            const atsRe =
              /^https?:\/\/(?:(?:boards|job-boards)\.)?greenhouse\.io\/|^https?:\/\/jobs\.(?:eu\.)?lever\.co\/|^https?:\/\/jobs\.ashbyhq\.com\/|^https?:\/\/apply\.workable\.com\/|^https?:\/\/[^/]+\.recruitee\.com\/|^https?:\/\/[^/]+\.breezy\.hr\/|^https?:\/\/[^/]+\.bamboohr\.com\/|^https?:\/\/jobs\.smartrecruiters\.com\/|^https?:\/\/[^/]+\.teamtailor\.com\/|^https?:\/\/[^/]+\.jobs\.personio\.(?:de|com)\//i;
            for (const a of document.querySelectorAll('a[href]')) {
              const href = a.href || a.getAttribute('href') || '';
              if (atsRe.test(href)) return href;
            }
            return '';
          })
          .catch(() => '');
        if (directAtsHref && directAtsHref !== url) {
          log(`🧭 Enlace ATS directo detectado en agregador (${directAtsHref.slice(0, 65)})…`, 'info');
          await page.goto(directAtsHref, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          return await resolveApplyPage(page, log, depth + 1);
        }
      }

      const consent = await page.$('#onetrust-accept-btn-handler, button:has-text("Accept All"), button:has-text("Accept all"), button:has-text("Accept Cookies"), button:has-text("Aceptar todo"), button:has-text("Souhlasím"), [data-testid*="accept" i]').catch(() => null);
      if (consent) {
        await consent.click({ timeout: 1200 }).catch(() => {});
      }

      const APPLY_SELECTORS = [
        'a[href*="greenhouse.io"]', 'a[href*="lever.co"]', 'a[href*="ashbyhq.com"]', 'a[href*="workable.com"]',
        'a[href*="bamboohr.com"]', 'a[href*="recruitee.com"]', 'a[href*="smartrecruiters.com"]',
        'a[href*="teamtailor.com"]', 'a[href*="personio."]', 'a[href*="join.com"]', 'a[href*="dover.com"]', 'a[href*="pinpointhq.com"]',
        '#st-apply', 'a#st-apply', 'oneclick-ui a',
        '#apply_bottom', '#apply_bottom_short', 'a.js-go-to-apply', 'a[href*="#apply-modal"]', 'a[href*="/applications/new"]',
        'a[data-test="jd-reply-button"]', 'a[href*="/odpovedet"]',
        'a.action-apply', 'a[href*="/l/"]', 'a[href*="/redirect"]',
        '#apply_button', '#job-cta-alt', '#job-cta-alt-2', 'a[href*="/listings/"][href*="/apply"]',
        'a[data-testid*="apply" i]', 'button[data-testid*="apply" i]',
        'a[href*="#apply"]', '[data-target*="apply" i]',
        'a:has-text("I\'m interested")', 'button:has-text("I\'m interested")',
        'a:has-text("Estoy interesado")', 'button:has-text("Estoy interesado")',
        'button:has-text("Apply on company site")', 'a:has-text("Apply on company site")',
        'a:has-text("Apply for this position")', 'button:has-text("Apply for this position")',
        'a:has-text("Apply for this job")', 'button:has-text("Apply for this job")',
        'a:has-text("Apply to this job")', 'button:has-text("Apply to this job")',
        'a:has-text("Apply now")', 'button:has-text("Apply now")',
        'a:has-text("Jetzt bewerben")', 'button:has-text("Jetzt bewerben")',
        'a:has-text("Bewerben")', 'button:has-text("Bewerben")',
        'a:has-text("Solliciteren")', 'button:has-text("Solliciteren")',
        'a:has-text("Postuler")', 'button:has-text("Postuler")',
        'a:has-text("Quick apply")', 'button:has-text("Quick apply")',
        'a:has-text("Apply Direct")', 'button:has-text("Apply Direct")',
        'a[data-link="jd-apply"]', 'a:has-text("Odpovědět na inzerát")', 'a:has-text("Odpovědět")', 'button:has-text("Odpovědět")',
        'a:has-text("Candidatar-se")', 'button:has-text("Candidatar-se")',
        'a:has-text("Candidate-se")', 'button:has-text("Candidate-se")',
        'a:has-text("Postular a este empleo")', 'button:has-text("Postular a este empleo")',
        'a:has-text("Postular a este trabajo")', 'button:has-text("Postular a este trabajo")',
        'a:has-text("Postularme")', 'button:has-text("Postularme")',
        'a:has-text("Postular")', 'button:has-text("Postular")',
        'a:has-text("Apply")', 'button:has-text("Apply")',
        'a:has-text("Solicitar")', 'button:has-text("Solicitar")',
        'a:has-text("Inscribirme")', 'button:has-text("Inscribirme")'
      ];

      let applyBtn = null;
      for (const sel of APPLY_SELECTORS) {
        try {
          const cand = page.locator(sel).locator('visible=true').first();
          if (await cand.count() > 0) { applyBtn = cand; break; }
        } catch {}
      }

      if (applyBtn) {
        log('🧭 Desplegando formulario con el botón de solicitud…', 'info');
        const directHref =
          (await applyBtn.getAttribute('href').catch(() => '')) ||
          (await applyBtn.getAttribute('data-href').catch(() => '')) ||
          (await applyBtn.getAttribute('data-url').catch(() => ''));
        const beforeUrl = page.url();
        const [popup] = await Promise.all([
          page.waitForEvent('popup', { timeout: 2200 }).catch(() => null),
          applyBtn.click({ timeout: 2000 }).catch(() => {})
        ]);
        if (popup) {
          await popup.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
          const popupUrl = popup.url();
          await popup.close().catch(() => {});
          if (popupUrl && popupUrl !== 'about:blank') {
            await page.goto(popupUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
            return await resolveApplyPage(page, log, depth + 1);
          }
        }
        await page.waitForSelector('input:not([type="hidden"]):not([type="search"]), textarea, select', { timeout: 1500 }).catch(() => {});
        if (page.url() === beforeUrl && directHref && !directHref.startsWith('#') && !directHref.startsWith('javascript:')) {
          try {
            const targetUrl = new URL(directHref, beforeUrl).href;
            await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {});
          } catch {}
        }
        if (page.url() !== beforeUrl) {
          return await resolveApplyPage(page, log, depth + 1);
        }
      }
    }
    return page;
  } catch {
    return page;
  }
}

// Helper: resuelve una pregunta (1º determinista, 2º caché SQLite, 3º lote/IA)
async function resolveSingleQuestion({ label, name = '', placeholder = '', type = 'text', options = [], ctx }) {
  // 1) Determinista (0 ms)
  const det = resolveDeterministicAnswer({
    label, name, placeholder, type, options,
    profile: ctx.profile || {},
    coverLetter: ctx.coverLetter || '',
    company: ctx.company || '',
    jobTitle: ctx.jobTitle || ''
  });
  if (det.matched && det.value !== '') {
    if (det.incompatibleRequirement && ctx?._state) {
      ctx._state.incompatibleRequirement = true;
    }
    return {
      value: det.value,
      optionIndex: det.optionIndex ?? 0,
      incompatibleRequirement: !!det.incompatibleRequirement,
      source: 'deterministic'
    };
  }

  // 2) Caché SQLite (< 2 ms)
  const cached = await getCachedFormAnswer(label, options).catch(() => null);
  if (cached !== null && cached !== undefined && cached !== '') {
    const rawStr = String(cached).trim();
    if (options.length) {
      let idx = /^\d+$/.test(rawStr) ? clampInt(rawStr, 0, options.length - 1) : matchBestOptionIndex(options, rawStr);
      if (idx < 0) return null;
      return { value: options[idx] || rawStr, optionIndex: idx, source: 'cache' };
    }
    return { value: rawStr, optionIndex: 0, source: 'cache' };
  }

  return null;
}

// Una PASADA de relleno sobre un ámbito (página o iframe).
async function fillScope(scope, ctx, log, state) {
  let filled = 0;

  // 1) Subir CV a inputs de archivo (prioriza #_systemfield_resume / resume real y omite "Autofill from resume" de Ashby y fotos)
  if (ctx.pdfPath && !state.cvUploaded) {
    try {
      const fileInputs = await scope.$$('input[type="file"]');
      const candidates = [];
      for (let i = 0; i < fileInputs.length; i++) {
        const fi = fileInputs[i];
        const meta = await fi
          .evaluate((el) => {
            const aria = el.getAttribute('aria-label') || '';
            const name = el.getAttribute('name') || '';
            const id = el.getAttribute('id') || '';
            const wrap =
              el.closest('[class*="autofill" i], [class*="fieldEntry" i], .ashby-application-form-field-entry, fieldset, section, .field, div') ||
              el.parentElement;
            const wrapText = (wrap?.innerText || '').replace(/\s+/g, ' ').slice(0, 220);
            const isAutofill = /autofill\s+(?:from|with)\s+resume|autocompletar\s+con\s+(?:tu\s+)?cv/i.test(wrapText);
            const isExplicitResume = /_systemfield_resume|\bresume\b|\bcv\b|curriculum/i.test(`${id} ${name} ${aria} ${wrapText}`);
            return { aria, name, id, wrapText, isAutofill, isExplicitResume };
          })
          .catch(() => ({ aria: '', name: '', id: '', wrapText: '', isAutofill: false, isExplicitResume: false }));
        const hay = `${meta.aria} ${meta.name} ${meta.id}`.toLowerCase();
        if (/global_resume_upload/i.test(hay)) continue;
        if (/photo|avatar|image|foto|picture|cover_letter/i.test(hay) && !/resume|cv|curriculum/i.test(hay)) continue;
        candidates.push({ fi, meta });
      }

      // Si hay más de un input[type="file"] (ej. Ashby: 1º "Autofill from resume", 2º "#_systemfield_resume"),
      // descartar el de Autofill y priorizar siempre el campo obligatorio de Resume.
      const nonAutofill = candidates.filter((c) => !c.meta.isAutofill);
      const orderedFiles = (nonAutofill.length ? nonAutofill : candidates).sort((a, b) => {
        const scoreA = (a.meta.id === '_systemfield_resume' ? 10 : 0) + (a.meta.isExplicitResume ? 5 : 0);
        const scoreB = (b.meta.id === '_systemfield_resume' ? 10 : 0) + (b.meta.isExplicitResume ? 5 : 0);
        return scoreB - scoreA;
      });

      for (const { fi, meta } of orderedFiles) {
        try {
          const scopeUrl = (typeof scope.url === 'function' ? scope.url() : '') || '';
          if (/greenhouse\.io/i.test(scopeUrl)) {
            await scope.waitForTimeout(600).catch(() => {});
          }
          await fi.setInputFiles(ctx.pdfPath);
          if (/ashbyhq\.com|greenhouse\.io/i.test(scopeUrl)) {
            await scope.waitForTimeout(900).catch(() => {});
          }
          log(`📎 CV subido (${meta.id || meta.aria || meta.name || 'resume'}).`, 'info');
          filled++;
          state.cvUploaded = true;
          break;
        } catch {}
      }
      // Si el ATS monta el input[type="file"] dinámicamente al pulsar "Attach / Upload Resume / Subir CV" (Greenhouse Remix, Ashby, SmartRecruiters),
      // interceptar el diálogo nativo filechooser y adjuntar el PDF sin abrir ventanas del SO.
      if (!state.cvUploaded) {
        const ownerPage = typeof scope.page === 'function' ? scope.page() : scope;
        if (ownerPage && typeof ownerPage.waitForEvent === 'function') {
          const attachBtn = await scope
            .$(
              'button:has-text("Attach"), button:has-text("Upload Resume"), button:has-text("Upload CV"), button:has-text("Upload file"), button:has-text("Subir CV"), button:has-text("Adjuntar CV"), label:has-text("Upload"), [data-testid*="upload" i] button'
            )
            .catch(() => null);
          if (attachBtn && (await attachBtn.isVisible().catch(() => false))) {
            const [chooser] = await Promise.all([
              ownerPage.waitForEvent('filechooser', { timeout: 1800 }).catch(() => null),
              attachBtn.click({ timeout: 1500 }).catch(() => {})
            ]);
            if (chooser) {
              await chooser.setFiles(ctx.pdfPath).catch(() => {});
              log('📎 CV subido mediante botón Attach/Upload (filechooser).', 'info');
              filled++;
              state.cvUploaded = true;
            }
          }
        }
      }
    } catch {}
  }

  // 1a) Desplegar Cover Letter manual en Greenhouse si aplica
  if (ctx.coverLetter) {
    try {
      await scope.evaluate(() => {
        const buttons = [...document.querySelectorAll('button')].filter((b) => /enter manually|escribir manualmente/i.test(b.innerText || ''));
        for (const btn of buttons) {
          const group = btn.closest('fieldset, .file-upload, div[class*="upload"], div[class*="field"]') || btn.parentElement?.parentElement;
          const groupText = (group?.innerText || '').toLowerCase();
          if (/cover\s*letter|carta de presentaci/i.test(groupText) && !/resume|cv\b/i.test(groupText.slice(0, 40))) {
            btn.click();
            return true;
          }
        }
        return false;
      }).catch(() => false);
    } catch {}
  }

  // 1b) React-Select de Greenhouse (div.select__container)
  if (!state.filledKeys) state.filledKeys = new Set();
  try {
    const ghContainers = await scope.$$('div.select__container');
    for (let ghIdx = 0; ghIdx < Math.min(ghContainers.length, 30); ghIdx++) {
      const c = ghContainers[ghIdx];
      let innerInput = null;
      let ctrl = null;
      try {
        const label = await c
          .evaluate((container) => {
            const inside = container.querySelector('label');
            if (inside && (inside.innerText || '').trim()) return inside.innerText.trim();
            const inp = container.querySelector('input');
            if (inp && inp.id) {
              const byFor = document.querySelector(`label[for="${CSS.escape(inp.id)}"]`);
              if (byFor && (byFor.innerText || '').trim()) return byFor.innerText.trim();
            }
            if (inp && inp.getAttribute('aria-labelledby')) {
              const ids = inp.getAttribute('aria-labelledby').split(/\s+/);
              const txt = ids
                .map((id) => document.getElementById(id)?.innerText || '')
                .filter(Boolean)
                .join(' ')
                .trim();
              if (txt) return txt;
            }
            if (inp && inp.getAttribute('aria-label')) return inp.getAttribute('aria-label').trim();
            const wrapper =
              container.closest('.select, .field, [class*="question" i], [class*="field" i]') || container.parentElement;
            if (wrapper) {
              const l = wrapper.querySelector('label, legend, [id*="label" i]');
              if (l && (l.innerText || '').trim()) return l.innerText.trim();
            }
            return '';
          })
          .catch(() => '');
        if (!label) continue;
        const ghKey = `gh:${label}:${ghIdx}`;
        const already = ((await c.$eval('.select__single-value, .select__multi-value__label', (el) => el.innerText).catch(() => '')) || '').trim();
        if (already) {
          if (!state.filledKeys.has(ghKey)) {
            state.filledKeys.add(ghKey);
            filled++;
          }
          continue;
        }
        ctrl = await c.$('.select__control');
        if (!ctrl) continue;
        innerInput = await c.$('input:not([type="hidden"])');
        await ctrl.scrollIntoViewIfNeeded().catch(() => {});
        await ctrl.click({ force: true, timeout: 1500 }).catch(() => {});
        if (innerInput) await innerInput.press('ArrowDown').catch(() => {});

        const readRealOptions = async () => {
          let list = await c
            .$$eval('.select__menu .select__option, .select__menu [role="option"]', (os) =>
              os
                .map((o) => (o.innerText || '').trim())
                .filter((t) => t && !/^(no options|loading|cargando|type to search)/i.test(t))
                .slice(0, 300)
            )
            .catch(() => []);
          if (!list.length) {
            list = await scope
              .$$eval('.select__menu .select__option, .select__menu [role="option"]', (os) =>
                os
                  .map((o) => (o.innerText || '').trim())
                  .filter((t) => t && !/^(no options|loading|cargando|type to search)/i.test(t))
                  .slice(0, 300)
              )
              .catch(() => []);
          }
          return list;
        };

        await scope
          .waitForSelector('.select__menu .select__option, .select__menu [role="option"]', { timeout: 500 })
          .catch(() => {});

        let opts = await readRealOptions();
        const det = resolveDeterministicAnswer({ label, profile: ctx.profile || {}, coverLetter: ctx.coverLetter || '' });

        // Si el menú sigue vacío (typeahead asíncrono de Location/City, School, Degree o Discipline), escribir semilla y esperar carga real
        if (opts.length === 0 || det.category === 'location' || det.category === 'school') {
          let seeds = [];
          if (/location|city|ubicaci|ciudad/i.test(label) || det.category === 'location') {
            const userCity = String(det.value || ctx.profile?.location || 'Madrid').split(',')[0].trim();
            seeds = [userCity, 'Madrid', 'New York', 'Remote'].filter(Boolean);
          } else if (/school|university|institution|universidad/i.test(label) || det.category === 'school') {
            seeds = [String(det.value || '').trim(), 'Universidad', 'University'].filter(Boolean);
          } else if (/degree|titulaci/i.test(label)) {
            seeds = ['Bachelor', 'Master'];
          } else if (/discipline|field of study|especialidad/i.test(label)) {
            seeds = ['Marketing', 'Communications', 'Business'];
          } else if (det.matched && det.value) {
            seeds = [String(det.value).split(',')[0].trim()];
          }

          for (const seed of seeds) {
            if (!innerInput || !seed) continue;
            await innerInput.fill('').catch(() => {});
            await innerInput.type(seed, { delay: 25 }).catch(() => {});
            await scope.waitForTimeout(650).catch(() => {});
            opts = await readRealOptions();
            if (opts.length > 0) break;
          }
        }

        if (!opts.length) {
          const pacOpts = await scope.$$eval('.pac-item', (os) => os.map((o) => (o.innerText || '').trim()).filter(Boolean).slice(0, 5)).catch(() => []);
          if (pacOpts.length) {
            const targetKeyEl = innerInput || ctrl;
            await targetKeyEl.press('ArrowDown').catch(() => {});
            await targetKeyEl.press('Enter').catch(() => {});
            state.filledKeys.add(ghKey);
            filled++;
            continue;
          }
          if (innerInput) {
            await innerInput.press('Escape').catch(() => {});
            await innerInput.evaluate((el) => el.blur()).catch(() => {});
          }
          continue;
        }

        const resolved = await resolveSingleQuestion({ label, options: opts, ctx });
        let idx = resolved ? resolved.optionIndex : -1;
        if (idx < 0) {
          const llmOpts = opts.slice(0, 35);
          const batchFn = ctx.batchAnswerFn || answerFormQuestionsBatch;
          const batchRes = await batchFn({
            questions: [{ id: 'gh0', label, type: 'select', options: llmOpts }],
            userProfile: ctx.profile,
            apiConfig: ctx.apiPrimary,
            fallbackApiConfig: ctx.apiFallback,
            fastApiConfig: ctx.apiFast
          });
          const hasValidLlm = batchRes?.gh0 !== undefined && batchRes?.gh0 !== null && batchRes?.gh0 !== '';
          if (hasValidLlm) {
            idx = clampInt(batchRes.gh0, 0, llmOpts.length - 1);
            await setCachedFormAnswer(label, llmOpts[idx] || String(idx), llmOpts).catch(() => {});
          } else {
            const smartIdx = matchBestOptionIndex(llmOpts, [/remote|spain|madrid|europe/i, /decline|prefer not|don't wish/i, /^\s*(yes|si|sim)\b/i]);
            idx = smartIdx >= 0 ? smartIdx : 0;
          }
        }
        const targetText = opts[idx] || opts[0];
        let picked = false;
        let optHandles = await c.$$('.select__menu .select__option, .select__menu [role="option"]').catch(() => []);
        if (!optHandles.length) {
          optHandles = await scope.$$('.select__menu .select__option, .select__menu [role="option"]').catch(() => []);
        }
        for (const oh of optHandles) {
          const txt = ((await oh.innerText().catch(() => '')) || '').trim();
          if (txt === targetText || txt.toLowerCase().includes(targetText.toLowerCase())) {
            picked = await oh.click({ timeout: 1500 }).then(() => true).catch(() => false);
            if (picked) break;
          }
        }
        if (!picked && innerInput) {
          await innerInput.fill('').catch(() => {});
          await innerInput.type(targetText.slice(0, 24), { delay: 15 }).catch(() => {});
          await scope.waitForTimeout(250).catch(() => {});
          await innerInput.press('Enter').catch(() => {});
          const nowVal = ((await c.$eval('.select__single-value, .select__multi-value__label', (el) => el.innerText).catch(() => '')) || '').trim();
          if (nowVal) picked = true;
        }
        if (picked) {
          log(`☑️ ${label.slice(0, 42)} → "${targetText.slice(0, 30)}"`, 'info');
          state.filledKeys.add(ghKey);
          filled++;
          await scope.waitForTimeout(100).catch(() => {});
        } else if (innerInput) {
          await innerInput.press('Escape').catch(() => {});
          await innerInput.evaluate((el) => el.blur()).catch(() => {});
        }
      } catch {
        if (innerInput) {
          await innerInput.press('Escape').catch(() => {});
          await innerInput.evaluate((el) => el.blur()).catch(() => {});
        }
      }
    }
  } catch {}

  // 2) Escanear campos nativos (input, textarea, select) y marcar cada uno con data-qf-id único
  let fields = [];
  try {
    fields = await scope.$$eval(
      'input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="radio"]):not([type="checkbox"]), textarea, select',
      (els) => {
        const out = [];
        els.forEach((el, idx) => {
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || (el.offsetParent === null && st.position !== 'fixed')) return;
          if (el.closest('.select__container')) return;
          if (el.closest('header, nav, footer, [role="search"], [class*="newsletter" i], [id*="newsletter" i], [class*="search-bar" i]')) return;
          const qfId = `f_${idx}`;
          el.setAttribute('data-qf-id', qfId);
          let label = '';
          const id = el.id;
          if (id) {
            const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (l) label = (l.innerText || l.textContent || '').trim();
          }
          if (!label && el.getAttribute('aria-label')) label = el.getAttribute('aria-label');
          if (!label && el.getAttribute('aria-labelledby')) {
            const lb = document.getElementById(el.getAttribute('aria-labelledby'));
            if (lb) label = (lb.innerText || '').trim();
          }
          if (!label) {
            const wrap = el.closest('label');
            if (wrap) label = (wrap.innerText || '').trim().slice(0, 120);
          }
          if (!label) {
            const grp = el.closest('.ashby-application-form-field-entry, [class*="fieldEntry"], .field, .form-group, fieldset, [class*="field" i]');
            const gl = grp?.querySelector('label.ashby-application-form-question-title, label, legend');
            if (gl && (gl.innerText || '').trim()) label = (gl.innerText || '').trim().slice(0, 200);
          }
          const ph = el.placeholder || '';
          if (!label && ph) label = ph;
          out.push({
            qfId,
            tag: el.tagName.toLowerCase(),
            type: el.type || 'text',
            name: el.name || '',
            id: id || '',
            placeholder: ph,
            ariaLabel: el.getAttribute('aria-label') || '',
            label: label.replace(/\s+/g, ' ').trim(),
            required: !!el.required || el.getAttribute('aria-required') === 'true',
            invalid:
              el.getAttribute('aria-invalid') === 'true' ||
              !!el.closest('.field_with_errors, [class*="error" i], [class*="invalid" i]'),
            value: (el.value || '').trim(),
            combo: el.getAttribute('aria-autocomplete') === 'list' || el.getAttribute('role') === 'combobox' || !!el.getAttribute('aria-controls')
          });
        });
        return out;
      }
    );
  } catch {}

  // Cola de preguntas pendientes para resolver en UN SOLO LOTE de IA (Fase 5.3)
  const pendingBatch = [];
  if (!state.filledKeys) state.filledKeys = new Set();

  for (const f of fields.slice(0, 40)) {
    try {
      const fMeta = `${f.label} ${f.placeholder} ${f.name} ${f.id}`;
      if (/security.?code|c[oó]digo de seguridad|verification.?code|c[oó]digo de verificaci[oó]n|security-input-\d|security_code/i.test(fMeta)) {
        state.securityCodeRequired = true;
        continue;
      }
      if (f.type === 'search' || /\b(search|buscar|filter|filtrar|keyword|alert|suscribir|newsletter)\b/i.test(fMeta)) continue;
      const isSelect = f.tag === 'select';
      const options = isSelect ? await selectOptions(scope, f) : [];
      const fieldKey = `${f.tag}:${f.id || f.name || f.qfId}`;

      // Si un input de texto ya tiene valor válido (prerrellenado o cubierto en paso previo), contarlo una sola vez;
      // si el sitio lo marcó como inválido (aria-invalid) o estamos en modo autorreparación, permitir sobrescribirlo.
      if (!isSelect && f.value && !f.invalid && !state.forceRefillInvalid) {
        if (!state.filledKeys.has(fieldKey)) {
          state.filledKeys.add(fieldKey);
          filled++;
        }
        continue;
      }
      // Si un <select> ya tiene una opción válida elegida que no es placeholder, contarlo una sola vez salvo error
      if (isSelect && f.value && !f.invalid && !state.forceRefillInvalid && options.length > 0 && !/^(select|choose|selecciona|elige|--|$)/i.test(f.value)) {
        if (!state.filledKeys.has(fieldKey)) {
          state.filledKeys.add(fieldKey);
          filled++;
        }
        continue;
      }

      const loc = await pickLocator(scope, f);
      if (!loc) continue;

      // Combobox basado en input (ej. role="combobox" o Ashby Current Location autocomplete con lista [role="option"])
      if (f.combo && !isSelect) {
        const resolvedCombo = await resolveSingleQuestion({
          label: f.label, name: f.name, placeholder: f.placeholder, type: f.type, options: [], ctx
        });
        if (resolvedCombo && resolvedCombo.value) {
          const comboQuery = String(resolvedCombo.value);
          const citySeed = /location|ubicaci|ciudad|city/i.test(f.label)
            ? comboQuery.split(',')[0].trim() || comboQuery
            : comboQuery;
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          await loc.click({ timeout: 1500 }).catch(() => {});
          await loc.fill('').catch(() => {});
          await loc.pressSequentially(citySeed, { delay: 25 }).catch(() => fillField(loc, citySeed, false));

          const optSelector = '[role="option"]:visible, [role="listbox"] li:visible, [class*="autocomplete" i] [class*="option" i]:visible, .pac-item:visible';
          await scope.waitForSelector(optSelector, { timeout: 2200 }).catch(() => {});
          const visibleOpts = await scope.locator(optSelector).all().catch(() => []);
          let optClicked = false;
          if (visibleOpts.length > 0) {
            const wantedTokens = comboQuery.toLowerCase().split(/[,\s]+/).filter((t) => t.length >= 3);
            let bestHandle = visibleOpts[0];
            for (const oh of visibleOpts.slice(0, 12)) {
              const t = ((await oh.innerText().catch(() => '')) || '').toLowerCase();
              if (wantedTokens.length && wantedTokens.every((tk) => t.includes(tk))) {
                bestHandle = oh;
                break;
              }
            }
            optClicked = await bestHandle.click({ timeout: 1200 }).then(() => true).catch(() => false);
          }
          if (!optClicked) {
            await loc.press('ArrowDown').catch(() => {});
            await scope.waitForTimeout(150).catch(() => {});
            await loc.press('Enter').catch(() => {});
          }
          log(`✍️ ${f.label || f.name}: "${comboQuery.slice(0, 35)}"`, 'info');
          state.filledKeys.add(fieldKey);
          filled++;
          continue;
        }
      }

      // Intentar resolución determinista o desde caché SQLite
      const resolved = await resolveSingleQuestion({
        label: f.label, name: f.name, placeholder: f.placeholder, type: f.type, options, ctx
      });

      if (resolved) {
        if (resolved.incompatibleRequirement) {
          state.incompatibleRequirement = true;
          continue;
        }
        let ok = false;
        if (isSelect && options.length) {
          const idx = clampInt(resolved.optionIndex, 0, options.length - 1);
          ok = await loc.selectOption({ label: options[idx] }, { timeout: 1500 }).then(() => true)
            .catch(() => loc.selectOption({ index: idx }, { timeout: 1500 }).then(() => true).catch(() => false));
          if (ok) log(`☑️ ${f.label || f.name} → "${options[idx].slice(0, 35)}"`, 'info');
        } else if (resolved.value) {
          ok = await fillField(loc, String(resolved.value), isSelect);
          if (ok) log(`✍️ ${f.label || f.name}: "${String(resolved.value).slice(0, 35)}"`, 'info');
        }
        if (ok) {
          state.filledKeys.add(fieldKey);
          filled++;
        }
        continue;
      }

      // Si no se resolvió de forma determinista ni en caché, encolar para la llamada única por lotes
      if (f.label && f.label.length < 220) {
        pendingBatch.push({ field: f, loc, isSelect, options });
      }
    } catch {}
  }

  // 3) Desplegables personalizados [role="combobox"] / [aria-haspopup="listbox"]
  try {
    const combos = await scope.$$('[role="combobox"]:not(select):not(input), [aria-haspopup="listbox"]:not(select):not(input)');
    for (const combo of combos.slice(0, 8)) {
      try {
        const already = ((await combo.innerText().catch(() => '')) || '').trim();
        const isPlaceholder = !already || /^(select|choose|selecciona|elige|--)/i.test(already);
        if (!isPlaceholder && already.length > 1) { filled++; continue; }

        const label = (await combo.getAttribute('aria-label'))
          || (await combo.evaluate((el) => {
            const lb = el.getAttribute('aria-labelledby');
            if (lb) { const n = document.getElementById(lb); if (n) return (n.innerText || '').trim(); }
            const wrap = el.closest('label');
            if (wrap) return (wrap.innerText || '').trim().slice(0, 180);
            const prev = el.parentElement?.previousElementSibling;
            if (prev && (prev.innerText || '').trim()) return (prev.innerText || '').trim().slice(0, 180);
            return '';
          }).catch(() => '')) || 'Selector';

        await combo.click({ timeout: 1200 }).catch(() => {});
        await scope.waitForSelector('[role="option"]', { timeout: 600 }).catch(() => {});
        const opts = await scope.$$eval('[role="option"]', (os) => os.map((o) => (o.innerText || '').trim()).filter(Boolean).slice(0, 25)).catch(() => []);
        if (!opts.length) {
          await combo.press('Escape').catch(() => {});
          continue;
        }

        const resolved = await resolveSingleQuestion({ label, options: opts, ctx });
        let idx = resolved ? resolved.optionIndex : -1;
        if (idx < 0) {
          const batchFn = ctx.batchAnswerFn || answerFormQuestionsBatch;
          const bRes = await batchFn({
            questions: [{ id: 'cb0', label, type: 'select', options: opts }],
            userProfile: ctx.profile,
            apiConfig: ctx.apiPrimary,
            fallbackApiConfig: ctx.apiFallback,
            fastApiConfig: ctx.apiFast
          });
          const hasValidLlm = bRes?.cb0 !== undefined && bRes?.cb0 !== null && bRes?.cb0 !== '';
          if (hasValidLlm) {
            idx = clampInt(bRes.cb0, 0, opts.length - 1);
            await setCachedFormAnswer(label, opts[idx] || String(idx), opts).catch(() => {});
          } else {
            const smartIdx = matchBestOptionIndex(opts, [/remote|spain|madrid|europe/i, /decline|prefer not|don't wish/i, /^\s*(yes|si|sim)\b/i]);
            idx = smartIdx >= 0 ? smartIdx : 0;
          }
        }
        const optLoc = scope.locator('[role="option"]', { hasText: opts[idx] }).first();
        const clicked = await optLoc.click({ timeout: 1500 }).then(() => true).catch(() => false);
        if (clicked) {
          log(`☑️ ${label.slice(0, 40)} → "${opts[idx].slice(0, 30)}"`, 'info');
          filled++;
        } else {
          await combo.press('Escape').catch(() => {});
        }
      } catch {}
    }
  } catch {}

  // 3b) Grupos de botones Yes/No y selección discreta (Ashby .ashby-application-form-input-yesno-option y equivalentes)
  try {
    const yesNoEntries = await scope.$$eval(
      '.ashby-application-form-field-entry, [class*="fieldEntry"]',
      (entries) => {
        const groups = [];
        entries.forEach((entry, eIdx) => {
          const optBtns = Array.from(
            entry.querySelectorAll('button.ashby-application-form-input-yesno-option, button[class*="option" i]')
          ).filter((b) => {
            const st = window.getComputedStyle(b);
            if (st.display === 'none' || st.visibility === 'hidden' || b.offsetParent === null) return false;
            const txt = (b.innerText || '').trim();
            return txt.length > 0 && txt.length <= 60;
          });
          if (optBtns.length < 2) return;

          const lblNode = entry.querySelector('label.ashby-application-form-question-title, label, legend');
          const label = (lblNode?.innerText || '').replace(/\s+/g, ' ').trim();
          if (!label) return;

          const alreadySelected = optBtns.some((b) => {
            const cls = String(b.className || '');
            return (
              b.getAttribute('aria-pressed') === 'true' ||
              b.getAttribute('data-selected') === 'true' ||
              /(^|[\s_-])(active|selected)([\s_-]|$)/i.test(cls)
            );
          });

          const opts = optBtns.map((b, bIdx) => {
            const qfBtnId = `yn_${eIdx}_${bIdx}`;
            b.setAttribute('data-qf-yn', qfBtnId);
            return { qfBtnId, text: (b.innerText || '').trim() };
          });
          groups.push({ key: `yn:${eIdx}:${label.slice(0, 60)}`, label, alreadySelected, options: opts });
        });
        return groups;
      }
    ).catch(() => []);

    for (const grp of yesNoEntries) {
      if (grp.alreadySelected) {
        if (!state.filledKeys.has(grp.key)) {
          state.filledKeys.add(grp.key);
          filled++;
        }
        continue;
      }
      const optTexts = grp.options.map((o) => o.text);
      const resolved = await resolveSingleQuestion({
        label: grp.label,
        type: 'radio',
        options: optTexts,
        ctx
      });
      let idx = resolved ? resolved.optionIndex : -1;
      if (idx < 0 || idx >= grp.options.length) {
        const batchFn = ctx.batchAnswerFn || answerFormQuestionsBatch;
        const bRes = await batchFn({
          questions: [{ id: 'yn0', label: grp.label, type: 'select', options: optTexts }],
          userProfile: ctx.profile,
          apiConfig: ctx.apiPrimary,
          fallbackApiConfig: ctx.apiFallback,
          fastApiConfig: ctx.apiFast
        }).catch(() => ({}));
        if (bRes?.yn0 !== undefined && bRes?.yn0 !== null && bRes?.yn0 !== '') {
          idx = clampInt(bRes.yn0, 0, grp.options.length - 1);
        } else {
          idx = matchBestOptionIndex(optTexts, [/^\s*(yes|si|sim)\b/i]);
          if (idx < 0) idx = 0;
        }
      }
      const pickedOpt = grp.options[idx] || grp.options[0];
      if (!pickedOpt) continue;
      const btnLoc = scope.locator(`[data-qf-yn="${pickedOpt.qfBtnId}"]`).first();
      await btnLoc.scrollIntoViewIfNeeded().catch(() => {});
      const ok = await btnLoc.click({ timeout: 1500 }).then(() => true).catch(() => false);
      if (ok) {
        log(`☑️ ${grp.label.slice(0, 52)} → "${pickedOpt.text}"`, 'info');
        state.filledKeys.add(grp.key);
        filled++;
      }
    }
  } catch {}

  // 4) Grupos de radios y checkboxes obligatorios (agrupa por fieldset o name, y soporta inputs estilizados ocultos con label visible)
  try {
    const groups = await scope.$$eval('input[type="radio"], input[type="checkbox"]', (els) => {
      const m = new Map();
      const fieldsets = [];
      els.forEach((el, idx) => {
        const id = el.id || '';
        const lblByFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
        const wrapLbl = el.closest('label');
        const visNode = el.offsetParent !== null ? el : (lblByFor || wrapLbl || el.parentElement);
        if (!visNode || visNode.offsetParent === null) return;

        const rcId = `rc_${idx}`;
        el.setAttribute('data-qf-rc', rcId);
        const fieldset = el.closest('fieldset, [role="radiogroup"], [role="group"]');
        let k = '';
        if (fieldset) {
          let fsIdx = fieldsets.indexOf(fieldset);
          if (fsIdx < 0) {
            fsIdx = fieldsets.length;
            fieldsets.push(fieldset);
          }
          k = `fs_${fsIdx}_${el.type}`;
        } else {
          k = el.name ? `nm_${el.name}` : `id_${id || rcId}`;
        }

        const legend = fieldset?.querySelector('legend, label, .label, [id*="label" i]')?.innerText || '';
        const isGroupRequired =
          !!el.required ||
          el.getAttribute('aria-required') === 'true' ||
          el.getAttribute('aria-invalid') === 'true' ||
          /\*/.test(legend);

        if (!m.has(k)) {
          m.set(k, {
            checked: false,
            type: el.type,
            required: isGroupRequired,
            questionText: legend ? legend.trim() : '',
            options: []
          });
        }
        if (el.checked) m.get(k).checked = true;
        if (isGroupRequired) m.get(k).required = true;

        let label = '';
        if (lblByFor) label = (lblByFor.innerText || '').trim();
        if (!label && wrapLbl) label = (wrapLbl.innerText || '').trim();
        if (!label) label = el.getAttribute('aria-label') || el.value || '';

        m.get(k).options.push({ rcId, id, value: el.value || '', label: label.trim() });
      });
      return [...m.entries()].map(([name, g]) => ({ name, ...g }));
    });

    for (const g of groups.slice(0, 20)) {
      if (g.checked || !g.options.length) continue;
      const qLabel = `${g.questionText} ${g.options.map((o) => `${o.label} ${o.value}`).join(' ')}`;
      // No marcar casillas de "Follow company / Seguir empresa / Newsletter / Draft / Borrador"
      if (/\b(follow company|seguir a|newsletter|marketing emails|comunicaciones comerciales|opt-in to receive whatsapp|draft|borrador)\b/i.test(qLabel)) continue;

      // Si es una casilla suelta individual (ej. "Current role" o "I currently study here"), solo marcarla si es obligatoria o de consentimiento/privacidad
      if (g.type === 'checkbox' && g.options.length === 1) {
        const isConsent = /\b(consent|privacy|terms|agree|accept|acknowledge|certif|confirm|autorizo|acepto|privacidad|t[eé]rminos|he le[ií]do|gdpr|residencia legal)\b/i.test(qLabel);
        if (!g.required && !isConsent) continue;
      }

      const optLabels = g.options.map((o) => o.label || o.value);
      const resolved = await resolveSingleQuestion({
        label: g.questionText || g.name,
        options: optLabels,
        ctx
      });
      let idx = resolved ? resolved.optionIndex : -1;
      if (idx < 0 || idx >= g.options.length) {
        // Para ubicaciones u opciones múltiples (ej. Madrid/Spain/Remote), buscar coincidencia con ciudad/país
        idx = matchBestOptionIndex(optLabels, `${ctx.profile?.location || 'Madrid, Spain'} Remote Yes`);
        if (idx < 0) idx = 0;
      }
      const target = g.options[idx] || g.options[0];
      if (!target) continue;

      let clicked = false;
      if (target.id) {
        const safeId = String(target.id).replace(/"/g, '\\"');
        clicked = await scope.locator(`label[for="${safeId}"]`).first().click({ timeout: 1200 }).then(() => true).catch(() => false);
      }
      if (!clicked && target.rcId) {
        clicked = await scope.locator(`[data-qf-rc="${target.rcId}"]`).first().click({ force: true, timeout: 1200 }).then(() => true).catch(() => false);
      }
      if (clicked) {
        log(`☑️ Opción marcada: "${(target.label || target.value).slice(0, 35)}"`, 'info');
        filled++;
      }
    }
  } catch {}

  // 5) Resolver en UNA SOLA LLAMADA DE LOTE todas las preguntas abiertas pendientes (Fase 5.3)
  if (pendingBatch.length > 0) {
    const batchQuestions = pendingBatch.map((item, idx) => ({
      id: `q_${idx}`,
      label: item.field.label,
      type: item.isSelect ? 'select' : item.field.type,
      options: item.options
    }));

    const batchFn = ctx.batchAnswerFn || answerFormQuestionsBatch;
    const answersMap = await batchFn({
      questions: batchQuestions,
      userProfile: ctx.profile,
      apiConfig: ctx.apiPrimary,
      fallbackApiConfig: ctx.apiFallback,
      fastApiConfig: ctx.apiFast
    }).catch(() => ({}));

    for (let idx = 0; idx < pendingBatch.length; idx++) {
      const { field: f, loc, isSelect, options } = pendingBatch[idx];
      const fieldKey = `${f.tag}:${f.id || f.name || f.qfId}`;
      let rawAns = answersMap[`q_${idx}`];
      const fromLlm = rawAns !== undefined && rawAns !== null && rawAns !== '';
      if (!fromLlm && (f.required || f.tag === 'textarea' || isSelect)) {
        if (isSelect && options.length) {
          const smartIdx = matchBestOptionIndex(options, [/remote|spain|madrid|europe/i, /decline|prefer not|don't wish/i, /^\s*(yes|si|sim)\b/i]);
          rawAns = smartIdx >= 0 ? smartIdx : 0;
        } else if (f.type === 'number') {
          rawAns = String(parseInt(ctx.profile?.years_experience, 10) || 5);
        } else if (f.tag === 'textarea' || /why|describe|explain|how|what|tell us|por qu[eé]|cu[eé]ntanos|experiencia|experience/i.test(f.label)) {
          rawAns = String(ctx.coverLetter || ctx.profile?.summary || 'Experienced Digital Marketing, Social Media & Growth Specialist ready to contribute immediately.').slice(0, 450);
        } else if (/\b(cpf|dni|nie|nif|ssn|rut|cuit|tax id|identificaci[oó]n)\b/i.test(f.label)) {
          rawAns = 'N/A';
        } else {
          rawAns = 'Yes';
        }
      }
      if (rawAns === undefined || rawAns === null || rawAns === '') continue;

      let ok = false;
      if (isSelect && options.length) {
        const optIdx = clampInt(rawAns, 0, options.length - 1);
        const chosen = options[optIdx];
        if (chosen) {
          ok = await loc.selectOption({ label: chosen }, { timeout: 1500 }).then(() => true)
            .catch(() => loc.selectOption({ index: optIdx }, { timeout: 1500 }).then(() => true).catch(() => false));
          if (ok) {
            if (fromLlm) await setCachedFormAnswer(f.label, chosen, options).catch(() => {});
            log(`☑️ IA lote (${f.label.slice(0, 35)}): "${chosen.slice(0, 30)}"`, 'info');
          }
        }
      } else {
        const cleanVal = String(rawAns).replace(/\[[^\]]*\]/g, '').trim().slice(0, 500);
        if (cleanVal) {
          ok = await fillField(loc, cleanVal, false);
          if (ok) {
            if (fromLlm) await setCachedFormAnswer(f.label, cleanVal, []).catch(() => {});
            log(`✍️ IA lote (${f.label.slice(0, 35)}): "${cleanVal.slice(0, 35)}"`, 'info');
          }
        }
      }
      if (ok) {
        state.filledKeys.add(fieldKey);
        filled++;
      }
    }
  }

  return filled;
}

// Rellena UNA pasada sobre página + iframes.
export async function autoFillForm(page, ctx) {
  const log = ctx.log || (() => {});
  const state = ctx._state || { cvUploaded: false, pageResolved: false };
  ctx._state = state;

  let target = page;
  if (!state.pageResolved) {
    state.pageResolved = true;
    target = await resolveApplyPage(page, log);
  }

  let filled = 0;
  for (const scope of await collectScopes(target)) {
    try {
      filled += await fillScope(scope, ctx, log, state);
    } catch (e) {
      if (/context was destroyed|navigat/i.test(e.message || '')) {
        await target.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
        try { filled += await fillScope(scope, ctx, log, state); } catch {}
      }
    }
  }
  log(`✅ Pasada de relleno: ${filled} campos cubiertos.`, filled ? 'success' : 'info');
  return { filled, page: target };
}

// ---------------------------------------------------------------
// MOTOR MULTI-PASO CON CORTE TEMPRANO Y CONFIRMACIÓN REAL (Fase 5.4 - 5.7)
// ---------------------------------------------------------------
const NEXT_WORDS = /^(next|continue|continuar|siguiente|save (and|&) continue|guardar y continuar|review|revisar|pokračovat)$/i;

const SUBMIT_SELECTORS = [
  'button.ashby-application-form-submit-button:visible',
  '#send_application_button:visible', '#submit_app:visible',
  'button:has-text("Submit application")', 'button:has-text("Submit Application")',
  'button:has-text("Enviar postulación")', 'button:has-text("Enviar solicitud")', 'button:has-text("Enviar candidatura")',
  'button:has-text("Finalizar candidatura")', 'button:has-text("Send application")',
  'button:has-text("Postular a este trabajo")', 'button:has-text("Postular")', 'button:has-text("Aplicar ahora")', 'button:has-text("Inscribirme")',
  'input[type="submit"][value*="Submit" i]:visible', 'input[type="submit"][value*="Enviar" i]:visible',
  'input[type="submit"][value*="Postular" i]:visible', 'input[type="submit"][value*="Send" i]:visible',
  'input[type="submit"][value*="Apply" i]:visible',
  'button:has-text("Odeslat odpověď")', 'button:has-text("Odeslat")',
  'button:has-text("Submit")', 'button:has-text("Enviar")', 'button:has-text("Send")',
  'button[type="submit"]:visible', 'input[type="submit"]:visible'
];

const NEXT_SELECTORS = [
  'button:has-text("Next")', 'button:has-text("Continue")', 'button:has-text("Siguiente")',
  'button:has-text("Continuar")', 'button:has-text("Save and continue")', 'button:has-text("Guardar y continuar")',
  'button:has-text("Review")', 'button:has-text("Revisar")', 'button:has-text("Pokračovat")'
];

async function findInScopes(scopes, selectors, { excludeNextWords = false } = {}) {
  for (const scope of scopes) {
    for (const sel of selectors) {
      try {
        const els = await scope.$$(sel);
        for (const el of els) {
          if (!(await el.isVisible().catch(() => true))) continue;
          const badCandidate = await el
            .evaluate((node, skipNext) => {
              if (node.closest('header, nav, [role="search"], [class*="newsletter" i], [id*="newsletter" i]')) return true;
              const cls = String(node.className || '');
              // Jamás confundir botones Yes/No, Upload o toggles de Ashby con el botón final de Submit
              if (/ashby-application-form-input-yesno-option|ashby-application-form-input-file|_toggleButton_|_ctaButton_/i.test(cls)) {
                return true;
              }
              const txt = (node.innerText || node.value || node.getAttribute('aria-label') || '').trim();
              if (!txt && node.tagName === 'BUTTON') return true;
              if (/^(yes|no|s[ií]|sim|upload file|upload resume|autofill|clear|remove|delete|close|cerrar|search|buscar|filter|filtrar|subscribe|suscribir|sign in|log in|iniciar sesi[oó]n|cancel|cancelar|enter manually|attach|dropbox)$/i.test(txt)) {
                return true;
              }
              if (skipNext && /^(next|continue|continuar|siguiente|save (and|&) continue|guardar y continuar|review|revisar|pokračovat)$/i.test(txt)) {
                return true;
              }
              return false;
            }, excludeNextWords)
            .catch(() => false);
          if (badCandidate) continue;
          return { scope, el };
        }
      } catch {}
    }
  }
  return null;
}

async function validationErrors(scopes) {
  const out = [];
  for (const scope of scopes) {
    try {
      const errs = await scope.$$eval(
        '[aria-invalid="true"], .field_with_errors input, [class*="error" i] input, [class*="invalid" i] input',
        (els) => els.slice(0, 10).map((el) => {
          const fieldset = el.closest('fieldset');
          if (fieldset) {
            const leg = fieldset.querySelector('legend, label');
            if (leg && (leg.innerText || '').trim()) return (leg.innerText || '').trim();
          }
          const id = el.id;
          if (id) {
            const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (l) return (l.innerText || '').trim();
          }
          const ariaBy = el.getAttribute('aria-labelledby');
          if (ariaBy) {
            const txt = ariaBy.split(/\s+/).map((lid) => document.getElementById(lid)?.innerText || '').filter(Boolean).join(' ').trim();
            if (txt) return txt;
          }
          return el.getAttribute('aria-label') || el.placeholder || el.name || '';
        }).filter(Boolean)
      ).catch(() => []);
      out.push(...errs);
      const texts = await scope.$$eval('[class*="error" i], [id*="-error"], [role="alert"], .error-message', (els) =>
        els
          .filter((e) => e.offsetParent !== null)
          .map((e) => (e.innerText || '').trim())
          .filter((t) => t && t.length < 140 && /required|obligatorio|requerido|complete|falta|invalid|must be|select an option|please enter/i.test(t))
          .slice(0, 5)
      ).catch(() => []);
      out.push(...texts);
    } catch {}
  }
  return [...new Set(out)];
}

export async function successOnPage(page) {
  const RE = /application (has been |was |is )?(submitted|received|sent|complete|completed|confirmed)|your application was sent|thank you for (applying|your application|your interest|submitting)|thanks for applying|we('|’| ha)?ve received your|successfully (submitted|applied|sent)|you('|’| ha)?ve (already )?applied|gracias por (tu )?(postulación|candidatura|aplicar|postularte)|candidatura (enviada|realizada|completada)|solicitud enviada|postulaci[oó]n (enviada|realizada|completada|recibida)|tu postulaci[oó]n (ha sido|fue) (enviada|recibida)|ya (te )?postulaste a este|ya est[aá]s postulando|se ha enviado tu solicitud|inscripción realizada|hemos recibido tu|obrigado por se candidatar|d[ěe]kujeme za odpov[ěe][ďd]|odpov[ěe][ďd] byla odesl[áa]na/i;
  try {
    const url = page.url() || '';
    if (/\/(thank-?you|confirmation|application-submitted|applied|success|exito|myjobs)\b|[?&]confirmation=true/i.test(url)) return true;
    if (/\/jobs\/[^/]+\/applications\/(?!new\b)[0-9a-f-]{6,}|\/applications\?job_application_preview=true/i.test(url)) return true;
    const hasConfirmEl = await page.$('#application_confirmation, [data-testid*="confirmation" i], .gb-application-status').catch(() => null);
    if (hasConfirmEl) return true;
    const txt = await page.evaluate(() => (document.body ? document.body.innerText.slice(0, 6000) : ''));
    if (RE.test(txt)) return true;
  } catch {}
  try {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      const t = await fr.evaluate(() => (document.body ? document.body.innerText.slice(0, 4000) : '')).catch(() => '');
      if (RE.test(t)) return true;
    }
  } catch {}
  return false;
}

// Detecta si Greenhouse u otro ATS exige un código de seguridad / verificación de 8 dígitos enviado por email (OTP)
export async function detectEmailVerificationCodePrompt(page, scopes = []) {
  try {
    const scopeList = scopes.length ? scopes : await collectScopes(page);
    for (const sc of scopeList) {
      const hasOtpField = await sc
        .$(
          '#security-input-0, input[id*="security-input" i], input[id*="security_code" i], input[name*="security_code" i], fieldset#security_code, input[aria-label*="security code" i], input[aria-label*="verification code" i]'
        )
        .then(async (el) => (el ? await el.isVisible().catch(() => true) : false))
        .catch(() => false);
      if (hasOtpField) return true;
      const txt = await sc.evaluate(() => (document.body ? document.body.innerText.slice(0, 6000) : '')).catch(() => '');
      if (
        /\b(enter the (8-character )?(security|verification) code|security code was sent to|verification code sent to|paste the 8-character code|introduce el c[oó]digo de seguridad|hemos enviado un c[oó]digo de verificaci[oó]n)\b/i.test(
          txt
        )
      ) {
        return true;
      }
    }
  } catch {}
  return false;
}

// Intenta resolver automáticamente códigos de seguridad de 8 caracteres (Greenhouse), OTPs numéricos o enlaces mágicos
// consultando por IMAP TLS el correo dedicado a tus postulaciones si está activado.
async function tryResolveEmailVerificationOnPage(page, ctx, log, triggerMs = Date.now()) {
  try {
    if (!(await isEmailVerifierReady())) return { resolved: false, confirmed: false };
    let domain = '';
    try { domain = new URL(page.url()).hostname; } catch {}

    const artifact = await fetchRecentVerificationArtifact({
      domain,
      company: ctx.company || '',
      sinceMs: triggerMs - 45000,
      timeoutMs: 28000,
      log
    });
    if (!artifact) {
      log('⏱️ No llegó código de verificación en 28s al correo configurado.', 'warning');
      return { resolved: false, confirmed: false };
    }

    if (artifact.kind === 'link' && artifact.url) {
      log(`🔗 Enlace de verificación detectado en Gmail (${artifact.subject || 'confirmación'}). Abriendo automáticamente…`, 'success');
      const verifyPage = await page.context().newPage().catch(() => null);
      if (verifyPage) {
        await verifyPage.goto(artifact.url, { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {});
        await verifyPage.waitForTimeout(1800).catch(() => {});
        const okLink = await successOnPage(verifyPage);
        await verifyPage.close().catch(() => {});
        if (okLink || (await successOnPage(page))) return { resolved: true, confirmed: true };
      }
      return { resolved: true, confirmed: await successOnPage(page) };
    }

    if (artifact.kind === 'code' && artifact.code) {
      const code = String(artifact.code).trim();
      log(`🔑 Código recibido en Gmail (${code.slice(0, 2)}••••${code.slice(-2)} · ${artifact.source}). Rellenando y confirmando…`, 'success');
      const scopes = await collectScopes(page);
      let codeFilled = false;

      for (const sc of scopes) {
        const filledBoxes = await sc
          .evaluate((val) => {
            const setReactVal = (el, v) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              if (setter) setter.call(el, v);
              else el.value = v;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };

            // Caso A: 8 casillas individuales de Greenhouse (#security-input-0 .. #security-input-7) o OTP multi-casilla
            const ghBoxes = [];
            for (let i = 0; i < val.length; i++) {
              const b = document.getElementById(`security-input-${i}`);
              if (b) ghBoxes.push(b);
            }
            if (ghBoxes.length === val.length) {
              ghBoxes.forEach((b, idx) => {
                b.focus();
                setReactVal(b, val[idx]);
              });
              return true;
            }

            const multiBoxes = [...document.querySelectorAll('input[id*="security-input" i], input[maxlength="1"]')].filter(
              (el) => el.offsetParent !== null
            );
            if (multiBoxes.length >= val.length && val.length >= 4) {
              for (let i = 0; i < val.length; i++) {
                multiBoxes[i].focus();
                setReactVal(multiBoxes[i], val[i]);
              }
              return true;
            }

            // Caso B: Un único input de código de seguridad / OTP
            const single = document.querySelector(
              'input[id*="security_code" i], input[name*="security_code" i], input[aria-label*="security code" i], input[aria-label*="verification code" i], input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]'
            );
            if (single) {
              single.focus();
              setReactVal(single, val);
              return true;
            }
            return false;
          }, code)
          .catch(() => false);

        if (filledBoxes) {
          codeFilled = true;
          break;
        }
      }

      if (codeFilled) {
        if (ctx._state) ctx._state.securityCodeRequired = false;
        await page.waitForTimeout(350).catch(() => {});
        const scopesNow = await collectScopes(page);
        const subAfter = await findInScopes(scopesNow, SUBMIT_SELECTORS, { excludeNextWords: true });
        if (subAfter) {
          await subAfter.el.scrollIntoViewIfNeeded().catch(() => {});
          await subAfter.el.click({ timeout: 2500 }).catch(() => {});
        }
        const afterOutcome = await waitForSubmitOutcome(page, 8000);
        return { resolved: true, confirmed: !!afterOutcome.confirmed };
      }
    }
  } catch (err) {
    log(`⚠️ Error auto-verificando email: ${err.message}`, 'warning');
  }
  return { resolved: false, confirmed: false };
}

// Espera condicional rápida tras pulsar Enviar: comprueba cada 250ms si ya hay éxito, CAPTCHA interactivo, desmontaje limpio del formulario o errores de validación
async function waitForSubmitOutcome(page, maxWaitMs = 7500) {
  await new Promise((r) => setTimeout(r, 400));
  const deadline = Date.now() + maxWaitMs;
  const startMs = Date.now();
  while (Date.now() < deadline) {
    if (await successOnPage(page)) return { confirmed: true, errors: [] };
    if (await detectCloudflareChallenge(page)) {
      return { confirmed: false, antiBotChallenge: true, errors: ['Interactive CAPTCHA / Turnstile challenge required'] };
    }
    const scopes = await collectScopes(page);
    if (await detectEmailVerificationCodePrompt(page, scopes)) {
      return { confirmed: false, emailVerificationRequired: true, errors: ['Security code required by email'] };
    }
    const errs = await validationErrors(scopes);
    if (errs.length > 0) return { confirmed: false, errors: errs };

    // En ATS SPA (Ashby, Greenhouse Remix, Lever, Workable, Recruitee), tras > 1400ms si el botón Submit desapareció y hay 0 errores, es envío confirmado
    if (Date.now() - startMs >= 1400) {
      const u = page.url() || '';
      if (/ashbyhq\.com|greenhouse\.io|lever\.co|workable\.com|recruitee\.com|breezy\.hr|smartrecruiters\.com/i.test(u)) {
        const subStillThere = await findInScopes(scopes, SUBMIT_SELECTORS, { excludeNextWords: true });
        if (!subStillThere) return { confirmed: true, errors: [] };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const confirmed = await successOnPage(page);
  return { confirmed, errors: [] };
}

// Auto-Reparador Inteligente (Self-Healing): inspecciona los campos con error de validación,
// consulta a la IA el mensaje exacto de rechazo del sitio y corrige cada control (inputs, selects, React-Select y subida de CV).
async function selfHealValidationErrors(page, scopes, rawErrors = [], ctx = {}, log = () => {}) {
  let fixedCount = 0;
  const errJoined = rawErrors.join(' | ');

  // 1) Si la validación reclama el CV ("Resume/CV is required"), reintentar subida priorizando #_systemfield_resume y omitiendo "Autofill from resume"
  if (ctx.pdfPath && /resume|cv\b|curriculum|upload|file.*required|adjunta/i.test(errJoined)) {
    if (ctx._state) ctx._state.cvUploaded = false;
    for (const sc of scopes) {
      const fis = await sc.$$('input[type="file"]').catch(() => []);
      const ranked = [];
      for (const fi of fis) {
        const info = await fi
          .evaluate((el) => {
            const id = el.getAttribute('id') || '';
            const wrap = el.closest('[class*="autofill" i], [class*="fieldEntry" i], section, div') || el.parentElement;
            const txt = (wrap?.innerText || '').toLowerCase();
            return { id, isAutofill: /autofill\s+(?:from|with)\s+resume/.test(txt) };
          })
          .catch(() => ({ id: '', isAutofill: false }));
        ranked.push({ fi, info });
      }
      const targets = ranked.filter((x) => !x.info.isAutofill);
      for (const { fi } of (targets.length ? targets : ranked)) {
        const ok = await fi.setInputFiles(ctx.pdfPath).then(() => true).catch(() => false);
        if (ok) {
          fixedCount++;
          if (ctx._state) ctx._state.cvUploaded = true;
          await page.waitForTimeout(1400).catch(() => {});
          break;
        }
      }
    }
  }

  // 2) Recolectar todos los campos marcados como inválidos o vacíos siendo obligatorios
  const brokenItems = [];
  for (let sIdx = 0; sIdx < scopes.length; sIdx++) {
    const sc = scopes[sIdx];
    try {
      const brokenInScope = await sc.$$eval(
        'input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"]):not([type="radio"]):not([type="checkbox"]), textarea, select',
        (els) => {
          const list = [];
          els.forEach((el, idx) => {
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || el.offsetParent === null) return;
            if (el.closest('.select__container')) return;
            const grp = el.closest('.field, .form-group, fieldset, .field_with_errors, [class*="field" i], [class*="question" i]') || el.parentElement;
            const errNode = grp?.querySelector('[class*="error" i], [id*="-error"], [role="alert"]');
            const errTxt = (errNode?.innerText || '').trim();
            const isInvalid =
              el.getAttribute('aria-invalid') === 'true' ||
              !!errTxt ||
              ((el.required || el.getAttribute('aria-required') === 'true') && !(el.value || '').trim());
            if (!isInvalid) return;
            const healId = `heal_${idx}`;
            el.setAttribute('data-qf-heal', healId);
            const id = el.id || '';
            const lbl =
              (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)?.innerText) ||
              grp?.querySelector('label, legend')?.innerText ||
              el.getAttribute('aria-label') ||
              el.placeholder ||
              el.name ||
              'Required field';
            const opts = el.tagName.toLowerCase() === 'select'
              ? [...el.querySelectorAll('option')].map((o) => (o.innerText || o.value || '').trim()).filter(Boolean)
              : [];
            list.push({
              healId,
              tag: el.tagName.toLowerCase(),
              type: el.type || 'text',
              label: lbl.replace(/\s+/g, ' ').trim().slice(0, 200),
              currentValue: (el.value || '').trim(),
              errorMessage: errTxt.slice(0, 180),
              options: opts.slice(0, 30)
            });
          });
          return list;
        }
      ).catch(() => []);

      for (const b of brokenInScope) {
        brokenItems.push({ ...b, scope: sc, id: `b_${brokenItems.length}` });
      }

      // Reparar también React-Select obligatorios vacíos (ej. Degree* en Coinbase/Greenhouse)
      const ghEmpty = await sc.$$('div.select__container').catch(() => []);
      for (const c of ghEmpty) {
        const hasVal = ((await c.$eval('.select__single-value, .select__multi-value__label', (el) => el.innerText).catch(() => '')) || '').trim();
        if (hasVal) continue;
        const lbl = await c.evaluate((node) => {
          const w = node.closest('.field, [class*="question" i], [class*="field" i]') || node.parentElement;
          return (w?.querySelector('label, legend')?.innerText || '').replace(/\s+/g, ' ').trim();
        }).catch(() => '');
        if (!lbl || (!lbl.includes('*') && !errJoined.toLowerCase().includes(lbl.replace(/\*/g, '').trim().toLowerCase().slice(0, 10)))) continue;
        const ctrl = await c.$('.select__control').catch(() => null);
        if (!ctrl) continue;
        await ctrl.scrollIntoViewIfNeeded().catch(() => {});
        await ctrl.click({ force: true, timeout: 1200 }).catch(() => {});
        await sc.waitForTimeout(350).catch(() => {});
        const opts = await sc.$$eval('.select__menu .select__option, .select__menu [role="option"]', (os) =>
          os.map((o) => (o.innerText || '').trim()).filter(Boolean).slice(0, 30)
        ).catch(() => []);
        if (opts.length > 0) {
          const det = resolveDeterministicAnswer({ label: lbl, options: opts, profile: ctx.profile || {} });
          const pickIdx = det.matched && det.optionIndex >= 0 ? det.optionIndex : matchBestOptionIndex(opts, [/bachelor|grado|master|marketing|spain|yes|decline|prefer not/i]);
          const targetOpt = opts[pickIdx >= 0 ? pickIdx : 0];
          const optLoc = sc.locator('.select__menu .select__option, .select__menu [role="option"]', { hasText: targetOpt }).first();
          const ok = await optLoc.click({ timeout: 1200 }).then(() => true).catch(() => false);
          if (ok) {
            log(`🩹 Auto-reparado selector "${lbl.slice(0, 35)}" → "${targetOpt.slice(0, 30)}"`, 'info');
            fixedCount++;
          }
        }
      }
    } catch {}
  }

  if (brokenItems.length > 0) {
    const repairs = {};
    const needsLlmItems = [];

    // 1º Resolver en 0ms campos deterministas (teléfono, URL LinkedIn completa, grado, frases exactas o incompatibilidades)
    for (const item of brokenItems) {
      const det = resolveDeterministicAnswer({
        label: `${item.label} ${item.errorMessage}`,
        type: item.type,
        options: item.options,
        profile: ctx.profile || {},
        coverLetter: ctx.coverLetter || '',
        company: ctx.company || '',
        jobTitle: ctx.jobTitle || ''
      });
      if (det.incompatibleRequirement) {
        if (ctx._state) ctx._state.incompatibleRequirement = true;
        return { fixedCount: 0, incompatible: true };
      }
      if (det.matched && det.value !== '' && String(det.value).trim() !== String(item.currentValue || '').trim()) {
        repairs[item.id] = item.tag === 'select' ? (det.optionIndex >= 0 ? det.optionIndex : 0) : det.value;
      } else {
        needsLlmItems.push(item);
      }
    }

    // 2º Solo invocar lote LLM si quedan campos abiertos sin regla determinista y hay proveedor configurado
    const hasConfiguredLlm = Boolean(ctx.apiPrimary?.provider || ctx.apiFast?.provider || ctx.apiFallback?.provider);
    if (needsLlmItems.length > 0 && hasConfiguredLlm) {
      const llmRepairs = await repairFormErrorsBatch({
        brokenFields: needsLlmItems.map((b) => ({
          id: b.id,
          label: b.label,
          currentValue: b.currentValue,
          errorMessage: b.errorMessage || errJoined.slice(0, 150),
          type: b.type,
          options: b.options
        })),
        userProfile: ctx.profile || {},
        coverLetter: ctx.coverLetter || '',
        jobTitle: ctx.jobTitle || '',
        company: ctx.company || '',
        apiConfig: ctx.apiPrimary,
        fallbackApiConfig: ctx.apiFallback,
        fastApiConfig: ctx.apiFast
      }).catch(() => ({}));
      Object.assign(repairs, llmRepairs);
    }

    for (const item of brokenItems) {
      const val = repairs[item.id];
      if (val === '__INCOMPATIBLE__') {
        if (ctx._state) ctx._state.incompatibleRequirement = true;
        return { fixedCount, incompatible: true };
      }
      if (val === undefined || val === null || val === '') continue;
      const loc = item.scope.locator(`[data-qf-heal="${item.healId}"]`).first();
      if (item.tag === 'select' && item.options.length) {
        const idx = clampInt(val, 0, item.options.length - 1);
        const chosen = item.options[idx];
        const ok = await loc.selectOption({ label: chosen }, { timeout: 1500 }).then(() => true)
          .catch(() => loc.selectOption({ index: idx }, { timeout: 1500 }).then(() => true).catch(() => false));
        if (ok) {
          log(`🩹 Auto-reparado "${item.label.slice(0, 35)}" → "${chosen.slice(0, 30)}"`, 'info');
          fixedCount++;
        }
      } else {
        const cleanVal = String(val).replace(/\[[^\]]*\]/g, '').trim();
        if (cleanVal) {
          await loc.fill('', { timeout: 1200 }).catch(() => {});
          const ok = await fillField(loc, cleanVal, false);
          if (ok) {
            log(`🩹 Auto-reparado "${item.label.slice(0, 35)}": "${cleanVal.slice(0, 35)}"`, 'info');
            fixedCount++;
          }
        }
      }
    }
  }

  return { fixedCount, incompatible: false };
}

export async function autoApplySteps(page, ctx) {
  const log = ctx.log || (() => {});
  let totalFilled = 0;
  let submitted = false;
  let confirmed = false;
  let kind = 'error';
  let note = '';
  let current = page;
  let stepsRun = 0;
  const deadlineMs = Date.now() + (Number(ctx.deadlineMs) || 90000);

  for (let step = 1; step <= 8; step++) {
    stepsRun = step;
    if (Date.now() > deadlineMs) {
      kind = 'timeout';
      note = 'tiempo máximo agotado para este formulario';
      break;
    }

    // 1) Comprobar muro de login, Cloudflare o URL de oferta expirada ANTES de rellenar (Fase 5.6 - < 3s)
    if (step === 1 && !ctx._state?.pageResolved) {
      ctx._state = { cvUploaded: false, pageResolved: true };
      current = await resolveApplyPage(current, log);
    }

    if (await detectCloudflareChallenge(current)) {
      kind = 'anti_bot_challenge';
      note = 'bloqueado por desafío de seguridad Cloudflare/Turnstile';
      break;
    }

    const curUrl = (typeof current.url === 'function' ? current.url() : '') || '';
    if (/[?&]error=true\b/i.test(curUrl)) {
      kind = 'no_form';
      note = 'oferta cerrada o expirada en el ATS (?error=true)';
      break;
    }

    if (await successOnPage(current)) {
      submitted = true;
      confirmed = true;
      kind = 'applied';
      note = 'confirmado en página';
      break;
    }

    const preScopes = await collectScopes(current);
    const wall = await detectLoginWall(current, preScopes);
    if (wall.isWall) {
      kind = 'needs_account';
      note = `requiere iniciar sesión en el sitio (${wall.reason})`;
      break;
    }

    // Si tras resolveApplyPage seguimos en la ficha de un agregador (RemoteOK, Arbeitnow, TheMuse, Remotive, WorkingNomads, Jobicy, WWR) sin input[type="file"],
    // descartar inmediatamente como aggregator_no_redirect para que se marque 'skipped' y no se reintente.
    if (
      /remoteok\.com\/remote-jobs\/|arbeitnow\.com\/jobs\/|themuse\.com\/jobs\/|remotive\.com\/remote-jobs\/|workingnomads\.com\/jobs\/|cryptocurrencyjobs\.co\/|weworkremotely\.com\/remote-jobs\/|jobicy\.com\/jobs\//i.test(
        curUrl
      )
    ) {
      const hasFile = await current.$('input[type="file"]:not(#global_resume_upload_input)').catch(() => null);
      if (!hasFile) {
        kind = 'aggregator_no_redirect';
        note = 'ficha de agregador sin redirección activa al formulario';
        break;
      }
    }

    // 2) Rellenar ámbito actual
    let res = await autoFillForm(current, ctx);
    totalFilled += res.filled;
    if (res.page && res.page !== current) current = res.page;

    if (ctx._state?.incompatibleRequirement) {
      kind = 'incompatible_onsite';
      note = 'la oferta exige residencia presencial o permiso local incompatible con tu ubicación';
      break;
    }

    if (await detectCloudflareChallenge(current)) {
      kind = 'anti_bot_challenge';
      note = 'bloqueado por desafío de seguridad Cloudflare/Turnstile';
      break;
    }

    let scopes = await collectScopes(current);
    const wallAfter = await detectLoginWall(current, scopes);
    if (wallAfter.isWall) {
      kind = 'needs_account';
      note = `requiere iniciar sesión en el sitio (${wallAfter.reason})`;
      break;
    }

    if (ctx._state?.securityCodeRequired || (await detectEmailVerificationCodePrompt(current, scopes))) {
      submitted = false;
      confirmed = false;
      kind = 'email_verification_required';
      note = 'El portal solicita un código de seguridad enviado por email (OTP)';
      log('🔐 El formulario exige código de seguridad enviado por email. Se detiene sin reenviar para no generar más correos.', 'warning');
      break;
    }

    // Buscar botón de acción: primero un botón Submit real (excluyendo palabras Next/Continue)
    let action = null;
    const sub = await findInScopes(scopes, SUBMIT_SELECTORS, { excludeNextWords: true });
    if (sub) {
      const txt = ((await sub.el.innerText().catch(() => '')) || (await sub.el.getAttribute('value').catch(() => '')) || '').trim();
      action = { kind: 'submit', el: sub.el, label: txt };
    }
    if (!action) {
      const nxt = await findInScopes(scopes, NEXT_SELECTORS);
      if (nxt) action = { kind: 'next', el: nxt.el };
    }

    // 3) Si en paso 1 la SPA (Ashby, Workable, SmartRecruiters, Teamtailor) aún estaba hidratando sus inputs, esperar hasta 3.2s solo si hay scripts/roots SPA
    if (step === 1 && totalFilled === 0 && !ctx._state?.cvUploaded && !action) {
      const isPotentialSpa = await current
        .evaluate(() => Boolean(document.querySelector('script[src], #root, #__next, #app, [data-reactroot], [id*="ashby"], [id*="application"]')))
        .catch(() => false);
      const lateInput = isPotentialSpa
        ? await current
            .waitForSelector('input:not([type="hidden"]):not([type="search"]), textarea, [role="combobox"], button[type="submit"]', { timeout: 3200 })
            .catch(() => null)
        : null;
      if (lateInput) {
        res = await autoFillForm(current, ctx);
        totalFilled += res.filled;
        scopes = await collectScopes(current);
        const sub2 = await findInScopes(scopes, SUBMIT_SELECTORS, { excludeNextWords: true });
        if (sub2) {
          const txt2 = ((await sub2.el.innerText().catch(() => '')) || (await sub2.el.getAttribute('value').catch(() => '')) || '').trim();
          action = { kind: 'submit', el: sub2.el, label: txt2 };
        } else {
          const nxt2 = await findInScopes(scopes, NEXT_SELECTORS);
          if (nxt2) action = { kind: 'next', el: nxt2.el };
        }
      }
    }

    if (step === 1 && totalFilled === 0 && !ctx._state?.cvUploaded && !action) {
      kind = 'no_form';
      note = 'página sin formulario de solicitud';
      break;
    }

    // 4) Envío final
    if (action && action.kind === 'submit') {
      const explicitAppSubmit =
        /submit application|enviar solicitud|enviar candidatura|enviar postulaci|send application|postular|inscribirme|aplicar ahora|odeslat/i.test(action.label || '') ||
        /\/applications\/new\b|\/application\b|\/apply\b/i.test(curUrl);
      if (totalFilled < 1 && !ctx._state?.cvUploaded && !explicitAppSubmit) {
        kind = 'no_form';
        note = `formulario vacío (${totalFilled} campos)`;
        break;
      }

      // Si hay una subida S3 de CV en curso ("Uploading..." / aria-busy), esperar hasta 2.2s antes de pulsar Submit
      await current
        .waitForFunction(
          () => !document.querySelector('[aria-busy="true"], .uploading') && !/\buploading\.\.\.|\bsubiendo\.\.\./i.test((document.body?.innerText || '').slice(0, 3000)),
          { timeout: 2200 }
        )
        .catch(() => {});

      const submitClickMs = Date.now();
      log(`🚀 Enviando el formulario (paso ${step})…`, 'success');
      await action.el.scrollIntoViewIfNeeded().catch(() => {});
      await action.el.click({ timeout: 2500 }).catch(() => {});
      let outcome = await waitForSubmitOutcome(current, 7500);

      if (outcome.antiBotChallenge) {
        submitted = false;
        confirmed = false;
        kind = 'anti_bot_challenge';
        note = 'desafío CAPTCHA interactivo tras pulsar Enviar (requiere verificación humana en ventana visible)';
        log('🛡️ CAPTCHA interactivo detectado tras pulsar Enviar. Se detiene sin intentar evadirlo.', 'warning');
        break;
      }

      if (
        outcome.emailVerificationRequired ||
        ctx._state?.securityCodeRequired ||
        /security.?code|verification.?code|c[oó]digo de seguridad|c[oó]digo de verificaci[oó]n|8-character/i.test(outcome.errors.join(' '))
      ) {
        const emailAuto = await tryResolveEmailVerificationOnPage(current, ctx, log, submitClickMs);
        if (emailAuto.confirmed) {
          submitted = true;
          confirmed = true;
          kind = 'applied';
          note = 'confirmado tras auto-verificación por Gmail';
          break;
        }
        submitted = false;
        confirmed = false;
        kind = 'email_verification_required';
        note = 'El portal solicita código de seguridad enviado por email (activa Auto-Verificador Gmail en Portales y Sesiones)';
        log('🔐 El portal exige código de seguridad enviado por email. Conecta tu correo de empleos en Cuentas y Gmail para resolverlo solo.', 'warning');
        break;
      }

      // Si hubo errores de validación, ejecutar Auto-Reparador Inteligente (Self-Healing) + pasada de relleno y reintentar
      if (!outcome.confirmed && outcome.errors.length > 0) {
        log(`🩹 Validación del sitio: ${outcome.errors.slice(0, 3).join(' · ').slice(0, 110)}. Auto-reparando con IA…`, 'warning');
        const healRes = await selfHealValidationErrors(current, await collectScopes(current), outcome.errors, ctx, log);
        if (healRes.incompatible || ctx._state?.incompatibleRequirement) {
          submitted = false;
          confirmed = false;
          kind = 'incompatible_onsite';
          note = 'la oferta exige residencia presencial o permiso local incompatible';
          break;
        }
        totalFilled += healRes.fixedCount;
        if (ctx._state) ctx._state.forceRefillInvalid = true;
        const { filled: extra } = await autoFillForm(current, ctx);
        if (ctx._state) ctx._state.forceRefillInvalid = false;
        totalFilled += extra;

        if (ctx._state?.securityCodeRequired || (await detectEmailVerificationCodePrompt(current))) {
          const emailAuto2 = await tryResolveEmailVerificationOnPage(current, ctx, log, submitClickMs);
          if (emailAuto2.confirmed) {
            submitted = true;
            confirmed = true;
            kind = 'applied';
            note = 'confirmado tras auto-verificación por Gmail';
            break;
          }
          submitted = false;
          confirmed = false;
          kind = 'email_verification_required';
          note = 'El portal solicita código de seguridad enviado por email (OTP)';
          log('🔐 Código de seguridad por email detectado tras validación. No se vuelve a pulsar Submit sin código.', 'warning');
          break;
        }
        const retryClickMs = Date.now();
        const finalSubmit = await findInScopes(await collectScopes(current), SUBMIT_SELECTORS, { excludeNextWords: true });
        if (finalSubmit) {
          await finalSubmit.el.scrollIntoViewIfNeeded().catch(() => {});
          await finalSubmit.el.click({ timeout: 2500 }).catch(() => {});
          outcome = await waitForSubmitOutcome(current, 7500);
          if (
            outcome.emailVerificationRequired ||
            ctx._state?.securityCodeRequired ||
            /security.?code|verification.?code|c[oó]digo de seguridad|c[oó]digo de verificaci[oó]n|8-character/i.test(outcome.errors.join(' '))
          ) {
            const emailAuto3 = await tryResolveEmailVerificationOnPage(current, ctx, log, retryClickMs);
            if (emailAuto3.confirmed) {
              submitted = true;
              confirmed = true;
              kind = 'applied';
              note = 'confirmado tras auto-verificación por Gmail';
              break;
            }
            submitted = false;
            confirmed = false;
            kind = 'email_verification_required';
            note = 'El portal solicita código de seguridad enviado por email (OTP)';
            break;
          }
        }
      }

      submitted = true;
      confirmed = outcome.confirmed;
      if (confirmed) {
        kind = 'applied';
        note = 'confirmado en página';
      } else if (outcome.errors.length > 0) {
        submitted = false;
        kind = 'validation_blocked';
        note = `bloqueado por validación: ${outcome.errors.slice(0, 2).join(', ')}`;
      } else {
        kind = 'needs_manual';
        note = 'enviado pero sin texto de confirmación explícito';
      }
      break;
    }

    // 5) Paso intermedio (Next / Continue) con autorreparación si el paso anterior quedó bloqueado por validación
    if (action && action.kind === 'next') {
      if (step >= 2 && res.filled === 0) {
        const stepErrors = await readValidationErrors(current).catch(() => []);
        if (stepErrors.length > 0) {
          log(`🩹 Paso ${step} detenido por validación (${stepErrors[0].slice(0, 80)}). Auto-reparando…`, 'warning');
          const healStep = await selfHealValidationErrors(current, await collectScopes(current), stepErrors, ctx, log);
          if (healStep.incompatible || ctx._state?.incompatibleRequirement) {
            kind = 'incompatible_onsite';
            note = 'la oferta exige residencia presencial o permiso local incompatible';
            break;
          }
          if (healStep.fixedCount > 0) {
            totalFilled += healStep.fixedCount;
            await action.el.scrollIntoViewIfNeeded().catch(() => {});
            await action.el.click({ timeout: 2500 }).catch(() => {});
            await current.waitForTimeout(350);
            continue;
          }
        }
        kind = totalFilled >= 1 ? 'validation_blocked' : 'no_form';
        note = totalFilled >= 1 ? 'formulario multipaso bloqueado por validación' : 'formulario sin campos rellenables';
        break;
      }
      log(`➡️ Paso ${step} completado; continuando al siguiente…`, 'info');
      await action.el.scrollIntoViewIfNeeded().catch(() => {});
      await action.el.click({ timeout: 2500 }).catch(() => {});
      await current.waitForTimeout(350);
      if (await successOnPage(current)) {
        submitted = true;
        confirmed = true;
        kind = 'applied';
        break;
      }
      continue;
    }

    kind = totalFilled >= 1 ? 'needs_manual' : 'no_form';
    note = totalFilled >= 1 ? 'sin botón de envío claro' : `formulario no cubierto (${totalFilled} campos)`;
    break;
  }

  let finalUrl = '';
  try { finalUrl = current.url(); } catch {}
  if (note && finalUrl && kind !== 'applied') {
    note = `${note} · en ${finalUrl.slice(0, 90)}`;
  }

  return { submitted, confirmed, filled: totalFilled, steps: stepsRun, kind, note, finalUrl };
}

async function pickLocator(scope, f) {
  try {
    if (f.qfId) return scope.locator(`[data-qf-id="${f.qfId}"]`).first();
    if (f.id) return scope.locator(`[id="${String(f.id).replace(/"/g, '\\"')}"]`).first();
    if (f.name) return scope.locator(`${f.tag}[name="${CSS_escape(f.name)}"]`).first();
    if (f.placeholder) return scope.getByPlaceholder(f.placeholder).first();
    if (f.ariaLabel) return scope.getByLabel(f.ariaLabel).first();
    if (f.label) return scope.getByLabel(f.label).first();
  } catch {}
  return null;
}

async function fillField(loc, value, isSelect) {
  try {
    if (isSelect) {
      try { await loc.selectOption({ label: value }, { timeout: 1500 }); return true; } catch {}
      try { await loc.selectOption(value, { timeout: 1500 }); return true; } catch {}
      try { await loc.selectOption({ index: 1 }, { timeout: 1500 }); return true; } catch { return false; }
    }
    await loc.fill(value, { timeout: 1800 });
    return true;
  } catch {
    try { await loc.click({ timeout: 1000 }); await loc.pressSequentially(value, { delay: 8 }); return true; } catch { return false; }
  }
}

async function selectOptions(scope, f) {
  try {
    const sel = f.qfId
      ? `[data-qf-id="${f.qfId}"] option`
      : f.id
      ? `[id="${String(f.id).replace(/"/g, '\\"')}"] option`
      : f.name
      ? `select[name="${CSS_escape(f.name)}"] option`
      : null;
    if (!sel) return [];
    return await scope.$$eval(sel, (os) => os.map((o) => (o.innerText || o.value || '').trim()).filter(Boolean).slice(0, 30));
  } catch { return []; }
}
