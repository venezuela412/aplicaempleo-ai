// paths.js — Rutas de datos centralizadas de AplicaEmpleo.
// Por defecto todo vive dentro del proyecto (comportamiento histórico local-first).
// Si se define la variable de entorno APLICAEMPLEO_DATA_DIR (p. ej. la app de
// escritorio empaquetada), la base de datos, el perfil de Chromium, el registro
// de sesiones y los PDFs generados se guardan en ese directorio escribible.

import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SERVER_DIR = __dirname;
export const REPO_ROOT = path.resolve(__dirname, '..');

const customDir = process.env.APLICAEMPLEO_DATA_DIR
  ? path.resolve(process.env.APLICAEMPLEO_DATA_DIR)
  : null;

function ensure(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Base de datos SQLite
export const DB_PATH = customDir
  ? path.join(ensure(customDir), 'aplicaempleo.db')
  : path.join(SERVER_DIR, 'aplicaempleo.db');

// Perfil persistente de Chromium (cookies/logins de portales)
export const CHROME_SESSION_DIR = customDir
  ? path.join(customDir, 'chrome_user_session')
  : path.join(SERVER_DIR, 'chrome_user_session');

// Registro de sesiones guardadas por portal
export const SESSIONS_STATE_FILE = customDir
  ? path.join(customDir, 'sessions_state.json')
  : path.join(SERVER_DIR, 'sessions_state.json');

// Carpeta de PDFs/XML generados (CVs adaptados, Europass)
export const PDF_OUTPUT_DIR = customDir
  ? ensure(path.join(customDir, 'applied_cvs'))
  : ensure(path.join(REPO_ROOT, 'docs', 'applied_cvs'));

// Carpeta de documentos (registro applied_jobs.md)
export const DOCS_DIR = customDir
  ? ensure(path.join(customDir, 'docs'))
  : ensure(path.join(REPO_ROOT, 'docs'));

if (customDir) {
  console.log('📁 Directorio de datos personalizado:', customDir);
}
