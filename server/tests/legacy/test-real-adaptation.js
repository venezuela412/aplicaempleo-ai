// test-real-adaptation.js — Simulación de adaptación ATS con el LLM local.
// AISLAMIENTO: corre contra un directorio de datos TEMPORAL (APLICAEMPLEO_DATA_DIR)
// — jamás toca server/aplicaempleo.db ni el perfil real del usuario.
// La variable debe fijarse ANTES de importar database.js (paths.js la lee al cargarse).

import path from 'path';
import fs from 'fs';
import os from 'os';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-test-'));
process.env.APLICAEMPLEO_DATA_DIR = DATA_DIR;

const dbModule = await import('./database.js');
const { dbQuery } = dbModule;
const db = dbModule.default;
const { adaptCvForJob } = await import('./llm.js');
const { generateCvPdf } = await import('./cvdesign.js');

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

const mockProfile = {
  full_name: 'Carlos Mendoza',
  email: 'carlos.mendoza@email.com',
  phone: '+34 611 222 333',
  location: 'Madrid, España',
  website: 'https://carlosmendoza.dev',
  linkedin_url: 'https://linkedin.com/in/carlos-mendoza',
  github_url: 'https://github.com/carlosmendoza',
  photo_path: path.join(DATA_DIR, 'mock_avatar.png'), // Ruta de foto local simulada (en el dir temporal)
  summary: 'Profesional de marketing digital y desarrollo frontend con 4 años de trayectoria. Experto en SEO, growth hacking y creación de interfaces con React. Apasionado por la tecnología descentralizada y Web3.',
  skills: JSON.stringify(['SEO', 'Growth Hacking', 'Copywriting', 'React', 'Google Analytics', 'Community Management']),
  experience: JSON.stringify([
    {
      company: 'TechGrowth Agency',
      position: 'Growth Marketing Specialist',
      period: '2022 - Presente',
      highlights: [
        'Diseñé y ejecuté campañas SEO/SEM logrando incrementar el tráfico orgánico en un 85% en 12 meses.',
        'Redacté artículos técnicos y copys publicitarios de alto impacto, optimizando conversiones en un 25%.',
        'Coordiné las redes sociales y canales de Discord/Telegram interactuando con comunidades tecnológicas.'
      ]
    },
    {
      company: 'BlockWeb Solutions',
      position: 'Junior Frontend & Marketing Assistant',
      period: '2020 - 2022',
      highlights: [
        'Desarrollé landing pages responsivas con React y optimizadas para velocidad, logrando 95+ en PageSpeed.',
        'Asistí en el diseño y contenido de campañas de email marketing enviadas a más de 10k suscriptores.'
      ]
    }
  ]),
  education: JSON.stringify([
    {
      institution: 'Universidad Tecnológica de Madrid',
      degree: 'Grado en Marketing Digital',
      period: '2016 - 2020'
    }
  ]),
  languages: JSON.stringify([
    { language: 'Español', level: 'Nativo' },
    { language: 'Inglés', level: 'C1' }
  ])
};

const jobDescription = `
Web3 Marketing Manager - Web3.career

Responsibilities:
- Plan and execute marketing campaigns to grow our Web3 community on Telegram, Discord, and Twitter.
- Write high-converting copywriting for technical blog posts, social media, and newsletters.
- Build partnerships with other Web3 projects, influencers, and community leaders.
- Analyze campaign metrics (traffic, engagement, CAC) to optimize community growth.
- Assist in marketing operations, including managing content calendars and SEO strategies.

Requirements:
- 3+ years of experience in digital marketing or community management.
- Strong interest in Web3, blockchain, and decentralized technologies.
- Excellent English writing skills for technical copywriting.
- Experience running Twitter Spaces, Discord events, or Telegram communities.
`;

async function cleanupDataDir() {
  // Cerrar SQLite primero: en Windows el archivo abierto bloquea el borrado
  try { await new Promise((res) => db.close(() => res())); } catch { /* ignorar */ }
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* mejor esfuerzo */ }
}

async function runRealAdaptation() {
  console.log('=== INICIANDO SIMULACIÓN DE ADAPTACIÓN ATS CON GEMMA 4 (12B) ===');
  console.log(`(DB temporal aislada en: ${DATA_DIR})\n`);
  let exitCode = 0;

  try {
    // 0. Esperar a que la DB temporal esté lista (esquema + semillas)
    await waitForDbReady();

    // 1. Guardar perfil base enriquecido en la base de datos TEMPORAL para simulación
    console.log('💾 Cargando currículum base enriquecido en SQLite (temporal)...');
    await dbQuery.run(`
      UPDATE user_profile SET
        full_name = ?, email = ?, phone = ?, location = ?, website = ?,
        linkedin_url = ?, github_url = ?, photo_path = ?, summary = ?,
        skills = ?, experience = ?, education = ?, languages = ?
      WHERE id = 1
    `, [
      mockProfile.full_name, mockProfile.email, mockProfile.phone, mockProfile.location, mockProfile.website,
      mockProfile.linkedin_url, mockProfile.github_url, mockProfile.photo_path, mockProfile.summary,
      mockProfile.skills, mockProfile.experience, mockProfile.education, mockProfile.languages
    ]);

    // Crear una imagen avatar de prueba mock si no existe para que el compilador PDF la cargue
    if (!fs.existsSync(mockProfile.photo_path)) {
      fs.writeFileSync(mockProfile.photo_path, ''); // Archivo vacío solo para verificar que existe en disco
    }

    // Recuperar perfil recién insertado
    const baseProfile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');

    console.log('\n--- CV BASE ORIGINAL ---');
    console.log(`Nombre: ${baseProfile.full_name}`);
    console.log(`Foto de Perfil: ${baseProfile.photo_path}`);
    console.log(`Sobre Mí: "${baseProfile.summary}"`);
    console.log(`Habilidades: ${JSON.parse(baseProfile.skills).join(', ')}`);
    console.log('------------------------\n');

    // 2. Ejecutar adaptación dinámica con Gemma 4 (12B)
    console.log('🧠 Invocando orquestador LLM (Ollama con gemma4:12b) para adaptar perfil a la vacante...');
    console.log(`Vacante: "Web3 Marketing Manager"`);

    const apiConfig = { provider: 'ollama', model: 'gemma4:12b', apiKey: '' };

    const adaptedProfile = await adaptCvForJob({
      userProfile: baseProfile,
      jobTitle: 'Web3 Marketing Manager',
      jobDescription,
      apiConfig,
      strictness: 'balanced'
    });

    console.log('\n--- CV OPTIMIZADO ATS POR GEMMA 4 (12B) ---');
    console.log(`✨ Sobre Mí Adaptado:\n"${adaptedProfile.summary}"\n`);
    console.log(`✨ Habilidades Destacadas:\n${adaptedProfile.skills.join(', ')}\n`);
    console.log('✨ Experiencia Laboral Reescrita ( STAR + Palabras clave ATS ):');
    adaptedProfile.experience.forEach(exp => {
      console.log(`  • ${exp.position} en ${exp.company} (${exp.period}):`);
      exp.highlights.forEach(hl => console.log(`    - ${hl}`));
    });
    console.log('--------------------------------------------\n');

    // 3. Generar el PDF final incluyendo la foto y los datos optimizados
    console.log('📄 Generando archivo PDF adaptado final...');
    const pdfPath = path.join(DATA_DIR, 'CV_CarlosMendoza_Web3_Marketing_Manager.pdf');

    if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);

    await generateCvPdf(baseProfile, adaptedProfile, pdfPath);

    if (fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 1000) {
      console.log(`\n✅ ÉXITO: Currículum adaptado generado con foto de perfil en: ${pdfPath}`);
      console.log(`Tamaño del archivo compilado: ${fs.statSync(pdfPath).size} bytes`);
    } else {
      console.error('❌ Error: El PDF generado está vacío.');
      exitCode = 1;
    }
  } catch (err) {
    console.error('❌ Fallo crítico en simulación:', err.message);
    exitCode = 1;
  } finally {
    await cleanupDataDir();
    process.exit(exitCode);
  }
}

runRealAdaptation();
