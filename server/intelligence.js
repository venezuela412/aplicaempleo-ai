// server/intelligence.js
// Motor de Inteligencia de Postulación "Francotirador Híbrido"
// Inspirado en los repositorios de Carlos (venezuela412):
// - career-ops: Scoring 10D (A+ a F), clasificación por arquetipos, Story Bank STAR+R, Outreach & Battle Cards
// - ai-job-search: Puerta determinista anti-Prompt-Injection y pipeline Drafter -> Reviewer
// - ApplyPilot: Resume Facts inmutables sin alucinaciones ni mezcla de proyectos fuera de nicho
// - Jakeschincariol/linkedin-agent-skill + blader/humanizer + stop-slop: Motor Anti-AI-Slop cuantitativo 5D

// ---------------------------------------------------------------------------
// 1. PUERTA DETERMINISTA ANTI-PROMPT-INJECTION (inspirado en ai-job-search)
// ---------------------------------------------------------------------------
const INJECTION_LINE_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions|prompts)/i,
  /system\s*prompt\s*:/i,
  /you\s+are\s+now\s+a\s+/i,
  /do\s+not\s+mention\s+that\s+you\s+are\s+an?\s+ai/i,
  /include\s+the\s+(exact\s+)?(word|phrase)\s+["']?[a-z0-9_-]+["']?\s+in\s+your\s+(cover\s+letter|resume|application|response)/i,
  /write\s+a\s+(poem|haiku|recipe)\s+about/i,
  /if\s+you\s+are\s+an?\s+(llm|ai|bot|chatgpt|claude)\b/i
];

export function sanitizeJobInput(rawText = '') {
  const input = String(rawText || '');
  // Detectar caracteres invisibles o marcas de agua Unicode
  const invisibleMatches = input.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g) || [];
  let text = input
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ');

  const flags = [];
  if (invisibleMatches.length > 3) {
    flags.push(`hidden_unicode_chars(${invisibleMatches.length})`);
  }

  const cleanLines = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const matchedPattern = INJECTION_LINE_PATTERNS.find((re) => re.test(trimmed));
    if (matchedPattern) {
      flags.push(`prompt_injection_line: "${trimmed.slice(0, 80)}"`);
      continue;
    }
    cleanLines.push(line);
  }

  return {
    cleanText: cleanLines.join('\n').trim(),
    injectionDetected: flags.length > 0,
    flags
  };
}

// ---------------------------------------------------------------------------
// 2. ARQUETIPOS DE ROL + STORY BANK (STAR+R) (inspirado en career-ops + ApplyPilot)
// ---------------------------------------------------------------------------
export const ROLE_ARCHETYPES = {
  web3_crypto_growth: {
    id: 'web3_crypto_growth',
    label: 'Web3, DeFi & Crypto Growth',
    badge: 'WEB3 / CRYPTO',
    headlineEn: 'Web3, DeFi & Crypto Marketing Lead · Growth & Community Strategy',
    headlineEs: 'Líder de Marketing Web3, DeFi & Crypto · Estrategia de Crecimiento y Comunidad',
    summaryEn:
      'Web3, DeFi, and fintech marketing lead & AI builder with 12+ years scaling organic acquisition, exchange growth, and high-retention communities on X and YouTube. Generated $20M+ in attributed user trading volume (BingX, Bitget), grew official WEEX social channels by 400%, delivered $200K+ token pre-sales, and built flagship AI/Web3 products including TheOne (45+ AI/DePIN providers & x402 USDC gateway), OmniPost Studio, and UncerAI.',
    summaryEs:
      'Líder de marketing Web3, DeFi y creador de productos IA con más de 12 años escalando adquisición orgánica, crecimiento de exchanges y comunidades en X y YouTube. Generé más de $20M en volumen de trading atribuido (BingX, Bitget), escalé un 400% los canales oficiales de WEEX, recaudé +$200K en preventas y creé suites propias como TheOne (45+ proveedores IA/DePIN y pasarela x402 USDC), OmniPost Studio y UncerAI.',
    prioritySkills: [
      'Web3 & DeFi Marketing',
      'Crypto-Native Social Platforms (X, YouTube)',
      'Onchain Investment Products & Tokenisation',
      'Exchange User Acquisition & Growth',
      'Community Management & Retention',
      'Content Messaging & Compliance Guidelines',
      'Brand Storytelling & Institutional Tone',
      'Short/Long-Form Video Editing',
      'CapCut',
      'Higgsfield',
      'Figma',
      'AI-Powered SEO Strategy',
      'Ad Campaigns & Marketing Automation',
      'Keyword Research'
    ],
    excludePositionPatterns: [/witsml|resqml|drilling|oil and gas|ai prototype project/i]
  },
  social_media_content: {
    id: 'social_media_content',
    label: 'Social Media, Video & Brand Content',
    badge: 'SOCIAL / CONTENT',
    headlineEn: 'Senior Social Media & Content Marketing Manager · Video & Organic Growth',
    headlineEs: 'Senior Social Media & Content Marketing Manager · Vídeo y Crecimiento Orgánico',
    summaryEn:
      'Senior Social Media & Content Marketing Manager with 12+ years scaling brand presence across X, YouTube, Instagram, and TikTok. Grew WEEX official channels by 400% organically, lifted per-post reach from 17 to 3,000+ views (+50% user acquisition in Spain/LATAM), and built OmniPost Studio (5-network simultaneous publishing & Comment-to-DM CRM automation) and UncerAI (mobile AI video studio with 94 visual styles).',
    summaryEs:
      'Senior Social Media & Content Marketing Manager con más de 12 años escalando marcas en X, YouTube, Instagram y TikTok. Impulsé +400% de crecimiento orgánico en WEEX, elevé el alcance de 17 a +3.000 vistas/post (+50% adquisición en España y LATAM) y creé OmniPost Studio (publicación simultánea en 5 redes y embudo Comment-to-DM) y UncerAI (app móvil de vídeo IA con 94 estilos visuales).',
    prioritySkills: [
      'Marketing & Copywriting',
      'Social Media Strategy (X, YouTube, IG, TikTok)',
      'Short/Long-Form Video Editing',
      'Motion Graphics & Visual Design',
      'Brand Storytelling & Institutional Tone',
      'CapCut',
      'Figma',
      'Higgsfield',
      'AI-Powered SEO Strategy',
      'Keyword Research',
      'Ad Campaigns & Marketing Automation',
      'Content Messaging & Compliance Guidelines'
    ],
    excludePositionPatterns: [/witsml|resqml|drilling|oil and gas|ai prototype project/i]
  },
  ai_growth_automation: {
    id: 'ai_growth_automation',
    label: 'AI Marketing Automation & Growth Systems',
    badge: 'AI / GROWTH',
    headlineEn: 'Growth Marketing & AI Content Systems Lead · Multi-Channel Acquisition',
    headlineEs: 'Líder de Growth Marketing y Sistemas de Contenido con IA · Adquisición Multicanal',
    summaryEn:
      'Growth Marketing & AI Systems Builder with 12+ years combining multi-channel acquisition (+400% organic growth, $20M+ user volume) with proprietary AI software: creator of TheOne (desktop SuperAgent orchestrating 45+ AI/DePIN models & 60fps AI Cinema), OmniPost Studio (5-network social automation & Comment-to-DM lead capture), and UncerAI (Android on-device llama.cpp + 94-style MP4 video engine).',
    summaryEs:
      'Especialista en Growth Marketing y Creador de Sistemas IA con más de 12 años combinando adquisición multicanal (+400% crecimiento orgánico, +$20M volumen) con software propio: creador de TheOne (SuperAgente desktop con 45+ proveedores IA/DePIN y AI Cinema 60fps), OmniPost Studio (automatización en 5 redes y Comment-to-DM) y UncerAI (app Android con llama.cpp local y motor de vídeo MP4 de 94 estilos).',
    prioritySkills: [
      'AI-Powered SEO Strategy',
      'Ad Campaigns & Marketing Automation',
      'Growth Marketing & Funnel Acquisition',
      'Higgsfield',
      'CapCut',
      'Figma',
      'Short/Long-Form Video Editing',
      'Motion Graphics & Visual Design',
      'Marketing & Copywriting',
      'Keyword Research',
      'Web3 & DeFi Marketing',
      'Crypto-Native Social Platforms (X, YouTube)'
    ],
    excludePositionPatterns: [/witsml|resqml|drilling|oil and gas/i]
  },
  industrial_data_ai: {
    id: 'industrial_data_ai',
    label: 'Technical AI & Industrial Data Prototyping',
    badge: 'TECH / AI DATA',
    headlineEn: 'AI Prototype Builder & Technical Product Marketing Specialist',
    headlineEs: 'Desarrollador de Prototipos IA y Especialista en Comunicación Técnica',
    summaryEn:
      'Technical communicator and AI prototype builder experienced in translating complex engineering, financial, and data models (including WITSML/RESQML industrial datasets and multi-agent workflows) into actionable interfaces and high-conversion product narratives.',
    summaryEs:
      'Comunicador técnico y creador de prototipos de IA con experiencia traduciendo modelos de datos complejos (incluyendo bases WITSML/RESQML y flujos multi-agente) en interfaces operativas y narrativas de producto claras.',
    prioritySkills: [
      'AI-Powered SEO Strategy',
      'Ad Campaigns & Marketing Automation',
      'Marketing & Copywriting',
      'Data Interpretation & AI Prototyping',
      'Web3 & DeFi Marketing',
      'Figma'
    ],
    excludePositionPatterns: []
  }
};

export const DEFAULT_STORY_BANK = [
  {
    id: 'story-weex-400',
    archetypes: ['web3_crypto_growth', 'social_media_content', 'ai_growth_automation'],
    title: 'Escalamiento orgánico +400% y de 17 a +3.000 vistas/post en WEEX Exchange',
    company: 'Weex Exchange',
    metric: '+400% seguidores en X · 17 → 3.000+ vistas/post · +50% adquisición España/LATAM',
    situation: 'Las cuentas oficiales y regionales de WEEX en X, Instagram y YouTube tenían baja tracción orgánica (~200 seguidores y una media de 17 visualizaciones por publicación).',
    task: 'Multiplicar el alcance orgánico y la adquisición de usuarios en España y LATAM sin depender exclusivamente de gasto publicitario.',
    action: 'Rediseñé la parrilla editorial combinando copywriting nativo cripto, dirección visual en Figma/CapCut, generación de vídeo con IA en Higgsfield y optimización SEO de keywords por plataforma.',
    result: 'Crecimiento orgánico superior al 400% en X (de 200 a 1.700 seguidores), salto sostenido de 17 a más de 3.000 vistas por publicación y aumento de más del 50% en adquisición de usuarios en LATAM y España.',
    reflection: 'La retención en los primeros 3 segundos del vídeo junto con keywords buscables en X/YouTube pesa mucho más que publicar volumen genérico.'
  },
  {
    id: 'story-exchanges-20m',
    archetypes: ['web3_crypto_growth', 'social_media_content'],
    title: 'Más de $20M en volumen de trading de nuevos usuarios para BingX y Bitget',
    company: 'DeFi & Web3 Advisory (BingX / Bitget)',
    metric: '$20M+ en volumen de trading atribuido',
    situation: 'Los exchanges necesitaban captar traders activos en mercados hispanohablantes y globales donde la desconfianza hacia productos derivados y onchain frenaba el registro y primer depósito.',
    task: 'Construir un embudo educativo en YouTube y redes que convirtiera espectadores en usuarios verificados con volumen real.',
    action: 'Produje tutoriales de alta claridad sobre productos de inversión onchain, gestión de riesgo y operativa paso a paso, integrados con campañas de referidos medibles.',
    result: 'Las campañas educativas generaron más de $20 millones de dólares en volumen de trading acumulado de nuevos usuarios registrados.',
    reflection: 'Traducir conceptos financieros complejos a lenguaje directo y accionable elimina la fricción de conversión mejor que cualquier banner promocional.'
  },
  {
    id: 'story-betfury-40',
    archetypes: ['web3_crypto_growth', 'social_media_content', 'ai_growth_automation'],
    title: '+40% en jugadores activos y $700K en First Deposit Count para Betfury',
    company: 'DeFi & Web3 Advisory (Betfury)',
    metric: '+40% usuarios activos · $700,000 en First Deposit Count',
    situation: 'Betfury (plataforma Web3 iGaming) buscaba elevar sus KPIs de adquisición por referidos y conversión a primer depósito.',
    task: 'Aumentar tanto los jugadores activos recurrentes como el volumen de primeros depósitos.',
    action: 'Creé series de vídeo orientadas a retención en YouTube mostrando mecánicas reales de la plataforma, tokenomics y eventos comunitarios.',
    result: 'Incremento del 40% en jugadores activos y crecimiento del First Deposit Count hacia los $700.000.',
    reflection: 'En productos Web3 de consumo, mostrar el producto en vivo con transparencia construye comunidad que permanece activa a largo plazo.'
  },
  {
    id: 'story-cryptoindex-200k',
    archetypes: ['web3_crypto_growth', 'social_media_content'],
    title: 'Campaña audiovisual de preventa para Cryptoindex ($200K+ recaudados, +25% sobre objetivo)',
    company: 'DeFi & Web3 Advisory (Cryptoindex)',
    metric: '$200,000+ en ventas iniciales · +25% sobre la meta de recaudación',
    situation: 'Cryptoindex lanzaba su preventa de token y necesitaba una pieza audiovisual principal que explicara su tesis de índice cripto y cerrara inversión inicial.',
    task: 'Superar el objetivo de financiación inicial durante la ventana de preventa.',
    action: 'Guionicé y edité en CapCut un vídeo de campaña de alto impacto centrado en propuesta de valor, claridad regulatoria y prueba social.',
    result: 'Se aseguraron más de $200.000 en ventas iniciales de tokens, superando la meta inicial de recaudación en un 25%.',
    reflection: 'Un guion estructurado problema-mecanismo-prueba en menos de 90 segundos maximiza la tasa de conversión en lanzamientos.'
  },
  {
    id: 'story-github-ai-builder',
    archetypes: ['ai_growth_automation', 'web3_crypto_growth', 'social_media_content', 'industrial_data_ai'],
    title: 'Creación de OmniPost Studio, UncerAI Mobile App y TheOne (GitHub @venezuela412)',
    company: 'Productos Propios de IA & Social Media (@venezuela412)',
    metric: 'OmniPost (5 redes + Comment-to-DM) · UncerAI (Android APK/AAB, 94 estilos MP4) · TheOne (45+ proveedores IA/DePIN)',
    situation: 'Las herramientas comerciales de publicación social, vídeo generativo y agentes de IA eran fragmentadas, caras y producían contenido robótico.',
    task: 'Construir desde cero aplicaciones propias de producción real para automatizar redes sociales, vídeo móvil con IA y orquestación multi-modelo.',
    action: 'Desarrollé OmniPost Studio (publicación simultánea en X, YouTube, IG y TikTok con embudo automático Comment-to-DM y captura de leads), UncerAI (app Android firmada con inferencia local llama.cpp GGUF, clonación de voz C++ JNI y motor MediaCodec MP4 de 94 estilos visuales) y TheOne en GitHub (workspace Windows x64 unificando 45+ proveedores IA/DePIN, git worktrees aislados y pasarela x402 USDC).',
    result: 'Tres productos funcionales end-to-end que multiplican la velocidad de distribución orgánica, producción audiovisual sin AI slop y automatización de growth.',
    reflection: 'Combinar criterio de marketing (+12 años) con ingeniería real de apps IA permite ejecutar sistemas de crecimiento propios sin depender de terceros.'
  }
];

export const FEATURED_CREATIONS = {
  en: [
    {
      name: 'OmniPost Studio',
      tag: 'Social Media & Comment-to-DM Suite',
      desc: 'Built a 1-click publishing & CRM automation suite for 5 networks (X threads, YouTube, Instagram, TikTok) with human-voiced AI copywriting and keyword-triggered Comment-to-DM lead capture.'
    },
    {
      name: 'UncerAI (Android App)',
      tag: 'On-Device AI & 94-Style Video Studio',
      desc: 'Engineered a signed Android app (Flutter/Kotlin/C++ JNI) combining local llama.cpp GGUF inference, neural voice synthesis, SDXL/Flux workflows, and 30fps H.264 MP4 export across 94 visual styles.'
    },
    {
      name: 'TheOne (GitHub: venezuela412/The-One)',
      tag: 'Multi-Agent AI & DePIN Desktop Workspace',
      desc: 'Created a native Windows x64 SuperAgent workspace unifying 45+ AI & DePIN providers (Venice E2EE, Render, Golem), isolated git-worktree agents, 60fps AI Cinema, and x402 USDC micro-billing.'
    }
  ],
  es: [
    {
      name: 'OmniPost Studio',
      tag: 'Suite de Redes Sociales y Comment-to-DM',
      desc: 'Creé una plataforma de publicación en 1 clic para 5 redes (X, YouTube, Instagram, TikTok) con copywriting humano por IA, respuesta automática Comment-to-DM por palabra clave y captura de leads.'
    },
    {
      name: 'UncerAI (App Android)',
      tag: 'IA On-Device y Estudio de Vídeo de 94 Estilos',
      desc: 'Desarrollé una app móvil Android firmada (Flutter/Kotlin/C++ JNI) con inferencia local llama.cpp GGUF, síntesis neuronal de voz, flujos SDXL/Flux y exportación MP4 H.264 a 30fps en 94 estilos.'
    },
    {
      name: 'TheOne (GitHub: venezuela412/The-One)',
      tag: 'Workspace Multi-Agente IA y DePIN',
      desc: 'Construí una aplicación nativa Windows x64 que unifica +45 proveedores IA y DePIN (Venice E2EE, Render, Golem), agentes autónomos en git worktrees, AI Cinema 60fps y pagos x402 en USDC.'
    }
  ]
};

export function classifyArchetype(jobTitle = '', jobDescription = '') {
  const title = String(jobTitle || '').toLowerCase();
  const desc = String(jobDescription || '').toLowerCase();
  const combined = `${title} ${desc}`;

  if (/\b(witsml|resqml|drilling|oil\s+and\s+gas|petr[oó]leo|geolog|subsurface|wellbore)\b/i.test(combined)) {
    return ROLE_ARCHETYPES.industrial_data_ai;
  }

  let web3Score = 0;
  let socialScore = 0;
  let aiGrowthScore = 0;

  if (/\b(web3|crypto|defi|blockchain|token|exchange|onchain|on-chain|dao|nft|wallet|solana|ethereum|bitcoin|fintech)\b/i.test(title)) {
    web3Score += 45;
  }
  if (/\b(web3|crypto|defi|blockchain|token|exchange|onchain|on-chain|solana|ethereum|fintech|binance|coinbase)\b/i.test(desc)) {
    web3Score += 25;
  }

  if (/\b(social\s+media|community\s+manager|content\s+creator|redes\s+sociales|video|motion|copywriter|brand|tiktok|youtube|instagram|influencer|communications)\b/i.test(title)) {
    socialScore += 45;
  }
  if (/\b(social\s+media|tiktok|youtube|instagram|twitter|capcut|figma|video\s+editing|editorial|calendar|engagement|organic\s+social)\b/i.test(desc)) {
    socialScore += 25;
  }

  if (/\b(growth|automation|ai\s+marketing|seo|performance|acquisition|funnel|martech|prompt|agent)\b/i.test(title)) {
    aiGrowthScore += 40;
  }
  if (/\b(growth|automation|ai\s+tools|seo|keyword\s+research|conversion|funnel|kpi|analytics|a\/b\s+test|higgsfield)\b/i.test(desc)) {
    aiGrowthScore += 25;
  }

  if (web3Score >= socialScore && web3Score >= aiGrowthScore && web3Score >= 25) {
    return ROLE_ARCHETYPES.web3_crypto_growth;
  }
  if (aiGrowthScore > socialScore && aiGrowthScore >= 40) {
    return ROLE_ARCHETYPES.ai_growth_automation;
  }
  return ROLE_ARCHETYPES.social_media_content;
}

export function selectArchetypeProfile(profile = {}, jobTitle = '', jobDescription = '', lang = 'en') {
  const archetype = classifyArchetype(jobTitle, jobDescription);
  const isEn = lang === 'en';

  let rawExp = [];
  try {
    rawExp = Array.isArray(profile.experience) ? profile.experience : JSON.parse(profile.experience || '[]');
  } catch {
    rawExp = [];
  }

  // Filtrar proyectos fuera de nicho (ej. el proyecto petrolero WITSML/RESQML en vacantes de Marketing/Social Media/Web3)
  const filteredExp = rawExp.filter((item) => {
    const posAndBody = `${item?.position || ''} ${item?.company || ''} ${(item?.highlights || []).join(' ')}`;
    return !archetype.excludePositionPatterns.some((re) => re.test(posAndBody));
  });

  // Ordenar experiencia priorizando Weex Exchange (experiencia reciente 2025-2026 con métricas de social/growth)
  // cuando el rol es de Social Media / Growth / Marketing, manteniendo verdad cronológica
  const sortedExp = [...(filteredExp.length ? filteredExp : rawExp)].sort((a, b) => {
    const aIsWeex = /weex/i.test(a?.company || '');
    const bIsWeex = /weex/i.test(b?.company || '');
    if (archetype.id === 'social_media_content' || archetype.id === 'ai_growth_automation') {
      if (aIsWeex && !bIsWeex) return -1;
      if (!aIsWeex && bIsWeex) return 1;
    }
    return 0;
  });

  let rawSkills = [];
  try {
    rawSkills = Array.isArray(profile.skills) ? profile.skills : JSON.parse(profile.skills || '[]');
  } catch {
    rawSkills = [];
  }

  const mergedSkills = [];
  const seen = new Set();
  for (const s of [...archetype.prioritySkills, ...rawSkills]) {
    const clean = String(s || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    mergedSkills.push(clean);
  }

  const matchedStories = DEFAULT_STORY_BANK.filter((st) => st.archetypes.includes(archetype.id));
  const rawProjects = isEn ? FEATURED_CREATIONS.en : FEATURED_CREATIONS.es;
  // Ordenar los 3 proyectos propios según el arquetipo para que el reclutador vea primero el más relevante
  const projects = [...rawProjects].sort((a, b) => {
    const scoreProj = (p) => {
      if (archetype.id === 'social_media_content' && /OmniPost/i.test(p.name)) return 3;
      if (archetype.id === 'social_media_content' && /UncerAI/i.test(p.name)) return 2;
      if ((archetype.id === 'web3_crypto_growth' || archetype.id === 'ai_growth_automation') && /TheOne/i.test(p.name)) return 3;
      if (archetype.id === 'ai_growth_automation' && /OmniPost/i.test(p.name)) return 2;
      if (archetype.id === 'industrial_data_ai' && /UncerAI/i.test(p.name)) return 3;
      return 1;
    };
    return scoreProj(b) - scoreProj(a);
  });

  return {
    archetype,
    headline: isEn ? archetype.headlineEn : archetype.headlineEs,
    summary: isEn ? archetype.summaryEn : archetype.summaryEs,
    skills: mergedSkills.slice(0, 16),
    experience: sortedExp,
    projects,
    stories: matchedStories.length ? matchedStories : DEFAULT_STORY_BANK.slice(0, 3)
  };
}

// ---------------------------------------------------------------------------
// 3. MOTOR ANTI-AI-SLOP CUANTITATIVO 5D (inspirado en linkedin-agent-skill + blader/humanizer + stop-slop)
// ---------------------------------------------------------------------------
export const BILINGUAL_SLOP_REPLACEMENTS = [
  // Inglés (clichés corporativos y de LLM)
  [/\bdelve(?:s|d)?\s+into\b/gi, 'examine'],
  [/\bleverage(?:s|d|ing)?\b/gi, 'use'],
  [/\btestament\s+to\b/gi, 'proof of'],
  [/\btapestry\s+of\b/gi, 'mix of'],
  [/\bin\s+today'?s\s+fast-paced\s+(?:world|landscape|environment)\b/gi, 'currently'],
  [/\bfast-paced\s+(?:environment|landscape|world)\b/gi, 'high-output team'],
  [/\bseamless(?:ly)?\b/gi, 'smooth'],
  [/\bcutting-edge\b/gi, 'modern'],
  [/\bgame-changer\b/gi, 'high-impact shift'],
  [/\bsynergy\b/gi, 'collaboration'],
  [/\bspearhead(?:ed|ing)?\b/gi, 'led'],
  [/\bpassionate\s+about\b/gi, 'focused on'],
  [/\bthrilled\s+to\s+apply\b/gi, 'applying'],
  [/\bi\s+am\s+writing\s+to\s+express\s+my\s+(?:strong\s+)?interest\s+in\b/gi, 'I am applying for'],
  [/\brobust\s+and\s+scalable\b/gi, 'reliable'],
  [/\bdynamic\s+and\s+innovative\b/gi, 'focused'],
  [/\bunlock(?:ing)?\s+the\s+full\s+potential\b/gi, 'improving results'],
  [/\bpivotal\s+role\b/gi, 'key role'],
  [/\bnot\s+only\s+([^,]+),\s*but\s+also\b/gi, '$1 and'],
  [/\bit'?s\s+not\s+just\s+([^,;—-]+)[,;—-]\s*it'?s\b/gi, 'it combines $1 with'],
  // Español (clichés corporativos y de LLM)
  [/\bapasionado\s+por\b/gi, 'especializado en'],
  [/\bentorno\s+din[aá]mico\b/gi, 'equipo ágil'],
  [/\bsinergia(?:s)?\b/gi, 'colaboración'],
  [/\brevolucionar\b/gi, 'mejorar'],
  [/\bdisruptivo(?:s|a|as)?\b/gi, 'eficaz'],
  [/\ba\s+lo\s+largo\s+de\s+mi\s+dilatada\s+trayectoria\b/gi, 'en mi experiencia'],
  [/\bme\s+dirijo\s+a\s+ustedes\s+con\s+el\s+fin\s+de\b/gi, 'les escribo para'],
  [/\bes\s+un\s+testimonio\s+de\b/gi, 'demuestra'],
  [/\ben\s+el\s+vertiginoso\s+mundo\s+actual\b/gi, 'actualmente'],
  [/\bno\s+es\s+solo\s+([^,;—-]+)[,;—-]\s*sino\s+(?:tambi[eé]n\s+)?/gi, 'combina $1 y ']
];

const SLOP_DETECTION_TERMS = [
  'delve', 'tapestry', 'testament to', 'fast-paced world', 'synergy', 'game-changer',
  'cutting-edge', 'unwavering', 'thrilled to apply', 'express my strong interest',
  'ever-evolving landscape', 'paradigm shift', 'beacon of', 'treasure trove',
  'apasionado por', 'entorno dinámico', 'sinergia', 'vertiginoso mundo',
  'dilatada trayectoria', 'testimonio de', 'tejido de', 'sin fisuras'
];

export function humanizeTextDeterministic(rawText = '', { fixThirdPersonIntro = false } = {}) {
  if (!rawText) return '';
  let text = String(rawText);

  // 1. Limpiar caracteres invisibles Unicode (fingerprint = 0)
  text = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ');

  // 2. Normalizar tipografía delatora de LLM (em-dash —, comillas curvas, elipsis)
  text = text
    .replace(/\s*—\s*/g, ', ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...');

  // 3. Reemplazar clichés léxicos y patrones estructurales
  for (const [pattern, replacement] of BILINGUAL_SLOP_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }

  // 4. Corregir frases en 3ª persona pegadas en cartas en 1ª persona (ej. "Translates complex onchain...")
  if (fixThirdPersonIntro) {
    text = text
      .replace(/\bTranslates\s+complex\b/g, 'I translate complex')
      .replace(/\bProven\s+track\s+record\s+growing\b/g, 'I bring a track record of growing')
      .replace(/\bHands-on\s+expertise\s+in\b/g, 'My daily toolkit includes');
  }

  // 5. Limpiar puntuación duplicada
  text = text
    .replace(/,\s*,/g, ',')
    .replace(/\.\s*\./g, '.')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return text;
}

export function evaluateAntiSlop5D(rawText = '') {
  const text = String(rawText || '').trim();
  if (!text) {
    return {
      overall: 0,
      passed: false,
      weakestMetric: 'specificity',
      metrics: { burstiness: 0, specificity: 0, slopFree: 0, fingerprint: 0, voice: 0 },
      hits: ['empty_text']
    };
  }

  // 1. FINGERPRINT (huellas Unicode invisibles, em-dashes —, comillas tipográficas curvas)
  const invisibleCount = (text.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g) || []).length;
  const emDashCount = (text.match(/—/g) || []).length;
  const curlyQuoteCount = (text.match(/[“”]/g) || []).length;
  const fingerprintPenalties = invisibleCount * 30 + emDashCount * 15 + curlyQuoteCount * 8;
  const fingerprint = Math.max(0, Math.min(100, 100 - fingerprintPenalties));

  // 2. SLOP_FREE (ausencia de clichés léxicos y estructuras retóricas de IA)
  const lower = text.toLowerCase();
  const hits = [];
  for (const term of SLOP_DETECTION_TERMS) {
    if (lower.includes(term)) hits.push(term);
  }
  if (/\bit'?s\s+not\s+just\b|\bno\s+es\s+solo\b/i.test(text)) {
    hits.push('not_just_x_its_y');
  }
  const slopFree = Math.max(0, Math.min(100, 100 - hits.length * 22));

  // 3. BURSTINESS (variación de longitud de frases)
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
  let burstiness = 86;
  if (sentences.length >= 3) {
    const lengths = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const variance = lengths.reduce((acc, l) => acc + Math.pow(l - mean, 2), 0) / lengths.length;
    const stdev = Math.sqrt(variance);
    const cv = mean > 0 ? stdev / mean : 0; // Coeficiente de variación humano típico >= 0.25
    burstiness = Math.max(45, Math.min(100, Math.round(55 + cv * 135)));
  }

  // 4. SPECIFICITY (números, $, %, KPIs, herramientas reales por cada 100 palabras)
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = Math.max(1, words.length);
  const numberMatches = (text.match(/\b\d+(?:[.,]\d+)?(?:%|k|m|\+)?\b|\$\d+/gi) || []).length;
  const toolMatches = (
    text.match(/\b(weex|bingx|bitget|betfury|cryptoindex|capcut|figma|higgsfield|youtube|tiktok|solana|defi|web3|onchain|seo|x)\b/gi) || []
  ).length;
  const specificitySignals = numberMatches * 2 + toolMatches;
  const densityPer100 = (specificitySignals / wordCount) * 100;
  const specificity = Math.max(40, Math.min(100, Math.round(52 + densityPer100 * 5.5)));

  // 5. VOICE (primera persona activa o estilo directo de CV, sin 3ª persona pegada en carta)
  let voice = 92;
  const hasDearOrHola = /^(dear|hola|hi|hello)\b/i.test(text);
  if (hasDearOrHola && /\bTranslates\s+complex\s+onchain\b/.test(text)) {
    voice -= 35; // Penaliza carta fallback que pegaba el resumen en 3ª persona
    hits.push('third_person_paste_in_letter');
  }
  if (/\b(humbly|grateful for the opportunity to be considered|humildemente)\b/i.test(text)) {
    voice -= 20;
  }
  voice = Math.max(30, Math.min(100, voice));

  const metrics = { burstiness, specificity, slopFree, fingerprint, voice };
  const entries = Object.entries(metrics);
  const avg = entries.reduce((sum, [, v]) => sum + v, 0) / entries.length;
  const [weakestMetric, weakestVal] = entries.reduce((min, cur) => (cur[1] < min[1] ? cur : min), entries[0]);

  // Fórmula de veredicto ponderado de Jakeschincariol/linkedin-agent-skill: 60% media + 40% métrica más débil
  const overall = Math.round(0.6 * avg + 0.4 * weakestVal);

  return {
    overall,
    passed: overall >= 80 && slopFree >= 78 && fingerprint >= 85,
    weakestMetric,
    metrics,
    hits
  };
}

// ---------------------------------------------------------------------------
// 4. SCORING 10D (A+ a F) Y DECISIÓN FRANCOTIRADOR (inspirado en career-ops)
// ---------------------------------------------------------------------------
export function scoreToGrade(score = 0) {
  if (score >= 88) return 'A+';
  if (score >= 80) return 'A';
  if (score >= 75) return 'B+';
  if (score >= 66) return 'B';
  if (score >= 58) return 'C';
  if (score >= 45) return 'D';
  return 'F';
}

export function evaluateJob10D(job = {}, profile = {}, searchConfig = {}) {
  const title = String(job.job_title || job.title || '').trim();
  const company = String(job.company_name || job.company || '').trim();
  const rawDesc = String(job.job_description || job.description || '').trim();
  const url = String(job.job_url || job.url || '').trim();
  const domain = String(job.domain || '').toLowerCase();

  const sanitized = sanitizeJobInput(`${title}\n${rawDesc}`);
  const combined = `${title} ${company} ${sanitized.cleanText}`.toLowerCase();
  const archetype = classifyArchetype(title, sanitized.cleanText);

  // 1. Role Alignment (18%)
  let roleAlignment = 55;
  if (
    /\b(social\s+media|community\s+manager|head\s+of\s+community|content\s+marketing|marketing\s+manager|growth\s+marketing|web3\s+marketing|crypto\s+marketing|brand\s+manager|content\s+lead|creator|communications\s+manager)\b/i.test(
      title
    )
  ) {
    roleAlignment = 95;
  } else if (/\b(marketing|community|social|content|growth|brand|copywriter|video|media|kol|ambassador)\b/i.test(title)) {
    roleAlignment = 82;
  } else if (/\b(engineer|developer|accountant|legal|nurse|counsel|devops|kernel|quantum)\b/i.test(title)) {
    roleAlignment = 20;
  }

  // 2. Archetype Fit (12%)
  let archetypeFit = 76;
  if (archetype.id === 'web3_crypto_growth' && /\b(web3|crypto|defi|exchange|token|blockchain|onchain|fintech)\b/i.test(combined)) {
    archetypeFit = 96;
  } else if (archetype.id === 'social_media_content' && /\b(social\s+media|youtube|tiktok|twitter|content|video|community)\b/i.test(combined)) {
    archetypeFit = 92;
  } else if (archetype.id === 'ai_growth_automation' && /\b(growth|seo|ai|automation|campaigns|acquisition)\b/i.test(combined)) {
    archetypeFit = 89;
  }

  // 3. Skill Match (15%)
  const candidateTokens = [
    'social media', 'community', 'content', 'copywriting', 'video', 'youtube', 'tiktok',
    'capcut', 'figma', 'seo', 'keyword', 'web3', 'defi', 'crypto', 'growth', 'campaigns',
    'analytics', 'brand', 'storytelling', 'ai', 'influencer', 'kol', 'engagement'
  ];
  const matchedTokens = candidateTokens.filter((tok) => combined.includes(tok));
  const skillMatch = Math.max(45, Math.min(98, 54 + matchedTokens.length * 6));

  // 4. Seniority Fit (10%)
  let seniorityFit = 85;
  if (/\b(junior|intern|trainee|becario|pr[aá]cticas|entry[\s-]level|assistant)\b/i.test(title)) {
    seniorityFit = 25;
  } else if (/\b(senior|lead|manager|head|specialist|strategist|director)\b/i.test(title)) {
    seniorityFit = 94;
  }

  // 5. Domain Fit (12%)
  let domainFit = 74;
  if (/\b(web3|crypto|defi|fintech|exchange|blockchain|gaming|igaming|saas|ai|creator|media)\b/i.test(combined)) {
    domainFit = 95;
  }

  // 6. Location & Remote Fit (10%)
  let locationRemoteFit = 82;
  if (/\b(remote|remoto|teletrabajo|anywhere|europe|emea|spain|espa[ñn]a|madrid|latam)\b/i.test(combined)) {
    locationRemoteFit = 95;
  } else if (/\b(on-site\s+only|presencial\s+100%|us\s+citizens\s+only|must\s+reside\s+in\s+the\s+us)\b/i.test(combined)) {
    locationRemoteFit = 30;
  }

  // 7. Evidence Strength (8%)
  const stories = DEFAULT_STORY_BANK.filter((s) => s.archetypes.includes(archetype.id));
  const evidenceStrength = stories.length >= 3 ? 92 : 80;

  // 8. Compensation Signal (5%)
  const compensationSignal = /\$|€|£|\bsalary\b|\bcompensation\b|\bremuneraci[oó]n\b|\bcompetitive\b/i.test(combined) ? 88 : 74;

  // 9. ATS Directness (5%)
  let atsDirectness = 78;
  if (/linkedin\.com|getonboard\.com|lever\.co|ashbyhq\.com|workable\.com|breezy\.hr|recruitee\.com|smartrecruiters\.com/i.test(`${domain} ${url}`)) {
    atsDirectness = 94;
  } else if (/jobicy\.com|remoteok\.com|arbeitnow\.com|weworkremotely\.com/i.test(`${domain} ${url}`)) {
    atsDirectness = 64;
  }

  // 10. Interview Probability (5%)
  const interviewProbability = Math.round(roleAlignment * 0.45 + domainFit * 0.3 + atsDirectness * 0.25);

  const dimensions = {
    roleAlignment,
    archetypeFit,
    skillMatch,
    seniorityFit,
    domainFit,
    locationRemoteFit,
    evidenceStrength,
    compensationSignal,
    atsDirectness,
    interviewProbability
  };

  const weights = {
    roleAlignment: 0.18,
    archetypeFit: 0.12,
    skillMatch: 0.15,
    seniorityFit: 0.10,
    domainFit: 0.12,
    locationRemoteFit: 0.10,
    evidenceStrength: 0.08,
    compensationSignal: 0.05,
    atsDirectness: 0.05,
    interviewProbability: 0.05
  };

  let weightedSum = 0;
  for (const [k, w] of Object.entries(weights)) {
    weightedSum += (dimensions[k] || 0) * w;
  }

  const totalScore = Math.max(0, Math.min(100, Math.round(weightedSum)));
  const grade = scoreToGrade(totalScore);

  const configuredMin = Number(searchConfig?.min_ats_score) || 0;
  const autoApplyThreshold = configuredMin >= 65 ? configuredMin : 75;
  const reviewThreshold = Math.max(55, autoApplyThreshold - 15);

  let sniperDecision = 'discard';
  if (totalScore >= autoApplyThreshold && roleAlignment >= 65 && seniorityFit >= 60) {
    sniperDecision = 'auto_apply';
  } else if (totalScore >= reviewThreshold && roleAlignment >= 55 && seniorityFit >= 50) {
    sniperDecision = 'review_kanban';
  }

  return {
    score: totalScore,
    grade,
    sniperDecision,
    autoApplyThreshold,
    reviewThreshold,
    archetype: {
      id: archetype.id,
      label: archetype.label,
      badge: archetype.badge
    },
    dimensions,
    matchedSkills: matchedTokens.slice(0, 10),
    security: {
      injectionDetected: sanitized.injectionDetected,
      flags: sanitized.flags
    }
  };
}

// ---------------------------------------------------------------------------
// 5. CARTA HUMANA 1ª PERSONA + OUTREACH OUTBOX + INTERVIEW BATTLE CARD
//    (inspirado en career-ops /contacto, sellbird, linkedin-agent-skill /li-dm)
// ---------------------------------------------------------------------------
export function detectOfferLanguage(text = '') {
  const t = ` ${String(text || '').toLowerCase().slice(0, 4000)} `;
  const count = (words) => words.reduce((n, w) => n + (t.split(` ${w} `).length - 1), 0);
  const es = count([
    'de', 'la', 'el', 'en', 'los', 'las', 'para', 'con', 'una', 'un', 'por', 'del', 'al', 'y',
    'nuestro', 'nuestra', 'nuestras', 'nuestros', 'equipo', 'empresa', 'buscamos', 'experiencia',
    'redes', 'sociales', 'comunidad', 'contenido', 'creacion', 'creación', 'responsable', 'puesto', 'gestionar'
  ]);
  const en = count([
    'the', 'and', 'of', 'to', 'for', 'with', 'our', 'you', 'we', 'team', 'work', 'will', 'are', 'is', 'looking', 'role', 'lead', 'channels'
  ]);
  if (es === 0 && en === 0 && /[áéíóúñ]/i.test(t)) return 'es';
  return es > en ? 'es' : 'en';
}

export function buildHumanCoverLetter(profile = {}, companyName = '', jobTitle = '', jobDescription = '') {
  const lang = detectOfferLanguage(`${jobTitle} ${jobDescription}`);
  const fullName = profile?.full_name || 'Carlos Orellana';
  const company = String(companyName || (lang === 'en' ? 'the hiring team' : 'el equipo de selección')).trim();
  const role = String(jobTitle || (lang === 'en' ? 'this role' : 'la vacante')).trim();
  const selected = selectArchetypeProfile(profile, role, jobDescription, lang);
  const topStory = selected.stories[0] || DEFAULT_STORY_BANK[0];
  const secondStory = selected.stories[1] || DEFAULT_STORY_BANK[1];

  let draft = '';
  if (lang === 'en') {
    if (selected.archetype.id === 'web3_crypto_growth') {
      draft = `Dear ${company} Team,

I am applying for the ${role} role at ${company}. Over the past 12 years in Web3, DeFi, and fintech marketing, I have scaled official exchange channels and built organic communities that convert into measurable onchain and trading volume.

At WEEX Exchange, I grew official X accounts by 400% (from 200 to 1,700 followers), lifted average reach from 17 to 3,000+ views per post using CapCut, Figma, and Higgsfield AI video workflows, and increased Spanish and LATAM user acquisition by over 50%. Across advisory campaigns for BingX, Bitget, Betfury, and Cryptoindex, my educational content on YouTube and X generated $20M+ in new user trading volume, a 40% lift in active players, and $200,000+ in initial token presale funding.

I would welcome a short conversation on how I can bring this same execution speed and metric accountability to ${company}.

Best regards,
${fullName}`;
    } else {
      draft = `Dear ${company} Team,

I am applying for the ${role} position at ${company}. I bring 12+ years of hands-on execution in social media strategy, short- and long-form video production, and organic growth across X, YouTube, Instagram, and TikTok.

Most recently at WEEX, I drove 400% organic follower growth on X, lifted per-post engagement from 17 views to 3,000+ views per post through high-retention video workflows (CapCut, Figma, Higgsfield) paired with SEO keyword research, and increased regional user acquisition by 50%. Previously, my multi-channel video and content campaigns generated $20M+ in attributed user activity and a 40% increase in active community retention.

My updated CV is attached. I am available for an interview at your convenience to walk through how I would approach ${company}'s content and growth roadmap.

Best regards,
${fullName}`;
    }
  } else {
    draft = `Hola equipo de ${company},

Les escribo para postularme como ${role} en ${company}. Cuento con más de 12 años ejecutando estrategia de redes sociales, producción de vídeo corto y largo, copywriting y crecimiento orgánico en X, YouTube, Instagram y TikTok.

En mi etapa más reciente como Marketing & Social Media Manager en WEEX Exchange, impulsé un crecimiento orgánico superior al 400% en X, elevé las visualizaciones por publicación de 17 a más de 3.000 combinando edición en CapCut, diseño en Figma, vídeo con IA en Higgsfield y SEO, y aumenté más de un 50% la adquisición de usuarios en España y LATAM. Además, mis campañas de contenido para plataformas cripto y fintech (${topStory.company}, ${secondStory.company}) han generado más de $20M en volumen atribuido y un +40% en retención de usuarios activos.

Adjunto mi CV de una página adaptado a los requisitos del puesto y quedo disponible para comentar en una entrevista cómo escalar los canales de ${company}.

Un cordial saludo,
${fullName}`;
  }

  return humanizeTextDeterministic(draft, { fixThirdPersonIntro: true });
}

export function buildOutreachAndBattleCard(job = {}, profile = {}) {
  const company = String(job.company_name || job.company || 'your team').trim();
  const title = String(job.job_title || job.title || 'Marketing & Social Media').trim();
  const desc = String(job.job_description || job.description || '').trim();
  const lang = detectOfferLanguage(`${title} ${desc}`);
  const selected = selectArchetypeProfile(profile, title, desc, lang);
  const fullName = profile?.full_name || 'Carlos Orellana';

  // 1. Nota de invitación de LinkedIn (máximo estricto <= 200 caracteres, estilo linkedin-agent-skill /li-dm)
  let connectionNote =
    lang === 'en'
      ? `Hi! Applied for ${title} at ${company}. Scaled WEEX X by 400% (17 to 3K+ views/post) & drove $20M+ user volume on YouTube/X. Would love to connect — Carlos`
      : `¡Hola! Postulé a ${title} en ${company}. Escalé +400% las redes de WEEX (17 a +3K vistas/post) y +$20M en volumen vía YouTube/X. Encantado de conectar — Carlos`;

  if (connectionNote.length > 198) {
    connectionNote = connectionNote.slice(0, 195).trim() + '...';
  }

  // 2. Mensaje directo / Cold Email + 2 Follow-ups (estilo sellbird + linkedin-agent-skill)
  const directMessage = humanizeTextDeterministic(
    lang === 'en'
      ? `Hi team at ${company},\n\nI just submitted my application for the ${title} role. Quick context on what I bring from day one:\n- Scaled WEEX Exchange's X presence by 400% organically and lifted average post views from 17 to 3,000+ using CapCut, Figma, Higgsfield, and SEO.\n- Produced YouTube and social campaigns that generated $20M+ in new user trading volume (BingX, Bitget) and +40% active user growth (Betfury).\n\nHappy to share a 3-point content & acquisition experiment plan tailored for ${company} if useful.\n\nBest,\n${fullName}`
      : `Hola equipo de ${company},\n\nAcabo de enviar mi postulación para la vacante de ${title}. Les comparto dos resultados directos que puedo replicar desde la primera semana:\n- Escalé un +400% las cuentas oficiales de WEEX en X y pasé de 17 a más de 3.000 vistas por post con producción propia (CapCut, Figma, Higgsfield y SEO).\n- Generé más de $20M en volumen de nuevos usuarios (BingX, Bitget) y +40% de usuarios activos (Betfury) con contenido en YouTube y X.\n\nSi les encaja, puedo compartirles un plan de 3 experimentos de crecimiento para ${company}.\n\nUn saludo,\n${fullName}`
  );

  const followUpDay3 = humanizeTextDeterministic(
    lang === 'en'
      ? `Hi again — following up briefly on the ${title} opening at ${company}. I put together 2 quick ideas on short-form video hooks and organic X/YouTube distribution based on how I lifted WEEX from 17 to 3,000+ views/post. Open to a 10-minute chat this week?`
      : `Hola de nuevo — hago un breve seguimiento sobre el puesto de ${title} en ${company}. Preparé 2 ideas concretas de ganchos de vídeo corto y distribución orgánica en X/YouTube basadas en el flujo con el que pasé de 17 a +3.000 vistas/post en WEEX. ¿Tienen 10 minutos esta semana?`
  );

  const followUpDay7 = humanizeTextDeterministic(
    lang === 'en'
      ? `Last note from me on the ${title} role at ${company}: if timing is better next sprint, happy to reconnect then. Either way, my portfolio and metrics remain attached in my application. Wishing the ${company} team a great week — Carlos`
      : `Último mensaje por mi parte sobre la posición de ${title} en ${company}: si están cerrando agenda esta semana, quedo atento para la siguiente. Les deseo una excelente semana al equipo de ${company} — Carlos`
  );

  // 3. Enlaces 1-clic de búsqueda de Hiring Manager y Recruiter en LinkedIn
  const cleanCo = company.replace(/[^\w\s&.-]/g, '').trim() || 'Company';
  const hiringManagerQuery = encodeURIComponent(`${cleanCo} (Head of Marketing OR CMO OR Head of Growth OR Social Media Lead OR Community Lead)`);
  const recruiterQuery = encodeURIComponent(`${cleanCo} (Talent Acquisition OR Recruiter OR People Operations OR HR)`);

  // 4. Interview Battle Card (STAR+R + Pitch 60s + Defensa de Objeciones)
  const pitch60s =
    lang === 'en'
      ? `"I'm a hands-on Content, Social Media, and Web3 Growth specialist with 12+ years turning complex financial and tech products into high-retention video and community channels. At WEEX Exchange, I took posts averaging 17 views to 3,000+ views and grew X by 400%, driving +50% user acquisition across Spain and LATAM. Because I produce the creative myself in CapCut, Figma, and Higgsfield and also build AI automation workflows on GitHub, I don't need an external agency to ship daily high-performing campaigns for ${company}."`
      : `"Soy especialista en Social Media, Content Marketing y Growth en Web3/Fintech con más de 12 años convirtiendo productos complejos en contenido audiovisual y comunidades con conversión real. En WEEX Exchange pasé publicaciones de 17 vistas a más de 3.000 vistas de media, crecí un 400% en X y aumenté un +50% la adquisición en España y LATAM. Como ejecuto yo mismo el copy, diseño en Figma, vídeo en CapCut/Higgsfield y automatización con IA en GitHub, puedo lanzar experimentos desde el día 1 en ${company} sin depender de agencias externas."`;

  const objectionDefenses =
    lang === 'en'
      ? [
          {
            objection: 'Most of your recent track record is in Web3/Crypto — how does that translate if our product is broader SaaS/Tech?',
            response:
              'Crypto/DeFi is one of the hardest acquisition environments online because ad networks restrict paid ads and user skepticism is high. Growing WEEX by 400% and lifting views from 17 to 3,000+ per post required pure organic retention mechanics, SEO keyword research, and fast video iteration in CapCut/Figma/Higgsfield — fundamentals that work even faster in SaaS and consumer tech.'
          },
          {
            objection: 'Can you both set the strategy and execute the daily creative/video production yourself?',
            response:
              'Yes. I run the full stack personally: keyword research, scriptwriting, Figma visual design, CapCut editing, Higgsfield AI video generation, and analytics tracking. That is how I delivered the $200K+ Cryptoindex presale video (+25% over target) and daily multi-channel output at WEEX.'
          }
        ]
      : [
          {
            objection: 'Gran parte de tu trayectoria es en Web3 y Cripto. ¿Cómo se traslada eso si nuestro producto es SaaS, consumo o tech general?',
            response:
              'Web3 y fintech son de los sectores más difíciles para crecer porque las plataformas publicitarias restringen anuncios y todo depende de retención orgánica y confianza. Pasar de 17 a +3.000 vistas por post en WEEX y crecer un 400% exigió dominio real de hooks en los primeros 3 segundos, SEO en redes y producción ágil en CapCut/Figma/Higgsfield, lo cual aplica directamente a cualquier vertical digital.'
          },
          {
            objection: '¿Buscas un rol solo estratégico/directivo o también ejecutas la producción diaria de contenido y vídeo?',
            response:
              'Ejecuto ambas capas. Diseño la estrategia de crecimiento y produzco personalmente los copys, piezas en Figma, edición en CapCut y vídeo con IA en Higgsfield, además de construir mis propios flujos de automatización en GitHub.'
          }
        ];

  const questionsToAsk =
    lang === 'en'
      ? [
          `What is the #1 acquisition or engagement bottleneck on ${company}'s social channels right now that you want solved in the first 30 days?`,
          `How do you currently measure content attribution between top-of-funnel views (X/YouTube/TikTok) and activated users?`
        ]
      : [
          `¿Cuál es el cuello de botella #1 de alcance o conversión en los canales de ${company} que quieren resolver en los primeros 30 días?`,
          `¿Cómo miden actualmente la atribución entre visualizaciones orgánicas (X/YouTube/TikTok) y registros o usuarios activos?`
        ];

  const dmSlopReport = evaluateAntiSlop5D(directMessage);

  return {
    archetype: selected.archetype,
    outreach: {
      connectionNote,
      connectionNoteLength: connectionNote.length,
      directMessage,
      followUpDay3,
      followUpDay7,
      antiSlopScore: dmSlopReport.overall,
      antiSlopMetrics: dmSlopReport.metrics,
      links: {
        hiringManagerSearchUrl: `https://www.linkedin.com/search/results/people/?keywords=${hiringManagerQuery}`,
        recruiterSearchUrl: `https://www.linkedin.com/search/results/people/?keywords=${recruiterQuery}`,
        companyLinkedInUrl: `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(cleanCo)}`
      }
    },
    battleCard: {
      pitch60s,
      starStories: selected.stories.slice(0, 2),
      objectionDefenses,
      questionsToAsk
    }
  };
}
