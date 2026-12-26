// Verificación ATS sobre la capa de texto REAL del PDF compilado.
// Inspirado en el flujo /apply de MadsLorentzen/ai-job-search: un ATS lee el texto embebido
// del PDF, no la página renderizada. Aquí extraemos ese texto (pdftotext) y comprobamos:
//   - datos de contacto presentes como texto literal
//   - glifos corruptos / ilegibles (iconos donde iría el email, etc.)
//   - cobertura de las palabras clave de la oferta
// Si pdftotext no está disponible, se degrada con elegancia (available:false).
//
// NOTA DE CODIFICACIÓN: este archivo se guarda como UTF-8 limpio. Los rangos de
// caracteres problemáticos se escriben con escapes \u / \x explícitos (nunca bytes
// de control literales) para que cualquier editor/herramienta lo trate como texto.

import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const runFile = promisify(execFile);

// Descubre candidatos de pdftotext en Windows (se cachea: el disco no cambia entre llamadas).
// Cubre: Git for Windows, instalaciones de poppler en Program Files y lo que resuelva `where`.
let winCandidatesCache = null;
async function windowsPdftotextCandidates() {
  if (winCandidatesCache) return winCandidatesCache;
  const found = ['C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe'];
  // Instalaciones típicas de poppler (p. ej. C:\Program Files\poppler-24.08.0\Library\bin)
  for (const root of ['C:\\Program Files', 'C:\\Program Files (x86)']) {
    try {
      for (const dir of fs.readdirSync(root)) {
        if (!/^poppler/i.test(dir)) continue;
        for (const sub of ['Library\\bin\\pdftotext.exe', 'bin\\pdftotext.exe']) {
          const p = path.join(root, dir, sub);
          try { if (fs.existsSync(p)) found.push(p); } catch { /* seguir */ }
        }
      }
    } catch { /* raíz inaccesible: seguir */ }
  }
  // `where pdftotext`: cualquier copia en el PATH del usuario
  try {
    const { stdout } = await runFile('where', ['pdftotext'], { timeout: 5000 });
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) found.push(first);
  } catch { /* no está en PATH */ }
  winCandidatesCache = found;
  return found;
}

// Extractor de respaldo puro en JS (descomprime streams FlateDecode y extrae cadenas PDF (Tj/TJ))
// por si pdftotext no está instalado en el equipo.
function extractPdfTextJsFallback(pdfPath) {
  try {
    const buf = fs.readFileSync(pdfPath);
    const raw = buf.toString('latin1');
    const chunks = [];
    const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let m;
    while ((m = streamRe.exec(raw)) !== null) {
      const start = m.index + m[0].indexOf('\n') + 1;
      const end = m.index + m[0].lastIndexOf('endstream');
      const slice = buf.subarray(start, end);
      let decoded = '';
      try {
        decoded = zlib.inflateSync(slice).toString('utf8');
      } catch {
        decoded = slice.toString('utf8');
      }
      const strRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g;
      let sm;
      while ((sm = strRe.exec(decoded)) !== null) {
        const content = sm[1] != null ? sm[1] : (sm[2] || '').replace(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g, '$1 ');
        const clean = content.replace(/\\([nrt()])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? ' ' : c));
        if (clean.trim()) chunks.push(clean);
      }
    }
    const joined = chunks.join(' ').replace(/\s{2,}/g, ' ').trim();
    return joined.length > 20 ? joined : null;
  } catch {
    return null;
  }
}

// Extrae el texto embebido de un PDF. Usa pdftotext y si no está disponible, respaldo puro JS.
export async function extractPdfText(pdfPath) {
  const candidates = ['pdftotext'];
  if (process.platform === 'win32') {
    candidates.push(...await windowsPdftotextCandidates());
  }
  for (const bin of candidates) {
    try {
      // -enc UTF-8: fuerza salida UTF-8. Sin él, los pdftotext basados en Xpdf emiten
      // Latin-1 por defecto y cada carácter acentuado (á, ñ, Ó…) se decodifica como
      // U+FFFD, lo que dispararía falsamente el contador de glifos corruptos.
      const { stdout } = await runFile(bin, ['-enc', 'UTF-8', '-layout', pdfPath, '-'], { maxBuffer: 5 * 1024 * 1024 });
      if (stdout && stdout.trim().length > 10) return stdout;
    } catch { /* probar siguiente candidata / degradar */ }
  }
  return extractPdfTextJsFallback(pdfPath);
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Analiza el texto extraído frente a contacto + keywords. Devuelve un informe.
export function analyzePdfText(text, { email, phone, keywords = [] } = {}) {
  if (text == null) return { available: false };

  const lower = text.toLowerCase();
  const digits = (s) => String(s || '').replace(/\D/g, '');

  const contactOk = {
    email: email ? lower.includes(String(email).toLowerCase()) : null,
    phone: phone ? (digits(text).includes(digits(phone)) && digits(phone).length >= 6) : null
  };

  // Glifos sospechosos: caracteres de reemplazo (U+FFFD…U+FFFF), zona de uso privado
  // (U+E000–U+F8FF, iconos tipográficos) y caracteres de control C0.
  // Un ATS los lee como basura.
  // IMPORTANTE: se excluye \x0C (form-feed) porque pdftotext lo emite al final de CADA
  // página; contarlo penalizaría falsamente cualquier PDF de varias páginas.
  const garbled =
    (text.match(/[\uFFFD\uFFFE\uFFFF]/g) || []).length +
    (text.match(/[\uE000-\uF8FF]/g) || []).length +
    (text.match(/[\x00-\x08\x0B\x0E-\x1F]/g) || []).length;
  // Cobertura de keywords (token completo, insensible a mayúsculas Y acentos:
  // las keywords llegan plegadas — "gestion" debe casar con "gestión" en el PDF)
  const kw = (keywords || []).filter(Boolean);
  const folded = lower.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const hits = kw.filter(k => {
    const kf = String(k).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return new RegExp(`(^|[^a-z0-9+#.])${escapeRe(kf)}([^a-z0-9+#.]|$)`, 'i').test(folded);
  });
  const missing = kw.filter(k => !hits.includes(k));
  const keywordCoverage = kw.length ? Math.round((hits.length / kw.length) * 100) : null;

  const contactFail = Object.entries(contactOk).filter(([_, v]) => v === false).map(([k]) => k);

  return {
    available: true,
    length: text.length,
    contactOk,
    contactFail,
    garbled,
    keywordCoverage,
    keywordHits: hits,
    missing,
    // Score compuesto 0-100: cobertura de keywords penalizada por glifos y contacto roto
    score: Math.max(0, Math.min(100, Math.round(
      (keywordCoverage == null ? 70 : keywordCoverage) - garbled * 3 - contactFail.length * 15
    )))
  };
}

// Conveniencia: extrae + analiza en un solo paso
export async function verifyCvPdf(pdfPath, opts) {
  const text = await extractPdfText(pdfPath);
  const report = analyzePdfText(text, opts);
  return { text, report };
}
