// setupStatus.js — Estado de configuración inicial, compartido por el asistente
// de primer arranque (SetupWizard) y la tarjeta de "Guía de inicio" del Dashboard.
// Consulta los endpoints reales del backend y resume los 3 requisitos para operar:
//   1. Cerebro IA listo (Ollama con modelos, o una API key cloud)
//   2. CV base completo (nombre, email, resumen y al menos 1 experiencia)
//   3. Filtros de búsqueda guardados (palabras clave)
// (+1 opcional: sesiones de portales — el piloto ya las pide en marcha si faltan)

function safeJson(res) {
  return res.ok ? res.json().catch(() => null) : null;
}

export function parseJsonArr(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

export async function fetchSetupStatus(apiConfig = {}) {
  const [llm, profile, sessions, config] = await Promise.all([
    fetch('/api/llm/status').then(safeJson).catch(() => null),
    fetch('/api/profile').then(safeJson).catch(() => null),
    fetch('/api/sessions').then(safeJson).catch(() => null),
    fetch('/api/config').then(safeJson).catch(() => null)
  ]);

  const experience = parseJsonArr(profile?.experience);
  const skills = parseJsonArr(profile?.skills);

  const ollamaReady = !!(llm?.running && (llm?.models || []).length > 0);
  const cloudReady = !!(
    apiConfig?.geminiKey || apiConfig?.openrouterKey || apiConfig?.orcarouterKey ||
    apiConfig?.veniceKey || apiConfig?.openaiKey || apiConfig?.deepseekKey ||
    apiConfig?.kimiKey || apiConfig?.zaiKey || apiConfig?.anthropicKey ||
    apiConfig?.groqKey || apiConfig?.xaiKey || apiConfig?.mistralKey ||
    apiConfig?.togetherKey || apiConfig?.customKey || apiConfig?.apiKey
  );
  const brainOk = ollamaReady || cloudReady;

  const cvOk = !!(profile?.full_name && profile?.email && profile?.summary && experience.length > 0);
  const configOk = !!(config?.keywords && String(config.keywords).trim().length > 2);

  const sites = sessions?.sites || [];
  const sessionCount = sites.filter((s) => s.lastLogin && s.verified).length;
  const sessionOk = sessionCount > 0;

  const checks = { brainOk, cvOk, configOk, sessionOk };
  const doneCount = Object.values(checks).filter(Boolean).length;

  return {
    llm, profile, sessions, config,
    experience, skills,
    ollamaReady, cloudReady,
    sessionCount,
    checks,
    brainOk, cvOk, configOk, sessionOk,
    doneCount,
    allDone: brainOk && cvOk && configOk // la sesión de portal ya NO es prerrequisito: el piloto la pide en marcha
  };
}
