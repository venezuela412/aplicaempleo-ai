// server/tests/orchestrator.dryrun.test.js — Test de Fase 3.7 (Orquestador concurrente con 4 pestañas, circuit-breaker y 0 fugas de PDFs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-orch-test-'));
process.env.APLICAEMPLEO_DATA_DIR = tmpDir;

const { dbReady, dbQuery, enqueueJob, syncAppliedJobsMarkdown } = await import('../database.js');
const { JobApplierAgent } = await import('../agent.js');
const { browserManager } = await import('../browser.js');
const { PDF_OUTPUT_DIR } = await import('../paths.js');

const TEST_PLATFORM = '__ORCH_DRYRUN_TEST__';

async function runTests() {
  console.log('🧪 Iniciando test del orquestador concurrente (Fase 3.7 - 40 ofertas, 4 pestañas en paralelo)...');
  await dbReady;

  // Congelar temporalmente las ofertas reales en cola para que el test procese solo las 40 ficticias
  await dbQuery.run("UPDATE applications_history SET status = 'paused_test_hold' WHERE status IN ('queued', 'ready', 'applying', 'preparing')");
  await dbQuery.run('DELETE FROM applications_history WHERE platform = ?', [TEST_PLATFORM]);
  if (fs.existsSync(PDF_OUTPUT_DIR)) {
    for (const f of fs.readdirSync(PDF_OUTPUT_DIR)) {
      if (f.includes('TestCorp_') && f.endsWith('.pdf')) {
        try { fs.unlinkSync(`${PDF_OUTPUT_DIR}/${f}`); } catch {}
      }
    }
  }

  const domains = [
    'greenhouse.io',
    'lever.co',
    'ashbyhq.com',
    'workable.com',
    'fail-portal.example'
  ];

  // Insertar 40 ofertas ficticias (32 válidas en 4 ATS + 8 en un portal que simula HTTP 429)
  for (let i = 1; i <= 40; i++) {
    const dom = domains[i % domains.length];
    await enqueueJob({
      company_name: `TestCorp_${i}`,
      job_title: `Growth Role #${i}`,
      platform: TEST_PLATFORM,
      job_url: `https://${dom}/jobs/role-${i}`,
      status: 'queued',
      ats_match_score: 85,
      job_description: 'Growth marketing, SQL, analytics, acquisition.',
      priority: 500 + i
    });
  }

  let maxConcurrentTabsObserved = 0;
  let processedIds = new Set();

  const agent = new JobApplierAgent(
    {
      dry_run: 1,
      max_parallel_tabs: 4,
      llm_concurrency: 2,
      per_domain_concurrency: 2,
      linkedin_min_gap_sec: 0,
      job_deadline_sec: 25,
      headless_browser: 1,
      work_hours_start: 0,
      work_hours_end: 0
    },
    () => {},
    { provider: 'ollama' },
    {
      skipDiscovery: true,
      skipLlmPrep: true,
      fastDryRunPdf: true,
      onDryRunJob: async (job) => {
        processedIds.add(job.id);
        const activeCount = browserManager.listActiveTabs().length;
        if (activeCount > maxConcurrentTabsObserved) {
          maxConcurrentTabsObserved = activeCount;
        }
        // Mantener la pestaña ocupada 180ms para garantizar solapamiento real de los 4 workers
        await new Promise((r) => setTimeout(r, 180));
        const activeAfter = browserManager.listActiveTabs().length;
        if (activeAfter > maxConcurrentTabsObserved) {
          maxConcurrentTabsObserved = activeAfter;
        }
      }
    }
  );

  try {
    // Arrancar el agente en segundo plano y esperar a que procese las ofertas válidas
    const startPromise = agent.start();

    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      const rows = await dbQuery.all('SELECT status, domain FROM applications_history WHERE platform = ?', [TEST_PLATFORM]);
      const appliedValid = rows.filter((r) => r.domain !== 'fail-portal.example' && r.status === 'applied').length;
      const failPortalPaused = agent.governor.isPaused('fail-portal.example');
      if (appliedValid === 32 && failPortalPaused) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    await agent.stop();
    await startPromise.catch(() => {});

    // Verificaciones
    const finalRows = await dbQuery.all('SELECT * FROM applications_history WHERE platform = ?', [TEST_PLATFORM]);
    const appliedCount = finalRows.filter((r) => r.status === 'applied').length;
    const stuckApplying = finalRows.filter((r) => r.status === 'applying' || r.status === 'preparing').length;
    const failPortalPaused = agent.governor.isPaused('fail-portal.example');

    console.log(`  📊 Pestañas simultáneas pico observadas: ${maxConcurrentTabsObserved} (esperado: 4)`);
    console.log(`  📊 Ofertas válidas completadas: ${appliedCount}/32`);
    console.log(`  📊 Circuit-breaker activado en fail-portal.example: ${failPortalPaused}`);
    console.log(`  📊 Filas colgadas en 'applying'/'preparing': ${stuckApplying}`);

    assert.ok(maxConcurrentTabsObserved >= 3, `Deben observarse al menos 3-4 pestañas concurrentes (observadas: ${maxConcurrentTabsObserved})`);
    assert.equal(appliedCount, 32, 'Las 32 ofertas de los 4 portales sanos deben completarse aunque el 5º portal falle');
    assert.equal(failPortalPaused, true, 'El circuit-breaker debe pausar fail-portal.example sin detener a los demás');
    assert.equal(stuckApplying, 0, 'Al finalizar deben quedar 0 filas en applying/preparing');

    // Verificar 0 PDFs temporales de TestCorp en docs/applied_cvs/
    const files = fs.existsSync(PDF_OUTPUT_DIR) ? fs.readdirSync(PDF_OUTPUT_DIR) : [];
    const leakedTestPdfs = files.filter((f) => f.includes('TestCorp_') && f.endsWith('.pdf'));
    assert.equal(leakedTestPdfs.length, 0, `Deben quedar 0 PDFs temporales de TestCorp (encontrados: ${leakedTestPdfs.length})`);
    console.log('  ✅ 0 PDFs temporales huérfanos en docs/applied_cvs/.');
    console.log('🎉 orchestrator.dryrun.test.js pasó con éxito.');
  } finally {
    await agent.stop().catch(() => {});
    await dbQuery.run('DELETE FROM applications_history WHERE platform = ?', [TEST_PLATFORM]);
    await dbQuery.run("UPDATE applications_history SET status = 'queued' WHERE status = 'paused_test_hold'");
    await syncAppliedJobsMarkdown().catch(() => {});
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Fallo en orchestrator.dryrun.test.js:', err);
    process.exit(1);
  });
