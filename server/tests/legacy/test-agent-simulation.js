// test-agent-simulation.js — Simulación del agente autónomo (constructor + render PDF).
// AISLAMIENTO: corre contra un directorio de datos TEMPORAL (APLICAEMPLEO_DATA_DIR)
// — jamás toca server/aplicaempleo.db ni el perfil real del usuario.
// La variable debe fijarse ANTES de importar database.js/agent.js (usan paths.js al cargarse).

import path from 'path';
import fs from 'fs';
import os from 'os';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-test-'));
process.env.APLICAEMPLEO_DATA_DIR = DATA_DIR;

const dbModule = await import('./database.js');
const { dbQuery } = dbModule;
const db = dbModule.default;
const { JobApplierAgent } = await import('./agent.js');
const { generateCvPdf } = await import('./cvdesign.js');

// database.js se auto-inicializa al importarse (fire-and-forget). En la DB
// temporal recién creada NO debemos llamar a initializeDatabase() en paralelo
// (duplicaría las filas semilla): esperamos a que las semillas existan.
async function waitForDbReady(maxMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const prof = await dbQuery.get('SELECT id FROM user_profile WHERE id = 1');
      const cfg = await dbQuery.get('SELECT id FROM search_configurations WHERE id = 1');
      if (prof && cfg) return;
    } catch { /* tablas aún no creadas */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('La base de datos temporal no terminó de inicializarse a tiempo.');
}

async function cleanupDataDir() {
  // Cerrar SQLite primero: en Windows el archivo abierto bloquea el borrado
  try { await new Promise((res) => db.close(() => res())); } catch { /* ignorar */ }
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* mejor esfuerzo */ }
}

async function finish(code) {
  await cleanupDataDir();
  process.exit(code);
}

async function runSimulation() {
  console.log('=== INICIANDO SIMULACIÓN DE PRUEBA DEL AGENTE AUTÓNOMO ===');
  console.log(`(DB temporal aislada en: ${DATA_DIR})`);

  // 1. Cargar perfiles de prueba de la base de datos TEMPORAL
  let profile, config;
  try {
    await waitForDbReady();
    profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    config = await dbQuery.get('SELECT * FROM search_configurations WHERE id = 1');
    console.log('✅ Base de datos cargada. Perfil de prueba:', profile.full_name);
    console.log('✅ Configuración de búsqueda cargada. Keywords:', config.keywords);
  } catch (err) {
    console.error('❌ Fallo al cargar base de datos en simulación:', err);
    await finish(1);
  }

  // 2. Mockear el callback de WebSocket para interceptar logs del agente
  const mockWsSend = (messageObj) => {
    console.log(`[WS FEEDBACK] type="${messageObj.type}"`, JSON.stringify(messageObj.data || {}));
  };

  // Configuración de API mock (gemma4:12b es el modelo estándar del proyecto)
  const apiConfig = { provider: 'ollama', model: 'gemma4:12b', apiKey: '' };

  // Instanciar el agente de automatización
  console.log('Instanciando clase JobApplierAgent...');
  const agent = new JobApplierAgent(config, mockWsSend, apiConfig);

  console.log('Verificando constructor del agente...');
  if (agent.searchConfig && agent.wsSend && agent.apiConfig) {
    console.log('✅ Éxito: Propiedades del agente instanciadas correctamente.');
  } else {
    console.error('❌ Error: Error de instanciación del agente.');
    await finish(1);
  }

  // 3. Probar el compilador de HTML a PDF adaptativo
  console.log('\nProbando motor de renderizado HTML a PDF (A4)...');
  const mockAdaptedData = {
    summary: 'Desarrollador React Senior con 5 años de experiencia en la optimización de interfaces asíncronas de alto rendimiento y arquitectura modular.',
    skills: ['React', 'TypeScript', 'Vite', 'CSS Glassmorphic'],
    experience: [
      {
        company: 'Google Tech',
        position: 'Senior Frontend Dev',
        period: '2023 - Presente',
        highlights: [
          'Re-arquitecturicé la interfaz web usando React y Vite, aumentando velocidad en 40%.',
          'Establecí guías de estilo fluidas de alto impacto visual y responsive.'
        ]
      }
    ]
  };

  const testPdfPath = path.join(DATA_DIR, 'test_cv_render.pdf');

  try {
    // Eliminar test PDF anterior si existe
    if (fs.existsSync(testPdfPath)) fs.unlinkSync(testPdfPath);

    await generateCvPdf(profile, mockAdaptedData, testPdfPath);

    if (fs.existsSync(testPdfPath) && fs.statSync(testPdfPath).size > 1000) {
      console.log('✅ Éxito: PDF de CV generado correctamente en:', testPdfPath);
      console.log('Tamaño del PDF compilado:', fs.statSync(testPdfPath).size, 'bytes');
      fs.unlinkSync(testPdfPath); // Limpiar archivo de prueba
    } else {
      console.error('❌ Error: El PDF generado está vacío o no existe.');
      await finish(1);
    }
  } catch (err) {
    console.error('❌ Error al generar el PDF de prueba:', err);
    await finish(1);
  }

  console.log('\n=== SIMULACIÓN COMPLETADA SATISFACTORIAMENTE Y SIN ERRORES ===');
  await finish(0);
}

// Ejecutar simulación
runSimulation();
