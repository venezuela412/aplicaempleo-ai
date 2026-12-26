// Exportación Europass:
//  - generateEuropassXml(profile): ECV V3.0 (importable en el editor oficial de Europass)
//  - generateEuropassPdf(profile, outputPath): PDF con maquetación estilo Europass
// Se generan datos fieles; el XML cubre las secciones principales del esquema ECV.

import path from 'path';
import fs from 'fs';

const EU_NS = 'http://europass.cedefop.europa.eu/Europass/V3.0';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function parseArr(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

// Divide el nombre completo en Nombre / Apellidos (heurística simple)
function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/);
  if (parts.length <= 1) return { first: parts[0] || '', last: '' };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}

// Extrae años (4 dígitos) de un texto de periodo
function yearsFromPeriod(p) {
  const m = String(p || '').match(/\d{4}/g);
  return m ? m.map(Number) : [];
}

// Detecta si un periodo indica empleo actual ("2022 - Actualidad", "2023 - presente"…)
function isCurrentPeriod(p) {
  return /actual|present|hoy|now|current/i.test(String(p || ''));
}

// Genera el XML Europass (ECV V3.0)
export function generateEuropassXml(profile) {
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const { first, last } = splitName(profile.full_name);
  const skills = parseArr(profile.skills);
  const experience = parseArr(profile.experience);
  const education = parseArr(profile.education);
  const languages = parseArr(profile.languages);

  const cefr = (lvl) => {
    const m = String(lvl || '').toUpperCase().match(/A1|A2|B1|B2|C1|C2/);
    return m ? m[0] : (String(lvl || '').toUpperCase() === 'NATIVO' || /native|mother/i.test(lvl || '') ? 'C2' : '');
  };

  const proficiency = (lvl) => {
    const c = cefr(lvl);
    if (!c) return '';
    const block = (label) => `        <${label}><Level>${c}</Level></${label}>`;
    return ['Listening', 'Reading', 'SpokenInteraction', 'SpokenProduction', 'Writing'].map(block).join('\n');
  };

  const workXml = experience.map(exp => {
    const yrs = yearsFromPeriod(exp.period);
    let period = '      <Period>\n';
    if (yrs[0]) period += `        <From><Year>${yrs[0]}</Year></From>\n`;
    if (yrs[1]) period += `        <To><Year>${yrs[1]}</Year></To>\n`;
    // Solo marcar Current si el periodo lo dice explícitamente; un periodo sin
    // segundo año ("2021", "2019 - 2020 (freelance)") no implica empleo actual.
    else if (isCurrentPeriod(exp.period)) period += '        <Current>true</Current>\n';
    period += '      </Period>\n';
    const activities = (exp.highlights || []).map(h => esc(h)).join('. ');
    return `    <WorkExperience>\n${period}      <Position><Label>${esc(exp.position)}</Label></Position>\n      <Employer><Name>${esc(exp.company)}</Name></Employer>\n      <Activities>${activities}</Activities>\n    </WorkExperience>`;
  }).join('\n');

  const eduXml = education.map(ed => {
    const yrs = yearsFromPeriod(ed.period);
    let period = '      <Period>\n';
    if (yrs[0]) period += `        <From><Year>${yrs[0]}</Year></From>\n`;
    if (yrs[1]) period += `        <To><Year>${yrs[1]}</Year></To>\n`;
    period += '      </Period>\n';
    return `    <Education>\n${period}      <Title><Label>${esc(ed.degree)}</Label></Title>\n      <Organisation><Name>${esc(ed.institution)}</Name></Organisation>\n    </Education>`;
  }).join('\n');

  const mother = languages.filter(l => /nativo|native|mother/i.test(l.level || ''));
  const foreign = languages.filter(l => !/nativo|native|mother/i.test(l.level || ''));
  const motherXml = mother.map(l => `      <MotherTongue><Description><Label>${esc(l.language)}</Label></Description></MotherTongue>`).join('\n');
  const foreignXml = foreign.map(l => {
    const prof = proficiency(l.level);
    return `      <ForeignLanguage>\n        <Description><Label>${esc(l.language)}</Label></Description>\n        <ProficiencyLevel>\n${prof}\n        </ProficiencyLevel>\n      </ForeignLanguage>`;
  }).join('\n');

  const skillsXml = skills.map(s => `      <Skill><Description><Label>${esc(s)}</Label></Description></Skill>`).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<SkillsPassport xmlns="${EU_NS}" locale="es">
  <DocumentInfo>
    <DocumentType>ECV</DocumentType>
    <Bundle>false</Bundle>
    <CreationDate>${dateStr}T00:00:00Z</CreationDate>
    <LastUpdateDate>${dateStr}T00:00:00Z</LastUpdateDate>
    <XSDVersion>V3.0</XSDVersion>
    <Generator>AplicaEmpleo AUTOMATICO</Generator>
    <Comment>Exportado automaticamente. Europass ECV V3.0 compatible.</Comment>
  </DocumentInfo>
  <LearnerInfo>
    <Identification>
      <PersonName>
        <FirstName>${esc(first)}</FirstName>
        <Surname>${esc(last)}</Surname>
      </PersonName>
      <ContactInfo>
        <Address><Contact><AddressLine>${esc(profile.location)}</AddressLine><Municipality></Municipality><Country><Code></Code><Label>${esc(profile.location)}</Label></Country></Contact></Address>
        <Email><Contact>${esc(profile.email)}</Contact></Email>
        <Telephone><Contact>${esc(profile.phone)}</Contact></Telephone>
        <WebsiteList>
          ${profile.website ? `<Website><Uri>${esc(profile.website)}</Uri></Website>` : ''}
          ${profile.linkedin_url ? `<Website><Uri>${esc(profile.linkedin_url)}</Uri></Website>` : ''}
          ${profile.github_url ? `<Website><Uri>${esc(profile.github_url)}</Uri></Website>` : ''}
        </WebsiteList>
      </ContactInfo>
    </Identification>
    <Headline>
      <Description><Label>${esc(profile.summary || '')}</Label></Description>
    </Headline>
    <WorkExperienceList>
${workXml || '    '}
    </WorkExperienceList>
    <EducationList>
${eduXml || '    '}
    </EducationList>
    <Skills>
      <Linguistic>
        <MotherTongueList>
${motherXml || '        '}
        </MotherTongueList>
        <ForeignLanguageList>
${foreignXml || '        '}
        </ForeignLanguageList>
      </Linguistic>
      <Computer>
${skillsXml ? `        <Description><Label>${skills.map(s => esc(s)).join(', ')}</Label></Description>` : '        '}
      </Computer>
    </Skills>
  </LearnerInfo>
</SkillsPassport>`;

  return xml;
}

const EP_I18N = {
  es: {
    personal: 'Información personal',
    skills: 'Competencias clave y herramientas',
    languages: 'Idiomas',
    langCol: 'Idioma',
    levelCol: 'Nivel',
    education: 'Educación',
    summary: 'Perfil profesional',
    experience: 'Experiencia laboral',
    defaultRole: 'Profesional'
  },
  en: {
    personal: 'Personal Information',
    skills: 'Core Skills & Competencies',
    languages: 'Languages',
    langCol: 'Language',
    levelCol: 'Level',
    education: 'Education',
    summary: 'Professional Summary',
    experience: 'Work Experience',
    defaultRole: 'Professional'
  }
};

// Genera un PDF con maquetación estilo Europass (cabecera azul, secciones estándar EU)
export async function generateEuropassPdf(profile, outputPath, opts = {}) {
  const lang = opts.lang === 'en' ? 'en' : 'es';
  const t = EP_I18N[lang];
  const skills = parseArr(profile.skills);
  const experience = parseArr(profile.experience);
  const education = parseArr(profile.education);
  const languages = parseArr(profile.languages);

  const locPeriod = (s) => lang === 'en'
    ? String(s || '').replace(/\bActualidad\b/gi, 'Present').replace(/\bPresente\b/gi, 'Present')
    : String(s || '');
  const locLangName = (s) => lang === 'en'
    ? String(s || '').replace(/^Español$/i, 'Spanish').replace(/^Ingl[eé]s$/i, 'English').replace(/^Portugu[eé]s$/i, 'Portuguese').replace(/^Franc[eé]s$/i, 'French')
    : String(s || '');
  const locLevel = (s) => lang === 'en'
    ? String(s || '').replace(/^Nativo$/i, 'Native').replace(/^Avanzado$/i, 'Fluent').replace(/^Intermedio$/i, 'Intermediate').replace(/^B[aá]sico$/i, 'Basic')
    : String(s || '');

  const cefr = (lvl) => (String(lvl || '').toUpperCase().match(/A1|A2|B1|B2|C1|C2/) || [])[0] || '';
  const langRow = (l) => `<tr><td><strong>${esc(locLangName(l.language))}</strong></td><td>${esc(cefr(l.level) || locLevel(l.level) || '')}</td></tr>`;

  const html = `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>${esc(profile.full_name)} - CV</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Inter',sans-serif;color:#1f2937;background:#fff;padding:28mm 18mm 18mm;width:210mm}
    .ep-header{background:#0a3d91;color:#fff;padding:18px 22px;border-radius:6px;display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}
    .ep-header h1{font-size:24px;font-weight:700;letter-spacing:.3px}
    .ep-header .sub{font-size:12px;opacity:.9;margin-top:2px}
    .ep-grid{display:grid;grid-template-columns:34% 64%;gap:14px}
    .ep-col h2{font-size:11px;color:#0a3d91;text-transform:uppercase;border-bottom:2px solid #0a3d91;padding-bottom:3px;margin:0 0 7px;letter-spacing:.5px}
    .ep-section{margin-bottom:14px}
    .ep-contact{font-size:10px;color:#374151;line-height:1.7}
    .ep-contact a{color:#0a3d91;text-decoration:none}
    .ep-skill{display:inline-block;background:#eef2ff;color:#1e3a8a;border:1px solid #c7d2fe;border-radius:3px;padding:2px 7px;font-size:9.5px;margin:2px 3px 2px 0;font-weight:600}
    .ep-job{margin-bottom:9px}
    .ep-job .pos{font-size:11.5px;font-weight:700;color:#111827}
    .ep-job .meta{font-size:9.5px;color:#0a3d91;font-weight:600;margin:1px 0 2px}
    .ep-job .per{font-size:9px;color:#6b7280;margin-bottom:2px}
    .ep-job ul{margin:2px 0 0 15px;font-size:9.5px;color:#374151;line-height:1.4}
    table.langs{width:100%;border-collapse:collapse;font-size:10px}
    table.langs td{padding:3px 4px;border-bottom:1px solid #e5e7eb}
    .ep-edu{margin-bottom:6px;font-size:9.5px}
    .ep-edu .deg{font-weight:700;color:#111827}
    .ep-edu .org{color:#0a3d91;font-weight:600}
    .ep-edu .per{color:#6b7280;font-size:9px}
    .ep-headline{font-size:10px;color:#374151;line-height:1.5;background:#f8fafc;border-left:3px solid #0a3d91;padding:8px 10px;border-radius:0 4px 4px 0}
  </style></head>
  <body>
    <div class="ep-header">
      <div><h1>${esc(profile.full_name || '')}</h1><div class="sub">${esc(profile.headline || experience[0]?.position || t.defaultRole)}</div></div>
    </div>
    <div class="ep-grid">
      <div class="ep-col">
        <div class="ep-section"><h2>${esc(t.personal)}</h2>
          <div class="ep-contact">
            Email: ${esc(profile.email || '')}<br>
            ${profile.phone ? 'Tel: ' + esc(profile.phone) + '<br>' : ''}
            Location: ${esc(profile.location || '')}<br>
            ${profile.linkedin_url ? 'LinkedIn: <a href="' + esc(profile.linkedin_url) + '">' + esc(String(profile.linkedin_url).replace(/^https?:\/\//,'')) + '</a><br>' : ''}
            ${profile.github_url ? 'GitHub: <a href="' + esc(profile.github_url) + '">' + esc(String(profile.github_url).replace(/^https?:\/\//,'')) + '</a><br>' : ''}
            ${profile.website ? 'Web: <a href="' + esc(profile.website) + '">' + esc(String(profile.website).replace(/^https?:\/\//,'')) + '</a>' : ''}
          </div>
        </div>
        ${skills.length ? `<div class="ep-section"><h2>${esc(t.skills)}</h2>${skills.map(s => `<span class="ep-skill">${esc(s)}</span>`).join('')}</div>` : ''}
        ${languages.length ? `<div class="ep-section"><h2>${esc(t.languages)}</h2><table class="langs"><tr><th>${esc(t.langCol)}</th><th>${esc(t.levelCol)}</th></tr>${languages.map(langRow).join('')}</table></div>` : ''}
        ${education.length ? `<div class="ep-section"><h2>${esc(t.education)}</h2>${education.map(e => `<div class="ep-edu"><div class="deg">${esc(e.degree)}</div><div class="org">${esc(e.institution)}</div><div class="per">${esc(locPeriod(e.period))}</div></div>`).join('')}</div>` : ''}
      </div>
      <div class="ep-col">
        ${profile.summary ? `<div class="ep-section"><h2>${esc(t.summary)}</h2><div class="ep-headline">${esc(profile.summary)}</div></div>` : ''}
        <div class="ep-section"><h2>${esc(t.experience)}</h2>
          ${experience.map(e => `<div class="ep-job"><div class="pos">${esc(e.position)}</div><div class="meta">${esc(e.company)}</div><div class="per">${esc(locPeriod(e.period))}</div><ul>${(e.highlights||[]).filter(Boolean).map(h => `<li>${esc(h)}</li>`).join('')}</ul></div>`).join('')}
        </div>
      </div>
    </div>
  </body></html>`;

  // Reutiliza el Chromium compartido de cvdesign (no arranca un navegador nuevo)
  const { htmlToPdf } = await import('./cvdesign.js');
  await htmlToPdf(html, outputPath, { margin: { top: '12mm', bottom: '12mm', left: '0', right: '0' } });
}

// Escribe ambos formatos a disco y devuelve sus rutas
export async function exportEuropassAll(profile, outDir) {
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const base = (profile.full_name || 'Perfil').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 40) || 'Perfil';
  const pdfPath = path.join(outDir, `Europass_${base}.pdf`);
  const xmlPath = path.join(outDir, `Europass_${base}.xml`);
  await generateEuropassPdf(profile, pdfPath);
  fs.writeFileSync(xmlPath, generateEuropassXml(profile), 'utf8');
  return { pdfPath, xmlPath };
}
