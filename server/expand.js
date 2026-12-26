// expand.js — Enriquece el perfil desde fuentes públicas (GitHub) sin claves.
// Lee los repos públicos del usuario vía la API pública de GitHub y extrae lenguajes + topics
// para sugerir skills que el CV no haga explícitas. No inventa nada: solo lista lo detectado.

const GH_API = 'https://api.github.com';

function cleanHandle(githubUrl) {
  if (!githubUrl) return null;
  const m = String(githubUrl).match(/github\.com\/([^/?#]+)/i);
  return m ? m[1].replace(/\/$/, '') : null;
}

export async function enrichProfileFromGitHub(githubUrl, { maxRepos = 40 } = {}) {
  if (!githubUrl || !String(githubUrl).trim()) throw new Error('Añade tu URL de GitHub en el perfil primero');
  const handle = cleanHandle(githubUrl);
  if (!handle) throw new Error('URL de GitHub no válida (ej: https://github.com/usuario)');

  // Repos públicos (ordenados por reciente actualización)
  const res = await fetch(`${GH_API}/users/${encodeURIComponent(handle)}/repos?per_page=${maxRepos}&sort=pushed`, {
    headers: { 'User-Agent': 'AplicaEmpleo/1.0', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 404) throw new Error(`Usuario de GitHub no encontrado: ${handle}`);
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const repos = await res.json();

  // Total REAL de repos públicos desde el objeto de usuario (la página anterior
  // está limitada a maxRepos). Best-effort: si falla, se omite el contador.
  let publicRepos = null;
  try {
    const userRes = await fetch(`${GH_API}/users/${encodeURIComponent(handle)}`, {
      headers: { 'User-Agent': 'AplicaEmpleo/1.0', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20000)
    });
    if (userRes.ok) {
      const user = await userRes.json();
      if (Number.isInteger(user?.public_repos)) publicRepos = user.public_repos;
    }
  } catch { /* sin contador: no bloquear el enriquecimiento */ }

  const langCount = new Map();
  const topicCount = new Map();
  for (const r of repos) {
    if (r.language) langCount.set(r.language, (langCount.get(r.language) || 0) + 1);
    for (const t of (r.topics || [])) topicCount.set(t, (topicCount.get(t) || 0) + 1);
  }

  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  const languages = top(langCount, 10);
  const topics = top(topicCount, 10);

  // Sugerencias: lenguajes reales + topics relevantes, normalizados como skills
  const suggested = [...languages, ...topics.filter(t => t.length > 1)]
    .map(s => s.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()));

  return {
    handle,
    // Solo se incluye si la API lo confirmó: repos.length es el tamaño de página, no el total
    ...(publicRepos != null ? { public_repos: publicRepos } : {}),
    languages,
    topics,
    suggested_skills: [...new Set(suggested)]
  };
}
