// database.js — Capa de persistencia SQLite concurrente (WAL) y cola con leases atómicos.
//
// MODELO DE ESTADOS DE LA COLA (applications_history.status):
//   queued        → Oferta descubierta y válida, esperando preparación o envío directo
//   preparing     → Un worker de PrepPool está adaptando CV + carta con IA (con lease activo)
//   ready         → Materiales listos, esperando pestaña libre en ApplyPool
//   applying      → Un worker de ApplyPool está rellenando/enviando en navegador (con lease activo)
//   applied       → Postulación enviada y CONFIRMADA en la página destino
//   needs_account → El sitio exige cuenta/login propio y no hay sesión guardada para ese portal
//   needs_manual  → Formulario bloqueado/incompleto que requiere revisión manual puntual
//   paused_portal → Portal temporalmente en enfriamiento por rate-limit / desafío anti-bot
//   failed        → Error agotado tras el máximo de intentos automáticos (attempts >= 2)
//   skipped       → Descartada por filtro de score ATS mínimo

import sqlite3 from 'sqlite3';
import path from 'path';
import fs from 'fs';
import { DB_PATH, DOCS_DIR } from './paths.js';
import { normalizeJobUrl, extractDomain, normalizeTextKey, classifyJobDomain } from './domainRules.js';
import { evaluateJob10D, buildOutreachAndBattleCard, DEFAULT_STORY_BANK } from './intelligence.js';

const dbPath = DB_PATH;

// Inicializar la conexión a SQLite
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error al abrir la base de datos SQLite:', err.message);
  } else {
    console.log('Conectado con éxito a la base de datos local SQLite:', dbPath);
  }
});

// Configurar PRAGMAs de alto rendimiento y concurrencia nada más abrir la conexión
db.serialize(() => {
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA synchronous = NORMAL');
  db.run('PRAGMA busy_timeout = 8000');
  db.run('PRAGMA temp_store = MEMORY');
  db.run('PRAGMA foreign_keys = ON');
});

// Cola de serialización de escrituras para evitar SQLITE_BUSY bajo alta concurrencia (Promise.all)
let _writeChain = Promise.resolve();
function withWriteLock(fn) {
  const next = _writeChain.then(fn, fn);
  _writeChain = next.catch(() => {});
  return next;
}

// Flag para debounce de syncAppliedJobsMarkdown
let _mdDirty = false;
let _mdTimer = null;

function rawRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function rawGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function rawAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

// Envolturas de promesas para operaciones SQLite limpias (Async/Await) con serialización de escrituras
export const dbQuery = {
  run(sql, params = []) {
    return withWriteLock(() => rawRun(sql, params));
  },
  get(sql, params = []) {
    return rawGet(sql, params);
  },
  all(sql, params = []) {
    return rawAll(sql, params);
  },
  // Ejecuta un bloque completo dentro del candado de escritura (transacciones atómicas)
  transaction(fn) {
    return withWriteLock(async () => {
      await rawRun('BEGIN IMMEDIATE');
      try {
        const res = await fn({ run: rawRun, get: rawGet, all: rawAll });
        await rawRun('COMMIT');
        return res;
      } catch (err) {
        await rawRun('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }
};

// Helper local para fechas (no usar new Date() con TZ frágil en sqlite)
export function todayDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Añadir una columna de forma segura (ignora error si ya existe)
async function addColumnIfMissing(table, column, definition) {
  try {
    await dbQuery.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`Columna ${column} añadida a ${table}.`);
  } catch {
    // La columna ya existe — esperado en arranques sucesivos
  }
}

// Inicialización de las tablas de la base de datos
export async function initializeDatabase() {
  console.log('Inicializando tablas de la base de datos...');

  // 1. Tabla de Perfil de Usuario (CV Base)
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS user_profile (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      location TEXT,
      website TEXT,
      linkedin_url TEXT,
      github_url TEXT,
      summary TEXT,
      skills TEXT,          -- Formato JSON
      experience TEXT,      -- Formato JSON (STAR optimizado)
      education TEXT,       -- Formato JSON
      languages TEXT,       -- Formato JSON
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 2. Tabla de Configuración de Búsqueda y Portales
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS search_configurations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keywords TEXT NOT NULL,
      locations TEXT,
      platforms TEXT,              -- JSON con flags de portales activos
      ai_strictness TEXT,          -- 'conservative', 'balanced', 'creative'
      max_applications_per_day INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 0  -- Interruptor del piloto automático (0 = Inactivo, 1 = Activo)
    )
  `);

  // 3. Tabla de Historial / Cola de Aplicaciones
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS applications_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      job_title TEXT NOT NULL,
      platform TEXT NOT NULL,
      job_url TEXT,
      applied_date DATETIME DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL,
      ats_match_score INTEGER,
      pdf_path TEXT,
      cover_letter TEXT,
      error_log TEXT,
      retry_count INTEGER DEFAULT 0
    )
  `);

  // 4. Tabla de estado de ejecución (contador diario por fecha, resistente a reinicios)
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS run_state (
      date TEXT PRIMARY KEY,
      applied_count INTEGER DEFAULT 0,
      last_cycle_at DATETIME
    )
  `);

  // 5. Tabla de Caché Persistente de Respuestas de Formularios (Fase 5.2)
  await dbQuery.run(`
    CREATE TABLE IF NOT EXISTS form_answers (
      question_norm TEXT PRIMARY KEY,
      question_raw TEXT,
      answer TEXT NOT NULL,
      options_hash TEXT DEFAULT '',
      uses INTEGER DEFAULT 1,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // --- Migraciones incrementales seguras ---
  await addColumnIfMissing('user_profile', 'photo_path', 'TEXT');
  await addColumnIfMissing('user_profile', 'expected_salary', "TEXT DEFAULT 'Negociable'");
  await addColumnIfMissing('user_profile', 'work_authorization', "TEXT DEFAULT 'Sí'");
  await addColumnIfMissing('user_profile', 'availability', "TEXT DEFAULT 'Inmediata'");
  await addColumnIfMissing('user_profile', 'story_bank', 'TEXT');

  // Nuevas columnas de configuración para autonomía 24/7 y concurrencia (Fase 1.6)
  await addColumnIfMissing('search_configurations', 'work_hours_start', 'INTEGER DEFAULT 8');
  await addColumnIfMissing('search_configurations', 'work_hours_end', 'INTEGER DEFAULT 20');
  await addColumnIfMissing('search_configurations', 'min_ats_score', 'INTEGER DEFAULT 15');
  await addColumnIfMissing('search_configurations', 'cycle_interval_minutes', 'INTEGER DEFAULT 5');
  await addColumnIfMissing('search_configurations', 'dry_run', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('search_configurations', 'cv_reviewer', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('search_configurations', 'cv_show_photo', 'INTEGER DEFAULT 1');
  await addColumnIfMissing('search_configurations', 'cv_template', "TEXT DEFAULT 'modern'");
  await addColumnIfMissing('search_configurations', 'speed_mode', 'INTEGER DEFAULT 1');
  await addColumnIfMissing('search_configurations', 'headless_browser', 'INTEGER DEFAULT 1');
  await addColumnIfMissing('search_configurations', 'auto_apply_external', 'INTEGER DEFAULT 1');
  await addColumnIfMissing('search_configurations', 'max_parallel_tabs', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('search_configurations', 'llm_concurrency', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('search_configurations', 'linkedin_min_gap_sec', 'INTEGER DEFAULT 25');
  await addColumnIfMissing('search_configurations', 'per_domain_concurrency', 'INTEGER DEFAULT 2');
  await addColumnIfMissing('search_configurations', 'job_deadline_sec', 'INTEGER DEFAULT 120');

  // Columnas de cola concurrente y leases en applications_history (Fase 1.2)
  await addColumnIfMissing('applications_history', 'job_description', 'TEXT');
  await addColumnIfMissing('applications_history', 'outcome', 'TEXT');
  await addColumnIfMissing('applications_history', 'outcome_at', 'DATETIME');
  await addColumnIfMissing('applications_history', 'europass_path', 'TEXT');
  await addColumnIfMissing('applications_history', 'job_url_norm', 'TEXT');
  await addColumnIfMissing('applications_history', 'lease_owner', 'TEXT');
  await addColumnIfMissing('applications_history', 'lease_until', 'INTEGER');
  await addColumnIfMissing('applications_history', 'attempts', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('applications_history', 'last_error_kind', 'TEXT');
  await addColumnIfMissing('applications_history', 'domain', 'TEXT');
  await addColumnIfMissing('applications_history', 'priority', 'INTEGER DEFAULT 0');
  await addColumnIfMissing('applications_history', 'archetype', 'TEXT');
  await addColumnIfMissing('applications_history', 'grade', 'TEXT');
  await addColumnIfMissing('applications_history', 'intel_json', 'TEXT');
  await addColumnIfMissing('applications_history', 'outreach_status', "TEXT DEFAULT 'ready'");

  // Poblar job_url_norm y domain en filas antiguas y limpiar duplicados antes de crear el índice único
  await migrateExistingQueueRows();

  // Índices para acelerar deduplicación y cola concurrente
  await dbQuery.run(`CREATE INDEX IF NOT EXISTS idx_apps_dedup ON applications_history (company_name, job_title, status)`);
  await dbQuery.run(`CREATE INDEX IF NOT EXISTS idx_apps_date ON applications_history (applied_date)`);
  await dbQuery.run(`CREATE INDEX IF NOT EXISTS idx_apps_status ON applications_history (status)`);
  await dbQuery.run(`CREATE INDEX IF NOT EXISTS idx_apps_queue ON applications_history (status, priority DESC, id DESC)`);
  await dbQuery.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_apps_url ON applications_history (job_url_norm) WHERE job_url_norm IS NOT NULL`);

  // Migración de fuentes: activar nuevas fuentes HTTP una vez
  const NEW_SOURCE_KEYS = [
    'remotive', 'themuse', 'getonboard', 'workingnomads', 'weworkremotely', 'companyboards',
    'remote3', 'cryptocurrencyjobs', 'beincrypto',
    'gupy', 'vagas', 'jobstreet', 'hiredly',
    'jobscz', 'expatscz', 'jobspin',
    'echinacities', 'smartshanghai', 'hiredchina', 'zhipin', 'liepin',
    'pivots', 'bumeran'
  ];
  try {
    const cfgRow = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    if (cfgRow) {
      const plat = JSON.parse(cfgRow.platforms || '{}');
      let changed = false;
      for (const k of NEW_SOURCE_KEYS) {
        if (!(k in plat)) { plat[k] = { active: true }; changed = true; }
      }
      // Asegurar que InfoJobs y Glassdoor queden desactivados si no tienen sesión
      if (plat.infojobs?.active) { plat.infojobs.active = false; changed = true; }
      if (plat.glassdoor?.active) { plat.glassdoor.active = false; changed = true; }
      if (changed) {
        await dbQuery.run('UPDATE search_configurations SET platforms = ? WHERE id = 1', [JSON.stringify(plat)]);
      }
      // Migrar el límite antiguo (15 o 50) a 0 (sin límite diario), cycle_interval_minutes a 5 y llm_concurrency mínimo a 3 para paralelismo real
      if (cfgRow.max_applications_per_day === 15 || cfgRow.max_applications_per_day === 50) {
        await dbQuery.run('UPDATE search_configurations SET max_applications_per_day = 0, cycle_interval_minutes = 5 WHERE id = 1');
      }
      if (!cfgRow.llm_concurrency || cfgRow.llm_concurrency < 3) {
        await dbQuery.run('UPDATE search_configurations SET llm_concurrency = 4, max_parallel_tabs = CASE WHEN max_parallel_tabs < 4 THEN 6 ELSE max_parallel_tabs END WHERE id = 1');
      }
    }
  } catch (e) { console.warn('No se pudieron migrar las opciones de configuración:', e.message); }

  // Insertar configuraciones iniciales por defecto si no existen
  const config = await dbQuery.get('SELECT id FROM search_configurations WHERE id = 1');
  if (!config) {
    const defaultPlatforms = JSON.stringify({
      linkedin: { active: true },
      infojobs: { active: false },
      glassdoor: { active: false },
      companyboards: { active: true },
      remoteok: { active: true },
      remotive: { active: true },
      themuse: { active: true },
      getonboard: { active: true },
      workingnomads: { active: true },
      weworkremotely: { active: true },
      arbeitnow: { active: true },
      jobicy: { active: true },
      remote3: { active: true },
      cryptocurrencyjobs: { active: true },
      beincrypto: { active: true },
      gupy: { active: true },
      vagas: { active: true },
      jobstreet: { active: true },
      hiredly: { active: true },
      jobscz: { active: true },
      expatscz: { active: true },
      jobspin: { active: true },
      echinacities: { active: true },
      smartshanghai: { active: true },
      hiredchina: { active: true },
      zhipin: { active: true },
      liepin: { active: true },
      pivots: { active: true },
      bumeran: { active: true }
    });

    await dbQuery.run(`
      INSERT INTO search_configurations
        (id, keywords, locations, platforms, ai_strictness, max_applications_per_day, is_active,
         work_hours_start, work_hours_end, min_ats_score, cycle_interval_minutes, dry_run)
      VALUES (1, 'React Developer, Frontend Developer, JavaScript', 'Remoto, Estados Unidos, España, Latinoamérica', ?, 'conservative', 0, 0, 8, 20, 15, 5, 0)
    `, [defaultPlatforms]);
    console.log('Configuraciones iniciales creadas por defecto (sin límite diario).');
  }

  // Insertar un perfil de prueba vacío si no existe ninguno
  const profile = await dbQuery.get('SELECT id, story_bank FROM user_profile WHERE id = 1');
  if (!profile) {
    await dbQuery.run(`
      INSERT INTO user_profile (id, full_name, email, phone, location, website, linkedin_url, github_url, summary, skills, experience, education, languages, story_bank)
      VALUES (1, 'Nombre Completo', 'correo@ejemplo.com', '+34 600 000 000', 'España', 'https://tuportafolio.com', 'https://linkedin.com/in/tuusuario', 'https://github.com/tuusuario', 'Breve resumen profesional...', '[]', '[]', '[]', '[]', ?)
    `, [JSON.stringify(DEFAULT_STORY_BANK)]);
    console.log('Perfil inicial creado.');
  } else if (!profile.story_bank) {
    await dbQuery.run('UPDATE user_profile SET story_bank = ? WHERE id = 1', [JSON.stringify(DEFAULT_STORY_BANK)]);
  }

  // Recuperación ante caídas: limpiar flags activos y leases huérfanos
  await recoverFromCrash();

  console.log('Tablas de la base de datos listas.');
}

// Migra filas existentes al nuevo modelo de estados y normaliza URLs/dominios (Fase 1.3 y 6.1)
async function migrateExistingQueueRows() {
  try {
    const rows = await dbQuery.all('SELECT id, job_url, platform, status, retry_count, attempts, ats_match_score, error_log, job_url_norm, domain FROM applications_history ORDER BY id ASC');
    const seenUrls = new Map();

    for (const r of rows) {
      const normUrl = normalizeJobUrl(r.job_url);
      if (normUrl && seenUrls.has(normUrl)) {
        // Si hay una fila duplicada exacta por URL, conservamos la que esté 'applied' o la más reciente
        const prev = seenUrls.get(normUrl);
        if (r.status === 'applied' && prev.status !== 'applied') {
          await dbQuery.run('DELETE FROM applications_history WHERE id = ?', [prev.id]);
          seenUrls.set(normUrl, r);
        } else {
          await dbQuery.run('DELETE FROM applications_history WHERE id = ?', [r.id]);
          continue;
        }
      } else if (normUrl) {
        seenUrls.set(normUrl, r);
      }

      const classified = classifyJobDomain(r.job_url, r.platform);
      let nextStatus = r.status;
      let nextAttempts = r.attempts || r.retry_count || 0;
      let nextError = r.error_log;
      let lastErrorKind = null;

      // Si el portal ya tiene sesión verificada en sessions_state.json, desbloquear ofertas que habían fallado antes de iniciar sesión
      const portalNowLoggedIn = classified.portalKey && classified.status === 'queued';

      if (r.status === 'pending' || r.status === 'applying' || r.status === 'queued' || (r.status === 'needs_account' && portalNowLoggedIn)) {
        if (classified.status === 'needs_account') {
          nextStatus = 'needs_account';
          lastErrorKind = 'needs_account';
          nextError = nextError || classified.reason;
        } else if (!portalNowLoggedIn && (r.retry_count >= 2 || nextAttempts >= 2) && /cuenta|login|sesi[oó]n|signin|sign-in|register/i.test(r.error_log || '')) {
          nextStatus = 'needs_account';
          lastErrorKind = 'needs_account';
        } else if (portalNowLoggedIn && /cuenta|login|sesi[oó]n|signin|sign-in|register/i.test(r.error_log || '')) {
          nextStatus = 'queued';
          nextAttempts = 0;
          nextError = null;
          lastErrorKind = null;
        } else if ((r.retry_count >= 2 || nextAttempts >= 2) && r.error_log) {
          nextStatus = 'needs_manual';
          lastErrorKind = 'needs_manual';
        } else {
          nextStatus = 'queued';
        }
      }

      const priority = (Number(r.ats_match_score) || 0) + (classified.priorityBoost || 0);
      await dbQuery.run(
        `UPDATE applications_history
         SET job_url_norm = ?, domain = ?, status = ?, attempts = ?, priority = ?, error_log = ?, last_error_kind = COALESCE(last_error_kind, ?)
         WHERE id = ?`,
        [normUrl, classified.domain, nextStatus, nextAttempts, priority, nextError, lastErrorKind, r.id]
      );
    }
  } catch (err) {
    console.warn('Aviso en migración de cola existente:', err.message);
  }
}

// Recuperación de estado inconsistente tras un cierre brusco del servidor
export async function recoverFromCrash() {
  try {
    await dbQuery.run('UPDATE search_configurations SET is_active = 0 WHERE is_active = 1');
    const reaped = await reapExpiredLeases(true);
    if (reaped > 0) {
      console.log(`♻️ Recuperación: ${reaped} postulaciones en curso devueltas a la cola.`);
    }
  } catch (err) {
    console.error('Error en recuperación de caída:', err.message);
  }
}

// -------------------------------------------------------------
// OPERACIONES ATÓMICAS DE COLA Y LEASES (Fase 1.4)
// -------------------------------------------------------------

/**
 * Reclama atómicamente hasta `limit` ofertas de la cola asignándoles un lease con caducidad.
 * Dos workers concurrentes jamás reciben la misma fila.
 */
export async function claimJobs(arg1 = {}, arg2 = 1, arg3 = {}) {
  // Soporta tanto claimJobs({ fromStatus, toStatus, owner, limit, leaseMs, excludeDomains })
  // como claimJobs(owner, limit, { statuses, nextStatus, leaseMs, excludeDomains })
  let opts;
  if (typeof arg1 === 'string') {
    opts = {
      owner: arg1,
      limit: typeof arg2 === 'number' ? arg2 : 1,
      fromStatus: arg3.statuses || arg3.fromStatus || ['queued'],
      toStatus: arg3.nextStatus || arg3.toStatus || 'applying',
      leaseMs: arg3.leaseMs || 120000,
      excludeDomains: arg3.excludeDomains || [],
      onlyDomain: arg3.onlyDomain || null
    };
  } else {
    opts = arg1 || {};
  }
  const {
    fromStatus = ['queued'],
    toStatus = 'applying',
    owner = 'worker-1',
    limit = 1,
    leaseMs = 120000,
    excludeDomains = [],
    onlyDomain = null
  } = opts;
  const statuses = Array.isArray(fromStatus) ? fromStatus : [fromStatus];
  if (!statuses.length || limit <= 0) return [];
  const now = Date.now();
  const leaseUntil = now + Math.max(5000, leaseMs);

  return dbQuery.transaction(async (tx) => {
    const statusPlaceholders = statuses.map(() => '?').join(',');
    const params = [...statuses, now];
    let domainClause = '';

    if (onlyDomain) {
      domainClause += ' AND domain = ?';
      params.push(onlyDomain);
    }
    if (Array.isArray(excludeDomains) && excludeDomains.length > 0) {
      domainClause += ` AND (domain IS NULL OR domain NOT IN (${excludeDomains.map(() => '?').join(',')}))`;
      params.push(...excludeDomains);
    }

    const fetchWindow = Math.max(limit * 8, 24);
    params.push(fetchWindow);

    const rawCandidates = await tx.all(
      `SELECT id, domain FROM applications_history
       WHERE status IN (${statusPlaceholders})
         AND (lease_until IS NULL OR lease_until < ?)
         ${domainClause}
       ORDER BY priority DESC, id DESC
       LIMIT ?`,
      params
    );
    if (!rawCandidates.length) return [];

    // Diversificación automática por portal: priorizar dominios que aún no tengan pestaña activa en 'applying'
    const inFlightRows = toStatus === 'applying'
      ? await tx.all("SELECT DISTINCT domain FROM applications_history WHERE status = 'applying' AND domain IS NOT NULL")
      : [];
    const busyDomains = new Set(inFlightRows.map((r) => r.domain));
    const chosen = [];
    const usedIds = new Set();

    for (const c of rawCandidates) {
      if (chosen.length >= limit) break;
      if (c.domain && !busyDomains.has(c.domain)) {
        chosen.push(c);
        usedIds.add(c.id);
        busyDomains.add(c.domain);
      }
    }
    for (const c of rawCandidates) {
      if (chosen.length >= limit) break;
      if (!usedIds.has(c.id)) {
        chosen.push(c);
        usedIds.add(c.id);
      }
    }

    const ids = chosen.map((c) => c.id);
    const idPlaceholders = ids.map(() => '?').join(',');
    const incAttempts = toStatus === 'applying' ? ', attempts = COALESCE(attempts, 0) + 1, retry_count = COALESCE(retry_count, 0) + 1' : '';

    await tx.run(
      `UPDATE applications_history
       SET status = ?, lease_owner = ?, lease_until = ?${incAttempts}
       WHERE id IN (${idPlaceholders})`,
      [toStatus, owner, leaseUntil, ...ids]
    );

    return tx.all(
      `SELECT * FROM applications_history WHERE id IN (${idPlaceholders}) ORDER BY priority DESC, id DESC`,
      ids
    );
  });
}

// Renueva el lease de una oferta mientras el worker sigue trabajando en ella
export async function renewLease(id, owner, leaseMs = 120000) {
  const leaseUntil = Date.now() + Math.max(5000, leaseMs);
  const res = await dbQuery.run(
    'UPDATE applications_history SET lease_until = ? WHERE id = ? AND lease_owner = ?',
    [leaseUntil, id, owner]
  );
  return res.changes > 0;
}

// Libera una oferta al terminar su preparación o envío, actualizando estado y metadatos.
// Soporta releaseJob(id, owner, nextStatus, fields) y releaseJob(id, { status, decrementAttempts, ... }).
export async function releaseJob(id, arg2, arg3, arg4 = {}) {
  let owner = null;
  let nextStatus = 'queued';
  let fields = {};

  if (arg2 && typeof arg2 === 'object') {
    fields = { ...arg2 };
    nextStatus = fields.status || 'queued';
    owner = fields.owner || null;
  } else {
    owner = arg2 || null;
    nextStatus = arg3 || 'queued';
    fields = arg4 || {};
  }

  const sets = ['status = ?', 'lease_owner = NULL', 'lease_until = NULL'];
  const params = [nextStatus];

  if (fields.decrementAttempts) {
    sets.push('attempts = MAX(0, COALESCE(attempts, 1) - 1)');
    sets.push('retry_count = MAX(0, COALESCE(retry_count, 1) - 1)');
  }

  const allowed = [
    'pdf_path', 'cover_letter', 'error_log', 'last_error_kind', 'ats_match_score',
    'job_description', 'domain', 'priority', 'attempts', 'retry_count',
    'archetype', 'grade', 'intel_json', 'outreach_status', 'outcome', 'outcome_at'
  ];
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(fields, key)) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (nextStatus === 'applied') {
    sets.push('applied_date = CURRENT_TIMESTAMP');
  }

  params.push(id);
  let whereOwner = '';
  if (owner) {
    whereOwner = ' AND (lease_owner = ? OR lease_owner IS NULL)';
    params.push(owner);
  }

  const res = await dbQuery.run(
    `UPDATE applications_history SET ${sets.join(', ')} WHERE id = ?${whereOwner}`,
    params
  );
  syncAppliedJobsMarkdown();
  return res.changes > 0;
}

// Recolector de leases vencidos: devuelve a 'queued' o 'ready' las filas cuyo worker expiró
export async function reapExpiredLeases(forceAll = false) {
  const now = Date.now();
  return dbQuery.transaction(async (tx) => {
    const cond = forceAll ? '1=1' : '(lease_until IS NOT NULL AND lease_until < ?)';
    const baseParams = forceAll ? [] : [now];

    // 1) Filas en 'preparing' vencidas → vuelven a 'queued'
    const prepRes = await tx.run(
      `UPDATE applications_history
       SET status = 'queued', lease_owner = NULL, lease_until = NULL
       WHERE status = 'preparing' AND ${cond}`,
      baseParams
    );

    // 2) Filas en 'applying' vencidas con attempts < 2 → vuelven a 'queued'
    const appRetryRes = await tx.run(
      `UPDATE applications_history
       SET status = 'queued', lease_owner = NULL, lease_until = NULL,
           last_error_kind = COALESCE(last_error_kind, 'lease_expired')
       WHERE status = 'applying' AND COALESCE(attempts, 0) < 2 AND ${cond}`,
      baseParams
    );

    // 3) Filas en 'applying' vencidas con attempts >= 2 → pasan a 'failed'
    const appFailRes = await tx.run(
      `UPDATE applications_history
       SET status = 'failed', lease_owner = NULL, lease_until = NULL,
           last_error_kind = COALESCE(last_error_kind, 'timeout'),
           error_log = COALESCE(error_log, 'Tiempo máximo de aplicación agotado tras 2 intentos')
       WHERE status = 'applying' AND COALESCE(attempts, 0) >= 2 AND ${cond}`,
      baseParams
    );

    return (prepRes.changes || 0) + (appRetryRes.changes || 0) + (appFailRes.changes || 0);
  });
}

/**
 * Encola una oferta con deduplicación por URL normalizada y por empresa+título,
 * clasificándola automáticamente según las reglas de dominio (Fase 1.4 + Fase 6.1).
 */
export async function enqueueJob(
  {
    company_name,
    job_title,
    platform,
    job_url,
    ats_match_score = 0,
    job_description = '',
    statusOverride = null,
    status = null,
    priorityBonus = 0,
    priority = 0,
    sessionChecker
  },
  extraOpts = {}
) {
  const company = String(company_name || 'Empresa').trim() || 'Empresa';
  const title = String(job_title || 'Vacante').trim() || 'Vacante';
  const plat = String(platform || 'Web').trim();
  const normUrl = normalizeJobUrl(job_url);
  const checker = sessionChecker || extraOpts.hasSessionFn;
  const classified = classifyJobDomain(job_url, plat, checker);

  return dbQuery.transaction(async (tx) => {
    // 1) Deduplicación primaria por URL normalizada
    if (normUrl) {
      const byUrl = await tx.get('SELECT id, status FROM applications_history WHERE job_url_norm = ?', [normUrl]);
      if (byUrl) {
        return { inserted: false, action: 'duplicate', id: byUrl.id, status: byUrl.status, domain: classified.domain, duplicate: 'url' };
      }
    }

    // 2) Deduplicación secundaria por empresa + puesto normalizados (ej. "(all genders)", "(m/w/d)")
    const normComp = normalizeTextKey(company);
    const normTitle = normalizeTextKey(title);
    if (normComp && normTitle) {
      const compFirstWord = normComp.split(' ')[0] || company.toLowerCase();
      const candidates = await tx.all(
        `SELECT id, company_name, job_title, status
         FROM applications_history
         WHERE lower(company_name) LIKE ? OR lower(job_title) = ?
         ORDER BY CASE WHEN status = 'applied' THEN 0 ELSE 1 END, id DESC
         LIMIT 100`,
        [`%${compFirstWord}%`, title.toLowerCase()]
      );
      const dup = candidates.find(
        (c) => normalizeTextKey(c.company_name) === normComp && normalizeTextKey(c.job_title) === normTitle
      );
      if (dup) {
        return { inserted: false, action: 'duplicate', id: dup.id, status: dup.status, domain: classified.domain, duplicate: 'company_title' };
      }
    }

    // 3) P1-C #3: No encolar ofertas de portales desactivados por el usuario (ej. my.jobstreet.com, infojobs, glassdoor)
    if (!statusOverride && !status && classified.portalKey) {
      try {
        const cfgRow = await tx.get('SELECT platforms FROM search_configurations WHERE id = 1');
        if (cfgRow && cfgRow.platforms) {
          const platforms = JSON.parse(cfgRow.platforms || '{}');
          const pEntry = platforms[classified.portalKey];
          if (pEntry && pEntry.active === false) {
            return {
              inserted: false,
              action: 'skipped_disabled_portal',
              id: null,
              status: 'skipped',
              domain: classified.domain
            };
          }
        }
      } catch {}
    }

    const eval10 = evaluateJob10D(
      { job_title: title, company_name: company, job_description, job_url, domain: classified.domain },
      {},
      {}
    );
    const pack = buildOutreachAndBattleCard(
      { job_title: title, company_name: company, job_description, job_url, domain: classified.domain },
      {}
    );
    const effectiveScore = Math.max(Number(ats_match_score) || 0, eval10.score);
    const intelPayload = JSON.stringify({
      score10D: eval10,
      outreach: pack.outreach,
      battleCard: pack.battleCard
    });

    const finalStatus = statusOverride || status || classified.status;
    const calcPriority = Math.round(
      effectiveScore + (classified.priorityBoost || 0) + (Number(priorityBonus || priority) || 0)
    );
    const errorLog = finalStatus === 'needs_account' ? classified.reason : null;
    const errorKind = finalStatus === 'needs_account' ? 'needs_account' : null;

    const ins = await tx.run(
      `INSERT OR IGNORE INTO applications_history
        (company_name, job_title, platform, job_url, job_url_norm, status, ats_match_score, job_description, domain, priority, error_log, last_error_kind, attempts, retry_count, archetype, grade, intel_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      [company, title, plat, job_url || null, normUrl, finalStatus, effectiveScore, job_description, classified.domain, calcPriority, errorLog, errorKind, eval10.archetype.id, eval10.grade, intelPayload]
    );

    if (!ins.changes) {
      return { inserted: false, action: 'duplicate', id: null, status: 'duplicate', domain: classified.domain, duplicate: 'constraint' };
    }
    syncAppliedJobsMarkdown();
    return { inserted: true, action: 'inserted', id: ins.id, status: finalStatus, domain: classified.domain, priority: calcPriority };
  });
}

// Reactiva las ofertas 'needs_account' de un portal o dominio cuando el usuario inicia sesión
export async function requeueDomainJobs(portalOrDomain) {
  const key = String(portalOrDomain || '').toLowerCase().trim();
  if (!key) return 0;
  const res = await dbQuery.run(
    `UPDATE applications_history
     SET status = 'queued', attempts = 0, retry_count = 0, error_log = NULL, last_error_kind = NULL
     WHERE status = 'needs_account'
       AND (lower(domain) LIKE ? OR lower(platform) LIKE ?)`,
    [`%${key}%`, `%${key}%`]
  );
  if (res.changes > 0) syncAppliedJobsMarkdown();
  return res.changes || 0;
}

// Estadísticas completas de la cola en tiempo real para el Dashboard y WebSocket
export async function getQueueStats() {
  const statusRows = await dbQuery.all(
    'SELECT status, COUNT(*) AS n FROM applications_history GROUP BY status'
  );
  const byStatus = statusRows.reduce((acc, r) => {
    acc[r.status] = r.n;
    return acc;
  }, {});

  // Compatibilidad: 'pending' suma las ofertas realmente activas en cola (queued + preparing + ready)
  const actionableQueued = (byStatus.queued || 0) + (byStatus.preparing || 0) + (byStatus.ready || 0) + (byStatus.pending || 0);
  byStatus.pending = actionableQueued;

  const accountDomains = await dbQuery.all(
    `SELECT COALESCE(domain, platform) AS domain, platform, COUNT(*) AS count
     FROM applications_history
     WHERE status = 'needs_account'
     GROUP BY COALESCE(domain, platform)
     ORDER BY count DESC`
  );

  const lastHourRow = await dbQuery.get(
    `SELECT COUNT(*) AS n FROM applications_history
     WHERE status = 'applied' AND applied_date >= datetime('now', '-1 hour')`
  );
  const interviewRow = await dbQuery.get(
    `SELECT COUNT(*) AS n FROM applications_history
     WHERE outcome IN ('interview', 'offer')`
  );
  const todayCount = await getTodayCount();

  return {
    byStatus,
    actionableQueued,
    todayCount,
    applying: byStatus.applying || 0,
    preparing: byStatus.preparing || 0,
    ready: byStatus.ready || 0,
    queued: byStatus.queued || 0,
    needsReview: byStatus.needs_review || 0,
    applyingNow: byStatus.applying || 0,
    readyNow: byStatus.ready || 0,
    needsAccount: byStatus.needs_account || 0,
    needsManual: byStatus.needs_manual || 0,
    appliedTotal: byStatus.applied || 0,
    interviewsTotal: interviewRow?.n || 0,
    failedTotal: byStatus.failed || 0,
    skippedTotal: byStatus.skipped || 0,
    accountDomains,
    throughputLastHour: lastHourRow?.n || 0
  };
}

// -------------------------------------------------------------
// CACHÉ PERSISTENTE DE RESPUESTAS DE FORMULARIOS (Fase 5.2)
// -------------------------------------------------------------
export function normalizeQuestionKey(q) {
  return String(q || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 180);
}

export async function getCachedFormAnswer(question, options = []) {
  const qNorm = normalizeQuestionKey(question);
  if (!qNorm) return null;
  const optHash = Array.isArray(options) && options.length
    ? options.map((o) => normalizeQuestionKey(o)).join('|').slice(0, 200)
    : '';
  const row = await dbQuery.get(
    'SELECT * FROM form_answers WHERE question_norm = ? AND (options_hash = ? OR options_hash = "")',
    [qNorm, optHash]
  );
  if (row) {
    dbQuery.run('UPDATE form_answers SET uses = uses + 1, updated_at = CURRENT_TIMESTAMP WHERE question_norm = ?', [qNorm]).catch(() => {});
  }
  return row ? row.answer : null;
}

export async function setCachedFormAnswer(question, answer, options = []) {
  const qNorm = normalizeQuestionKey(question);
  const ansStr = String(answer ?? '').trim();
  if (!qNorm || !ansStr) return;

  // Guardián anti-contaminación de caché: jamás cachear cartas de presentación, saludos a empresas concretas
  // ni preguntas específicas de una empresa o de autodeclaración sensible (EEO/discapacidad/pronombres/idiomas)
  const isManual = options === 'manual';
  if (!isManual) {
    if (ansStr.length > 220) return;
    if (/\b(hola equipo|dear\s+[a-z]|estimado|cordial saludo|best regards|atentamente|les escribo para postularme)\b/i.test(ansStr)) return;
    if (/\b(why are you interested|why do you want|por que te interesa|trabajas actualmente|trabalha atualmente|cover letter|carta de presentacion|additional information|provide the details below|deficiencia|disability|pronoun|fluencia|proficiency|months of experience|years of experience)\b/i.test(qNorm)) {
      return;
    }
  }

  const optHash = Array.isArray(options) && options.length
    ? options.map((o) => normalizeQuestionKey(o)).join('|').slice(0, 200)
    : '';
  await dbQuery.run(
    `INSERT INTO form_answers (question_norm, question_raw, answer, options_hash, uses, updated_at)
     VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
     ON CONFLICT(question_norm) DO UPDATE SET
       answer = excluded.answer,
       options_hash = excluded.options_hash,
       uses = form_answers.uses + 1,
       updated_at = CURRENT_TIMESTAMP`,
    [qNorm, String(question || '').trim().slice(0, 250), ansStr, optHash]
  );
}

// -------------------------------------------------------------
// HELPERS DE ESTADO DE EJECUCIÓN (contador diario 24/7)
// -------------------------------------------------------------

export async function getTodayCount() {
  const row = await dbQuery.get('SELECT applied_count FROM run_state WHERE date = ?', [todayDateString()]);
  return row ? row.applied_count : 0;
}

export async function incrementTodayCount() {
  const today = todayDateString();
  await dbQuery.run(`
    INSERT INTO run_state (date, applied_count, last_cycle_at)
    VALUES (?, 1, CURRENT_TIMESTAMP)
    ON CONFLICT(date) DO UPDATE SET
      applied_count = applied_count + 1,
      last_cycle_at = CURRENT_TIMESTAMP
  `, [today]);
  return getTodayCount();
}

export async function setOutcome(id, outcome) {
  await dbQuery.run(
    'UPDATE applications_history SET outcome = ?, outcome_at = CURRENT_TIMESTAMP WHERE id = ?',
    [outcome, id]
  );
  return getCalibration();
}

export async function getCalibration() {
  const cfg = await dbQuery.get('SELECT min_ats_score FROM search_configurations WHERE id = 1');
  const currentMin = Number(cfg?.min_ats_score) || 15;

  const rows = await dbQuery.all(
    `SELECT ats_match_score, outcome FROM applications_history
     WHERE outcome IS NOT NULL AND outcome != '' AND ats_match_score IS NOT NULL`
  );
  const POS = ['interview', 'offer'];
  const positives = rows.filter(r => POS.includes(r.outcome)).map(r => r.ats_match_score);
  const negatives = rows.filter(r => !POS.includes(r.outcome)).map(r => r.ats_match_score);

  let suggested = currentMin;
  let basis = 'Sin datos suficientes aún; se mantiene el umbral configurado.';
  if (positives.length) {
    const minPos = Math.min(...positives);
    const avgPos = positives.reduce((a, b) => a + b, 0) / positives.length;
    suggested = Math.max(currentMin, Math.round(minPos * 0.9));
    basis = `Basado en ${positives.length} entrevista(s)/oferta(s) (ATS mín ${minPos}%, media ${Math.round(avgPos)}%).`;
  }

  return {
    current_min: currentMin,
    suggested_min: suggested,
    basis,
    positives: positives.length,
    negatives: negatives.length,
    positive_avg: positives.length ? Math.round(positives.reduce((a, b) => a + b, 0) / positives.length) : null,
    negative_avg: negatives.length ? Math.round(negatives.reduce((a, b) => a + b, 0) / negatives.length) : null
  };
}

export async function touchCycleTime() {
  const today = todayDateString();
  await dbQuery.run(`
    INSERT INTO run_state (date, applied_count, last_cycle_at)
    VALUES (?, 0, CURRENT_TIMESTAMP)
    ON CONFLICT(date) DO UPDATE SET last_cycle_at = CURRENT_TIMESTAMP
  `, [today]);
}

// Estado completo de ejecución para el Dashboard (incluye desglose de cola concurrente)
export async function getRunState() {
  const today = todayDateString();
  const todayRow = await dbQuery.get('SELECT applied_count, last_cycle_at FROM run_state WHERE date = ?', [today]);

  const last7 = await dbQuery.all(`
    SELECT date(applied_date, 'localtime') AS day, COUNT(*) AS n
    FROM applications_history
    WHERE status = 'applied'
      AND applied_date >= datetime('now', '-7 days')
    GROUP BY date(applied_date, 'localtime')
    ORDER BY day ASC
  `);

  const qStats = await getQueueStats();

  return {
    date: today,
    applied_today: todayRow ? todayRow.applied_count : 0,
    last_cycle_at: todayRow ? todayRow.last_cycle_at : null,
    last7,
    totals: qStats.byStatus,
    queue: qStats
  };
}

// Escritura real en disco de docs/applied_jobs.md
export async function flushAppliedJobsMarkdown() {
  _mdDirty = false;
  if (_mdTimer) { clearTimeout(_mdTimer); _mdTimer = null; }
  const docsDir = DOCS_DIR;
  const mdPath = path.join(docsDir, 'applied_jobs.md');

  try {
    const rows = await dbQuery.all(
      'SELECT id, company_name, job_title, platform, job_url, applied_date, status, ats_match_score, pdf_path FROM applications_history ORDER BY applied_date DESC LIMIT 500'
    );

    let content = `# Registro de Empleos Aplicados Autónomamente\n\n`;
    content += `Este archivo se sincroniza automáticamente con la base de datos SQLite del sistema.\n\n`;
    content += `| Empresa | Puesto | Plataforma | Fecha | Estado | ATS Match | CV Enviado | Enlace Oferta |\n`;
    content += `| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n`;

    for (const r of rows) {
      const dateStr = new Date(r.applied_date).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
      let statusEmoji = '❓ Desconocido';
      if (r.status === 'applied') statusEmoji = '✅ Postulado';
      else if (r.status === 'applying' || r.status === 'preparing') statusEmoji = '⏳ Aplicando';
      else if (r.status === 'queued' || r.status === 'ready' || r.status === 'pending') statusEmoji = '⚡ En cola';
      else if (r.status === 'needs_account') statusEmoji = '🔐 Requiere cuenta';
      else if (r.status === 'needs_manual') statusEmoji = '🛠️ Revisar a mano';
      else if (r.status === 'skipped') statusEmoji = '🔇 Descartado (bajo ATS)';
      else if (r.status === 'failed') statusEmoji = '❌ Error';

      const pdfLink = r.pdf_path ? `[Descargar CV](${path.relative(docsDir, r.pdf_path).replace(/\\/g, '/')})` : 'N/A';
      const jobLink = r.job_url ? `[Ver Oferta](${r.job_url})` : 'N/A';

      content += `| **${r.company_name}** | ${r.job_title} | ${r.platform} | ${dateStr} | ${statusEmoji} | ${r.ats_match_score != null ? `${r.ats_match_score}%` : '--'} | ${pdfLink} | ${jobLink} |\n`;
    }

    fs.writeFileSync(mdPath, content, 'utf8');
  } catch (err) {
    console.error('Error al sincronizar markdown de empleos:', err);
  }
}

// Sincronizar con debounce de 10 s (Fase 1.5 - evita bloquear el event loop en cada escritura)
export async function syncAppliedJobsMarkdown(immediate = false) {
  _mdDirty = true;
  if (immediate) {
    return flushAppliedJobsMarkdown();
  }
  if (_mdTimer) return;
  _mdTimer = setTimeout(() => {
    _mdTimer = null;
    if (_mdDirty) flushAppliedJobsMarkdown();
  }, 10000);
  if (_mdTimer.unref) _mdTimer.unref();
}

// Promesa de inicialización exportada para que tests y servidor puedan esperarla
export const dbReady = initializeDatabase().then(() => {
  return flushAppliedJobsMarkdown();
}).catch((err) => {
  console.error('Fallo crítico al inicializar DB:', err);
});
