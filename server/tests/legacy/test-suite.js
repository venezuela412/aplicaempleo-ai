// test-suite.js — Batería de estrés de AplicaEmpleo.
// Ejecutar: node test-suite.js
// Verifica de punta a punta: DB, ATS, parseo JSON, Europass, PDFs (con y sin foto,
// incluida la ruta rota), filtrado de ofertas, cadena de respaldo multi-proveedor
// y una llamada REAL al LLM local (Ollama).
//
// AISLAMIENTO: toda la suite corre contra un directorio de datos TEMPORAL
// (APLICAEMPLEO_DATA_DIR) — jamás toca server/aplicaempleo.db ni deja
// artefactos en el repositorio. La variable debe fijarse ANTES de importar
// database.js (paths.js resuelve las rutas al cargarse).

import fs from 'fs';
import os from 'os';
import path from 'path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-suite-'));
process.env.APLICAEMPLEO_DATA_DIR = DATA_DIR;
console.log('🧪 Suite aislada — directorio de datos temporal:', DATA_DIR);

const results = [];
const t = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'}  ${name}${detail ? '  —  ' + detail : ''}`);
};

const dbModule = await import('./database.js');
const { dbQuery } = dbModule;
const suiteDb = dbModule.default;

// database.js se auto-inicializa al importarse (fire-and-forget). En la DB
// temporal recién creada NO debemos llamar a initializeDatabase() en paralelo
// (duplicaría las filas semilla): esperamos a que las semillas existan.
async function waitForDbReady(maxMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const prof = await dbQuery.get('SELECT id FROM user_profile WHERE id = 1');
      const cfgRow = await dbQuery.get('SELECT id FROM search_configurations WHERE id = 1');
      if (prof && cfgRow) return;
    } catch { /* tablas aún no creadas */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('La base de datos temporal no terminó de inicializarse a tiempo.');
}
const llm = await import('./llm.js');
const { generateCvPdf } = await import('./cvdesign.js');
const { generateEuropassXml } = await import('./europass.js');
const { verifyCvPdf } = await import('./atscheck.js');
const { filterJobs } = await import('./sources.js');
const { getHardwareInfo, recommendLocalModels } = await import('./hardware.js');

// -------------------------------------------------------------
console.log('\n=== 1. BASE DE DATOS ===');
await waitForDbReady();
const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
t('Perfil existe en SQLite', !!profile?.full_name, profile?.full_name);
const cfg = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
t('Config de búsqueda existe', !!cfg, `keywords="${(cfg?.keywords || '').slice(0, 40)}…"`);

// -------------------------------------------------------------
console.log('\n=== 2. MOTOR ATS (determinista) ===');
const kws = llm.extractAtsKeywords('Buscamos React Developer con TypeScript, Node.js y AWS. React React, testing con Jest.');
t('Extracción de keywords', kws.includes('react') && kws.includes('typescript'), kws.slice(0, 6).join(', '));
const score = llm.computeAtsMatchScore(['React', 'TypeScript', 'AWS'], 'Oferta React con TypeScript en AWS. react.');
t('Score ATS alto con skills presentes', score >= 70, `score=${score}`);
const score0 = llm.computeAtsMatchScore(['Cobol', 'Fortran'], 'Oferta React con TypeScript en AWS');
t('Score ATS bajo sin coincidencias', score0 === 0, `score=${score0}`);

// -------------------------------------------------------------
console.log('\n=== 3. PARSEO JSON TOLERANTE ===');
const dirty = 'Aquí tienes el JSON:\n```json\n{"a": 1, "b": {"c": [1,2]}}\n```\nEspero que sirva.';
t('parseJsonLoose con markdown y ruido', JSON.stringify(llm.parseJsonLoose(dirty)) === JSON.stringify({ a: 1, b: { c: [1, 2] } }));

// -------------------------------------------------------------
console.log('\n=== 4. CADENA DE RESPALDO MULTI-PROVEEDOR ===');
const fakeCfg = { provider: 'gemini', geminiKey: 'K1', deepseekKey: 'K2' };
const { primary: p1, fallback: f1 } = llm.buildApiConfigWithFallback(fakeCfg, [{ name: 'gemma3:4b' }]);
t('Nube principal → respaldo Ollama', p1.provider === 'gemini' && f1?.provider === 'ollama', `${p1.provider} → ${f1?.provider}`);
const { primary: p2, fallback: f2 } = llm.buildApiConfigWithFallback({ provider: 'ollama', deepseekKey: 'K2' }, [{ name: 'gemma3:4b' }]);
t('Ollama principal → respaldo DeepSeek', p2.provider === 'ollama' && f2?.provider === 'deepseek' && f2?.apiKey === 'K2', `${p2.provider} → ${f2?.provider}`);
const { primary: p3 } = llm.buildApiConfigWithFallback({ provider: 'kimi', kimiKey: 'K3' }, []);
t('Proveedor Kimi normaliza modelo por defecto', p3.provider === 'kimi' && p3.model === 'kimi-k2-0905-preview' && p3.apiKey === 'K3', `${p3.provider} · ${p3.model}`);
const plist = llm.getProviderPublicList();
t('Lista pública de proveedores (6 cloud)', plist.length === 6 && plist.some((x) => x.badge === 'RECOMENDADO'), plist.map((x) => x.id).join(', '));

// -------------------------------------------------------------
console.log('\n=== 5. HARDWARE + RECOMENDACIÓN LOCAL ===');
const hw = await getHardwareInfo();
t('RAM detectada', hw.ramGb >= 2, `${hw.ramGb} GB RAM, ${hw.cpuCores} hilos, GPUs: ${hw.gpus.length}`);
const recos = recommendLocalModels(hw);
const reco = recos.find((m) => m.recommended);
t('Hay un modelo local RECOMENDADO', !!reco, reco ? `${reco.name} (${reco.sizeGb} GB, pide ${reco.minRamGb} GB)` : 'ninguno');
t('El recomendado cabe en la RAM del equipo', reco ? reco.fitsRam : false);

// -------------------------------------------------------------
console.log('\n=== 6. PDFs DE CV (con/sin foto y ruta rota) ===');
const OUT = path.join(DATA_DIR, '_tmp_suite');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const fakePhoto = path.join(OUT, 'avatar_test.png');
// PNG 1x1 válido (suficiente para comprobar que el pipeline con foto no rompe)
fs.writeFileSync(fakePhoto, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex'));

const photoProfile = { ...profile, photo_path: fakePhoto };
for (const [label, prof, opts] of [
  ['modern sin foto', profile, { template: 'modern', showPhoto: false }],
  ['modern CON foto', photoProfile, { template: 'modern', showPhoto: true }],
  ['modern foto ROTA (fallback)', { ...profile, photo_path: 'C:\\no\\existe\\foto.png' }, { template: 'modern', showPhoto: true }],
  ['europass', profile, { template: 'europass' }]
]) {
  const pdfPath = path.join(OUT, `suite_${label.replace(/[^a-z0-9]+/gi, '_')}.pdf`);
  try {
    await generateCvPdf(prof, null, pdfPath, opts);
    const { report } = await verifyCvPdf(pdfPath, { email: profile.email, phone: profile.phone, keywords: [] });
    const size = fs.statSync(pdfPath).size;
    t(`PDF ${label}`, size > 8000 && report.garbled === 0, `${(size / 1024).toFixed(0)} KB, glifos corruptos: ${report.garbled}, contacto email: ${report.contactOk.email}`);
  } catch (err) {
    t(`PDF ${label}`, false, err.message);
  }
}

// -------------------------------------------------------------
console.log('\n=== 7. EUROPASS XML ===');
const xml = generateEuropassXml(profile);
t('XML Europass bien formado', xml.startsWith('<?xml') && xml.includes('<LearnerInfo>') && xml.includes('</SkillsPassport>'), `${xml.length} chars`);

// -------------------------------------------------------------
console.log('\n=== 8. FILTRADO DE OFERTAS ===');
const jobs = [
  { title: 'React Dev', company: 'Acme', description: 'React frontend', tags: ['react'], location: '', remote: true },
  { title: 'Java Dev', company: 'Beta', description: 'Spring backend', tags: ['java'], location: 'Madrid', remote: false },
  { title: 'Solidity Eng', company: 'ChainCo', description: 'Smart contracts', tags: ['solidity'], location: '', remote: true }
];
const filtered = filterJobs(jobs, { keywords: ['react', 'solidity'], locations: ['remote'] });
t('Filtro remoto + keywords', filtered.length === 2 && filtered.every((j) => j.remote), `${filtered.length}/3 ofertas pasan`);

// -------------------------------------------------------------
console.log('\n=== 9. LLM EN VIVO (Ollama local) ===');
const ollama = await llm.checkOllamaStatus();
t('Ollama en ejecución', ollama.running, ollama.running ? `${ollama.models.length} modelo(s)` : ollama.error);
if (ollama.running && ollama.models.length) {
  const best = llm.pickBestOllamaModel(ollama.models);
  try {
    const text = await llm.generateText({
      prompt: 'Responde con la única palabra: LISTO',
      systemPrompt: 'Eres un verificador. Responde únicamente "LISTO".',
      apiConfig: { provider: 'ollama', model: best }
    });
    t('Inferencia real con modelo local', String(text).trim().length > 0, `${best} → "${String(text).trim().slice(0, 40)}"`);
  } catch (err) {
    t('Inferencia real con modelo local', false, err.message);
  }
  try {
    const obj = await llm.safeGenerateJson({
      prompt: 'Devuelve {"ok": true, "n": 3}',
      systemPrompt: 'Responde solo JSON válido.',
      apiConfig: { provider: 'ollama', model: best }
    });
    t('JSON estructurado real desde el LLM', obj && obj.ok === true && obj.n === 3, JSON.stringify(obj));
  } catch (err) {
    t('JSON estructurado real desde el LLM', false, err.message);
  }
}

// -------------------------------------------------------------
console.log('\n=== 10. MODO VELOCIDAD (ordenación por frescura) ===');
const { sortByFreshness } = await import('./sources.js');

// 10e. Orden por frescura (modo minuto 0): más nuevas primero, sin fecha al final
const now = Date.now();
const sorted = sortByFreshness([
  { title: 'vieja', postedAt: new Date(now - 86400000 * 2).toISOString() },
  { title: 'sin fecha', postedAt: null },
  { title: 'nueva', postedAt: new Date(now - 60000).toISOString() },
  { title: 'media', postedAt: new Date(now - 3600000).toISOString() }
]);
t('sortByFreshness: nueva → media → vieja → sin fecha',
  sorted.map((j) => j.title).join(',') === 'nueva,media,vieja,sin fecha', sorted.map((j) => j.title).join(' → '));

// 10f. Las fuentes HTTP exponen postedAt (muestra real de RemoteOK, tolerante a red)
try {
  const { runSource } = await import('./sources.js');
  const sample = await runSource('remoteok');
  const withDate = sample.filter((j) => j.postedAt).length;
  t('RemoteOK devuelve postedAt parseable', sample.length > 0 && withDate > 0, `${withDate}/${sample.length} ofertas con fecha`);
} catch (e) {
  t('RemoteOK devuelve postedAt parseable', false, `red/API: ${e.message}`);
}

// -------------------------------------------------------------
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
console.log(`\n═══════════════════════════════════════════`);
console.log(`RESULTADO: ${pass}/${results.length} superadas, ${fail} fallidas`);
console.log(`═══════════════════════════════════════════\n`);

// Limpieza (mejor esfuerzo): cerrar SQLite primero — en Windows el archivo
// abierto bloquea el borrado del directorio temporal.
try { await new Promise((res) => suiteDb.close(() => res())); } catch { /* ignorar */ }
try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* ignorar */ }

process.exit(fail ? 1 : 0);
