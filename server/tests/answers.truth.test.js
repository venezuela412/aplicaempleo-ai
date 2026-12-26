// server/tests/answers.truth.test.js — Tests de veracidad determinista, elegibilidad de ofertas y cartas bilingües.
import assert from 'node:assert/strict';
import { resolveDeterministicAnswer } from '../answers.js';
import { isJobEligible, filterJobs } from '../sources.js';
import { JobApplierAgent } from '../agent.js';

const MOCK_PROFILE = {
  full_name: 'Alex Rivera',
  email: 'candidate@example.com',
  phone: '+34 600 000 000',
  location: 'Madrid, Spain',
  linkedin_url: 'https://www.linkedin.com/in/alex-rivera-demo',
  website: 'https://candidate.example.com',
  summary: 'Social Media, Community & Content Marketing Specialist with 12+ years of experience driving organic growth and Web3 community engagement.',
  skills: JSON.stringify(['Social Media', 'Community Management', 'Content Marketing', 'Copywriting', 'Web3', 'Crypto']),
  experience: JSON.stringify([
    {
      position: 'Web3 Ambassador & Crypto Advertiser',
      company: 'DeFi & Web3 Advisory (Independent Consultant)',
      period: 'Feb 2014 – Present',
      highlights: ['Drove +1,500% channel growth and managed multi-platform campaigns across X, YouTube, Discord, and Telegram.']
    }
  ]),
  languages: JSON.stringify([
    { language: 'Español', level: 'Nativo' },
    { language: 'Inglés', level: 'Avanzado' }
  ])
};

console.log('🧪 Iniciando tests de veracidad determinista y elegibilidad (answers.truth.test.js)...');

// 1. Veracidad de respuestas en preguntas filtro (knockout questions)
{
  const rUsCan = resolveDeterministicAnswer({
    label: 'Are you located in the US or Canada?*',
    options: ['Yes', 'No'],
    profile: MOCK_PROFILE
  });
  assert.equal(rUsCan?.optionIndex, 1, 'Residencia en US/Canadá debe responder No (índice 1) para candidato en España');

  const rBerlin = resolveDeterministicAnswer({
    label: 'Do you currently live in or near Berlin, or are you willing to relocate there for this hybrid role?*',
    options: ['Yes', 'No'],
    profile: MOCK_PROFILE
  });
  assert.equal(rBerlin?.optionIndex, 1, 'Residencia presencial en Berlín debe responder No (índice 1)');

  const rSpain = resolveDeterministicAnswer({
    label: 'Are you currently based in Spain or the European Union?',
    options: ['Yes', 'No'],
    profile: MOCK_PROFILE
  });
  assert.equal(rSpain?.optionIndex, 0, 'Residencia en España/UE debe responder Yes (índice 0)');

  const rVisaExp = resolveDeterministicAnswer({
    label: 'If you are currently on a temporary work Visa, when does your Visa expire?',
    options: [],
    profile: MOCK_PROFILE
  });
  assert.equal(rVisaExp?.value, 'N/A', 'Caducidad de visado temporal debe responder N/A');

  const rSponsorship = resolveDeterministicAnswer({
    label: 'Will you now or in the future require visa sponsorship for employment?',
    options: ['Yes', 'No'],
    profile: MOCK_PROFILE
  });
  assert.equal(rSponsorship?.optionIndex, 1, 'Patrocinio de visado debe responder No (índice 1)');

  const rConflict = resolveDeterministicAnswer({
    label: 'Are you a Senior Official, or a close relative / have a close personal relationship with a Senior Official of a government entity?',
    options: ['Yes, I am or have a close relationship', 'No, I am not and do not have such a relationship'],
    profile: MOCK_PROFILE
  });
  assert.equal(rConflict?.optionIndex, 1, 'Conflicto de interés gubernamental debe responder No (índice 1)');

  const rPrevEmp = resolveDeterministicAnswer({
    label: 'Have you previously been employed by Coinbase (including via agency or as a contractor)?*',
    options: ['Yes', 'No'],
    profile: MOCK_PROFILE
  });
  assert.equal(rPrevEmp?.optionIndex, 1, 'Empleo previo en la empresa debe responder No (índice 1)');

  const rAi = resolveDeterministicAnswer({
    label: 'How do you currently use AI tools in your day-to-day work?*',
    options: [
      'I am opposed to using AI tools',
      'I do not use AI tools',
      'I occasionally experiment with AI tools',
      'I regularly use AI tools to accelerate my workflow'
    ],
    profile: MOCK_PROFILE
  });
  assert.equal(rAi?.optionIndex, 3, 'Uso de IA debe elegir la opción positiva de uso frecuente (índice 3) y nunca la negativa');

  const rEng = resolveDeterministicAnswer({
    label: 'What is your English proficiency level?*',
    options: ['None', 'Basic', 'Conversational', 'Fluent / Full Professional', 'Native'],
    profile: MOCK_PROFILE
  });
  assert.equal(rEng?.optionIndex, 3, 'Nivel de inglés debe elegir Fluent / Full Professional (índice 3)');

  const rPhoneCode = resolveDeterministicAnswer({
    label: 'Country Phone Code*',
    options: ['BRA (+55)', 'USA (+1)', 'ESP (+34)', 'GBR (+44)'],
    profile: MOCK_PROFILE
  });
  assert.equal(rPhoneCode?.optionIndex, 2, 'Prefijo telefónico debe elegir ESP (+34) (índice 2)');

  console.log('  ✅ 10/10 reglas deterministas de elegibilidad y veracidad verificadas.');
}

// 2. Filtro duro de elegibilidad de ofertas (isJobEligible / filterJobs)
{
  const userKeywords = ['social media', 'community manager', 'marketing', 'content', 'growth', 'crypto', 'web3'];

  const ineligibleTitles = [
    'Java Developer',
    'Senior Software Engineer, Consumer Crypto',
    'Data Scientist (Analytics)',
    'Data Science Consultant (Media Mixed Modeling)',
    'Staff Machine Learning Engineer, Growth',
    'SMB Account Executive, Growth',
    'Performance Marketing Working Student',
    'Estágio em Social Media e Criação',
    'Growth Marketing Specialist (UAE Nationals)',
    'Social Media Manager (Dutch speaking)',
    'Content Marketing Specialist – German Speaker',
    'Customer Engagement & Content Specialist - Danish market',
    'Social Media Manager Jr. - Industria Farmacéutica',
    'Marketing Product Manager (m/w/d)',
    'Analista de Mídias Sociais Pleno — São Paulo (Híbrido)',
    'Community Manager — Türkiye',
    'Content Marketing Manager (all genders) — Berlin (Deutsch C1)'
  ];

  for (const title of ineligibleTitles) {
    assert.equal(
      isJobEligible({ title }, userKeywords, MOCK_PROFILE, 'Remoto, España, Madrid, Europa'),
      false,
      `La oferta inelegible "${title}" debe ser rechazada por isJobEligible`
    );
  }

  const eligibleTitles = [
    'Social Media Manager',
    'Senior Community Manager (Web3 & Crypto)',
    'Growth Marketing Manager',
    'Content Marketing Strategist',
    'Brand & Communications Manager',
    'Product Marketing Manager (Remote)'
  ];

  for (const title of eligibleTitles) {
    assert.equal(
      isJobEligible({ title }, userKeywords, MOCK_PROFILE, 'Remoto, España, Madrid, Europa'),
      true,
      `La oferta elegible "${title}" debe ser aceptada por isJobEligible`
    );
  }

  const filtered = filterJobs(
    [
      ...ineligibleTitles.map((title, i) => ({ title, company: `BadCo_${i}`, location: 'Remote', remote: true, source: 'LinkedIn' })),
      ...eligibleTitles.map((title, i) => ({ title, company: `GoodCo_${i}`, location: 'Remote', remote: true, source: 'LinkedIn' }))
    ],
    { keywords: userKeywords, locations: ['remote', 'spain'], userProfile: MOCK_PROFILE }
  );

  assert.equal(filtered.length, eligibleTitles.length, 'filterJobs debe conservar exactamente las 6 ofertas elegibles y descartar las 17 inelegibles');
  console.log('  ✅ Filtro de rol/idioma/nacionalidad/becas/junior/PM/ubicación verificado (17 rechazadas, 6 aceptadas).');
}

// 3. Carta de presentación bilingüe según el idioma de la vacante
{
  const agent = new JobApplierAgent({}, () => {}, {});
  const enLetter = agent._fallbackCoverLetter(
    MOCK_PROFILE,
    'Kraken',
    'Social Media Manager',
    'We are looking for a Social Media Manager to lead our global channels and community engagement.'
  );
  assert.ok(/Dear Kraken Team/i.test(enLetter), 'Oferta en inglés debe generar carta en inglés ("Dear Kraken Team")');
  assert.ok(!/Hola equipo/i.test(enLetter), 'Oferta en inglés no debe incluir saludo en español');

  const esLetter = agent._fallbackCoverLetter(
    MOCK_PROFILE,
    'Agencia Madrid',
    'Responsable de Redes Sociales y Comunidad',
    'Buscamos un especialista en redes sociales y creación de contenido para gestionar nuestras cuentas y campañas.'
  );
  assert.ok(/Hola equipo de Agencia Madrid/i.test(esLetter), 'Oferta en español debe generar carta en español');
  console.log('  ✅ Cartas de respaldo bilingües (EN/ES) verificadas.');
}

console.log('🎉 answers.truth.test.js pasó con éxito.');
