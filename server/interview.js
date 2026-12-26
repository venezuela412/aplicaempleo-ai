// interview.js — Preparación de entrevistas a partir de una postulación registrada.
// Genera un pack: preguntas probables (técnicas + conductuales) mapeadas a ejemplos STAR del
// candidato, puntos clave de conversación (desde el CV/carta enviados) y foco en empresa/rol.
// Veracidad obligatoria: los ejemplos STAR se basan en la experiencia REAL del candidato.

import { safeGenerateJson } from './llm.js';

function arr(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

export async function buildInterviewPrep({ application, profile, apiConfig, fallbackApiConfig }) {
  const skills = arr(profile.skills);
  const experience = arr(profile.experience);

  const systemPrompt = `Eres un coach de entrevistas técnicas y conductuales experto.
Construye un PACK DE PREPARACIÓN para una entrevista del puesto "${application.job_title}" en "${application.company_name}".
Usa ÚNICAMENTE la experiencia y skills reales del candidato para sugerir ejemplos STAR. Si una pregunta no encaja con su background, indícalo con un "bridge" honesto (nunca inventes experiencia).

Devuelve ÚNICAMENTE un JSON con este esquema:
{
  "summary": "Resumen de 2-3 frases: por qué el candidato encaja y cuál es el ángulo principal",
  "company_focus": ["2-4 puntos sobre qué destacar respecto al rol/empresa"],
  "talking_points": ["3-5 puntos fuertes extraídos del CV/carta ya enviados"],
  "questions": [
    { "question": "Pregunta concreta", "type": "tecnica|conductual|practica", "star_hint": "Cómo responder con un ejemplo real del candidato (S/T/A/R)" }
  ],
  "gaps": ["Honestos: temas probables donde el candidato debe prepararse o tener un bridge"],
  "questions_to_ask": ["2-3 preguntas inteligentes que el candidato debería hacer al entrevistador"]
}
Sin markdown ni explicaciones. Solo el JSON.`;

  const prompt = `PUESTO: ${application.job_title} @ ${application.company_name}
DESCRIPCIÓN DE LA OFERTA:
${(application.job_description || '(no disponible)').slice(0, 3000)}

CARTA DE PRESENTACIÓN ENVIADA:
${(application.cover_letter || '(no disponible)').slice(0, 1200)}

CV DEL CANDIDATO (skills y experiencia reales):
${JSON.stringify({ skills, experience })}

Genera el pack de preparación.`;

  return await safeGenerateJson({ prompt, systemPrompt, apiConfig, fallbackApiConfig });
}
