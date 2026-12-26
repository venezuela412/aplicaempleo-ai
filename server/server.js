import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import {
  dbQuery,
  syncAppliedJobsMarkdown,
  getRunState,
  getCalibration,
  setOutcome,
  getQueueStats,
  requeueDomainJobs,
  setCachedFormAnswer,
  enqueueJob
} from './database.js';
import {
  checkOllamaStatus,
  pullOllamaModel,
  enhanceBulletStar,
  autoCompleteCv,
  parseRawCvText,
  adaptCvForJob,
  extractAtsKeywords,
  auditAiSlop,
  generateText,
  buildApiConfigWithFallback,
  validateApiConfig,
  computeAtsMatchScore,
  getProviderPublicList,
  listProviderModels,
  llmEvents
} from './llm.js';
import { getHardwareInfo, recommendLocalModels } from './hardware.js';
import { JobApplierAgent, quickApplyToJob, HTTP_SOURCE_KEYS } from './agent.js';
import { sessionManager, KNOWN_SITES } from './sessions.js';
import { browserManager } from './browser.js';
import { exportEuropassAll, generateEuropassXml } from './europass.js';
import { buildInterviewPrep } from './interview.js';
import { buildGapAnalysis } from './upskill.js';
import { enrichProfileFromGitHub } from './expand.js';
import { runSource, filterJobs, scanCareersUrl } from './sources.js';
import { PDF_OUTPUT_DIR, DOCS_DIR } from './paths.js';
import {
  getEmailVerifierConfig,
  saveEmailVerifierConfig,
  testEmailVerifierConnection,
  ensureEmailVerifierTable
} from './emailVerifier.js';
import { generateCvPdf, countPdfPages } from './cvdesign.js';
import { extractPdfText, analyzePdfText } from './atscheck.js';
import { autoFillForm } from './formfiller.js';
import {
  evaluateJob10D,
  buildOutreachAndBattleCard,
  evaluateAntiSlop5D,
  buildHumanCoverLetter,
  selectArchetypeProfile,
  ROLE_ARCHETYPES,
  DEFAULT_STORY_BANK
} from './intelligence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Servir la carpeta de CVs adaptados de forma estática para facilitar la descarga
const pdfOutputDir = PDF_OUTPUT_DIR;
app.use('/api/pdf', express.static(pdfOutputDir));

// Inicializar tablas de monetización (licencia + créditos). Idempotente.

// -------------------------------------------------------------
// ENDPOINTS REST API
// -------------------------------------------------------------

// 1. Obtener Perfil del Candidato (CV Base)
app.get('/api/profile', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    res.json(profile);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Guardar Perfil del Candidato (incluye salario esperado, permiso de trabajo y disponibilidad - Fase 5.2)
app.post('/api/profile', async (req, res) => {
  const {
    full_name, email, phone, location, website, linkedin_url, github_url, photo_path,
    summary, skills, experience, education, languages,
    expected_salary, work_authorization, availability, story_bank
  } = req.body;
  if (!full_name || !email) {
    return res.status(400).json({ error: 'El nombre y el email son obligatorios.' });
  }
  try {
    await dbQuery.run(`
      UPDATE user_profile SET
        full_name = ?, email = ?, phone = ?, location = ?, website = ?,
        linkedin_url = ?, github_url = ?, photo_path = ?, summary = ?, 
        skills = ?, experience = ?, education = ?, languages = ?,
        expected_salary = COALESCE(?, expected_salary),
        work_authorization = COALESCE(?, work_authorization),
        availability = COALESCE(?, availability),
        story_bank = COALESCE(?, story_bank),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `, [
      full_name, email, phone, location, website, linkedin_url, github_url, photo_path || '', summary,
      typeof skills === 'string' ? skills : JSON.stringify(skills),
      typeof experience === 'string' ? experience : JSON.stringify(experience),
      typeof education === 'string' ? education : JSON.stringify(education),
      typeof languages === 'string' ? languages : JSON.stringify(languages),
      expected_salary ?? null,
      work_authorization ?? null,
      availability ?? null,
      story_bank === undefined ? null : (typeof story_bank === 'string' ? story_bank : JSON.stringify(story_bank))
    ]);
    // Regenerar en segundo plano el PDF del CV Base y las plantillas maestras por categoría
    try {
      if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });
      const safeName = String(full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
      const basePath = path.join(pdfOutputDir, `CV_Base_${safeName}.pdf`);
      generateCvPdf(req.body, null, basePath, { showPhoto: !!photo_path, template: 'modern' })
        .then(() => syncCategoryMasterCvs(req.body))
        .catch(() => {});
    } catch {}
    res.json({ success: true, message: 'Perfil y CV Base en PDF guardados con éxito.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2b. Foto del perfil: sirve el ARCHIVO LOCAL indicado en photo_path.
app.get('/api/profile/photo', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT photo_path FROM user_profile WHERE id = 1');
    const p = (profile && profile.photo_path) || '';
    if (!p || /^https?:\/\//i.test(p) || p.startsWith('data:') || !fs.existsSync(p)) {
      return res.status(404).json({ error: 'Sin foto local disponible' });
    }
    const mime = {
      '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
      '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp'
    }[path.extname(p).toLowerCase()] || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-cache');
    fs.createReadStream(p).pipe(res);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// 2c. Subir foto de perfil desde el PC y guardarla dentro del proyecto (docs/profile_photo.<ext>) para que nunca se rompa la ruta
app.post('/api/profile/photo-upload', async (req, res) => {
  try {
    const { fileName = 'foto.jpg', base64Data = '' } = req.body || {};
    if (!base64Data) return res.status(400).json({ ok: false, error: 'No se recibió imagen.' });
    const extMatch = String(fileName).match(/\.(jpe?g|png|webp|gif)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
    if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });
    const targetPhotoPath = path.join(DOCS_DIR, `profile_photo.${ext}`);
    const rawB64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
    fs.writeFileSync(targetPhotoPath, Buffer.from(rawB64, 'base64'));

    await dbQuery.run('UPDATE user_profile SET photo_path = ? WHERE id = 1', [targetPhotoPath]);
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (profile?.full_name) {
      const safeName = String(profile.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
      const basePath = path.join(pdfOutputDir, `CV_Base_${safeName}.pdf`);
      generateCvPdf(profile, null, basePath, { showPhoto: true, template: 'modern' })
        .then(() => syncCategoryMasterCvs(profile))
        .catch(() => {});
    }
    res.json({ ok: true, photo_path: targetPhotoPath });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 2d. Configuración y prueba del Auto-Verificador de Correo (IMAP TLS) para códigos OTP y enlaces
ensureEmailVerifierTable().catch(() => {});

app.get('/api/email-verifier', async (req, res) => {
  try {
    const cfg = await getEmailVerifierConfig({ maskSecret: true });
    res.json({ ok: true, config: cfg });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/email-verifier', async (req, res) => {
  try {
    const saved = await saveEmailVerifierConfig(req.body || {});
    // Si quedó activado, reencolar automáticamente las ofertas detenidas por código de seguridad de Greenhouse/portales
    let requeued = 0;
    if (saved.enabled) {
      const r = await dbQuery
        .run(
          `UPDATE applications_history
           SET status = 'queued', attempts = 0, retry_count = 0, last_error_kind = NULL, error_log = NULL, lease_owner = NULL, lease_until = NULL
           WHERE last_error_kind = 'email_verification_required' OR error_log LIKE '%código de seguridad%'`
        )
        .catch(() => ({ changes: 0 }));
      requeued = r?.changes || 0;
    }
    res.json({ ok: true, config: saved, requeued });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/email-verifier/test', async (req, res) => {
  try {
    const out = await testEmailVerifierConnection(req.body || {});
    const cfg = await getEmailVerifierConfig({ maskSecret: true });
    res.json({ ok: true, ...out, config: cfg });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 3. Obtener Configuración de Búsqueda
app.get('/api/config', async (req, res) => {
  try {
    const config = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Guardar Configuración de Búsqueda (Fase 7 y 8.2: 0 = ilimitado, parámetros de concurrencia y actualización en caliente)
app.post('/api/config', async (req, res) => {
  const {
    keywords, locations, platforms, ai_strictness,
    max_applications_per_day, work_hours_start, work_hours_end,
    min_ats_score, cycle_interval_minutes, dry_run, cv_reviewer,
    cv_show_photo, cv_template, speed_mode, headless_browser,
    auto_apply_external, max_parallel_tabs, llm_concurrency,
    linkedin_min_gap_sec, per_domain_concurrency, job_deadline_sec
  } = req.body;
  try {
    const clamp = (v, dflt, min, max) => {
      if (v === undefined || v === null || v === '') return dflt;
      const n = Number(v);
      if (isNaN(n)) return dflt;
      return Math.max(min, Math.min(max, n));
    };
    await dbQuery.run(`
      UPDATE search_configurations SET
        keywords = ?, locations = ?, platforms = ?,
        ai_strictness = ?, max_applications_per_day = ?,
        work_hours_start = ?, work_hours_end = ?,
        min_ats_score = ?, cycle_interval_minutes = ?, dry_run = ?,
        cv_reviewer = ?, cv_show_photo = ?, cv_template = ?, speed_mode = ?,
        headless_browser = ?, auto_apply_external = ?,
        max_parallel_tabs = ?, llm_concurrency = ?,
        linkedin_min_gap_sec = ?, per_domain_concurrency = ?, job_deadline_sec = ?
      WHERE id = 1
    `, [
      (keywords || '').toString(), (locations || '').toString(),
      typeof platforms === 'string' ? platforms : JSON.stringify(platforms || {}),
      ['conservative', 'balanced', 'creative'].includes(ai_strictness) ? ai_strictness : 'conservative',
      clamp(max_applications_per_day, 0, 0, 99999),
      clamp(work_hours_start, 8, 0, 23),
      clamp(work_hours_end, 20, 0, 23),
      clamp(min_ats_score, 40, 0, 100),
      clamp(cycle_interval_minutes, 5, 1, 1440),
      dry_run ? 1 : 0,
      cv_reviewer ? 1 : 0,
      cv_show_photo ? 1 : 0,
      ['modern', 'europass'].includes(cv_template) ? cv_template : 'modern',
      speed_mode ? 1 : 0,
      headless_browser === undefined || headless_browser === null ? 1 : (headless_browser ? 1 : 0),
      auto_apply_external === undefined || auto_apply_external === null ? 1 : (auto_apply_external ? 1 : 0),
      clamp(max_parallel_tabs, 0, 0, 12),
      clamp(llm_concurrency, 2, 1, 6),
      clamp(linkedin_min_gap_sec, 8, 0, 120),
      clamp(per_domain_concurrency, 2, 1, 6),
      clamp(job_deadline_sec, 75, 25, 300)
    ]);

    const updated = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    if (activeAgent && activeAgent.isRunning) {
      activeAgent.updateConfig(updated);
    }
    res.json({ success: true, message: 'Configuraciones actualizadas en caliente.', config: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4b. Estado de ejecución (contador diario, último ciclo, totales) para el Dashboard
app.get('/api/run-state', async (req, res) => {
  try {
    const state = await getRunState();
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4c. Estadísticas completas de la cola concurrente, escudo anti-bloqueo y workers activos (Fase 8.2)
app.get('/api/queue/stats', async (req, res) => {
  try {
    const stats = await getQueueStats();
    const tabs = browserManager.listActiveTabs();
    const portalState = activeAgent ? activeAgent.governor.getSnapshot() : { paused: [], active: {}, safety: { shieldActive: true, mode: 'Ritmo humano protegido', linkedinGapSec: 25, linkedinHourlyUsed: 0, linkedinHourlyCap: 18, cooldowns: [], pausedCount: 0 } };
    const perHour = activeAgent ? activeAgent._computeThroughputPerHour() : 0;
    res.json({
      ...stats,
      tabs,
      watchedTabId: browserManager.watchedTabId,
      portalState,
      safetyStatus: portalState.safety,
      throughputPerHour: perHour
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4d. Listado paginado y filtrable de la cola por estado y dominio (Fase 8.2)
app.get('/api/queue', async (req, res) => {
  try {
    const statusParam = String(req.query.status || '').trim();
    const domainParam = String(req.query.domain || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 200));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const where = [];
    const params = [];
    if (statusParam) {
      const statuses = statusParam.split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length) {
        where.push(`status IN (${statuses.map(() => '?').join(',')})`);
        params.push(...statuses);
      }
    }
    if (domainParam) {
      where.push('(lower(domain) = ? OR lower(platform) LIKE ?)');
      params.push(domainParam, `%${domainParam}%`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await dbQuery.all(
      `SELECT * FROM applications_history ${whereSql} ORDER BY priority DESC, applied_date DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    res.json({ ok: true, items: rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, items: [] });
  }
});

// 4e. Reencolar todas las ofertas 'needs_account' de un portal o dominio tras iniciar sesión (Fase 6.2)
app.post('/api/queue/requeue-domain', async (req, res) => {
  try {
    const { domain } = req.body || {};
    const requeued = await requeueDomainJobs(domain);
    if (activeAgent && activeAgent.isRunning) {
      await activeAgent._broadcastRuntimeState();
    }
    res.json({ ok: true, requeued });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 4f. Caché de respuestas de formularios (GET / PUT / DELETE /api/form-answers - Fase 8.2)
app.get('/api/form-answers', async (req, res) => {
  try {
    const rows = await dbQuery.all('SELECT * FROM form_answers ORDER BY updated_at DESC');
    res.json({ ok: true, items: rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, items: [] });
  }
});

app.put('/api/form-answers/:hash', async (req, res) => {
  try {
    const { hash } = req.params;
    const { question_norm, answer } = req.body || {};
    if (answer === undefined) return res.status(400).json({ ok: false, error: 'Falta answer' });
    if (question_norm) {
      await setCachedFormAnswer(question_norm, String(answer), 'manual');
    } else {
      await dbQuery.run(
        "UPDATE form_answers SET answer = ?, source = 'manual', updated_at = CURRENT_TIMESTAMP WHERE question_hash = ?",
        [String(answer), hash]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/form-answers/:hash', async (req, res) => {
  try {
    await dbQuery.run('DELETE FROM form_answers WHERE question_hash = ?', [req.params.hash]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 5. Historial de Postulaciones (Base de Datos)
app.get('/api/history', async (req, res) => {
  try {
    const rows = await dbQuery.all('SELECT * FROM applications_history ORDER BY applied_date DESC, id DESC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Reintentar una postulación fallida o bloqueada (vuelve a 'queued' con prioridad alta)
app.post('/api/history/retry/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await dbQuery.run(
      `UPDATE applications_history
       SET status = 'queued',
           error_log = NULL,
           last_error_kind = NULL,
           attempts = 0,
           retry_count = 0,
           lease_owner = NULL,
           lease_until = NULL,
           priority = COALESCE(priority, 100) + 200
       WHERE id = ?`,
      [id]
    );
    await syncAppliedJobsMarkdown();
    if (activeAgent && activeAgent.isRunning) {
      await activeAgent._broadcastRuntimeState();
    }
    res.json({ success: true, message: 'Reestablecida en la cola prioritaria: un worker la procesará de inmediato.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Enriquecer logro laboral vía STAR
app.post('/api/cv/enhance', async (req, res) => {
  const { bulletText, jobArea, apiConfig } = req.body || {};
  try {
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig || {}, ollama.models || []);
    const enhanced = await enhanceBulletStar(bulletText, jobArea, primary, fallback);
    res.json({ enhanced });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7b. Auto-completar CV con IA: rellena resumen, skills y viñetas vacías
// basándose solo en la experiencia real. Devuelve borradores editables.
app.post('/api/cv/autocomplete', async (req, res) => {
  const { profile, apiConfig } = req.body || {};
  try {
    if (!profile || typeof profile !== 'object') throw new Error('Falta el perfil a completar.');
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig || {}, ollama.models || []);
    const result = await autoCompleteCv({ userProfile: profile, apiConfig: primary, fallbackApiConfig: fallback });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Parser de CV (Texto plano a JSON)
app.post('/api/cv/parse', async (req, res) => {
  const { rawText, apiConfig } = req.body || {};
  try {
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig || {}, ollama.models || []);
    const parsed = await parseRawCvText(rawText, primary, fallback);
    res.json({ parsed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8b. Subir archivo PDF de tu CV: lo guarda, extrae su texto real, lo analiza con IA,
//     actualiza tu perfil dinámico en la base de datos y compila tu nuevo CV Base en PDF.
app.post('/api/cv/upload-pdf', async (req, res) => {
  const { fileName = 'Mi_CV.pdf', base64Data, apiConfig = {} } = req.body || {};
  try {
    if (!base64Data) throw new Error('No se recibió ningún archivo PDF.');
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });

    const cleanOrig = `CV_Original_${String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const origFilename = cleanOrig.toLowerCase().endsWith('.pdf') ? cleanOrig : `${cleanOrig}.pdf`;
    const origPath = path.join(pdfOutputDir, origFilename);
    const rawBase64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
    fs.writeFileSync(origPath, Buffer.from(rawBase64, 'base64'));

    const extractedText = await extractPdfText(origPath);
    if (!extractedText || extractedText.trim().length < 20) {
      throw new Error('El PDF parece ser una imagen escaneada sin capa de texto seleccionable. Sube un PDF con texto o pega el contenido abajo.');
    }

    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const parsed = await parseRawCvText(extractedText, primary, fallback);

    // Fusionar con el perfil existente en SQLite para no perder ningún campo previo si el PDF omitía alguno
    const current = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const parseArr = (v) => {
      if (Array.isArray(v)) return v;
      try { return JSON.parse(v || '[]'); } catch { return []; }
    };
    const merged = {
      full_name: (parsed.full_name || '').trim() || current.full_name || '',
      email: (parsed.email || '').trim() || current.email || '',
      phone: (parsed.phone || '').trim() || current.phone || '',
      location: (parsed.location || '').trim() || current.location || '',
      website: (parsed.website || '').trim() || current.website || '',
      linkedin_url: (parsed.linkedin_url || '').trim() || current.linkedin_url || '',
      github_url: (parsed.github_url || '').trim() || current.github_url || '',
      photo_path: current.photo_path || '',
      summary: (parsed.summary || '').trim() || current.summary || '',
      skills: (Array.isArray(parsed.skills) && parsed.skills.length) ? parsed.skills : parseArr(current.skills),
      experience: (Array.isArray(parsed.experience) && parsed.experience.length) ? parsed.experience : parseArr(current.experience),
      education: (Array.isArray(parsed.education) && parsed.education.length) ? parsed.education : parseArr(current.education),
      languages: (Array.isArray(parsed.languages) && parsed.languages.length) ? parsed.languages : parseArr(current.languages)
    };

    await dbQuery.run(
      `UPDATE user_profile SET
        full_name = ?, email = ?, phone = ?, location = ?, website = ?,
        linkedin_url = ?, github_url = ?, photo_path = ?, summary = ?,
        skills = ?, experience = ?, education = ?, languages = ?
      WHERE id = 1`,
      [
        merged.full_name, merged.email, merged.phone, merged.location, merged.website,
        merged.linkedin_url, merged.github_url, merged.photo_path, merged.summary,
        JSON.stringify(merged.skills), JSON.stringify(merged.experience),
        JSON.stringify(merged.education), JSON.stringify(merged.languages)
      ]
    );

    // Compilar inmediatamente el CV Base dinámico en PDF para que aparezca en la galería
    const safeName = String(merged.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
    const baseFilename = `CV_Base_${safeName}.pdf`;
    const basePath = path.join(pdfOutputDir, baseFilename);
    await generateCvPdf(merged, null, basePath, { showPhoto: !!merged.photo_path, template: 'modern' }).catch(() => {});

    res.json({
      ok: true,
      rawText: extractedText,
      parsed: merged,
      originalPdf: origFilename,
      basePdf: baseFilename
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 8c. Generar / Actualizar el PDF del CV Base dinámico actual
app.post('/api/cv/generate-base', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (!profile || !profile.full_name) {
      return res.status(400).json({ ok: false, error: 'Guarda primero al menos tu nombre y datos en el formulario.' });
    }
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });
    const safeName = String(profile.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
    const filename = `CV_Base_${safeName}.pdf`;
    const fullPath = path.join(pdfOutputDir, filename);
    await generateCvPdf(profile, null, fullPath, { showPhoto: !!profile.photo_path, template: 'modern' });
    syncCategoryMasterCvs(profile).catch(() => {});
    const text = await extractPdfText(fullPath);
    const slopAudit = auditAiSlop(text || '');
    res.json({ ok: true, filename, url: `/api/pdf/${filename}`, slopAudit, extractedText: text || '' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8c-cat. Generar / sincronizar los CVs Maestros organizados por categoría de trabajo (máx. 8 archivos: 4 categorías × EN/ES)
let _syncingCategories = false;
async function syncCategoryMasterCvs(profileInput = null) {
  if (_syncingCategories) return [];
  _syncingCategories = true;
  const generated = [];
  try {
    const profile = profileInput || (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1'));
    if (!profile || !profile.full_name) return [];
    const categoriesRoot = path.join(pdfOutputDir, 'categorias');
    if (!fs.existsSync(categoriesRoot)) fs.mkdirSync(categoriesRoot, { recursive: true });

    for (const arch of Object.values(ROLE_ARCHETYPES)) {
      const archDir = path.join(categoriesRoot, arch.id);
      if (!fs.existsSync(archDir)) fs.mkdirSync(archDir, { recursive: true });
      for (const lang of ['en', 'es']) {
        const seedTitle = lang === 'en' ? arch.headlineEn : arch.headlineEs;
        const seedDesc = lang === 'en' ? arch.summaryEn : arch.summaryEs;
        const selected = selectArchetypeProfile(profile, seedTitle, seedDesc, lang);
        const adapted = {
          headline: selected.headline,
          summary: selected.summary,
          skills: selected.skills,
          experience: selected.experience
        };
        const fileName = `CV_Categoria_${arch.id}_${lang.toUpperCase()}.pdf`;
        const outPath = path.join(archDir, fileName);
        await generateCvPdf(profile, adapted, outPath, {
          showPhoto: !!profile.photo_path,
          template: 'modern',
          lang,
          jobTitle: seedTitle,
          jobDescription: seedDesc
        });
        generated.push(`categorias/${arch.id}/${fileName}`);
      }
    }
  } catch (err) {
    console.warn('[Categorías CV] Aviso:', err.message);
  } finally {
    _syncingCategories = false;
  }
  return generated;
}

app.post('/api/cv/generate-categories', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (!profile || !profile.full_name) {
      return res.status(400).json({ ok: false, error: 'Configura primero tu perfil en Mi CV.' });
    }
    const files = await syncCategoryMasterCvs(profile);
    res.json({ ok: true, count: files.length, files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8d. Generar en vivo un CV en PDF adaptado dinámicamente para una oferta concreta + Auditoría Anti-AI-Slop
//     (Se devuelve en memoria como Data-URI y se borra inmediatamente del disco para no ocupar memoria).
app.post('/api/cv/tailor', async (req, res) => {
  const { companyName = 'Empresa', jobTitle = 'Puesto', jobDescription = '', apiConfig = {} } = req.body || {};
  try {
    if (!jobDescription.trim() && !jobTitle.trim()) {
      return res.status(400).json({ ok: false, error: 'Introduce el título o la descripción de la oferta para adaptar tu CV.' });
    }
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (!profile || !profile.full_name) {
      return res.status(400).json({ ok: false, error: 'Configura o sube primero tu CV Base.' });
    }
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });

    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const adapted = await adaptCvForJob({
      userProfile: profile,
      jobTitle,
      jobDescription,
      apiConfig: primary,
      fallbackApiConfig: fallback
    });

    const safeName = String(profile.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
    const safeCompany = String(companyName || jobTitle || 'Oferta').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 28);
    const filename = `CV_${safeName}_${safeCompany}.pdf`;
    const fullPath = path.join(pdfOutputDir, filename);

    await generateCvPdf(profile, adapted, fullPath, { showPhoto: !!profile.photo_path, template: 'modern' });

    const text = await extractPdfText(fullPath);
    const pdfBase64 = fs.existsSync(fullPath) ? fs.readFileSync(fullPath).toString('base64') : '';
    // Borrar el archivo temporal inmediatamente después de leerlo para que no ocupe memoria en disco
    try { if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath); } catch {}

    const keywords = extractAtsKeywords(`${jobTitle} ${jobDescription}`, 16);
    const atsReport = analyzePdfText(text || '', { email: profile.email, phone: profile.phone, keywords });
    const slopAudit = auditAiSlop(text || '');

    res.json({
      ok: true,
      filename,
      url: pdfBase64 ? `data:application/pdf;base64,${pdfBase64}` : null,
      ephemeral: true,
      adapted,
      atsReport,
      slopAudit,
      keywords,
      extractedText: text || ''
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Limpieza automática de CVs temporales por oferta (conserva CV_Base_*, CV_Original_*, Europass_* y categorias/*)
async function purgeEphemeralCvs({ maxAgeMs = 0, resetStaleStates = false } = {}) {
  let deleted = 0;
  try {
    if (!fs.existsSync(pdfOutputDir)) return 0;
    const now = Date.now();

    // 1) Raíz: limpiar cualquier PDF efímero antiguo que no sea Base, Original o Europass
    for (const f of fs.readdirSync(pdfOutputDir)) {
      const p = path.join(pdfOutputDir, f);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (/^CV_(Base|Original|Categoria)_|^Europass_/i.test(f)) continue;
        if ((f.toLowerCase().endsWith('.pdf') || /^debug_envio_/i.test(f)) && now - st.mtimeMs >= maxAgeMs) {
          fs.unlinkSync(p);
          deleted++;
        }
      } catch {}
    }

    // 2) Subcarpeta tmp_ofertas: borrar temporales vencidos (0 ms en arranque/limpieza manual; 20 min en barrido periódico)
    const tmpDir = path.join(pdfOutputDir, 'tmp_ofertas');
    if (fs.existsSync(tmpDir)) {
      for (const f of fs.readdirSync(tmpDir)) {
        const p = path.join(tmpDir, f);
        try {
          const st = fs.statSync(p);
          if (st.isFile() && now - st.mtimeMs >= maxAgeMs) {
            fs.unlinkSync(p);
            deleted++;
          }
        } catch {}
      }
    }

    if (resetStaleStates) {
      await dbQuery.run('UPDATE applications_history SET pdf_path = NULL WHERE pdf_path IS NOT NULL').catch(() => {});
      await dbQuery.run("UPDATE applications_history SET status = 'queued', lease_owner = NULL, lease_until = NULL WHERE status IN ('applying', 'preparing')").catch(() => {});
    }
  } catch {}
  return deleted;
}
purgeEphemeralCvs({ maxAgeMs: 0, resetStaleStates: true }).catch(() => {});
// Recolector periódico cada 10 minutos para garantizar 0 acumulación en disco durante sesiones 24/7
const _tempCvGcTimer = setInterval(() => {
  purgeEphemeralCvs({ maxAgeMs: 20 * 60 * 1000, resetStaleStates: false }).catch(() => {});
}, 10 * 60 * 1000);
if (_tempCvGcTimer.unref) _tempCvGcTimer.unref();

// Sincronizar plantillas maestras por categoría al iniciar si aún no existen
setTimeout(async () => {
  try {
    const catDir = path.join(pdfOutputDir, 'categorias');
    const hasCats = fs.existsSync(catDir) && fs.readdirSync(catDir).length >= 4;
    if (!hasCats) {
      const prof = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1').catch(() => null);
      if (prof?.full_name) await syncCategoryMasterCvs(prof);
    }
  } catch {}
}, 2500);

app.post('/api/cv/gallery/cleanup', async (req, res) => {
  try {
    const deleted = await purgeEphemeralCvs({ maxAgeMs: 0, resetStaleStates: false });
    res.json({ ok: true, deleted });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Caché en memoria de auditorías de PDF (clave: filename + mtimeMs) para que la galería cargue al instante
const _pdfAuditCache = new Map();

async function getOrComputePdfAudit(fullPath, filename, mtimeMs, profile, linkedJob) {
  const cacheKey = `${filename}:${mtimeMs}`;
  if (_pdfAuditCache.has(cacheKey)) return _pdfAuditCache.get(cacheKey);
  const text = await extractPdfText(fullPath).catch(() => null);
  const slopAudit = auditAiSlop(text || '');
  const kws = linkedJob ? extractAtsKeywords(`${linkedJob.job_title || ''} ${linkedJob.company_name || ''}`, 12) : [];
  const atsReport = analyzePdfText(text || '', { email: profile?.email, phone: profile?.phone, keywords: kws });
  const pages = text ? Math.max(1, (text.match(/\x0C/g) || []).length) : 1;
  const result = {
    pages,
    slopAudit,
    atsReport,
    extractedText: (text || '').trim().slice(0, 6000)
  };
  _pdfAuditCache.set(cacheKey, result);
  return result;
}

// 8e. Galería completa de CVs en PDF (Base + Original + Maestros por Categoría)
//     con auditoría Anti-AI-Slop, verificación ATS y telemetría de uso en disco.
function resolveSafePdfPath(relOrName = '') {
  const cleaned = String(relOrName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || !cleaned.toLowerCase().endsWith('.pdf')) return null;
  const resolved = path.resolve(pdfOutputDir, cleaned);
  const rootResolved = path.resolve(pdfOutputDir);
  if (!resolved.startsWith(rootResolved + path.sep) && resolved !== rootResolved) return null;
  return { relPath: cleaned, fullPath: resolved };
}

app.get('/api/cv/gallery', async (req, res) => {
  try {
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });
    const profile = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const history = await dbQuery.all('SELECT * FROM applications_history ORDER BY applied_date DESC').catch(() => []);

    const statList = [];
    let totalDiskBytes = 0;

    // 1) Archivos permanentes en raíz (CV_Base_*, CV_Original_*, Europass_*)
    for (const filename of fs.readdirSync(pdfOutputDir)) {
      if (!filename.toLowerCase().endsWith('.pdf')) continue;
      const fullPath = path.join(pdfOutputDir, filename);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          totalDiskBytes += stat.size;
          statList.push({ relPath: filename, filename, fullPath, stat, categoryArch: null, lang: null });
        }
      } catch {}
    }

    // 2) CVs Maestros organizados por categoría en docs/applied_cvs/categorias/<archetypeId>/
    const catRoot = path.join(pdfOutputDir, 'categorias');
    let categoryCount = 0;
    if (fs.existsSync(catRoot)) {
      for (const archId of fs.readdirSync(catRoot)) {
        const archDir = path.join(catRoot, archId);
        try {
          if (!fs.statSync(archDir).isDirectory()) continue;
          const archMeta = ROLE_ARCHETYPES[archId] || { id: archId, label: archId, badge: archId.toUpperCase() };
          for (const f of fs.readdirSync(archDir)) {
            if (!f.toLowerCase().endsWith('.pdf')) continue;
            const fullPath = path.join(archDir, f);
            const stat = fs.statSync(fullPath);
            if (stat.isFile()) {
              totalDiskBytes += stat.size;
              categoryCount++;
              const langMatch = f.match(/_(EN|ES)\.pdf$/i);
              statList.push({
                relPath: `categorias/${archId}/${f}`,
                filename: f,
                fullPath,
                stat,
                categoryArch: archMeta,
                lang: langMatch ? langMatch[1].toUpperCase() : 'EN'
              });
            }
          }
        } catch {}
      }
    }

    // 3) Contar temporales activos en vuelo en tmp_ofertas/
    let activeTempCount = 0;
    const tmpDir = path.join(pdfOutputDir, 'tmp_ofertas');
    if (fs.existsSync(tmpDir)) {
      try {
        activeTempCount = fs.readdirSync(tmpDir).filter((f) => f.toLowerCase().endsWith('.pdf')).length;
      } catch {}
    }

    // Ordenar: Base/Original primero, luego Categorías (EN antes que ES), luego resto
    statList.sort((a, b) => {
      const aBase = /^CV_(Base|Original)_/i.test(a.filename);
      const bBase = /^CV_(Base|Original)_/i.test(b.filename);
      if (aBase && !bBase) return -1;
      if (!aBase && bBase) return 1;
      if (a.categoryArch && !b.categoryArch) return -1;
      if (!a.categoryArch && b.categoryArch) return 1;
      return a.relPath.localeCompare(b.relPath);
    });

    const items = [];
    for (let i = 0; i < statList.length; i++) {
      const { relPath, filename, fullPath, stat, categoryArch, lang } = statList[i];
      const linkedJob = history.find((h) => h.pdf_path && path.basename(h.pdf_path) === filename);
      const isBase = /^CV_Base_/i.test(filename);
      const isOriginal = /^CV_Original_/i.test(filename);
      const isEuropass = /^Europass_/i.test(filename);
      const isCategory = Boolean(categoryArch);

      const cacheKey = `${relPath}:${stat.mtimeMs}`;
      const audit = (i < 20 || _pdfAuditCache.has(cacheKey))
        ? await getOrComputePdfAudit(fullPath, relPath, stat.mtimeMs, profile, linkedJob)
        : { pages: 1, slopAudit: { clean: true, slopCount: 0, humanScore: 100, wordCount: 0, hits: [] }, atsReport: null, extractedText: '' };

      const encodedUrl = `/api/pdf/${relPath.split('/').map(encodeURIComponent).join('/')}`;
      items.push({
        filename: relPath,
        displayName: filename,
        url: encodedUrl,
        kind: isOriginal ? 'original' : isBase ? 'base' : isCategory ? 'category' : isEuropass ? 'europass' : 'tailored',
        categoryId: categoryArch?.id || (isOriginal || isBase || isEuropass ? 'base' : 'other'),
        categoryLabel: categoryArch?.label || null,
        categoryBadge: categoryArch ? `${categoryArch.badge} · ${lang}` : null,
        lang: lang || null,
        label: isOriginal
          ? 'Tu CV Original subido'
          : isBase
            ? 'Tu CV Base Dinámico (Plantilla Maestra General)'
            : isCategory
              ? `${categoryArch.label} (${lang === 'ES' ? 'Español' : 'Inglés'})`
              : isEuropass
                ? `Europass · ${filename.replace(/^Europass_/i, '').replace(/\.pdf$/i, '').replace(/_/g, ' ')}`
                : (linkedJob ? `${linkedJob.job_title} · ${linkedJob.company_name}` : filename.replace(/^CV_/, '').replace(/\.pdf$/i, '').replace(/_/g, ' ')),
        company: linkedJob?.company_name || null,
        jobTitle: linkedJob?.job_title || null,
        platform: linkedJob?.platform || null,
        jobUrl: linkedJob?.job_url || null,
        status: linkedJob?.status || null,
        matchScore: linkedJob?.ats_match_score || audit.atsReport?.score || null,
        sizeKb: Math.max(1, Math.round(stat.size / 1024)),
        updatedAt: stat.mtime.toISOString(),
        pages: audit.pages,
        slopAudit: audit.slopAudit,
        atsReport: audit.atsReport,
        extractedText: audit.extractedText
      });
    }

    res.json({
      ok: true,
      items,
      diskStats: {
        totalDiskKb: Math.max(1, Math.round(totalDiskBytes / 1024)),
        categoryCount,
        activeTempCount,
        permanentCount: items.length
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, items: [] });
  }
});

// 8e-audit. Auditar el texto completo de un PDF concreto bajo demanda (soporta subcarpetas categorias/*)
app.get('/api/cv/audit/:filename(*)', async (req, res) => {
  try {
    const resolved = resolveSafePdfPath(req.params.filename || req.query.file || '');
    if (!resolved || !fs.existsSync(resolved.fullPath)) return res.status(404).json({ ok: false, error: 'PDF no encontrado.' });
    const stat = fs.statSync(resolved.fullPath);
    const profile = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const history = await dbQuery.all('SELECT * FROM applications_history ORDER BY applied_date DESC').catch(() => []);
    const linkedJob = history.find((h) => h.pdf_path && path.basename(h.pdf_path) === path.basename(resolved.fullPath));
    const audit = await getOrComputePdfAudit(resolved.fullPath, resolved.relPath, stat.mtimeMs, profile, linkedJob);
    res.json({ ok: true, filename: resolved.relPath, ...audit });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 8f. Eliminar un PDF de la galería (protege CV_Base_* y CV_Original_*)
app.delete('/api/cv/gallery/:filename(*)', async (req, res) => {
  try {
    const resolved = resolveSafePdfPath(req.params.filename || req.query.file || '');
    if (!resolved) {
      return res.status(400).json({ ok: false, error: 'Nombre de archivo no válido.' });
    }
    const base = path.basename(resolved.fullPath);
    if (/^CV_(Base|Original)_/i.test(base)) {
      return res.status(400).json({ ok: false, error: 'Tu CV Base y tu CV Original están protegidos.' });
    }
    if (fs.existsSync(resolved.fullPath)) fs.unlinkSync(resolved.fullPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 9. Comprobar Estado de Ollama (+ metadatos públicos de proveedores cloud)
app.get('/api/llm/status', async (req, res) => {
  const status = await checkOllamaStatus();
  res.json({ ...status, providers: getProviderPublicList() });
});

// 9z. Hardware del equipo + catálogo de modelos locales con recomendación a medida
app.get('/api/system/hardware', async (req, res) => {
  try {
    const hardware = await getHardwareInfo();
    const models = recommendLocalModels(hardware);
    res.json({ hardware, models });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9y. Guía paso a paso generada por IA para una intervención manual (captcha/login/2FA).
//     Si la IA falla, se devuelve una plantilla determinista: la UI nunca se queda vacía.
app.post('/api/llm/guide', async (req, res) => {
  const { reason = 'captcha', url = '', apiConfig = {} } = req.body || {};
  const baseReason = String(reason).split(':')[0]; // 'login:linkedin' → 'login'
  const reasonText = {
    captcha: 'un captcha o verificación anti-bot',
    login: 'que la sesión está cerrada y hay que iniciar sesión de nuevo',
    '2fa': 'un código de verificación en dos pasos (2FA)',
    blocked: 'un posible bloqueo temporal por ritmo de navegación'
  }[baseReason] || 'una verificación de seguridad';
  const site = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url || 'el portal'; } })();

  const templateSteps = [
    `Abre la ventana de Chrome que el bot ha dejado en primer plano (portal: ${site}).`,
    `Resuelve ${reasonText} con tus propias credenciales, como lo harías normalmente.`,
    'Espera a que cargue la página principal del portal (que se vea tu perfil o el listado de empleo).',
    'Vuelve a esta aplicación y pulsa «Completado. Continuar piloto».',
    'El bot reanudará el trabajo desde donde se pausó, sin perder nada.'
  ];

  try {
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const text = await generateText({
      prompt: `El bot de búsqueda de empleo está pausado porque ${site} muestra ${reasonText}. Escribe 5 pasos numerados (formato "1. …"), muy cortos y en español, para que el usuario lo resuelva en la ventana de Chrome y reanude el piloto. Termina recordando que pulse «Completado. Continuar piloto».`,
      systemPrompt: 'Eres un asistente técnico claro y tranquilizador. Solo pasos numerados, sin introducciones.',
      apiConfig: primary,
      fallbackApiConfig: fallback
    });
    const steps = String(text).split('\n')
      .map((l) => l.replace(/^\s*\d+[.)]\s*/, '').trim())
      .filter((l) => l.length > 8)
      .slice(0, 6);
    res.json({ ok: true, steps: steps.length >= 3 ? steps : templateSteps, ai: steps.length >= 3 });
  } catch {
    res.json({ ok: true, steps: templateSteps, ai: false });
  }
});

// 9b. Probar la conexión del proveedor de IA configurado (botón "Test connection")
app.post('/api/llm/test', async (req, res) => {
  const apiConfig = req.body || {};
  try {
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const text = await generateText({
      prompt: 'Responde con la única palabra: OK',
      systemPrompt: 'Eres un verificador de conexión. Responde únicamente "OK".',
      apiConfig: primary,
      fallbackApiConfig: fallback
    });
    res.json({
      ok: true,
      provider: primary.provider,
      model: primary.resolvedModel || primary.model,
      sample: String(text).trim().slice(0, 60),
      hasFallback: !!fallback
    });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

// 9b-models. Listar y clasificar todos los modelos disponibles (Óptimos, TOP, GRATIS, Rápidos, Calidad/Precio)
app.post('/api/llm/models', async (req, res) => {
  const apiConfig = req.body || {};
  try {
    const models = await listProviderModels(apiConfig);
    const catalogSource = models[0]?.catalogSource || 'live';
    const counts = {
      all: models.length,
      recommended: models.filter((m) => m.categories?.includes('recommended')).length,
      top: models.filter((m) => m.categories?.includes('top')).length,
      free: models.filter((m) => m.categories?.includes('free') || m.isFree).length,
      fast: models.filter((m) => m.categories?.includes('fast')).length,
      value: models.filter((m) => m.categories?.includes('value')).length
    };
    res.json({ ok: true, models, catalogSource, counts });
  } catch (err) {
    res.json({ ok: false, error: err.message, models: [] });
  }
});

// 9c. Generar y descargar el CV en formato Europass (PDF + XML ECV) del perfil base
app.post('/api/cv/europass', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    const { pdfPath, xmlPath } = await exportEuropassAll(profile, pdfOutputDir);
    await syncAppliedJobsMarkdown();
    res.json({
      success: true,
      pdf: path.basename(pdfPath),
      xml: path.basename(xmlPath)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9d. Descargar el XML Europass directamente
app.get('/api/cv/europass/xml', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Europass_CV.xml"');
    res.send(generateEuropassXml(profile));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9e. Estado de sesiones guardadas por portal
app.get('/api/sessions', async (req, res) => {
  try {
    res.json(sessionManager.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9e-open. Abrir pestaña dedicada del navegador Chromium compartido para iniciar sesión (vía HTTP REST)
app.post('/api/sessions/open', async (req, res) => {
  try {
    const { platform, url } = req.body || {};
    await sessionManager.open(platform, url, (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
    res.json({ ok: true, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 9e-save. Guardar sesión activa SOLO si pasa la verificación real de login
app.post('/api/sessions/open-native', async (req, res) => {
  try {
    const { platform, url } = req.body || {};
    const logFn = (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } });
    const out = await sessionManager.openNativeWindow(
      platform,
      url,
      { agentRunning: !!(activeAgent && activeAgent.isRunning) },
      logFn
    );
    res.json({ ok: true, ...out, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, status: sessionManager.getStatus() });
  }
});

app.post('/api/sessions/finish-native', async (req, res) => {
  try {
    const { platform } = req.body || {};
    const logFn = (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } });
    const result = await sessionManager.finishNativeWindowAndVerify(platform, logFn);
    if (result.ok && activeAgent && platform) {
      await activeAgent.resumePortal(platform).catch(() => {});
    }
    res.json({ ok: result.ok, result, error: result.reason || null, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, status: sessionManager.getStatus() });
  }
});

app.post('/api/sessions/save', async (req, res) => {
  try {
    const { platform } = req.body || {};
    const result = await sessionManager.save(platform, (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
    const stats = await getQueueStats();
    broadcast({ type: 'queue_stats', data: stats });
    if (activeAgent && platform) {
      await activeAgent.resumePortal(platform).catch(() => {});
    }
    res.json({ ok: true, ...result, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, status: sessionManager.getStatus() });
  }
});

// 9e-verify. Verificar en vivo si una sesión (o todas las sesiones guardadas) sigue siendo válida
app.post('/api/sessions/verify', async (req, res) => {
  try {
    const { platform, all = false } = req.body || {};
    const logFn = (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } });
    if (all) {
      const results = await sessionManager.verifyAll(logFn);
      if (activeAgent) {
        for (const r of results) {
          if (r.ok && r.platform) await activeAgent.resumePortal(r.platform).catch(() => {});
        }
      }
      return res.json({ ok: true, results, status: sessionManager.getStatus() });
    }
    const result = await sessionManager.verify(platform, logFn);
    if (result.ok && activeAgent && platform) {
      await activeAgent.resumePortal(platform).catch(() => {});
    }
    res.json({ ok: result.ok, result, error: result.reason || null, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, status: sessionManager.getStatus() });
  }
});

// 9e-close. Cerrar pestaña de login
app.post('/api/sessions/close', async (req, res) => {
  try {
    await sessionManager.close((msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
    res.json({ ok: true, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 9e-frame. Obtener captura interactiva de la sesión de login (para iniciar sesión dentro de Mullvad sin ventanas externas)
app.get('/api/sessions/frame', async (req, res) => {
  try {
    const frame = await sessionManager.getFrame();
    res.json(frame);
  } catch (err) {
    res.status(500).json({ open: false, error: err.message });
  }
});

// 9e-input. Enviar clics, escritura o teclas al visor de login integrado
app.post('/api/sessions/input', async (req, res) => {
  try {
    const frame = await sessionManager.sendInput(req.body || {});
    res.json(frame);
  } catch (err) {
    res.status(500).json({ open: false, error: err.message });
  }
});

// 9e-upload-cv. Subir CV al portal abierto en el visor (generado desde Mi CV Base o archivo PDF propio desde el PC)
app.post('/api/sessions/upload-cv', async (req, res) => {
  try {
    const { fileName, base64Data } = req.body || {};
    const logFn = (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } });
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });

    let pdfPath;
    if (base64Data) {
      const cleanName = String(fileName || 'Mi_CV.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
      pdfPath = path.join(pdfOutputDir, cleanName.endsWith('.pdf') ? cleanName : `${cleanName}.pdf`);
      const rawBase64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
      fs.writeFileSync(pdfPath, Buffer.from(rawBase64, 'base64'));
    } else {
      const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
      if (!profile || !profile.full_name) {
        return res.status(400).json({ ok: false, error: 'Configura primero tus datos en Ajustes → Mi CV Base o sube un archivo PDF desde tu PC.' });
      }
      const safeName = String(profile.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
      pdfPath = path.join(pdfOutputDir, `CV_Base_${safeName}.pdf`);
      await generateCvPdf(profile, null, pdfPath, { showPhoto: !!profile.photo_path, template: 'modern' });
    }

    const result = await sessionManager.uploadCvToOpenPage(pdfPath, logFn);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 9e-autofill. Autocompletar el formulario de perfil/onboarding abierto en el visor usando Mi CV Base + IA
app.post('/api/sessions/autofill', async (req, res) => {
  try {
    const { apiConfig = {} } = req.body || {};
    const logFn = (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } });
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (!profile || !profile.full_name) {
      return res.status(400).json({ ok: false, error: 'Guarda primero tus datos en Ajustes → Mi CV Base para que la IA pueda rellenar el portal.' });
    }
    if (!fs.existsSync(pdfOutputDir)) fs.mkdirSync(pdfOutputDir, { recursive: true });
    const safeName = String(profile.full_name || 'Candidato').replace(/[^a-zA-Z0-9]/g, '_');
    const pdfPath = path.join(pdfOutputDir, `CV_Base_${safeName}.pdf`);
    await generateCvPdf(profile, null, pdfPath, { showPhoto: !!profile.photo_path, template: 'modern' }).catch(() => {});

    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const result = await sessionManager.autoFillOpenPage({
      profile,
      pdfPath: fs.existsSync(pdfPath) ? pdfPath : null,
      autoFillFormFn: autoFillForm,
      apiPrimary: primary,
      apiFallback: fallback,
      onLog: logFn
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 9e-cookies. Importar cookies directamente (JSON, cabecera Cookie:, Netscape o token directo)
app.post('/api/sessions/cookies', async (req, res) => {
  try {
    const { platform = 'linkedin', cookies = '', url = '' } = req.body || {};
    const result = await sessionManager.importCookies(
      platform,
      cookies,
      url,
      (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } })
    );
    const stats = await getQueueStats();
    broadcast({ type: 'queue_stats', data: stats });
    if (activeAgent && platform) {
      await activeAgent.resumePortal(platform).catch(() => {});
    }
    res.json({ ok: true, ...result, status: sessionManager.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 9f. Borrar TODAS las sesiones guardadas (perfil de navegador)
app.delete('/api/sessions', async (req, res) => {
  try {
    await sessionManager.wipeAll((msg, type) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: type } }));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10. Registrar resultado de una postulación (outcome) y devolver calibración actualizada
app.post('/api/history/:id/outcome', async (req, res) => {
  const { id } = req.params;
  const { outcome } = req.body;
  const valid = ['interview', 'offer', 'rejected', 'silent', null];
  if (!valid.includes(outcome)) return res.status(400).json({ error: 'Outcome no válido' });
  try {
    const calibration = await setOutcome(id, outcome);
    res.json({ success: true, calibration });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 10b. Calibración: umbral ATS sugerido según resultados históricos
app.get('/api/calibration', async (req, res) => {
  try { res.json(await getCalibration()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// 11. Preparación de entrevista para una postulación registrada
app.post('/api/interview/:id', async (req, res) => {
  const { id } = req.params;
  const apiConfig = req.body || {};
  try {
    const application = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [id]);
    if (!application) return res.status(404).json({ error: 'Postulación no encontrada' });
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig, ollama.models || []);
    const pack = await buildInterviewPrep({ application, profile, apiConfig: primary, fallbackApiConfig: fallback });
    res.json({ pack });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 12. Análisis de brechas (upskill) para una oferta
app.post('/api/upskill', async (req, res) => {
  const { jobDescription, apiConfig } = req.body;
  if (!jobDescription) return res.status(400).json({ error: 'Falta jobDescription' });
  try {
    const profile = await dbQuery.get('SELECT skills FROM user_profile WHERE id = 1');
    const ollama = await checkOllamaStatus();
    const { primary, fallback } = buildApiConfigWithFallback(apiConfig || {}, ollama.models || []);
    const analysis = await buildGapAnalysis({ profileSkills: profile.skills, jobDescription, apiConfig: primary, fallbackApiConfig: fallback });
    res.json({ analysis });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 13. Enriquecer perfil desde GitHub público
app.post('/api/profile/expand', async (req, res) => {
  try {
    const profile = await dbQuery.get('SELECT github_url FROM user_profile WHERE id = 1');
    const result = await enrichProfileFromGitHub(profile.github_url);
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 14. Rank: preview scoreado de fuentes habilitadas SIN persistir ni generar PDFs
app.get('/api/rank', async (req, res) => {
  try {
    const config = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    const profile = await dbQuery.get('SELECT skills, summary, experience FROM user_profile WHERE id = 1');
    const platforms = JSON.parse(config.platforms || '{}');
    const keywords = (config.keywords || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const locations = (config.locations || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const skills = (() => { try { return JSON.parse(profile.skills || '[]'); } catch { return []; } })();
    const profileText = (() => {
      try {
        const exp = JSON.parse(profile.experience || '[]');
        return `${profile.summary || ''} ${exp.map(e => `${e.position || ''} ${e.company || ''} ${(e.highlights || []).join(' ')}`).join(' ')}`;
      } catch { return profile.summary || ''; }
    })();

    const allSourceKeys = HTTP_SOURCE_KEYS;
    const enabled = allSourceKeys.filter(k => platforms[k] && platforms[k].active);
    let jobs = [];
    const settled = await Promise.allSettled(enabled.map(key => {
      const cfg = platforms[key] || {};
      return runSource(key, { keywords, apiKey: cfg.apiKey, feedUrl: cfg.feedUrl, extraSlugs: cfg.slugs });
    }));
    for (const r of settled) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) jobs.push(...r.value);
    }
    const filtered = filterJobs(jobs, { keywords, locations });
    const scored = filtered.map(j => ({
      source: j.source, title: j.title, company: j.company, url: j.applyUrl || j.url, location: j.location,
      score: computeAtsMatchScore(skills, `${j.title} ${j.description} ${(j.tags || []).join(' ')}`, profileText)
    })).sort((a, b) => b.score - a.score).slice(0, 25);
    res.json({ total: filtered.length, ranked: scored });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 14b. Escáner Universal de páginas /careers (ej. https://fal.ai/careers, Ashby, Greenhouse, Lever)
// Descubre departamentos y vacantes reales, filtra por departamento/keywords y opcionalmente las encola con prioridad máxima.
app.post('/api/jobs/scan-careers', async (req, res) => {
  try {
    const { url, department = '', keywords = '', enqueue = false, priority = 950 } = req.body || {};
    if (!url || !/^https?:\/\//i.test(String(url).trim())) {
      return res.status(400).json({ ok: false, error: 'Introduce una URL válida que empiece por https://' });
    }
    const scan = await scanCareersUrl(String(url).trim(), {
      department: String(department || '').trim(),
      keywords: Array.isArray(keywords)
        ? keywords
        : String(keywords || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
    });

    const profile = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const config = (await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1')) || {};
    const enqueued = [];
    const duplicates = [];

    if (enqueue && scan.jobs.length > 0) {
      for (const j of scan.jobs) {
        const eval10 = evaluateJob10D(
          { job_title: j.title, company_name: j.company, job_description: j.description, job_url: j.applyUrl || j.url },
          profile,
          config
        );
        const ins = await enqueueJob({
          company_name: j.company,
          job_title: j.title,
          platform: 'CareersScan',
          job_url: j.applyUrl || j.url,
          ats_match_score: Math.max(78, eval10.score),
          job_description: j.description,
          priority: Number(priority) || 950
        });
        if (ins.inserted) {
          enqueued.push({ id: ins.id, title: j.title, company: j.company, url: j.applyUrl || j.url, status: ins.status });
        } else {
          duplicates.push({ id: ins.id, title: j.title, status: ins.status });
        }
      }
      const stats = await getQueueStats();
      broadcast({ type: 'queue_stats', data: stats });
      broadcast({
        type: 'agent_log',
        data: {
          timestamp: new Date().toISOString(),
          message: `🎯 Escáner /careers (${scan.company} · ${scan.ats}): ${scan.matchedCount} vacante(s) halladas, +${enqueued.length} encolada(s) en prioridad máxima.`,
          status: 'success'
        }
      });
    }

    res.json({
      ok: true,
      ...scan,
      enqueuedCount: enqueued.length,
      duplicateCount: duplicates.length,
      enqueued
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// 15. Eliminar entrada del historial
app.delete('/api/history/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const appRow = await dbQuery.get('SELECT pdf_path FROM applications_history WHERE id = ?', [id]);
    if (appRow && appRow.pdf_path && fs.existsSync(appRow.pdf_path)) {
      try { fs.unlinkSync(appRow.pdf_path); } catch (e) {}
    }
    await dbQuery.run('DELETE FROM applications_history WHERE id = ?', [id]);
    await syncAppliedJobsMarkdown();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 16. Mover oferta en el Tablero Kanban Agent-Native / actualizar estado de Outreach o Resultado
app.post('/api/history/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status, outreach_status, outcome, cover_letter } = req.body || {};
  const allowedStatuses = ['queued', 'needs_review', 'ready', 'applying', 'applied', 'needs_account', 'needs_manual', 'skipped', 'failed'];
  try {
    const row = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [id]);
    if (!row) return res.status(404).json({ error: 'Oferta no encontrada' });

    const sets = [];
    const params = [];
    if (status && allowedStatuses.includes(status)) {
      sets.push('status = ?', 'lease_owner = NULL', 'lease_until = NULL');
      params.push(status);
      if (status === 'queued' || status === 'ready') {
        sets.push('attempts = 0', 'retry_count = 0', 'error_log = NULL', 'last_error_kind = NULL');
      }
    }
    if (outreach_status && ['ready', 'sent', 'replied'].includes(outreach_status)) {
      sets.push('outreach_status = ?');
      params.push(outreach_status);
    }
    if (outcome !== undefined) {
      sets.push('outcome = ?', 'outcome_at = CURRENT_TIMESTAMP');
      params.push(outcome);
    }
    if (typeof cover_letter === 'string') {
      sets.push('cover_letter = ?');
      params.push(cover_letter);
    }

    if (sets.length > 0) {
      params.push(id);
      await dbQuery.run(`UPDATE applications_history SET ${sets.join(', ')} WHERE id = ?`, params);
      await syncAppliedJobsMarkdown();
    }

    const stats = await getQueueStats();
    broadcast({ type: 'queue_stats', data: stats });
    const updated = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [id]);
    res.json({ ok: true, job: updated, stats });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 17. Inspector de Inteligencia 10D + Anti-Slop 5D + Outreach Outbox + Interview Battle Card por oferta
app.get('/api/intelligence/job/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const job = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [id]);
    if (!job) return res.status(404).json({ error: 'Oferta no encontrada' });

    const profile = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const config = (await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1')) || {};

    // Si la carta guardada tiene texto en 3ª persona del antiguo fallback ("Translates complex onchain..."), repararla a 1ª persona humana
    let cleanLetter = job.cover_letter || '';
    if (!cleanLetter || /\bTranslates\s+complex\s+onchain\b/.test(cleanLetter)) {
      cleanLetter = buildHumanCoverLetter(profile, job.company_name, job.job_title, job.job_description || '');
      await dbQuery.run('UPDATE applications_history SET cover_letter = ? WHERE id = ?', [cleanLetter, job.id]).catch(() => {});
      job.cover_letter = cleanLetter;
    }

    const score10D = evaluateJob10D(job, profile, config);
    const pack = buildOutreachAndBattleCard(job, profile);
    const antiSlop5D = evaluateAntiSlop5D(cleanLetter);
    const intel = {
      score10D,
      antiSlop5D,
      outreach: pack.outreach,
      battleCard: pack.battleCard
    };

    const newScore = Math.max(Number(job.ats_match_score) || 0, score10D.score);
    await dbQuery
      .run(
        'UPDATE applications_history SET archetype = ?, grade = ?, ats_match_score = ?, intel_json = ? WHERE id = ?',
        [score10D.archetype.id, score10D.grade, newScore, JSON.stringify(intel), job.id]
      )
      .catch(() => {});

    res.json({
      ok: true,
      job: {
        ...job,
        ats_match_score: newScore,
        archetype: score10D.archetype.id,
        grade: score10D.grade,
        cover_letter: cleanLetter
      },
      intel
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 18. Resumen Táctico Global (distribución por Arquetipo, Grado A+..F, Score Anti-Slop 5D y Story Bank STAR+R)
app.get('/api/intelligence/overview', async (req, res) => {
  try {
    const profile = (await dbQuery.get('SELECT * FROM user_profile WHERE id = 1')) || {};
    const config = (await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1')) || {};

    // Backfill rápido de filas recientes sin grade/archetype o con cartas antiguas en 3ª persona
    const missing = await dbQuery.all(
      `SELECT id, company_name, job_title, job_description, job_url, domain, ats_match_score, cover_letter
       FROM applications_history
       WHERE grade IS NULL OR archetype IS NULL OR cover_letter LIKE '%Translates complex onchain%'
       ORDER BY id DESC LIMIT 120`
    );
    for (const r of missing) {
      const ev = evaluateJob10D(r, profile, config);
      let letter = r.cover_letter;
      if (letter && /\bTranslates\s+complex\s+onchain\b/.test(letter)) {
        letter = buildHumanCoverLetter(profile, r.company_name, r.job_title, r.job_description || '');
      }
      await dbQuery
        .run(
          'UPDATE applications_history SET archetype = ?, grade = ?, ats_match_score = MAX(COALESCE(ats_match_score, 0), ?), cover_letter = COALESCE(?, cover_letter) WHERE id = ?',
          [ev.archetype.id, ev.grade, ev.score, letter, r.id]
        )
        .catch(() => {});
    }

    const gradeRows = await dbQuery.all(
      `SELECT COALESCE(grade, 'B') AS grade, COUNT(*) AS count
       FROM applications_history
       WHERE status != 'skipped'
       GROUP BY COALESCE(grade, 'B')`
    );
    const archetypeRows = await dbQuery.all(
      `SELECT COALESCE(archetype, 'social_media_content') AS archetype, COUNT(*) AS count
       FROM applications_history
       WHERE status != 'skipped'
       GROUP BY COALESCE(archetype, 'social_media_content')`
    );
    const recentLetters = await dbQuery.all(
      `SELECT cover_letter FROM applications_history WHERE cover_letter IS NOT NULL AND LENGTH(cover_letter) > 60 ORDER BY id DESC LIMIT 25`
    );
    let avgAntiSlop = 92;
    if (recentLetters.length > 0) {
      const sum = recentLetters.reduce((acc, r) => acc + evaluateAntiSlop5D(r.cover_letter).overall, 0);
      avgAntiSlop = Math.round(sum / recentLetters.length);
    }

    let storyBank = DEFAULT_STORY_BANK;
    if (profile.story_bank) {
      try {
        const parsed = JSON.parse(profile.story_bank);
        if (Array.isArray(parsed) && parsed.length) storyBank = parsed;
      } catch {}
    }

    res.json({
      ok: true,
      grades: gradeRows,
      archetypes: archetypeRows,
      archetypeCatalog: Object.values(ROLE_ARCHETYPES),
      avgAntiSlop,
      storyBank
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Servir cliente estático compilado en producción (cuando se construya)
const clientBuildPath = path.resolve(__dirname, '../client/dist');
if (fs.existsSync(clientBuildPath)) {
  app.use(express.static(clientBuildPath));
  // Catch-all para SPA, pero sin interceptar rutas de la API (devuelven 404 JSON)
  app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(clientBuildPath, 'index.html'));
  });
}

// -------------------------------------------------------------
// INICIALIZACIÓN DE SERVIDORES (HTTP & WEBSOCKET)
// -------------------------------------------------------------

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let activeAgent = null;
let agentStarting = false;   // candado anti-carrera: dos start_agent casi simultáneos
let quickApplyBusy = false;  // hay una aplicación puntual en curso

// Buffer circular de logs en el servidor (máx. 1000 entradas)
const MAX_LOG_BUFFER = 1000;
const logBuffer = [];

// Función para enviar mensajes a todos los clientes WebSocket activos (broadcast)
const broadcast = (obj) => {
  if (obj && obj.type === 'agent_log' && obj.data) {
    logBuffer.push(obj.data);
    if (logBuffer.length > MAX_LOG_BUFFER) logBuffer.shift();
  }
  const serialized = JSON.stringify(obj);
  wss.clients.forEach((client) => {
    if (client.readyState === 1) { // 1 = OPEN
      try {
        client.send(serialized);
      } catch (err) {
        console.error('Error al hacer broadcast:', err);
      }
    }
  });
};

// Cuando cambia el estado de sesiones (login abierto/guardado/cerrado/borrado),
// avisar a los clientes con un evento específico (en vez de que la UI re-descargue todo)
sessionManager.onChange = (status) => broadcast({ type: 'session_update', data: status });

// Reenviar los avisos del motor LLM (clave inválida, modelo retirado, respaldo
// activado…) a la consola del usuario: la cadena de respaldo nunca falla en silencio.
llmEvents.on('warn', (message) => broadcast({
  type: 'agent_log',
  data: { timestamp: new Date().toISOString(), message: `⚠️ IA: ${message}`, status: 'warning' }
}));

wss.on('connection', (ws) => {
  console.log('Cliente conectado al WebSocket del servidor.');

  // Helper para enviar datos limpios al frontend
  const sendToClient = (obj) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  };

  // Instantánea completa de estado al conectar
  const sendSnapshot = async () => {
    try {
      const queueStats = await getQueueStats();
      sendToClient({
        type: 'status_snapshot',
        data: {
          agentRunning: !!(activeAgent && activeAgent.isRunning),
          browserOpen: !!(activeAgent && (activeAgent.isRunning || activeAgent.context)),
          pendingIntervention: (activeAgent && activeAgent.lastIntervention) || null,
          queueStats,
          workerState: activeAgent ? activeAgent.getWorkerState() : null,
          portalState: activeAgent ? activeAgent.governor.getSnapshot() : { paused: [], active: {} },
          recentLogs: logBuffer.slice(-150)
        }
      });
    } catch {}
  };
  sendSnapshot();

  ws.on('message', async (message) => {
    try {
      const { type, data } = JSON.parse(message);

      // A0. SOLICITUD EXPLÍCITA DE ESTADO Y SINCRONIZACIÓN DE CONFIGURACIÓN DE IA
      if (type === 'get_status') { await sendSnapshot(); return; }
      if (type === 'sync_api_config' && data?.apiConfig) {
        const apiCfgPath = path.join(__dirname, 'chrome_user_session', 'last_api_config.json');
        const incoming = data.apiConfig;
        const val = await validateApiConfig(incoming);
        if (val.ok) {
          const normalized = { ...incoming, provider: val.provider, model: val.model || incoming.model };
          try {
            fs.mkdirSync(path.dirname(apiCfgPath), { recursive: true });
            fs.writeFileSync(apiCfgPath, JSON.stringify(normalized), 'utf8');
          } catch {}
          if (activeAgent) {
            await activeAgent.updateApiConfig(normalized).catch(() => {});
          }
        } else {
          sendToClient({
            type: 'agent_log',
            data: {
              timestamp: new Date().toISOString(),
              message: `⚠️ Configuración de IA (${incoming.provider || 'desconocido'}) rechazada: ${val.error}. Se mantiene el proveedor verificado.`,
              status: 'warning'
            }
          });
        }
        return;
      }

      // A. INICIAR PILOTO AUTOMÁTICO
      if (type === 'start_agent') {
        if (agentStarting || (activeAgent && activeAgent.isRunning)) {
          sendToClient({ type: 'agent_log', data: { message: 'El piloto automático ya está corriendo.', status: 'warning' } });
          return;
        }

        agentStarting = true;
        try {
          const config = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');

          // Persistir/recuperar apiConfig validando primero credenciales reales
          const apiCfgPath = path.join(__dirname, 'chrome_user_session', 'last_api_config.json');
          let candidateCfg = data?.apiConfig || null;
          const hasIncomingKey = candidateCfg && Object.entries(candidateCfg).some(([k, v]) => (k === 'apiKey' || k.endsWith('Key')) && String(v || '').trim().length > 4);
          if (!hasIncomingKey && fs.existsSync(apiCfgPath)) {
            try {
              const saved = JSON.parse(fs.readFileSync(apiCfgPath, 'utf8'));
              if (saved && typeof saved === 'object') candidateCfg = saved;
            } catch {}
          }
          if (!candidateCfg) candidateCfg = { provider: 'ollama' };

          let val = await validateApiConfig(candidateCfg);
          let resolvedApiCfg = candidateCfg;
          if (!val.ok) {
            broadcast({
              type: 'agent_log',
              data: {
                timestamp: new Date().toISOString(),
                message: `⚠️ Proveedor IA (${candidateCfg.provider || 'nube'}) no válido (${val.error}). Verificando respaldo local Ollama (27B)...`,
                status: 'warning'
              }
            });
            val = await validateApiConfig({ provider: 'ollama' });
            if (val.ok) {
              resolvedApiCfg = { provider: 'ollama', model: val.model };
            } else {
              await dbQuery.run('UPDATE search_configurations SET is_active = 0 WHERE id = 1');
              broadcast({
                type: 'agent_log',
                data: {
                  timestamp: new Date().toISOString(),
                  message: `❌ No se puede iniciar el motor: falló tanto el proveedor principal como el respaldo local Ollama (${val.error}). Configura una API Key válida o inicia Ollama.`,
                  status: 'error'
                }
              });
              broadcast({ type: 'agent_stopped' });
              return;
            }
          } else {
            resolvedApiCfg = { ...candidateCfg, provider: val.provider, model: val.model || candidateCfg.model };
          }

          try {
            fs.mkdirSync(path.dirname(apiCfgPath), { recursive: true });
            fs.writeFileSync(apiCfgPath, JSON.stringify(resolvedApiCfg), 'utf8');
          } catch {}

          // Registrar en DB que el bot está activo
          await dbQuery.run('UPDATE search_configurations SET is_active = 1 WHERE id = 1');

          activeAgent = new JobApplierAgent(config, broadcast, resolvedApiCfg);
          activeAgent.start();
        } finally {
          agentStarting = false;
        }
      }

      // B. DETENER PILOTO AUTOMÁTICO
      if (type === 'stop_agent') {
        await dbQuery.run('UPDATE search_configurations SET is_active = 0 WHERE id = 1');
        if (activeAgent) {
          await activeAgent.stop();
          activeAgent = null;
        }
      }

      // C. REANUDAR TRAS RESOLVER CAPTCHA O PAUSA DE PORTAL
      if (type === 'resolve_captcha') {
        if (activeAgent) {
          await activeAgent.resumeAfterCaptcha(data?.portalKey || data?.domain || null);
        }
      }

      // C1. OMITIR Y DESACTIVAR EL PORTAL QUE PIDE INTERVENCIÓN
      if (type === 'skip_intervention') {
        if (activeAgent) {
          await activeAgent.skipIntervention(data?.disablePortal !== false, data?.portalKey || data?.domain || null);
        }
      }

      // C1a. ABRIR PESTAÑA INTERACTIVA DE ACCESO/VERIFICACIÓN EN PANTALLA DEL ROBOT
      if (type === 'open_intervention_tab') {
        if (activeAgent) {
          const portal = data?.portal || data?.domain || activeAgent.lastIntervention?.domain || 'linkedin.com';
          const reason = data?.reason || activeAgent.lastIntervention?.reason || 'login:linkedin';
          const url = data?.url || activeAgent.lastIntervention?.url || 'https://www.linkedin.com/login';
          await activeAgent.openInterventionTab(url, portal, reason);
        }
      }

      // C1b. REANUDAR / PAUSAR UN PORTAL CONCRETO EN EL GOVERNOR
      if (type === 'resume_portal') {
        if (activeAgent && data?.portal) {
          await activeAgent.resumePortal(data.portal);
          await requeueDomainJobs(data.portal).catch(() => {});
          await activeAgent.emitRuntimeTelemetry();
          broadcast({
            type: 'agent_log',
            data: { timestamp: new Date().toISOString(), message: `▶️ Portal "${data.portal}" reanudado manualmente.`, status: 'success' }
          });
        }
      }
      if (type === 'pause_portal') {
        if (activeAgent && (data?.portal || data?.domain)) {
          const targetPortal = data.portal || data.domain;
          if (data.disableSource) {
            await activeAgent.disableAndSkipDomain(targetPortal);
          } else {
            const mins = Number(data.minutes) || 60;
            activeAgent.governor.pausePortal(targetPortal, 'manual_pause', mins * 60_000);
            await activeAgent.emitRuntimeTelemetry();
            broadcast({
              type: 'agent_log',
              data: { timestamp: new Date().toISOString(), message: `⏸️ Portal "${targetPortal}" pausado manualmente por ${mins} min.`, status: 'warning' }
            });
          }
        }
      }

      // C2. NAVEGADOR EN VIVO: activar/desactivar el streaming y cambiar de pestaña activa
      if (type === 'browser_watch') {
        if (activeAgent) {
          activeAgent.setLiveWatch(!!(data && data.on), data?.tabId || null);
        }
      }
      if (type === 'set_live_tab') {
        if (activeAgent && data?.tabId !== undefined) {
          activeAgent.setLiveTab(data.tabId);
        }
      }
      if (type === 'browser_input') {
        if (activeAgent) {
          await activeAgent.browserInput(data || {});
        }
      }

      // C3. REENCOLAR OFERTAS NEEDS_ACCOUNT DE UN DOMINIO/PORTAL
      if (type === 'retry_needs_account') {
        const domain = data?.domain || data?.portal;
        if (domain) {
          const changed = await requeueDomainJobs(domain);
          const stats = await getQueueStats();
          broadcast({ type: 'queue_stats', data: stats });
          broadcast({
            type: 'agent_log',
            data: { timestamp: new Date().toISOString(), message: `🔄 ${changed} oferta(s) de "${domain}" devueltas a la cola.`, status: 'info' }
          });
        }
      }

      // D. INSTALACIÓN / PULL EN 1-CLIC DE MODELO DE OLLAMA
      if (type === 'pull_model') {
        const modelName = data.modelName;
        sendToClient({ type: 'pull_progress', data: { status: 'starting', percentage: 0 } });
        
        try {
          await pullOllamaModel(modelName, (progress) => {
            let percentage = 0;
            if (progress.completed && progress.total) {
              percentage = Math.round((progress.completed / progress.total) * 100);
            }
            sendToClient({ 
              type: 'pull_progress', 
              data: { 
                status: progress.status, 
                percentage, 
                completed: progress.completed, 
                total: progress.total 
              } 
            });
          });
          sendToClient({ type: 'pull_success', data: { modelName } });
        } catch (e) {
          sendToClient({ type: 'pull_error', data: { error: e.message } });
        }
      }

      // E. GESTIONAR LOGINS POR PORTAL (usa el mismo browserManager compartido)
      if (type === 'open_login') {
        const { platform, url } = data || {};
        await sessionManager.open(platform, url, (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
      }
      if (type === 'save_login') {
        await sessionManager.save(data && data.platform, (msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
        if (activeAgent && data?.platform) {
          await activeAgent.resumePortal(data.platform).catch(() => {});
        }
        const stats = await getQueueStats();
        broadcast({ type: 'queue_stats', data: stats });
      }
      if (type === 'close_login') {
        await sessionManager.close((msg, t) => broadcast({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: msg, status: t } }));
      }

      // F. APLICACIÓN PUNTUAL "AUTO-FILL & APPLY" desde el Job Tracker
      if (type === 'auto_apply_job') {
        if (!data || !data.jobId) return;
        if (quickApplyBusy) {
          sendToClient({ type: 'agent_log', data: { message: 'Ya hay una aplicación puntual en curso. Espera a que termine.', status: 'warning' } });
          return;
        }
        sendToClient({ type: 'agent_log', data: { message: '🤖 Iniciando aplicación puntual con motor de autofill universal…', status: 'info' } });
        quickApplyBusy = true;
        quickApplyToJob(data.jobId, data.apiConfig, broadcast, activeAgent)
          .catch(() => {})
          .finally(() => { quickApplyBusy = false; });
      }

    } catch (err) {
      console.error('Error al procesar mensaje WebSocket:', err);
      sendToClient({ type: 'agent_log', data: { timestamp: new Date().toISOString(), message: `⚠️ Error interno procesando la orden: ${err.message}`, status: 'error' } });
      try {
        if (!(activeAgent && activeAgent.isRunning)) {
          await dbQuery.run('UPDATE search_configurations SET is_active = 0 WHERE id = 1');
          sendToClient({ type: 'agent_stopped' });
        }
      } catch { /* DB caída */ }
    }
  });

  ws.on('close', () => {
    console.log('Cliente desconectado de WebSocket.');
  });
});

// Evitar que promesas rechazadas de páginas cerradas maten el proceso Node
process.on('unhandledRejection', (reason) => {
  const msg = reason?.message || String(reason || '');
  console.error('[unhandledRejection]', msg);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.message || err);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('=======================================================');
    console.error(`❌ El puerto ${port} ya está en uso. ¿Ya hay otra instancia abierta?`);
    console.error(`   Ciérrala o libera el puerto (netstat -ano | findstr :${port}).`);
    console.error('=======================================================');
    process.exit(1);
  }
  console.error('Error del servidor HTTP:', err);
  process.exit(1);
});

server.listen(port, async () => {
  console.log(`=======================================================`);
  console.log(`🚀 SERVIDOR ESCUCHANDO EN: http://localhost:${port}`);
  console.log(`=======================================================`);
  try {
    const apiCfgPath = path.join(__dirname, 'chrome_user_session', 'last_api_config.json');
    let resolvedApiCfg = { provider: 'ollama' };
    try {
      if (fs.existsSync(apiCfgPath)) {
        const saved = JSON.parse(fs.readFileSync(apiCfgPath, 'utf8'));
        if (saved && typeof saved === 'object') resolvedApiCfg = saved;
      }
    } catch {}
    let val = await validateApiConfig(resolvedApiCfg);
    if (!val.ok) {
      val = await validateApiConfig({ provider: 'ollama' });
      if (val.ok) resolvedApiCfg = { provider: 'ollama', model: val.model };
    } else {
      resolvedApiCfg = { ...resolvedApiCfg, provider: val.provider, model: val.model || resolvedApiCfg.model };
    }
    if (val.ok) {
      try {
        fs.mkdirSync(path.dirname(apiCfgPath), { recursive: true });
        fs.writeFileSync(apiCfgPath, JSON.stringify(resolvedApiCfg), 'utf8');
      } catch {}
    }

    const config = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    if (config && config.is_active === 1 && !activeAgent && val.ok) {
      activeAgent = new JobApplierAgent(config, broadcast, resolvedApiCfg);
      activeAgent.start();
    }
  } catch {}
});
