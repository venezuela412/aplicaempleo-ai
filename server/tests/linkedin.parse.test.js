// server/tests/linkedin.parse.test.js — Test de Fase 4.3 (Extracción de tarjetas de LinkedIn y detección de redirección a /feed).
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { extractLinkedInCardsFromPage, isLinkedInRedirectOrEmpty } from '../agent.js';

const LINKEDIN_SEARCH_FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <ul class="jobs-search-results__list">
    <li class="jobs-search-results__list-item" data-occluder-job-id="4011223344">
      <div class="job-card-container">
        <a class="job-card-list__title--link" href="https://www.linkedin.com/jobs/view/growth-marketing-manager-at-acme-4011223344/?trackingId=abc">
          Growth Marketing Manager
        </a>
        <div class="artdeco-entity-lockup__subtitle">Acme Web3</div>
        <div class="job-card-container__footer-item">Solicitud sencilla · Madrid (Remoto)</div>
      </div>
    </li>
    <li class="jobs-search-results__list-item" data-entity-urn="urn:li:fsd_jobPosting:4099887766">
      <div class="job-card-container">
        <a class="job-card-container__link" href="/jobs/search/?currentJobId=4099887766&keywords=marketing">
          Head of Performance Marketing
        </a>
        <div class="job-card-container__primary-description">DeFi Labs</div>
        <div class="job-card-container__metadata-wrapper">Easy Apply · Remote</div>
      </div>
    </li>
    <li class="jobs-search-results__list-item" data-job-id="4055667788">
      <div class="job-card-container">
        <strong class="artdeco-entity-lockup__title">Digital Acquisition Lead</strong>
        <span class="job-card-container__company-name">Fintech Global</span>
      </div>
    </li>
    <!-- Duplicado del primero para verificar deduplicación por jobId -->
    <li class="jobs-search-results__list-item" data-job-id="4011223344">
      <a href="https://www.linkedin.com/jobs/view/4011223344/">Growth Marketing Manager Duplicate</a>
    </li>
    <!-- P0-B: Tarjetas fantasma sin empresa o sin título que JAMÁS deben emitirse -->
    <li class="jobs-search-results__list-item" data-job-id="4077777771">
      <div class="job-card-container">
        <a class="job-card-list__title--link" href="https://www.linkedin.com/jobs/view/4077777771/">web3</a>
      </div>
    </li>
    <li class="jobs-search-results__list-item" data-job-id="4077777772">
      <div class="job-card-container">
        <div class="artdeco-entity-lockup__subtitle">Empresa en LinkedIn</div>
      </div>
    </li>
    <a href="https://www.linkedin.com/jobs/view/4077777773/">Enlace suelto sin empresa</a>
  </ul>
</body>
</html>`;

async function runTests() {
  console.log('🧪 Iniciando test de parseo y redirecciones de LinkedIn (Fase 4.3)...');

  // 1. Verificar detección de redirección a /feed/, authwall, challenge y sin resultados
  const feedCheck = isLinkedInRedirectOrEmpty('https://www.linkedin.com/feed/?trk=guest_homepage', 'Inicio Mi red');
  assert.equal(feedCheck.redirectedToFeed, true, 'Debe detectar redirección a /feed/');
  assert.equal(feedCheck.empty, true, 'Redirección a /feed/ se marca como empty');

  const authCheck = isLinkedInRedirectOrEmpty('https://www.linkedin.com/authwall?trk=bf', 'Sign in');
  assert.equal(authCheck.loggedOut, true, 'Debe detectar authwall como loggedOut');

  const challengeCheck = isLinkedInRedirectOrEmpty('https://www.linkedin.com/checkpoint/challenge/12345', 'Security check');
  assert.equal(challengeCheck.challenge, true, 'Debe detectar checkpoint/challenge');

  const noResCheck = isLinkedInRedirectOrEmpty('https://www.linkedin.com/jobs/search/?keywords=xyz', 'No matching jobs found.', true);
  assert.equal(noResCheck.empty, true, 'Debe detectar banner de cero resultados');

  const okCheck = isLinkedInRedirectOrEmpty('https://www.linkedin.com/jobs/search/?keywords=marketing&location=Worldwide&geoId=92000000', '25 results');
  assert.equal(okCheck.redirectedToFeed, false);
  assert.equal(okCheck.empty, false);
  console.log('  ✅ Detección de redirecciones (/feed, authwall, challenge, sin resultados) verificada.');

  // 2. Verificar extracción de tarjetas sobre fixture HTML en Playwright
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(LINKEDIN_SEARCH_FIXTURE);
    const cards = await extractLinkedInCardsFromPage(page);

    assert.equal(cards.length, 3, `Debe extraer 3 ofertas únicas (obtenidas: ${cards.length})`);
    assert.equal(cards[0].jobId, '4011223344');
    assert.equal(cards[0].url, 'https://www.linkedin.com/jobs/view/4011223344/');
    assert.equal(cards[0].title, 'Growth Marketing Manager');
    assert.equal(cards[0].company, 'Acme Web3');

    assert.equal(cards[1].jobId, '4099887766');
    assert.equal(cards[1].title, 'Head of Performance Marketing');
    assert.equal(cards[1].company, 'DeFi Labs');

    assert.equal(cards[2].jobId, '4055667788');
    assert.equal(cards[2].title, 'Digital Acquisition Lead');
    assert.equal(cards[2].company, 'Fintech Global');

    console.log('  ✅ Extracción y deduplicación de tarjetas LinkedIn (data-occluder-job-id, URN, data-job-id) verificada.');
    console.log('🎉 linkedin.parse.test.js pasó con éxito.');
  } finally {
    await browser.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Fallo en linkedin.parse.test.js:', err);
  process.exit(1);
});
