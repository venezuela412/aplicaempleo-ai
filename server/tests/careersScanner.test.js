// server/tests/careersScanner.test.js — Verifica el Escáner Universal /careers (Ashby fal.ai)
// y las reglas de veracidad para autorización laboral en EE.UU., umbral de años y motivación sin AI slop.
import assert from 'node:assert/strict';
import { scanCareersUrl } from '../sources.js';
import { resolveDeterministicAnswer } from '../answers.js';

console.log('🧪 Iniciando tests de escáner /careers y respuestas Ashby veraces...');

const PROFILE_ES = {
  full_name: 'Alex Rivera',
  email: 'candidate@example.com',
  phone: '+34 600 000 000',
  location: 'Madrid, Spain',
  linkedin_url: 'https://linkedin.com/in/alex-rivera-demo/',
  github_url: 'https://github.com/example-builder',
  website: 'https://portfolio.example.com',
  work_authorization: 'Sí',
  experience: JSON.stringify([{ position: 'Growth & AI Marketing Lead', company: 'WEEX', period: 'Feb 2014 – Present' }])
};

// 1) Veracidad en preguntas Ashby de EE.UU. y umbral de experiencia
{
  const usAuth = resolveDeterministicAnswer({
    label: 'Are you legally authorized to work in the United States?',
    options: ['Yes', 'No'],
    profile: PROFILE_ES
  });
  assert.equal(usAuth.matched, true);
  assert.equal(usAuth.value, 'No', 'Candidato en Madrid sin permiso US debe responder No a autorización legal en EE.UU.');
  assert.equal(usAuth.optionIndex, 1);

  const usVisa = resolveDeterministicAnswer({
    label: 'Do you now or in the future require visa sponsorship to work in the United States?',
    options: ['Yes', 'No'],
    profile: PROFILE_ES
  });
  assert.equal(usVisa.matched, true);
  assert.equal(usVisa.value, 'Yes', 'Candidato en Madrid sin permiso US debe responder Yes a patrocinio de visa US');
  assert.equal(usVisa.optionIndex, 0);

  const yrs5 = resolveDeterministicAnswer({
    label: 'Do you have 5 or more years of relevant professional experience?',
    options: ['Yes', 'No'],
    profile: PROFILE_ES
  });
  assert.equal(yrs5.matched, true);
  assert.equal(yrs5.value, 'Yes', 'Candidato con 12+ años debe responder Yes a 5+ años');
  assert.equal(yrs5.optionIndex, 0);

  const whyFal = resolveDeterministicAnswer({
    label: 'Why are you interested in working at fal?',
    profile: PROFILE_ES,
    company: 'fal',
    jobTitle: 'Growth Marketer'
  });
  assert.equal(whyFal.matched, true);
  assert.ok(/TheOne|UncerAI/i.test(whyFal.value), 'La motivación para fal debe citar proyectos reales (TheOne/UncerAI)');
  assert.ok(!/delve|thrilled to express|passionate synergy/i.test(whyFal.value), '0% AI slop en motivación');

  const ptLang = resolveDeterministicAnswer({
    label: 'Qual seu nível de fluência na língua inglesa?',
    options: ['Básico', 'Intermediário', 'Avançado / Fluente'],
    profile: PROFILE_ES
  });
  assert.equal(ptLang.optionIndex, 2, 'Fluidez en inglés en portugués debe elegir Avançado / Fluente y nunca Básico');

  console.log('  ✅ Reglas de veracidad US/Ashby/fal/PT verificadas.');
}

// 2) Escáner universal /careers contra https://fal.ai/careers (sección Marketing)
{
  const scan = await scanCareersUrl('https://fal.ai/careers', { department: 'Marketing' });
  assert.equal(scan.ats, 'ashby', 'fal.ai/careers debe autodetectarse como Ashby');
  assert.equal(scan.slug, 'fal-ai', 'Slug detectado debe ser fal-ai');
  assert.ok(scan.matchedCount >= 1, `Debe descubrir vacantes de Marketing en fal.ai (encontradas: ${scan.matchedCount})`);
  assert.ok(scan.jobs.every((j) => /jobs\.ashbyhq\.com\/fal-ai\//i.test(j.applyUrl)), 'Todas las vacantes deben tener applyUrl directa a Ashby');
  console.log(`  ✅ Escáner /careers en vivo: fal.ai (${scan.ats}/${scan.slug}) → ${scan.matchedCount} vacantes Marketing de ${scan.totalFound} totales.`);
}

console.log('🎉 careersScanner.test.js pasó con éxito.');
process.exit(0);
