// domainRules.js — Normalización de URLs/dominios y clasificación previa de ofertas (Fase 6).
// Determina ANTES de abrir ninguna pestaña si una oferta pertenece a un ATS directo (Greenhouse,
// Lever, Ashby, Workable…), a un portal con sesión activa (LinkedIn, GetOnBoard…) o a un portal
// que exige cuenta propia sin sesión guardada (Gupy, Workday, Taleo, Jobicy…).

import { hasPortalSession } from './sessions.js';

// Dominios de ATS directos donde se postula con formulario público sin crear cuenta
export const DIRECT_ATS_DOMAINS = [
  'greenhouse.io',
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'lever.co',
  'jobs.lever.co',
  'ashbyhq.com',
  'jobs.ashbyhq.com',
  'workable.com',
  'apply.workable.com',
  'recruitee.com',
  'smartrecruiters.com',
  'breezy.hr',
  'bamboohr.com',
  'teamtailor.com',
  'personio.de',
  'personio.com',
  'join.com',
  'factorialhr.com',
  'factorialhr.es',
  'homerun.co',
  'dover.com',
  'pinpointhq.com',
  'applytojob.com'
];

// Dominios que exigen cuenta propia obligatoria para postular
export const ACCOUNT_REQUIRED_RULES = [
  { pattern: /(^|\.)gupy\.io$/i, portalKey: 'gupy', label: 'Gupy' },
  { pattern: /(^|\.)myworkdayjobs\.com$/i, portalKey: 'workday', label: 'Workday' },
  { pattern: /(^|\.)taleo\.net$/i, portalKey: 'taleo', label: 'Taleo' },
  { pattern: /(^|\.)icims\.com$/i, portalKey: 'icims', label: 'iCIMS' },
  { pattern: /(^|\.)successfactors\.(com|eu)$/i, portalKey: 'successfactors', label: 'SAP SuccessFactors' },
  { pattern: /(^|\.)indeed\.com$/i, portalKey: 'indeed', label: 'Indeed' },
  { pattern: /(^|\.)glassdoor\.(com|es|co\.uk)$/i, portalKey: 'glassdoor', label: 'Glassdoor' },
  { pattern: /(^|\.)infojobs\.net$/i, portalKey: 'infojobs', label: 'InfoJobs' },
  { pattern: /(^|\.)vagas\.com\.br$/i, portalKey: 'vagas', label: 'Vagas.com.br' },
  { pattern: /(^|\.)bumeran\.com(\.[a-z]{2})?$/i, portalKey: 'bumeran', label: 'Bumeran' },
  { pattern: /(^|\.)computrabajo\.com$/i, portalKey: 'computrabajo', label: 'Computrabajo' },
  { pattern: /(^|\.)jobstreet\.com$/i, portalKey: 'jobstreet', label: 'JobStreet' },
  { pattern: /(^|\.)hiredly\.com$/i, portalKey: 'hiredly', label: 'Hiredly' },
  { pattern: /(^|\.)zhipin\.com$/i, portalKey: 'zhipin', label: 'BOSS Zhipin' },
  { pattern: /(^|\.)liepin\.com$/i, portalKey: 'liepin', label: 'Liepin' }
];

// Normaliza una URL de oferta para deduplicación: elimina hash, parámetros de tracking (utm_*, ref, gh_jid duplicado)
// y barras finales redundantes.
export function normalizeJobUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    // Conservar solo query params que identifican la oferta (ej. gh_jid, jobId, id, currentJobId)
    const keepParams = ['gh_jid', 'jobid', 'job_id', 'id', 'currentjobid', 'jk', 'shortcode'];
    const nextParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (keepParams.includes(k.toLowerCase())) {
        nextParams.set(k.toLowerCase(), v);
      }
    }
    const qs = nextParams.toString();
    u.search = qs ? `?${qs}` : '';
    // Normalizar URL de LinkedIn /jobs/view/slug-123456789/ → /jobs/view/123456789
    if (u.hostname.endsWith('linkedin.com')) {
      const m = u.pathname.match(/\/jobs\/view\/(?:[^/?#]*?-)?(\d{7,15})/);
      if (m) u.pathname = `/jobs/view/${m[1]}`;
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.toString();
  } catch {
    return trimmed.toLowerCase().split('#')[0].split('?')[0].replace(/\/+$/, '');
  }
}

// Extrae el dominio base limpio de una URL (ej. "boards.greenhouse.io" o "oceanic.gupy.io" → "gupy.io")
export function extractDomain(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return 'unknown';
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host.endsWith('.gupy.io')) return 'gupy.io';
    if (host.endsWith('.myworkdayjobs.com')) return 'myworkdayjobs.com';
    if (host.endsWith('.greenhouse.io')) return 'greenhouse.io';
    if (host.endsWith('.lever.co')) return 'lever.co';
    if (host.endsWith('.ashbyhq.com')) return 'ashbyhq.com';
    if (host.endsWith('.workable.com')) return 'workable.com';
    if (host.endsWith('.recruitee.com')) return 'recruitee.com';
    if (host.endsWith('.breezy.hr')) return 'breezy.hr';
    if (host.endsWith('.bamboohr.com')) return 'bamboohr.com';
    if (host.endsWith('.personio.de') || host.endsWith('.personio.com')) return 'personio.com';
    if (host.endsWith('.linkedin.com')) return 'linkedin.com';
    if (host.endsWith('.getonbrd.com')) return 'getonbrd.com';
    if (host.endsWith('.jobstreet.com') || host.includes('jobstreet.com.')) return 'jobstreet.com';
    if (host.endsWith('.hiredly.com')) return 'hiredly.com';
    if (/^(?:[a-z0-9-]+\.)?glassdoor\.(?:com|es|co\.uk|de|fr|ca|com\.au|com\.br|com\.mx)$/i.test(host)) return 'glassdoor.com';
    if (/^(?:[a-z0-9-]+\.)?indeed\.(?:com|es|co\.uk|de|fr|ca|com\.au|com\.br|com\.mx)$/i.test(host)) return 'indeed.com';
    return host;
  } catch {
    return 'unknown';
  }
}

// Normaliza nombre de empresa o puesto para deduplicación secundaria (sin acentos ni sufijos "(Remote)", "(all genders)", "(m/w/d)")
export function normalizeTextKey(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\((remote|remoto|hybrid|hibrido|100%\s*remote|full[- ]?time|all\s*genders|m\/w\/d|w\/m\/d|f\/m\/x|f\/m\/d|h\/m|m\/f|gn)\)/gi, '')
    .replace(/[-–—|]\s*(remote|remoto|spain|espana|uk|united kingdom|germany|ireland|sweden|france|netherlands|europe|emea|latam|worldwide|global)\b.*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Clasifica una oferta antes de abrir el navegador:
// Devuelve { status: 'queued' | 'needs_account', priorityBoost: number, domain: string, portalKey: string | null, reason: string | null }
export function classifyJobDomain(jobUrl, platform = '', sessionChecker = hasPortalSession) {
  const domain = extractDomain(jobUrl);
  const urlLower = String(jobUrl || '').toLowerCase();

  // 1) Si la URL ya apunta directamente a una pantalla de login/signin (ej. oceanic.gupy.io/candidates/signin)
  if (/\/candidates\/signin|\/users\/sign_in|\/account\/login|\/acceso-candidatos/i.test(urlLower)) {
    const rule = ACCOUNT_REQUIRED_RULES.find((r) => r.pattern.test(domain));
    const pKey = rule?.portalKey || domain.split('.')[0];
    if (!sessionChecker(pKey)) {
      return {
        status: 'needs_account',
        priorityBoost: -10,
        domain,
        portalKey: pKey,
        reason: `auto: ${rule?.label || domain} exige cuenta propia — inicia sesión una vez en Cuentas para desbloquear sus ofertas`
      };
    }
  }

  // 2) LinkedIn
  if (domain === 'linkedin.com' || /^linkedin$/i.test(platform)) {
    const ok = sessionChecker('linkedin');
    return {
      status: ok ? 'queued' : 'needs_account',
      priorityBoost: 15,
      domain: 'linkedin.com',
      portalKey: 'linkedin',
      reason: ok ? null : 'auto: LinkedIn requiere sesión activa en Cuentas'
    };
  }

  // 3) GetOnBoard
  if (domain === 'getonbrd.com' || /^getonboard$/i.test(platform)) {
    const ok = sessionChecker('getonboard');
    return {
      status: ok ? 'queued' : 'needs_account',
      priorityBoost: 20,
      domain: 'getonbrd.com',
      portalKey: 'getonboard',
      reason: ok ? null : 'auto: GetOnBoard requiere iniciar sesión una vez en Cuentas'
    };
  }

  // 4) ATS directos (Greenhouse, Lever, Ashby, Workable, Recruitee, Breezy, BambooHR…)
  if (DIRECT_ATS_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return {
      status: 'queued',
      priorityBoost: 30,
      domain,
      portalKey: null,
      reason: null
    };
  }

  // 5) Dominios que requieren cuenta obligatoria
  for (const rule of ACCOUNT_REQUIRED_RULES) {
    if (rule.pattern.test(domain)) {
      const ok = sessionChecker(rule.portalKey);
      return {
        status: ok ? 'queued' : 'needs_account',
        priorityBoost: ok ? 10 : -10,
        domain,
        portalKey: rule.portalKey,
        reason: ok ? null : `auto: ${rule.label} exige cuenta propia — entra una vez en Cuentas → ${rule.label}`
      };
    }
  }

  // 6) Resto de portales/sitios de empresa
  return {
    status: 'queued',
    priorityBoost: 5,
    domain,
    portalKey: null,
    reason: null
  };
}
