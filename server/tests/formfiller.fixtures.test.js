// server/tests/formfiller.fixtures.test.js — Test de Fase 5 (Autofill rápido y determinista con 6 fixtures HTML).
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';
import { dbReady } from '../database.js';
import { autoApplySteps } from '../formfiller.js';

const dummyPdfPath = path.join(os.tmpdir(), 'test_cv_fixture.pdf');
fs.writeFileSync(dummyPdfPath, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

const TEST_PROFILE = {
  full_name: 'Alex Rivera',
  email: 'candidate@example.com',
  phone: '+34 600 000 000',
  location: 'Madrid, España',
  linkedin: 'https://www.linkedin.com/in/alex-rivera-demo',
  portfolio: 'https://candidate.example.com',
  years_experience: '6',
  expected_salary: '45000',
  work_authorization: 'Yes',
  availability: 'Immediately',
  skills: 'Growth Marketing, Paid Media, DeFi, Web3, Analytics, SQL'
};

const FIXTURES = {
  // (a) Formulario de 1 paso tipo Greenhouse con CV + 6 campos
  '/greenhouse': `<!DOCTYPE html><html><body>
    <h1>Apply for Growth Marketing Manager</h1>
    <form id="gh-form" onsubmit="event.preventDefault(); document.body.innerHTML='<h2>Thank you for applying! Your application has been received.</h2>';">
      <label for="first_name">First Name *</label>
      <input id="first_name" name="first_name" required />
      <label for="last_name">Last Name *</label>
      <input id="last_name" name="last_name" required />
      <label for="email">Email *</label>
      <input id="email" name="email" type="email" required />
      <label for="phone">Phone *</label>
      <input id="phone" name="phone" type="tel" required />
      <label for="linkedin">LinkedIn Profile</label>
      <input id="linkedin" name="linkedin" />
      <label for="years">Years of experience</label>
      <input id="years" name="years" type="number" />
      <label for="resume">Resume/CV *</label>
      <input id="resume" name="resume" type="file" />
      <button type="submit" id="submit_app">Submit Application</button>
    </form>
  </body></html>`,

  // (b) Formulario de 3 pasos tipo Lever/Workable con «Next»
  '/multistep': `<!DOCTYPE html><html><body>
    <h1>Workable Multi-step Apply</h1>
    <div id="step1">
      <label for="full_name">Full Name *</label>
      <input id="full_name" name="full_name" />
      <label for="email">Email address *</label>
      <input id="email" name="email" type="email" />
      <button type="button" onclick="
        if(document.getElementById('full_name').value && document.getElementById('email').value){
          document.getElementById('step1').style.display='none';
          document.getElementById('step2').style.display='block';
        }
      ">Next</button>
    </div>
    <div id="step2" style="display:none">
      <label for="phone">Phone number *</label>
      <input id="phone" name="phone" />
      <label for="city">City *</label>
      <input id="city" name="city" />
      <button type="button" onclick="
        if(document.getElementById('phone').value){
          document.getElementById('step2').style.display='none';
          document.getElementById('step3').style.display='block';
        }
      ">Continue</button>
    </div>
    <div id="step3" style="display:none">
      <label for="salary">Salary expectation</label>
      <input id="salary" name="salary" />
      <button type="button" onclick="
        document.body.innerHTML='<div>Your application has been submitted successfully!</div>';
      ">Submit application</button>
    </div>
  </body></html>`,

  // (c) Muro de login con <input type="password">
  '/login-wall': `<!DOCTYPE html><html><body>
    <h1>Sign in to apply</h1>
    <form>
      <label for="user_email">Email</label>
      <input id="user_email" type="email" />
      <label for="user_pass">Password</label>
      <input id="user_pass" type="password" />
      <button type="submit">Sign In</button>
    </form>
  </body></html>`,

  // (d) Página sin formulario (solo texto)
  '/no-form': `<!DOCTYPE html><html><body>
    <article>
      <h1>Senior Marketing Specialist</h1>
      <p>We are looking for a great marketer. Send an email to careers@company.example to apply.</p>
    </article>
  </body></html>`,

  // (e) Formulario con error de validación que se corrige en el reintento
  '/validation-retry': `<!DOCTYPE html><html><body>
    <h1>Apply Now</h1>
    <form id="val-form">
      <label for="full_name">Full Name *</label>
      <input id="full_name" name="full_name" />
      <label for="email">Email *</label>
      <input id="email" name="email" type="email" />
      <div id="extra-wrap" style="display:none">
        <div class="field-error" role="alert">Phone number is required</div>
        <label for="phone_retry">Phone number *</label>
        <input id="phone_retry" name="phone" aria-invalid="true" />
      </div>
      <button type="button" id="sub-btn" onclick="
        const phoneInput = document.getElementById('phone_retry');
        if (!phoneInput.value) {
          document.getElementById('extra-wrap').style.display = 'block';
        } else {
          document.body.innerHTML = '<h2>Application sent! Thank you for applying.</h2>';
        }
      ">Submit Application</button>
    </form>
  </body></html>`,

  // (f) Selector custom [role="combobox"] + [role="option"]
  '/custom-combobox': `<!DOCTYPE html><html><body>
    <h1>Custom ATS Form</h1>
    <form id="cb-form">
      <label for="full_name">Full Name *</label>
      <input id="full_name" name="full_name" />
      <label for="email">Email *</label>
      <input id="email" name="email" />
      <label id="auth-lbl">Are you legally authorized to work in this country?</label>
      <div role="combobox" aria-labelledby="auth-lbl" id="auth-combo" tabindex="0"
           onclick="document.getElementById(' listbox-opts ').style.display='block'">Select...</div>
      <div id=" listbox-opts " role="listbox" style="display:none">
        <div role="option" onclick="
          const cb = document.getElementById('auth-combo');
          cb.innerText = 'Yes';
          cb.dataset.selected = 'yes';
          this.parentElement.style.display='none';
        ">Yes</div>
        <div role="option" onclick="
          const cb = document.getElementById('auth-combo');
          cb.innerText = 'No';
          cb.dataset.selected = 'no';
          this.parentElement.style.display='none';
        ">No</div>
      </div>
      <button type="button" onclick="
        if (document.getElementById('auth-combo').dataset.selected === 'yes' && document.getElementById('email').value) {
          document.body.innerHTML = '<div>Application submitted! We received your application.</div>';
        }
      ">Submit Application</button>
    </form>
  </body></html>`,

  // (g) Autorreparación inteligente (Self-Healing): campo prerrellenado con URL inválida + frase exacta requerida
  '/self-heal-invalid': `<!DOCTYPE html><html><body>
    <h1>Coinbase Style Validation Form</h1>
    <form id="heal-form">
      <label for="full_name">Full Name *</label>
      <input id="full_name" name="full_name" />
      <label for="email">Email *</label>
      <input id="email" name="email" type="email" />
      <label for="linkedin_bad">LinkedIn Profile URL *</label>
      <input id="linkedin_bad" name="linkedin" value="carlos-sin-url" />
      <div id="li-err" class="field-error" style="display:none;color:red">Please enter a valid https://www.linkedin.com/in/ URL</div>
      <button type="button" onclick="
        const li = document.getElementById('linkedin_bad');
        if (!/^https:\\/\\/(www\\.)?linkedin\\.com\\//i.test(li.value)) {
          li.setAttribute('aria-invalid', 'true');
          document.getElementById('li-err').style.display = 'block';
        } else {
          document.body.innerHTML = '<h2>Application submitted! Thank you for applying.</h2>';
        }
      ">Submit Application</button>
    </form>
  </body></html>`,

  // (h) Descarte autónomo de requisito presencial incompatible ("Please type 'San Francisco'")
  '/incompatible-onsite': `<!DOCTYPE html><html><body>
    <h1>Hybrid Onsite SF Role</h1>
    <form id="sf-form">
      <label for="full_name">Full Name *</label>
      <input id="full_name" name="full_name" />
      <label for="sf_ack">This role requires working 4 days in-office in San Francisco. Please type "San Francisco" to confirm *</label>
      <input id="sf_ack" name="sf_ack" required />
      <button type="submit">Submit Application</button>
    </form>
  </body></html>`,

  // (i) Formulario Ashby real (doble input[type="file"] Autofill vs #_systemfield_resume + botones Yes/No con type="submit" + Data Consent)
  '/ashby-fal': `<!DOCTYPE html><html><body>
    <h1>Growth Marketer @ fal</h1>
    <form id="ashby-form" onsubmit="event.preventDefault();">
      <div class="ashby-application-form-field-entry">
        <div>Autofill from resume Upload your resume here to autofill key application fields.</div>
        <input id="autofill_resume" type="file" />
        <button type="submit" class="_ctaButton_xd2v0_94">Upload file</button>
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="ashby-application-form-question-title" for="_systemfield_name">Full Legal Name</label>
        <input id="_systemfield_name" type="text" required />
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="ashby-application-form-question-title" for="_systemfield_email">Email Address</label>
        <input id="_systemfield_email" type="email" required />
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="ashby-application-form-question-title" for="_systemfield_resume">Resume</label>
        <div>Upload File or drag and drop here</div>
        <input id="_systemfield_resume" type="file" required />
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="ashby-application-form-question-title" for="why_fal">Why are you interested in working at fal?</label>
        <input id="why_fal" type="text" required />
      </div>
      <div class="ashby-application-form-field-entry" id="q-us-auth">
        <label class="ashby-application-form-question-title">Are you legally authorized to work in the United States?</label>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._usAuth='Yes'; this.setAttribute('aria-pressed','true');">Yes</button>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._usAuth='No'; this.setAttribute('aria-pressed','true');">No</button>
      </div>
      <div class="ashby-application-form-field-entry" id="q-us-visa">
        <label class="ashby-application-form-question-title">Do you now or in the future require visa sponsorship to work in the United States?</label>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._usVisa='Yes'; this.setAttribute('aria-pressed','true');">Yes</button>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._usVisa='No'; this.setAttribute('aria-pressed','true');">No</button>
      </div>
      <div class="ashby-application-form-field-entry" id="q-5yrs">
        <label class="ashby-application-form-question-title">Do you have 5 or more years of relevant professional experience?</label>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._yrs5='Yes'; this.setAttribute('aria-pressed','true');">Yes</button>
        <button type="submit" class="ashby-application-form-input-yesno-option" onclick="window._yrs5='No'; this.setAttribute('aria-pressed','true');">No</button>
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="ashby-application-form-question-title">Data Consent</label>
        <input type="radio" name="consent" id="consent_0" value="on" /><label for="consent_0">I agree</label>
        <input type="radio" name="consent" id="consent_1" value="on" /><label for="consent_1">No, I do not agree</label>
      </div>
      <button type="submit" class="ashby-application-form-submit-button" onclick="
        const hasRealResume = document.getElementById('_systemfield_resume').files.length > 0;
        const autofillTouched = document.getElementById('autofill_resume').files.length > 0;
        const whyVal = document.getElementById('why_fal').value.trim();
        const consentOk = document.getElementById('consent_0').checked;
        if (hasRealResume && !autofillTouched && window._usAuth === 'No' && window._usVisa === 'Yes' && window._yrs5 === 'Yes' && consentOk && whyVal.length > 20) {
          document.body.innerHTML = '<h2>Your application was submitted. Thank you for applying to fal!</h2>';
        } else {
          document.body.insertAdjacentHTML('beforeend', '<div role=alert>Missing required Ashby fields: resume=' + hasRealResume + ', autofill=' + autofillTouched + ', usAuth=' + window._usAuth + ', usVisa=' + window._usVisa + ', yrs5=' + window._yrs5 + ', consent=' + consentOk + '</div>');
        }
      ">Submit Application</button>
    </form>
  </body></html>`
};

async function runTests() {
  console.log('🧪 Iniciando test de fixtures de formfiller (Fase 5.4)...');
  await dbReady;

  const server = http.createServer((req, res) => {
    const html = FIXTURES[req.url] || FIXTURES['/no-form'];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const baseCtx = {
      profile: TEST_PROFILE,
      cvPdfPath: dummyPdfPath,
      coverLetterText: 'Estimado equipo, adjunto mi CV para el puesto.',
      jobTitle: 'Growth Marketing Manager',
      company: 'Acme Corp',
      jobDescription: 'Growth marketing role',
      log: (msg) => console.log(`   [formfiller] ${msg}`)
    };

    // (a) Greenhouse 1 paso
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/greenhouse`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, true, '(a) Greenhouse debe enviarse');
      assert.equal(res.confirmed, true, '(a) Greenhouse debe confirmarse');
      assert.equal(res.kind, 'applied', '(a) Greenhouse kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (a) Greenhouse 1 paso + CV + 6 campos -> submitted & confirmed');
    }

    // (b) Multipaso Lever/Workable
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/multistep`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, true, '(b) Multipaso debe enviarse');
      assert.equal(res.confirmed, true, '(b) Multipaso debe confirmarse');
      assert.equal(res.kind, 'applied', '(b) Multipaso kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (b) Multipaso 3 pasos con Next/Continue -> submitted & confirmed');
    }

    // (c) Muro de login (< 3 s)
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/login-wall`);
      const t0 = Date.now();
      const res = await autoApplySteps(page, { ...baseCtx });
      const elapsed = Date.now() - t0;
      assert.equal(res.kind, 'needs_account', '(c) Login wall debe devolver needs_account');
      assert.ok(elapsed < 3000, `(c) Login wall debe detectarse en < 3000ms (tardó ${elapsed}ms)`);
      await page.close();
      console.log(`  ✅ Fixture (c) Muro de login -> kind: 'needs_account' en ${elapsed}ms (< 3s)`);
    }

    // (d) Página sin formulario (< 5 s)
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/no-form`);
      const t0 = Date.now();
      const res = await autoApplySteps(page, { ...baseCtx });
      const elapsed = Date.now() - t0;
      assert.equal(res.kind, 'no_form', '(d) Página sin form debe devolver no_form');
      assert.ok(elapsed < 5000, `(d) Página sin form debe descartarse en < 5000ms (tardó ${elapsed}ms)`);
      await page.close();
      console.log(`  ✅ Fixture (d) Página sin formulario -> kind: 'no_form' en ${elapsed}ms (< 5s)`);
    }

    // (e) Error de validación corregido en el reintento
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/validation-retry`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, true, '(e) Validation retry debe enviarse');
      assert.equal(res.confirmed, true, '(e) Validation retry debe confirmarse');
      assert.equal(res.kind, 'applied', '(e) Validation retry kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (e) Validación con reintento automático -> submitted & confirmed');
    }

    // (f) Selector custom [role="combobox"] + [role="option"]
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/custom-combobox`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, true, '(f) Custom combobox debe enviarse');
      assert.equal(res.confirmed, true, '(f) Custom combobox debe confirmarse');
      assert.equal(res.kind, 'applied', '(f) Custom combobox kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (f) Selector custom [role="combobox"] + [role="option"] -> submitted & confirmed');
    }

    // (g) Autorreparación de valor prerrellenado inválido (aria-invalid="true" -> corregido y enviado)
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/self-heal-invalid`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, true, '(g) Self-heal debe corregir el campo inválido y enviar');
      assert.equal(res.confirmed, true, '(g) Self-heal debe confirmarse');
      assert.equal(res.kind, 'applied', '(g) Self-heal kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (g) Self-healing de campo prerrellenado inválido -> corregido & enviado');
    }

    // (h) Descarte inteligente de requisito presencial incompatible ("San Francisco" desde Madrid)
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/incompatible-onsite`);
      const res = await autoApplySteps(page, { ...baseCtx });
      assert.equal(res.submitted, false, '(h) Incompatible onsite NO debe enviarse');
      assert.equal(res.kind, 'incompatible_onsite', '(h) Debe clasificar como incompatible_onsite');
      await page.close();
      console.log('  ✅ Fixture (h) Requisito presencial incompatible -> descartado autónomamente (incompatible_onsite)');
    }

    // (i) Formulario Ashby real (doble input[type="file"] + Yes/No buttons con veracidad US + Data Consent)
    {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/ashby-fal`);
      const res = await autoApplySteps(page, {
        ...baseCtx,
        pdfPath: dummyPdfPath,
        company: 'fal',
        jobTitle: 'Growth Marketer'
      });
      assert.equal(res.submitted, true, '(i) Ashby fal debe enviarse');
      assert.equal(res.confirmed, true, '(i) Ashby fal debe confirmarse (solo #_systemfield_resume, Yes/No veraces y Data Consent)');
      assert.equal(res.kind, 'applied', '(i) Ashby fal kind debe ser applied');
      await page.close();
      console.log('  ✅ Fixture (i) Formulario Ashby real (doble file input + Yes/No veraces + Data Consent) -> submitted & confirmed');
    }

    console.log('🎉 Todos los 9 fixtures de formfiller.fixtures.test.js pasaron con éxito.');
  } finally {
    await browser.close();
    server.close();
    try { fs.unlinkSync(dummyPdfPath); } catch {}
  }
}

runTests().catch((err) => {
  console.error('❌ Fallo en formfiller.fixtures.test.js:', err);
  process.exit(1);
});
