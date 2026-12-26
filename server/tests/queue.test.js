// tests/queue.test.js — Test de concurrencia de la cola SQLite (Fase 1).
// Verifica:
//   1. 8 workers simultáneos con Promise.all reclamando 100 filas -> 0 duplicados, 0 SQLITE_BUSY, 100 procesadas.
//   2. Deduplicación por URL normalizada y por empresa+puesto.
//   3. Clasificación previa de dominios (ATS directo vs Gupy/Jobicy que exigen cuenta).
//   4. Reap de leases vencidos que devuelve filas huérfanas a la cola.

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-queue-test-'));
process.env.APLICAEMPLEO_DATA_DIR = tmpDir;

const {
  dbReady,
  enqueueJob,
  claimJobs,
  releaseJob,
  reapExpiredLeases,
  getQueueStats
} = await import('../database.js');

await dbReady;

console.log('🧪 Iniciando test de cola concurrente (8 workers × 100 ofertas)…');

// 1. Encolar 100 ofertas válidas de Greenhouse/Lever + 5 duplicadas + 5 de Gupy (requieren cuenta)
for (let i = 1; i <= 100; i++) {
  const r = await enqueueJob({
    company_name: `Empresa_${i}`,
    job_title: `Ingeniero Fullstack ${i}`,
    platform: 'companyboards',
    job_url: `https://boards.greenhouse.io/empresa${i}/jobs/${10000 + i}?utm_source=test#apply`,
    ats_match_score: 40 + (i % 50),
    job_description: 'React Node TypeScript SQL'
  });
  assert.strictEqual(r.inserted, true, `Oferta ${i} debería insertarse`);
  assert.strictEqual(r.status, 'queued');
}

// Intentar insertar duplicados con distintos parámetros UTM/hash
for (let i = 1; i <= 5; i++) {
  const dup = await enqueueJob({
    company_name: `Empresa_${i}`,
    job_title: `Ingeniero Fullstack ${i}`,
    platform: 'remoteok',
    job_url: `https://boards.greenhouse.io/empresa${i}/jobs/${10000 + i}?utm_medium=organic`,
    ats_match_score: 80
  });
  assert.strictEqual(dup.inserted, false, `Duplicado URL ${i} debía rechazarse`);
}

// P1-B: Deduplicación secundaria por Empresa + Título normalizado (ej. "(all genders)", "(m/w/d)") con distinta URL/ID
const uscFirst = await enqueueJob({
  company_name: 'Urban Sports Club',
  job_title: 'Director Brand Marketing & Community (all genders)',
  platform: 'LinkedIn',
  job_url: 'https://www.linkedin.com/jobs/view/4399000001/',
  statusOverride: 'applied',
  ats_match_score: 70
});
assert.strictEqual(uscFirst.inserted, true, 'Primera oferta de Urban Sports Club debe insertarse');

const uscDup = await enqueueJob({
  company_name: 'Urban Sports Club',
  job_title: 'Director Brand Marketing & Community',
  platform: 'LinkedIn',
  job_url: 'https://www.linkedin.com/jobs/view/4399000002/',
  ats_match_score: 72
});
assert.strictEqual(uscDup.inserted, false, 'Segunda oferta con distinto ID pero misma empresa y título normalizado debe detectarse como duplicada');
assert.strictEqual(uscDup.duplicate, 'company_title', 'Debe reportar duplicate="company_title"');

// Insertar 5 ofertas de Gupy (sin sesión guardada -> deben clasificarse como needs_account sin abrir pestaña)
for (let i = 1; i <= 5; i++) {
  const gupy = await enqueueJob({
    company_name: `GupyCorp_${i}`,
    job_title: `Growth Analyst ${i}`,
    platform: 'gupy',
    job_url: `https://gupycorp${i}.gupy.io/candidates/signin`,
    ats_match_score: 55
  });
  assert.strictEqual(gupy.inserted, true);
  assert.strictEqual(gupy.status, 'needs_account', 'Oferta de Gupy sin sesión debe quedar en needs_account');
}

const statsBefore = await getQueueStats();
assert.strictEqual(statsBefore.actionableQueued, 100, 'Deben existir exactamente 100 ofertas en cola activa');
assert.strictEqual(statsBefore.needsAccount, 5, 'Deben existir 5 ofertas en needs_account');

// 2. Lanzar 8 workers simultáneos compitiendo por las 100 ofertas
const claimedIdsByWorker = new Map();
const allClaimedIds = new Set();
let duplicateClaims = 0;

async function runWorker(workerId) {
  const myIds = [];
  while (true) {
    const claimed = await claimJobs({
      fromStatus: ['queued'],
      toStatus: 'applying',
      owner: workerId,
      limit: 2,
      leaseMs: 30000
    });
    if (!claimed.length) break;
    for (const job of claimed) {
      if (allClaimedIds.has(job.id)) {
        duplicateClaims++;
      }
      allClaimedIds.add(job.id);
      myIds.push(job.id);
      // Simular trabajo asíncrono corto y liberar como 'applied'
      await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 10)));
      await releaseJob(job.id, workerId, 'applied');
    }
  }
  claimedIdsByWorker.set(workerId, myIds);
}

await Promise.all(
  Array.from({ length: 8 }, (_, idx) => runWorker(`worker-${idx + 1}`))
);

assert.strictEqual(duplicateClaims, 0, 'Dos workers NUNCA deben reclamar la misma oferta');
assert.strictEqual(allClaimedIds.size, 100, 'Las 100 ofertas deben haber sido reclamadas y procesadas');

// 3. Probar expiración de lease (reapExpiredLeases)
const leaseTestJob = await enqueueJob({
  company_name: 'LeaseTestCo',
  job_title: 'Backend Engineer',
  platform: 'remotive',
  job_url: 'https://jobs.lever.co/leasetest/999999',
  ats_match_score: 75
});
assert.strictEqual(leaseTestJob.inserted, true);

const [claimedLeaseJob] = await claimJobs({
  fromStatus: ['queued'],
  toStatus: 'applying',
  owner: 'crashed-worker',
  limit: 1,
  leaseMs: 10 // caduca enseguida
});
assert.ok(claimedLeaseJob);
await new Promise((r) => setTimeout(r, 20));

// Forzar lease vencido en DB y ejecutar recolector
const { dbQuery } = await import('../database.js');
await dbQuery.run('UPDATE applications_history SET lease_until = ? WHERE id = ?', [Date.now() - 1000, claimedLeaseJob.id]);
const reapedCount = await reapExpiredLeases(false);
assert.strictEqual(reapedCount, 1, 'El lease caducado debe devolverse a la cola');

const reClaimed = await claimJobs({
  fromStatus: ['queued'],
  toStatus: 'applying',
  owner: 'healthy-worker',
  limit: 1,
  leaseMs: 60000
});
assert.strictEqual(reClaimed.length, 1);
assert.strictEqual(reClaimed[0].id, claimedLeaseJob.id);

console.log('✅ test-queue SUPERADO: 100 ofertas reclamadas por 8 workers en paralelo, 0 colisiones, 0 SQLITE_BUSY, leases verificados.');
process.exit(0);
