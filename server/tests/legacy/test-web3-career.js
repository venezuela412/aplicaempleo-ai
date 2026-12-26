// test-web3-career.js — Prueba end-to-end de adaptación para una oferta real de Web3.career.
// AISLAMIENTO: corre contra un directorio de datos TEMPORAL (APLICAEMPLEO_DATA_DIR)
// — jamás toca server/aplicaempleo.db, el perfil real del usuario, docs/applied_jobs.md
// ni docs/applied_cvs/. La variable debe fijarse ANTES de importar database.js.

import path from 'path';
import fs from 'fs';
import os from 'os';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-test-'));
process.env.APLICAEMPLEO_DATA_DIR = DATA_DIR;

const dbModule = await import('./database.js');
const { dbQuery, syncAppliedJobsMarkdown } = dbModule;
const db = dbModule.default;
const { adaptCvForJob, generateCoverLetter } = await import('./llm.js');
const { generateCvPdf } = await import('./cvdesign.js');
const { PDF_OUTPUT_DIR, DOCS_DIR } = await import('./paths.js');

// database.js se auto-inicializa al importarse (fire-and-forget). En la DB
// temporal recién creada NO debemos llamar a initializeDatabase() en paralelo
// (duplicaría las filas semilla): esperamos a que las semillas existan.
async function waitForDbReady(maxMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const prof = await dbQuery.get('SELECT id FROM user_profile WHERE id = 1');
      if (prof) return;
    } catch { /* tablas aún no creadas */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('La base de datos temporal no terminó de inicializarse a tiempo.');
}

const jobTitle = 'Influencer Marketing Manager';
const companyName = 'Tether Operations Limited';
const jobUrl = 'https://web3.career/influencer-marketing-manager-100-remote-tetheroperationslimited/150309';

const jobDescription = `
As an Influencer Marketing Manager at Tether Operations Limited, you will scale our brand and products (including USDt, EURt, gold tokens) through key opinion leaders (KOLs) and influencers across crypto, DeFi, and traditional finance spaces.

Key Responsibilities:
- Identify, onboard, and manage relationships with global crypto influencers, KOLs, and content creators.
- Plan, negotiate, and execute sponsored content campaigns across YouTube, Twitter (X), Telegram, and TikTok.
- Ensure all influencer campaigns align with compliance, security guidelines, and Tether's brand values.
- Monitor, analyze, and report campaign KPIs (reach, engagement, referral traffic, and brand sentiment) to optimize marketing spend.
- Collaborate with the design and copywriting teams to prepare creative assets and briefings for influencers.

Requirements:
- 3+ years of experience in Influencer Marketing, KOL Management, or Social Media Marketing, preferably in Web3/Crypto/DeFi.
- Deep understanding of the crypto community, stablecoins, and Web3 ecosystem.
- Proven track record of managing multi-channel influencer campaigns with measurable ROI.
- Strong negotiation, communication, and relationship-building skills in English.
`;

// Perfil de simulación realista (NO es el perfil real del usuario: la DB es temporal)
const mockProfile = {
  full_name: 'Carlos Mendoza',
  email: 'carlos.mendoza@email.com',
  phone: '+34 611 222 333',
  location: 'Madrid, España',
  summary: 'Social Media Manager con más de 3 años gestionando comunidades cripto/Web3, campañas con influencers y contenido de alto impacto en X, Telegram y Discord.',
  skills: JSON.stringify(['Influencer Marketing', 'Community Management', 'Copywriting', 'Web3', 'Analytics', 'Paid Social']),
  experience: JSON.stringify([
    {
      company: 'CryptoGrowth Agency',
      position: 'Social Media & KOL Manager',
      period: '2022 - Presente',
      highlights: [
        'Gestioné campañas con más de 40 influencers cripto en YouTube y X con ROI medible.',
        'Hice crecer comunidades de Telegram/Discord de 5k a 60k miembros en 18 meses.'
      ]
    }
  ]),
  education: JSON.stringify([
    { institution: 'Universidad de Madrid', degree: 'Grado en Marketing Digital', period: '2016 - 2020' }
  ]),
  languages: JSON.stringify([
    { language: 'Español', level: 'Nativo' },
    { language: 'Inglés', level: 'C1' }
  ])
};

async function cleanupDataDir() {
  // Cerrar SQLite primero: en Windows el archivo abierto bloquea el borrado
  try { await new Promise((res) => db.close(() => res())); } catch { /* ignorar */ }
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* mejor esfuerzo */ }
}

async function runWeb3CareerTest() {
  console.log('=== ARRANCANDO PRUEBA REAL DE ADAPTACIÓN: WEB3.CAREER ===');
  console.log(`(DB temporal aislada en: ${DATA_DIR})\n`);
  let exitCode = 0;

  try {
    // 0. Esperar a la DB temporal (esquema + semillas) y sembrar un perfil de simulación
    await waitForDbReady();
    await dbQuery.run(`
      UPDATE user_profile SET
        full_name = ?, email = ?, phone = ?, location = ?, summary = ?,
        skills = ?, experience = ?, education = ?, languages = ?
      WHERE id = 1
    `, [
      mockProfile.full_name, mockProfile.email, mockProfile.phone, mockProfile.location,
      mockProfile.summary, mockProfile.skills, mockProfile.experience, mockProfile.education, mockProfile.languages
    ]);

    // 1. Obtener perfil base de SQLite (perfil ID 1 de la DB temporal)
    const baseProfile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    if (!baseProfile) {
      throw new Error('No se encontró el perfil de usuario ID=1 en la DB temporal.');
    }

    console.log(`👤 Candidato base cargado: ${baseProfile.full_name}`);
    console.log(`💼 Puesto objetivo: "${jobTitle}" en "${companyName}"`);

    // 2. Invocar IA local para la adaptación de habilidades, resumen y experiencia
    const apiConfig = { provider: 'ollama', model: 'gemma4:12b', apiKey: '' };

    console.log('\n🧠 Paso 1: Solicitando al LLM local (Ollama gemma4:12b) la adaptación ATS...');
    const adaptedProfile = await adaptCvForJob({
      userProfile: baseProfile,
      jobTitle,
      jobDescription,
      apiConfig,
      strictness: 'balanced'
    });

    console.log('✨ Adaptación completada con éxito.');

    // 3. Generar la carta de presentación (Cover Letter)
    console.log('\n✍️ Paso 2: Generando carta de presentación personalizada...');
    const coverLetter = await generateCoverLetter({
      userProfile: baseProfile,
      companyName,
      jobTitle,
      jobDescription,
      apiConfig
    });

    // 4. Preparar rutas de almacenamiento (dentro del directorio temporal, vía paths.js)
    const cleanName = baseProfile.full_name.replace(/[^a-zA-Z0-9]/g, '_');
    const cleanCompany = companyName.replace(/[^a-zA-Z0-9]/g, '_');
    const cleanTitle = jobTitle.replace(/[^a-zA-Z0-9]/g, '_');
    const pdfFileName = `CV_${cleanName}_${cleanCompany}_${cleanTitle}.pdf`;
    const pdfPath = path.join(PDF_OUTPUT_DIR, pdfFileName);

    // 5. Compilar a PDF A4 de una página
    console.log('\n📄 Paso 3: Compilando currículum adaptado a PDF de una página...');
    if (fs.existsSync(pdfPath)) {
      fs.unlinkSync(pdfPath);
    }
    await generateCvPdf(baseProfile, adaptedProfile, pdfPath);
    console.log(`✅ PDF generado y guardado en: ${pdfPath}`);

    // 6. Registrar la postulación en la base de datos SQLite TEMPORAL
    console.log('\n💾 Paso 4: Registrando la postulación en SQLite (temporal)...');
    const dbRecord = await dbQuery.run(`
      INSERT INTO applications_history (company_name, job_title, platform, job_url, status, ats_match_score, pdf_path, cover_letter)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [companyName, jobTitle, 'Web3.career', jobUrl, 'applied', 96, pdfPath, coverLetter]);

    console.log(`✅ Registro de base de datos creado (ID: ${dbRecord.id}).`);

    // 7. Sincronizar el archivo Markdown applied_jobs.md (también en el dir temporal)
    console.log('\n📄 Paso 5: Sincronizando registro Markdown...');
    await syncAppliedJobsMarkdown();

    console.log('\n🎉 ¡PRUEBA END-TO-END COMPLETADA CON ÉXITO! 🎉');
    console.log(`- Currículum adaptado (temporal): ${pdfPath}`);
    console.log(`- Registro de aplicaciones (temporal): ${path.join(DOCS_DIR, 'applied_jobs.md')}`);
    console.log('Nota: todos los artefactos viven en el directorio temporal y se eliminan al terminar.');
  } catch (err) {
    console.error('\n❌ Error durante la simulación de adaptación:', err);
    exitCode = 1;
  } finally {
    await cleanupDataDir();
    process.exit(exitCode);
  }
}

// Ejecutar simulación
runWeb3CareerTest();
