// test-db.js — Test de base de datos AISLADO.
// IMPORTANTE: corre contra un directorio de datos temporal (APLICAEMPLEO_DATA_DIR)
// para NO tocar jamás la base de datos real server/aplicaempleo.db.

import fs from 'fs';
import os from 'os';
import path from 'path';

// El directorio de datos DEBE fijarse ANTES de importar database.js (paths.js lo lee al cargarse)
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aplicaempleo-test-'));
process.env.APLICAEMPLEO_DATA_DIR = DATA_DIR;

const dbModule = await import('./database.js');
const { dbQuery } = dbModule;
const db = dbModule.default;

// database.js se auto-inicializa al importarse (fire-and-forget). En una DB
// recién creada NO debemos llamar a initializeDatabase() en paralelo (duplicaría
// las filas semilla): esperamos a que las semillas existan.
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

async function runTest() {
  console.log('--- Iniciando Test de Base de Datos (DB temporal aislada) ---');
  console.log('Directorio de datos temporal:', DATA_DIR);
  let failures = 0;

  try {
    // 1. Esperar a que la base de datos temporal esté lista (esquema + semillas)
    await waitForDbReady();

    // 2. Obtener el perfil inicial
    console.log('Obteniendo perfil...');
    const profile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    console.log('Perfil encontrado:', profile.full_name, `<${profile.email}>`);

    // 3. Modificar el perfil
    console.log('Actualizando perfil de prueba...');
    await dbQuery.run(
      'UPDATE user_profile SET full_name = ?, email = ? WHERE id = 1',
      ['Juan Pérez', 'juan.perez@test.com']
    );

    // 4. Verificar la actualización
    const updatedProfile = await dbQuery.get('SELECT * FROM user_profile WHERE id = 1');
    console.log('Perfil actualizado:', updatedProfile.full_name, `<${updatedProfile.email}>`);

    if (updatedProfile.full_name === 'Juan Pérez') {
      console.log('✅ Éxito: La actualización funciona correctamente.');
    } else {
      failures++;
      console.error('❌ Error: El perfil no se actualizó con los valores correctos.');
    }

    // 5. Probar inserción en historial de aplicaciones
    console.log('Insertando aplicación en el historial...');
    const insertResult = await dbQuery.run(
      'INSERT INTO applications_history (company_name, job_title, platform, status) VALUES (?, ?, ?, ?)',
      ['Google', 'Senior React Developer', 'LinkedIn', 'applied']
    );
    console.log('Aplicación insertada con ID:', insertResult.id);

    const app = await dbQuery.get('SELECT * FROM applications_history WHERE id = ?', [insertResult.id]);
    console.log('Aplicación recuperada:', app.company_name, '-', app.job_title, `[${app.status}]`);

    if (app.company_name === 'Google') {
      console.log('✅ Éxito: El historial de aplicaciones funciona correctamente.');
    } else {
      failures++;
      console.error('❌ Error: El historial de aplicaciones no tiene los valores correctos.');
    }

    if (failures) {
      console.error(`--- Test finalizado con ${failures} FALLO(S) ---`);
    } else {
      console.log('--- Test finalizado con ÉXITO ---');
    }
    await cleanupDataDir();
    process.exit(failures ? 1 : 0);
  } catch (error) {
    console.error('❌ Error crítico durante el test:', error);
    await cleanupDataDir();
    process.exit(1);
  }
}

// Ejecutar el test
runTest();
