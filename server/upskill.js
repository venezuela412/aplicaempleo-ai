// upskill.js — Análisis de brechas (gap analysis) entre el perfil y una oferta objetivo,
// con plan de aprendizaje. Veracidad: identifica gaps reales, no los disfraza.

import { safeGenerateJson, extractAtsKeywords } from './llm.js';

function arr(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

export async function buildGapAnalysis({ profileSkills, jobDescription, apiConfig, fallbackApiConfig }) {
  const skills = arr(profileSkills);
  const keywords = extractAtsKeywords(jobDescription);

  const systemPrompt = `Eres un mentor técnico. Analiza la BRECHA entre las competencias de un candidato y los requisitos de una oferta, y propone un PLAN DE APRENDIZAJE priorizado y honesto.
Devuelve ÚNICAMENTE un JSON:
{
  "match_summary": "1-2 frases: encaje general",
  "covered": ["skills del candidato que la oferta pide y ya cubre"],
  "gaps": [{ "skill": "Competencia faltante", "importance": "alta|media|baja", "bridge": "Cómo suplirlo con experiencia transferible real" }],
  "plan": [{ "topic": "Qué aprender", "focus": "Enfoque concreto", "hours": 8, "resources": ["1-2 recursos genéricos (tipo de recurso, no enlaces inventados)"] }]
}
Sin markdown. Solo JSON.`;

  const prompt = `Skills del candidato: ${JSON.stringify(skills)}
Palabras clave ATS de la oferta: ${keywords.join(', ')}
Oferta completa:
${String(jobDescription || '').slice(0, 3000)}`;

  return await safeGenerateJson({ prompt, systemPrompt, apiConfig, fallbackApiConfig });
}
