// test-external-sites.js — Sonda de conectividad y anti-bot de los portales de empleo.
// NOTA DE HONESTIDAD: esta prueba usa un contexto de navegador NUEVO (sin cookies
// ni logins), NO el perfil persistente del agente (chrome_user_session). Un portal
// que aquí muestra escudo anti-bot puede funcionar bien con la sesión real del
// agente, y viceversa: los veredictos son APROXIMADOS.
// Es una sonda informativa: siempre termina con código 0.

import { chromium } from 'playwright';

const sites = [
  { name: 'RemoteOK', url: 'https://remoteok.com/' },
  { name: 'RemotoJob', url: 'https://remotojob.com/' },
  { name: 'Indeed España', url: 'https://es.indeed.com' },
  { name: 'Glassdoor España', url: 'https://www.glassdoor.es' },
  { name: 'Web3 Career', url: 'https://web3.career/marketing-jobs' }
];

async function testSites() {
  console.log('=== INICIANDO PRUEBA DE NAVEGACIÓN Y COMPATIBILIDAD ===');
  console.log('⚠️  Aviso: contexto de navegador LIMPIO (sin el perfil persistente del agente).');
  console.log('    Los veredictos son aproximados: el agente real navega con sesión propia.\n');

  const results = [];

  const browser = await chromium.launch({
    headless: false, // Probamos en modo visible igual que lo haría el bot real
    args: ['--disable-blink-features=AutomationControlled']
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
  });

  const page = await context.newPage();

  for (const site of sites) {
    console.log(`🔍 Probando conexión a: ${site.name} (${site.url})...`);
    try {
      const response = await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(3000); // Esperar un momento para ver si salta escudo

      const title = await page.title();
      const url = page.url();

      if (url.includes('cloudflare') || title.includes('Attention Required') || title.includes('Just a moment')) {
        console.log(`⚠️ ${site.name}: DETECTADO ESCUDO CLOUDFLARE/BOT. Requiere resolución manual en ventana.`);
        results.push({ name: site.name, verdict: 'WARN', detail: 'Escudo anti-bot (aproximado: sin sesión del agente)' });
      } else if (response && response.status() >= 400) {
        console.log(`❌ ${site.name}: Error de servidor o denegado (Código HTTP ${response.status()}).`);
        results.push({ name: site.name, verdict: 'WARN', detail: `HTTP ${response.status()}` });
      } else {
        console.log(`✅ ${site.name}: ACCESO EXITOSO. Título: "${title.substring(0, 50)}..."`);
        results.push({ name: site.name, verdict: 'PASS', detail: `Título: "${title.substring(0, 40)}"` });
      }
    } catch (err) {
      console.log(`❌ ${site.name}: Fallo por timeout o red (${err.message}).`);
      results.push({ name: site.name, verdict: 'WARN', detail: `Timeout/red: ${err.message.substring(0, 60)}` });
    }
    console.log('--------------------------------------------------');
  }

  await browser.close();

  // Resumen final por sitio
  console.log('\n=== RESUMEN DE CONECTIVIDAD (aproximado, contexto limpio) ===');
  for (const r of results) {
    console.log(`  ${r.verdict === 'PASS' ? '✅ PASS' : '⚠️ WARN'}  ${r.name}  —  ${r.detail}`);
  }
  const passes = results.filter((r) => r.verdict === 'PASS').length;
  console.log(`\nTotal: ${passes}/${results.length} accesibles sin fricción en un contexto limpio.`);
  console.log('Recuerda: el agente real usa su perfil persistente con sesiones iniciadas;');
  console.log('estos veredictos NO garantizan el comportamiento en producción.');
  console.log('\n=== FIN DE PRUEBAS DE ACCESO ===');
  process.exit(0); // Sonda informativa: nunca falla el build
}

testSites();
