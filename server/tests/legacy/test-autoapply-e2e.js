// test-autoapply-e2e.js — Prueba de integración REAL del motor de auto-aplicación
// externa (processPendingApplications): levanta un formulario de empleo local,
// inserta una oferta 'pending' apuntando a él, ejecuta el motor con el navegador
// real (headless) y verifica que la solicitud se rellena, se envía y queda 'applied'.
// Corre 100% aislado: datos en un directorio temporal, sin tocar la DB real ni internet.

import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';

// AISLAMIENTO TOTAL: redirigir TODOS los datos (DB, perfil Chromium, PDFs) a un
// directorio temporal ANTES de importar cualquier módulo que lea paths.js.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-e2e-'));
process.env.APLICAEMPLEO_DATA_DIR = tmpDir;

const { dbQuery } = await import('./database.js');
const { JobApplierAgent } = await import('./agent.js');

// Esperar a que la DB termine de migrar
await new Promise((r) => setTimeout(r, 1200));

// ---------- 1. Formulario de empleo local ----------
let submittedBody = null;
const FORM_HTML = `<!doctype html><html><head><title>Acme Jobs</title></head><body>
  <h1>Apply: Social Media Manager @ Acme</h1>
  <form method="POST" action="/apply">
    <label for="name">Full name</label><input id="name" name="name" type="text" />
    <label for="email">Email</label><input id="email" name="email" type="email" />
    <label for="phone">Phone</label><input id="phone" name="phone" type="text" />
    <label for="cover">Cover letter</label><textarea id="cover" name="cover"></textarea>
    <button type="submit">Submit application</button>
  </form>
</body></html>`;
const OK_HTML = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been submitted.</p></body></html>`;

const server = http.createServer((req, res) => {
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      submittedBody = body;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(OK_HTML);
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(FORM_HTML);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const jobUrl = `http://127.0.0.1:${port}/job`;
console.log(`🌐 Formulario de prueba en ${jobUrl}`);

// ---------- 2. Perfil + oferta pendiente ----------
await dbQuery.run(`UPDATE user_profile SET full_name = ?, email = ?, phone = ?, summary = ?, skills = ? WHERE id = 1`,
  ['Carlos Prueba', 'carlos@test.local', '+34 600 111 222', 'Especialista en pruebas.', JSON.stringify(['Social Media', 'Marketing'])]);
const ins = await dbQuery.run(
  `INSERT INTO applications_history (company_name, job_title, platform, job_url, status, ats_match_score, job_description, cover_letter)
   VALUES (?,?,?,?,?,?,?,?)`,
  ['Acme', 'Social Media Manager', 'RemoteOK', jobUrl, 'pending', 55, 'Manage social media at Acme.', 'Estimado equipo de Acme, me interesa el puesto.']
);
console.log(`🗃️ Oferta pendiente insertada (id ${ins.id}) en DB temporal: ${tmpDir}`);

// ---------- 3. Ejecutar el motor ----------
const logs = [];
const agent = new JobApplierAgent(
  { auto_apply_external: 1, dry_run: 0, max_applications_per_day: 15, headless_browser: 1 },
  (msg) => { if (msg?.type === 'agent_log') logs.push(msg.data.message); },
  { provider: 'ollama' }
);
agent.isRunning = true;
// Sin IA en esta prueba: los campos del formulario son canónicos (nombre/email/teléfono/carta)
agent.apiPrimary = { provider: 'ollama', model: 'no-model' };
agent.apiFallback = null;
agent.apiFast = null;

let failed = false;
try {
  const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
  await agent.processPendingApplications(profile);

  const row = await dbQuery.get('SELECT status, error_log, retry_count FROM applications_history WHERE id = ?', [ins.id]);
  console.log('\n=== RESULTADO ===');
  console.log('Estado final:', row.status, '| retry_count:', row.retry_count, '| nota:', row.error_log || '(ninguna)');
  console.log('POST recibido por el servidor:', submittedBody ? submittedBody.slice(0, 200) : '(ninguno)');

  const okStatus = row.status === 'applied';
  const okSubmit = !!submittedBody && /email=carlos%40test\.local/.test(submittedBody);
  const okCount = (await dbQuery.get(`SELECT applied_count FROM run_state WHERE date = date('now','localtime')`))?.applied_count === 1;

  if (okStatus && okSubmit) {
    console.log(`\n✅ E2E OK: el motor rellenó y ENVIÓ la solicitud de verdad (contador diario: ${okCount ? 'incrementado' : '⚠️ no verificado'}).`);
  } else {
    failed = true;
    console.error(`\n❌ E2E FALLÓ: status=${row.status}, submit=${okSubmit}.`);
    console.error('Logs del agente:\n - ' + logs.join('\n - '));
  }
} catch (e) {
  failed = true;
  console.error('❌ Error en la prueba:', e);
} finally {
  agent.isRunning = false;
  try { await agent.stop(); } catch { /* ya parado */ }
  server.close();
  setTimeout(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* perfil chromium bloqueado: se limpia al reiniciar */ }
    process.exit(failed ? 1 : 0);
  }, 1500);
}
