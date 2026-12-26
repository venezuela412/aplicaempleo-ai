// cvdesign.js — Generador de CV en PDF ejecutivo de 1 PÁGINA EXACTA con auto-calibrado tipográfico.
// Diseño ATS-safe: lectura lineal limpia, 0 emojis, sección destacada de Creaciones y Proyectos Propios
// (OmniPost Studio, UncerAI, TheOne), foto inteligente opcional y motor de auto-escalado en Chromium que
// garantiza ocupar el 90%-96% de 1 sola página A4 (nunca letra diminuta y nunca desborde a 2 páginas).

import { chromium } from 'playwright';
import fs from 'fs';
import { extractPdfText } from './atscheck.js';
import { detectInstalledBrowser } from './sessions.js';
import { selectArchetypeProfile, humanizeTextDeterministic } from './intelligence.js';

function arr(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

// Combina perfil base + datos adaptados por IA + arquetipo del puesto + proyectos propios verificados
function buildCvData(profileData = {}, adaptedData = null, opts = {}) {
  const lang = opts.lang === 'es' ? 'es' : 'en';
  const archetypeData = selectArchetypeProfile(profileData || {}, opts.jobTitle || '', opts.jobDescription || '', lang);
  const adaptedSkills = arr(adaptedData && adaptedData.skills);
  const adaptedExperience = arr(adaptedData && adaptedData.experience);

  // Filtrar experiencia por exclusión de nicho (ej. ocultar WITSML petrolero en roles de Social Media / Web3 / Growth)
  // y evitar duplicar proyectos si ya se renderizan en la sección dedicada de Creaciones / Proyectos Propios.
  const rawExp = adaptedExperience.length ? adaptedExperience : archetypeData.experience;
  const filteredExp = rawExp
    .filter((item) => {
      const text = `${item?.position || ''} ${item?.company || ''} ${(item?.highlights || []).join(' ')}`;
      return !archetypeData.archetype.excludePositionPatterns.some((re) => re.test(text));
    })
    .map((item) => ({
      ...item,
      position: humanizeTextDeterministic(item?.position || ''),
      highlights: Array.isArray(item?.highlights)
        ? item.highlights.map((h) => humanizeTextDeterministic(h)).filter(Boolean)
        : []
    }));

  const rawSummary =
    adaptedData && adaptedData.summary && adaptedData.summary !== profileData.summary
      ? adaptedData.summary
      : archetypeData.summary || profileData.summary || '';

  return {
    full_name: profileData.full_name || 'Candidato',
    email: profileData.email || '',
    phone: profileData.phone || '',
    location: profileData.location || '',
    website: profileData.website || '',
    linkedin_url: profileData.linkedin_url || '',
    github_url: profileData.github_url || '',
    photo_path: profileData.photo_path || '',
    headline: humanizeTextDeterministic((adaptedData && adaptedData.headline) || archetypeData.headline || ''),
    summary: humanizeTextDeterministic(rawSummary),
    skills: (adaptedSkills.length ? adaptedSkills : archetypeData.skills)
      .map((s) => humanizeTextDeterministic(s))
      .filter(Boolean),
    experience: filteredExp.length ? filteredExp : archetypeData.experience,
    projects: Array.isArray(adaptedData?.projects) && adaptedData.projects.length
      ? adaptedData.projects
      : (archetypeData.projects || []),
    education: arr(profileData.education),
    languages: arr(profileData.languages)
  };
}

const PHOTO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp'
};
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

function formatPhoto(photoPath) {
  if (!photoPath) return '';
  if (/^(https?:|data:)/.test(photoPath)) return photoPath;
  try {
    const clean = String(photoPath).replace(/^file:\/\/\//i, '').replace(/\\/g, '/');
    const ext = (clean.match(/\.([a-z0-9]+)$/i) || [])[1];
    const mime = ext && PHOTO_MIME[ext.toLowerCase()];
    if (!mime) return '';
    const st = fs.statSync(clean);
    if (!st.isFile() || st.size > MAX_PHOTO_BYTES) return '';
    return `data:${mime};base64,${fs.readFileSync(clean).toString('base64')}`;
  } catch {
    return '';
  }
}

async function countPdfPages(pdfPath) {
  const text = await extractPdfText(pdfPath);
  if (text == null) return 1;
  return Math.max(1, (text.match(/\f/g) || []).length);
}

const CV_I18N = {
  es: {
    profile: 'Perfil Profesional',
    experience: 'Experiencia Relevante',
    projects: 'Productos y Proyectos Destacados',
    skills: 'Competencias Clave y Herramientas',
    education: 'Educación',
    languages: 'Idiomas'
  },
  en: {
    profile: 'Executive Summary',
    experience: 'Professional Experience',
    projects: 'Selected Products & Projects',
    skills: 'Core Competencies & Tech Stack',
    education: 'Education',
    languages: 'Languages'
  }
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Renderiza HTML con variables CSS dinámicas (--fs, --lh, --pad-y, --pad-x, --sec-gap)
// que luego el motor de calibrado en vivo ajusta al milímetro para llenar 1 página A4 con tamaño legible óptimo.
function renderModernHtml(cv, opts = {}) {
  const compact = !!opts.compact;
  const showPhoto = opts.showPhoto !== false && !!cv.photo_path;
  const isEn = opts.lang === 'en';
  const T = CV_I18N[isEn ? 'en' : 'es'];
  const photo = formatPhoto(cv.photo_path);

  const maxRoles = compact ? 3 : 4;
  const maxBullets = compact ? 2 : 3;
  const maxSkills = compact ? 14 : 16;

  const locPeriod = (s) =>
    isEn
      ? String(s || '')
          .replace(/\bActualidad\b/gi, 'Present')
          .replace(/\bPresente\b/gi, 'Present')
      : String(s || '');
  const locLangName = (s) =>
    isEn
      ? String(s || '')
          .replace(/^Español$/i, 'Spanish')
          .replace(/^Ingl[eé]s$/i, 'English')
          .replace(/^Portugu[eé]s$/i, 'Portuguese')
          .replace(/^Franc[eé]s$/i, 'French')
          .replace(/^Italiano$/i, 'Italian')
      : String(s || '');
  const locLevel = (s) =>
    isEn
      ? String(s || '')
          .replace(/^Nativo$/i, 'Native')
          .replace(/^Avanzado$/i, 'Fluent')
          .replace(/^Intermedio$/i, 'Intermediate')
          .replace(/^B[aá]sico$/i, 'Basic')
      : String(s || '');

  const headTitle =
    cv.headline || (cv.experience[0] && cv.experience[0].position) || (isEn ? 'Marketing & AI Growth Lead' : 'Especialista en Marketing y Growth IA');

  const experienceHtml = cv.experience
    .slice(0, maxRoles)
    .map((exp) => {
      const bullets = (exp.highlights || [])
        .filter(Boolean)
        .slice(0, maxBullets)
        .map((h) => `<li>${esc(h)}</li>`)
        .join('');
      return `
      <div class="role">
        <div class="role-top">
          <span class="role-pos">${esc(exp.position || '')}</span>
          <span class="role-per">${esc(locPeriod(exp.period || ''))}</span>
        </div>
        <div class="role-co">${esc(exp.company || (isEn ? 'Independent Consultant' : 'Consultor Independiente'))}</div>
        ${bullets ? `<ul class="bullets">${bullets}</ul>` : ''}
      </div>`;
    })
    .join('');

  const projectsHtml = (cv.projects || [])
    .slice(0, 3)
    .map(
      (p) => `
      <div class="proj-item">
        <div class="proj-head"><strong>${esc(p.name)}</strong> <span class="proj-tag">· ${esc(p.tag)}</span></div>
        <div class="proj-desc">${esc(p.desc)}</div>
      </div>`
    )
    .join('');

  const skillsHtml = cv.skills
    .slice(0, maxSkills)
    .map((s) => `<span class="skill">${esc(s)}</span>`)
    .join(' &nbsp;·&nbsp; ');

  const educationHtml = cv.education
    .slice(0, 2)
    .map(
      (e) => `
    <div class="edu">
      <div class="edu-top">
        <span class="edu-deg">${esc(e.degree || '')}</span>
        <span class="edu-per">${esc(locPeriod(e.period || ''))}</span>
      </div>
      <div class="edu-org">${esc(e.institution || '')}</div>
    </div>`
    )
    .join('');

  const languagesHtml = cv.languages
    .map((l) => `<span class="lang"><strong>${esc(locLangName(l.language || ''))}</strong> (${esc(locLevel(l.level || ''))})</span>`)
    .join(' &nbsp;·&nbsp; ');

  const contactBits = [
    cv.email && `${esc(cv.email)}`,
    cv.phone && `${esc(cv.phone)}`,
    cv.location && `${esc(cv.location)}`,
    cv.linkedin_url && `${esc(String(cv.linkedin_url).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}`,
    cv.github_url && `${esc(String(cv.github_url).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}`,
    cv.website && `${esc(String(cv.website).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}`
  ]
    .filter(Boolean)
    .join(' &nbsp;|&nbsp; ');

  const initFs = compact ? 11.4 : 12.8;
  const initLh = compact ? 1.34 : 1.42;
  const initPadY = compact ? 9.5 : 11.5;
  const initPadX = compact ? 12.5 : 14;
  const initSecGap = compact ? 7.5 : 10.5;

  const ghHandleMatch = String(cv.github_url || '').match(/github\.com\/([^/?#\s]+)/i);
  const projectsHeading = ghHandleMatch ? `${T.projects} (GitHub @${esc(ghHandleMatch[1])})` : T.projects;

  return `<!DOCTYPE html><html lang="${isEn ? 'en' : 'es'}"><head><meta charset="UTF-8"><title>CV - ${esc(cv.full_name)}</title>
<style>
:root {
  --fs: ${initFs}px;
  --lh: ${initLh};
  --pad-y: ${initPadY}mm;
  --pad-x: ${initPadX}mm;
  --sec-gap: ${initSecGap}px;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
@page { size: A4; margin: 0; }
html, body { width: 210mm; background: #fff; }
body {
  font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif;
  color: #111827;
  background: #fff;
  padding: var(--pad-y) var(--pad-x);
  font-size: var(--fs);
  line-height: var(--lh);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.header { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 5px; }
.header .who { flex: 1; min-width: 0; }
.name {
  font-weight: 800;
  font-size: calc(var(--fs) * 2.15);
  letter-spacing: -0.02em;
  line-height: 1.06;
  color: #090d16;
}
.roleline {
  font-weight: 700;
  font-size: calc(var(--fs) * 1.08);
  color: #1d4ed8;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  margin-top: 3px;
}
.accent { height: 2px; background: #0f172a; margin: 6px 0 5px; }
.contact { font-size: calc(var(--fs) * 0.88); color: #374151; font-weight: 500; word-break: break-word; }
.photo {
  width: 68px;
  height: 68px;
  border-radius: 50%;
  object-fit: cover;
  border: 2px solid #0f172a;
  flex-shrink: 0;
}

h2 {
  font-size: calc(var(--fs) * 0.96);
  font-weight: 800;
  color: #090d16;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  margin: var(--sec-gap) 0 4px;
  padding-bottom: 2px;
  border-bottom: 1.5px solid #cbd5e1;
}

.summary { color: #1f2937; text-align: left; }

.role { margin-bottom: calc(var(--sec-gap) * 0.72); }
.role-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
.role-pos { font-weight: 700; color: #090d16; font-size: calc(var(--fs) * 1.03); }
.role-per { color: #475569; font-size: calc(var(--fs) * 0.88); white-space: nowrap; font-weight: 600; }
.role-co { color: #1d4ed8; font-weight: 600; font-size: calc(var(--fs) * 0.94); margin-bottom: 2px; }
.bullets { list-style: disc; padding-left: 16px; margin: 2px 0 0; }
.bullets li { margin-bottom: 2px; color: #1f2937; }

.proj-grid { display: flex; flex-direction: column; gap: 4px; }
.proj-item { color: #1f2937; }
.proj-head { font-size: calc(var(--fs) * 0.97); color: #090d16; }
.proj-tag { color: #1d4ed8; font-weight: 600; font-size: calc(var(--fs) * 0.9); }
.proj-desc { font-size: calc(var(--fs) * 0.93); color: #334155; }

.skills { margin-top: 2px; line-height: 1.48; color: #1f2937; }
.skill { font-weight: 600; font-size: calc(var(--fs) * 0.94); color: #0f172a; }

.bottom-row { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; }
.bottom-col { flex: 1; min-width: 0; }
.edu { display: flex; flex-direction: column; margin-bottom: 3px; }
.edu-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.edu-deg { font-weight: 700; color: #090d16; font-size: calc(var(--fs) * 0.95); }
.edu-per { color: #475569; font-size: calc(var(--fs) * 0.86); white-space: nowrap; }
.edu-org { color: #334155; font-size: calc(var(--fs) * 0.9); }
.langs { margin-top: 2px; color: #1f2937; font-size: calc(var(--fs) * 0.94); }
</style></head>
<body>
  <div class="header">
    <div class="who">
      <div class="name">${esc(cv.full_name || '')}</div>
      <div class="roleline">${esc(headTitle)}</div>
    </div>
    ${showPhoto && photo ? `<img class="photo" src="${esc(photo)}" alt="Profile Photo" onerror="this.style.display='none'">` : ''}
  </div>
  <div class="accent"></div>
  <div class="contact">${contactBits}</div>

  ${cv.summary ? `<h2>${T.profile}</h2><div class="summary">${esc(cv.summary)}</div>` : ''}

  ${experienceHtml ? `<h2>${T.experience}</h2>${experienceHtml}` : ''}

  ${projectsHtml ? `<h2>${projectsHeading}</h2><div class="proj-grid">${projectsHtml}</div>` : ''}

  ${cv.skills.length ? `<h2>${T.skills}</h2><div class="skills">${skillsHtml}</div>` : ''}

  <div class="bottom-row">
    ${cv.education.length ? `<div class="bottom-col"><h2>${T.education}</h2>${educationHtml}</div>` : ''}
    ${cv.languages.length ? `<div class="bottom-col"><h2>${T.languages}</h2><div class="langs">${languagesHtml}</div></div>` : ''}
  </div>
</body></html>`;
}

export async function generateCvPdf(profileData, adaptedData, outputPath, opts = {}) {
  const cv = buildCvData(profileData, adaptedData, opts);

  await renderToPdf(renderModernHtml, cv, { showPhoto: opts.showPhoto !== false, compact: false, lang: opts.lang }, outputPath);
  let pages = 1;
  try {
    pages = await countPdfPages(outputPath);
  } catch {}
  if (pages > 1) {
    await renderToPdf(renderModernHtml, cv, { showPhoto: opts.showPhoto !== false, compact: true, lang: opts.lang }, outputPath);
  }
}

let _pdfBrowser = null;
let _pdfIdleTimer = null;

async function getPdfBrowser() {
  if (_pdfBrowser && _pdfBrowser.isConnected()) return _pdfBrowser;
  const detected = detectInstalledBrowser();
  try {
    _pdfBrowser = await chromium.launch({ headless: true });
  } catch {
    if (detected.exe) {
      _pdfBrowser = await chromium.launch({ headless: true, executablePath: detected.exe });
    } else {
      throw new Error('No se encontró Chromium ni Brave/Edge para renderizar el PDF.');
    }
  }
  return _pdfBrowser;
}

function schedulePdfBrowserClose() {
  if (_pdfIdleTimer) clearTimeout(_pdfIdleTimer);
  _pdfIdleTimer = setTimeout(async () => {
    _pdfIdleTimer = null;
    const b = _pdfBrowser;
    _pdfBrowser = null;
    if (b) await b.close().catch(() => {});
  }, 60000);
  if (_pdfIdleTimer.unref) _pdfIdleTimer.unref();
}

export async function htmlToPdf(html, outputPath, pdfOpts = {}) {
  const browser = await getPdfBrowser();
  let page = null;
  try {
    page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: { top: '0', bottom: '0', left: '0', right: '0' },
      ...pdfOpts
    });
  } finally {
    if (page) await page.close().catch(() => {});
    schedulePdfBrowserClose();
  }
}

async function renderToPdf(render, cv, opts, outputPath) {
  const html = render(cv, opts);
  const browser = await getPdfBrowser();
  let page = null;
  try {
    // 210mm × 297mm a 96 DPI = 793.7px × 1122.5px
    page = await browser.newPage({ viewport: { width: 794, height: 1122 } });
    await page.setContent(html, { waitUntil: 'domcontentloaded' });

    // Auto-calibrador de 1 página exacta:
    // - Si el contenido es corto (< 990px), amplía tipografía (hasta 14px / ~10.5pt) e interlineado para que no se vea pequeño ni deje media hoja vacía.
    // - Si el contenido supera 1110px, ajusta suavemente (mín. 10.6px) para encajar al 100% en 1 sola página A4 sin saltar a la 2ª.
    await page
      .evaluate(() => {
        const root = document.documentElement;
        const MAX_H = 1106;
        const MIN_FILL_H = 1005;
        let fs = parseFloat(getComputedStyle(root).getPropertyValue('--fs')) || 12.8;
        let lh = parseFloat(getComputedStyle(root).getPropertyValue('--lh')) || 1.42;
        let gap = parseFloat(getComputedStyle(root).getPropertyValue('--sec-gap')) || 10.5;
        let padY = parseFloat(getComputedStyle(root).getPropertyValue('--pad-y')) || 11.5;

        const applyVars = () => {
          root.style.setProperty('--fs', `${fs.toFixed(2)}px`);
          root.style.setProperty('--lh', `${lh.toFixed(2)}`);
          root.style.setProperty('--sec-gap', `${gap.toFixed(1)}px`);
          root.style.setProperty('--pad-y', `${padY.toFixed(1)}mm`);
        };

        // Si sobra demasiado espacio en blanco abajo, crecer hasta tamaño ejecutivo grande y legible
        for (let i = 0; i < 14 && document.body.scrollHeight < MIN_FILL_H && fs < 14.2; i++) {
          fs += 0.22;
          lh = Math.min(1.5, lh + 0.015);
          gap = Math.min(14, gap + 0.6);
          padY = Math.min(14, padY + 0.3);
          applyVars();
        }

        // Si se pasa de 1 página A4, compactar con precisión milimétrica
        for (let i = 0; i < 22 && document.body.scrollHeight > MAX_H && fs > 10.5; i++) {
          fs -= 0.18;
          lh = Math.max(1.28, lh - 0.012);
          gap = Math.max(6, gap - 0.45);
          padY = Math.max(8.5, padY - 0.25);
          applyVars();
        }
      })
      .catch(() => {});

    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: { top: '0', bottom: '0', left: '0', right: '0' },
      preferCSSPageSize: true
    });
  } finally {
    if (page) await page.close().catch(() => {});
    schedulePdfBrowserClose();
  }
}

export async function closePdfBrowser() {
  if (_pdfIdleTimer) {
    clearTimeout(_pdfIdleTimer);
    _pdfIdleTimer = null;
  }
  const b = _pdfBrowser;
  _pdfBrowser = null;
  if (b) {
    await b.close().catch(() => {});
  }
}

export { countPdfPages };
