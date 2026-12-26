// test-formfiller-hard.js — Prueba dura del motor agéntico de formularios:
//   A) Formulario dentro de un IFRAME (como Greenhouse embebido)
//   B) Formulario MULTI-PASO (Continue → Submit)
//   C) REINTENTO tras error de validación del sitio ("Phone is required")
// 100% local y aislado; sin LLM (solo campos canónicos del perfil).

import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-hard-'));
process.env.APLICAEMPLEO_DATA_DIR = tmpDir;

const { chromium } = await import('playwright');
const { autoApplySteps } = await import('./formfiller.js');

const OK_HTML = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been submitted.</p></body></html>`;
const results = { A: null, B: null, C: null };
let cPosts = 0;

const server = http.createServer((req, res) => {
  const send = (html) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); };

  // ---------- A) IFRAME ----------
  if (req.url.startsWith('/a/outer')) {
    return send(`<!doctype html><html><body><h1>Marketing Manager @ IframeCorp</h1>
      <p>Apply below:</p>
      <iframe id="embed" src="/a/inner" style="width:100%;height:500px"></iframe>
    </body></html>`);
  }
  if (req.url.startsWith('/a/inner') && req.method === 'GET') {
    return send(`<!doctype html><html><body>
      <form method="POST" action="/a/inner">
        <label for="name">Full name</label><input id="name" name="name" type="text" />
        <label for="email">Email</label><input id="email" name="email" type="email" />
        <label for="phone">Phone</label><input id="phone" name="phone" type="text" />
        <button type="submit">Submit application</button>
      </form>
    </body></html>`);
  }
  if (req.url.startsWith('/a/inner') && req.method === 'POST') {
    let b = ''; req.on('data', c => b += c); req.on('end', () => { results.A = b; send(OK_HTML); });
    return;
  }

  // ---------- B) MULTI-PASO ----------
  if (req.url.startsWith('/b/step1') && req.method === 'GET') {
    return send(`<!doctype html><html><body><h1>Growth Lead @ StepCorp</h1>
      <form method="POST" action="/b/step2">
        <label for="name">Full name</label><input id="name" name="name" type="text" />
        <label for="email">Email</label><input id="email" name="email" type="email" />
        <button type="submit">Continue</button>
      </form>
    </body></html>`);
  }
  if (req.url.startsWith('/b/step2') && req.method === 'POST') {
    return send(`<!doctype html><html><body><h2>Step 2 of 2</h2>
      <form method="POST" action="/b/done">
        <label for="phone">Phone</label><input id="phone" name="phone" type="text" />
        <label for="cover">Cover letter</label><textarea id="cover" name="cover"></textarea>
        <button type="submit">Submit application</button>
      </form>
    </body></html>`);
  }
  if (req.url.startsWith('/b/done') && req.method === 'POST') {
    let b = ''; req.on('data', c => b += c); req.on('end', () => { results.B = b; send(OK_HTML); });
    return;
  }

  // ---------- C) VALIDACIÓN + REINTENTO ----------
  if (req.url.startsWith('/c/form') && req.method === 'GET') {
    // El teléfono NO tiene etiqueta reconocible al principio (no se rellena)
    return send(`<!doctype html><html><body><h1>Community Manager @ RetryCorp</h1>
      <form method="POST" action="/c/form">
        <label for="name">Full name</label><input id="name" name="name" type="text" />
        <label for="email">Email</label><input id="email" name="email" type="email" />
        <input id="c1" name="contact_field" type="text" />
        <button type="submit">Submit application</button>
      </form>
    </body></html>`);
  }
  if (req.url.startsWith('/c/form') && req.method === 'POST') {
    let b = ''; req.on('data', c => b += c);
    req.on('end', () => {
      cPosts++;
      const params = new URLSearchParams(b);
      if (!params.get('contact_field')) {
        // Primer envío: el sitio marca el campo como requerido (ahora CON etiqueta accesible)
        return send(`<!doctype html><html><body><h1>Community Manager @ RetryCorp</h1>
          <div role="alert">Phone number is required</div>
          <form method="POST" action="/c/form">
            <label for="name">Full name</label><input id="name" name="name" type="text" value="${params.get('name') || ''}" />
            <label for="email">Email</label><input id="email" name="email" type="email" value="${params.get('email') || ''}" />
            <input id="c1" name="contact_field" type="text" aria-invalid="true" aria-label="Phone" />
            <button type="submit">Submit application</button>
          </form>
        </body></html>`);
      }
      results.C = b + ` (posts=${cPosts})`;
      send(OK_HTML);
    });
    return;
  }
  send('<!doctype html><html><body>404</body></html>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const profile = {
  full_name: 'Carlos Prueba', email: 'carlos@test.local', phone: '+34 600 111 222',
  location: 'Madrid', summary: 'Perfil de prueba', skills: '[]', experience: '[]',
  linkedin_url: '', github_url: '', website: ''
};
const ctxBase = { profile, coverLetter: 'Carta de prueba para el formulario.', jobDescription: '', apiPrimary: { provider: 'ollama', model: 'no-model' }, apiFallback: null, apiFast: null, log: (m) => console.log('   ', m) };

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
let failed = false;

const scenarios = [
  ['A (iframe)', `http://127.0.0.1:${port}/a/outer`, () => results.A && /email=carlos%40test\.local/.test(results.A)],
  ['B (multi-paso)', `http://127.0.0.1:${port}/b/step1`, () => results.B && /phone=%2B34/.test(results.B) && /cover=Carta/.test(results.B)],
  ['C (validación+reintento)', `http://127.0.0.1:${port}/c/form`, () => results.C && /contact_field=%2B34/.test(results.C) && cPosts === 2]
];

for (const [name, url, check] of scenarios) {
  console.log(`\n=== ESCENARIO ${name} ===`);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const res = await autoApplySteps(page, { ...ctxBase, _state: undefined });
  const ok = res.submitted && check();
  console.log(ok ? `✅ ${name}: ENVIADO y verificado en el servidor.` : `❌ ${name}: falló (submitted=${res.submitted}, nota=${res.note || '-'}, datos=${JSON.stringify(results).slice(0, 120)})`);
  if (!ok) failed = true;
}

await browser.close();
server.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(failed ? '\n❌ PRUEBA DURA: hay fallos' : '\n✅ PRUEBA DURA: iframe + multi-paso + reintento de validación superados');
process.exit(failed ? 1 : 0);
