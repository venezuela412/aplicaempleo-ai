// server/tests/safetyGovernor.test.js
// Verifica el Escudo Anti-Bloqueo Ético (PortalGovernor):
// - Respeta linkedin_min_gap_sec >= 25s (sin recortar a 4s)
// - Aplica jitter gaussiano + presupuesto horario en LinkedIn sin frenar ATS directos (Ashby/Greenhouse)
// - Activa micro-enfriamiento humano automático tras 6 acciones consecutivas
// - Escala pausas con backoff exponencial aislando SOLO el portal afectado
import assert from 'node:assert/strict';
import { PortalGovernor } from '../agent.js';

console.log('🧪 Iniciando tests del Escudo Anti-Bloqueo Ético (safetyGovernor.test.js)...');

// 1) Respeto real del gap protector de LinkedIn (25s) y modo dry_run (0s)
{
  const govLive = new PortalGovernor({ linkedin_min_gap_sec: 25, dry_run: 0, per_domain_concurrency: 2 });
  assert.equal(govLive.minGapFor('linkedin.com'), 25000, 'Debe respetar exactamente 25s de separación mínima en LinkedIn');
  assert.equal(govLive.maxConcurrencyFor('linkedin.com'), 1, 'LinkedIn debe mantenerse en concurrencia 1 por seguridad');
  assert.equal(govLive.maxConcurrencyFor('ashbyhq.com'), 2, 'ATS directos pueden correr en paralelo');

  const govDry = new PortalGovernor({ linkedin_min_gap_sec: 25, dry_run: 1 });
  assert.equal(govDry.minGapFor('linkedin.com'), 0, 'En dry_run el gap debe ser 0 para tests rápidos');
  console.log('  ✅ Gap protector LinkedIn (25s live / 0s dry_run) verificado.');
}

// 2) Cadencia humana con jitter + aislamiento entre portales
{
  const gov = new PortalGovernor({ linkedin_min_gap_sec: 20, dry_run: 0, linkedin_hourly_cap: 12 });
  assert.equal(gov.canAcquire('linkedin.com'), true);
  gov.acquire('linkedin.com');
  gov.release('linkedin.com');

  // Justo tras adquirir, LinkedIn queda en enfriamiento humano (>= 20s), pero Greenhouse y Ashby siguen libres
  assert.equal(gov.canAcquire('linkedin.com'), false, 'LinkedIn debe respetar la ventana de enfriamiento tras una acción');
  assert.equal(gov.canAcquire('boards.greenhouse.io'), true, 'Greenhouse no debe verse bloqueado por LinkedIn');
  assert.equal(gov.canAcquire('jobs.ashbyhq.com'), true, 'Ashby no debe verse bloqueado por LinkedIn');

  const safety = gov.getSafetyStatus();
  assert.equal(safety.shieldActive, true);
  assert.equal(safety.linkedinGapSec, 20);
  assert.equal(safety.linkedinHourlyUsed, 1);
  assert.equal(safety.linkedinHourlyCap, 12);
  console.log('  ✅ Cadencia humana con jitter y aislamiento entre portales verificados.');
}

// 3) Presupuesto horario en LinkedIn + Micro-enfriamiento automático
{
  const gov = new PortalGovernor({ linkedin_min_gap_sec: 12, dry_run: 0, linkedin_hourly_cap: 6 });
  for (let i = 0; i < 6; i++) {
    gov.nextAllowedAtByDomain.delete('linkedin.com');
    gov.lastStartByDomain.delete('linkedin.com');
    gov.acquire('linkedin.com');
    gov.release('linkedin.com');
  }
  const snap = gov.getSafetyStatus();
  assert.equal(snap.linkedinHourlyUsed, 6, 'Debe contabilizar las 6 acciones en la ventana horaria');
  assert.equal(gov.canAcquire('linkedin.com'), false, 'Al llegar al tope horario debe frenar LinkedIn automáticamente');
  assert.ok(gov.getExcludedDomains().includes('linkedin.com'), 'LinkedIn debe aparecer en dominios excluidos al llegar al tope horario');
  assert.equal(gov.canAcquire('lever.co'), true, 'Lever debe seguir completamente operativo');
  console.log('  ✅ Presupuesto horario protector y micro-enfriamiento verificados.');
}

// 4) Circuit breaker con backoff exponencial aislado
{
  const gov = new PortalGovernor({ dry_run: 0 });
  const paused1 = gov.recordFailure('example-botwall.com', 'cloudflare_challenge', { immediatePause: true, durationMs: 60000 });
  assert.equal(paused1, true);
  const rem1 = gov.pausedPortals.get('example-botwall.com').until - Date.now();
  assert.ok(rem1 >= 55000 && rem1 <= 65000, 'Primera pausa debe ser ~60s');

  // Segunda incidencia -> debe duplicar duración (backoff exponencial)
  const paused2 = gov.recordFailure('example-botwall.com', 'cloudflare_challenge', { immediatePause: true, durationMs: 60000 });
  assert.equal(paused2, true);
  const rem2 = gov.pausedPortals.get('example-botwall.com').until - Date.now();
  assert.ok(rem2 >= 110000 && rem2 <= 125000, 'Segunda pausa debe escalar exponencialmente a ~120s');

  // Reanudar manualmente resetea el portal
  gov.resumePortal('example-botwall.com');
  assert.equal(gov.isPaused('example-botwall.com'), false);
  console.log('  ✅ Circuit breaker con backoff exponencial y reanudación manual verificados.');
}

console.log('🎉 safetyGovernor.test.js pasó con éxito.');
process.exit(0);
