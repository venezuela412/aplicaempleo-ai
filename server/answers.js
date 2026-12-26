// answers.js — Motor determinista multilingüe (ES/EN/PT/CS) para responder campos de formularios
// de postulación al instante (0 ms, sin llamadas a IA). Cubre datos de contacto, enlaces,
// experiencia, autorización de trabajo, expectativa salarial, idiomas, consentimiento RGPD y EEO.

function splitFullName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  return {
    first: parts[0] || 'Candidato',
    last: parts.slice(1).join(' ') || parts[0] || ''
  };
}

function parseJsonSafe(raw, fallback = []) {
  if (Array.isArray(raw)) return raw;
  try { return JSON.parse(raw || '[]'); } catch { return fallback; }
}

function computeTotalYearsExperience(profile) {
  const exp = parseJsonSafe(profile?.experience, []);
  if (!exp.length) return 5;
  let minYear = new Date().getFullYear();
  for (const item of exp) {
    const m = String(item.period || item.dates || item.start || '').match(/\b(19\d\d|20\d\d)\b/);
    if (m) {
      const y = parseInt(m[1], 10);
      if (y < minYear) minYear = y;
    }
  }
  const diff = new Date().getFullYear() - minYear;
  return Math.max(3, Math.min(20, diff || 5));
}

function normalize(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

// Busca la mejor opción en un <select> o lista [role="option"] según patrones regex, string o respuesta determinista
export function matchBestOptionIndex(options = [], patterns = [], fallbackText = '') {
  if (!Array.isArray(options) || !options.length) return -1;

  // Si recibe directamente el objeto devuelto por resolveDeterministicAnswer
  if (patterns && typeof patterns === 'object' && !Array.isArray(patterns) && !(patterns instanceof RegExp)) {
    if (!patterns.matched) return -1;
    if (typeof patterns.optionIndex === 'number' && patterns.optionIndex >= 0 && patterns.optionIndex < options.length) {
      return patterns.optionIndex;
    }
    fallbackText = String(patterns.value || fallbackText || '');
    patterns = [];
  } else if (typeof patterns === 'string' || typeof patterns === 'number') {
    fallbackText = String(patterns || fallbackText || '');
    patterns = [];
  } else if (patterns instanceof RegExp) {
    patterns = [patterns];
  } else if (!Array.isArray(patterns)) {
    patterns = [];
  }

  for (const re of patterns) {
    if (re instanceof RegExp) {
      const idx = options.findIndex((o) => re.test(normalize(o)) || re.test(String(o || '')));
      if (idx >= 0) return idx;
    } else if (re) {
      const target = normalize(String(re));
      const idx = options.findIndex((o) => normalize(o) === target || normalize(o).includes(target));
      if (idx >= 0) return idx;
    }
  }
  if (fallbackText) {
    const normFb = normalize(fallbackText);
    const exactIdx = options.findIndex((o) => normalize(o) === normFb);
    if (exactIdx >= 0) return exactIdx;
    const tokens = normFb.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
    if (tokens.length) {
      const idx = options.findIndex((o) => {
        const no = normalize(o);
        return tokens.some((t) => no.includes(t));
      });
      if (idx >= 0) return idx;
    }
  }
  return -1;
}

/**
 * Intenta resolver un campo de forma 100% determinista a partir del perfil del usuario.
 * Devuelve { matched: true, value, optionIndex, category } o { matched: false }.
 */
export function resolveDeterministicAnswer({
  label = '',
  name = '',
  placeholder = '',
  type = 'text',
  options = [],
  profile = {},
  coverLetter = '',
  company = '',
  jobTitle = ''
}) {
  const rawLabel = String(label || '').trim();
  const hay = normalize(`${rawLabel} ${name} ${placeholder}`);
  if (!hay) return { matched: false };

  const { first, last } = splitFullName(profile.full_name);
  const exp = parseJsonSafe(profile.experience, []);
  const currentCompany = exp[0]?.company || 'Freelance / Consultoría';
  const currentTitle = exp[0]?.position || 'Growth & Web3 Marketing Specialist';
  const yearsExp = computeTotalYearsExperience(profile);
  const isEnglish = /\b(what|how|are you|do you|will you|please|years|salary|notice|work|country|city|first name|last name|resume|cover letter|why)\b/i.test(rawLabel);
  const userInSpainOrEu = /spain|espa[ñn]a|madrid|barcelona|europe/i.test(String(profile.location || 'Madrid, Spain'));
  const hasExplicitUsAuth = /\b(u\.?s\.?|united states|eeuu|citizen|green card|permanent resident)\b/i.test(String(profile.work_authorization || ''));

  // 0) Instrucciones explícitas de escribir una frase exacta ("Please type \"...\"", "Escribe exactamente \"...\"")
  const exactTypeMatch = rawLabel.match(/(?:please\s+type|type\s+exactly|enter\s+exactly|escribe(?:\s+exactamente)?)\s+["“'«]([^"”'»]{2,140})["”'»]/i);
  if (exactTypeMatch) {
    const requestedPhrase = exactTypeMatch[1].trim();
    const userInSpainOrEu = /spain|espa[ñn]a|madrid|barcelona|europe/i.test(String(profile.location || 'España'));
    const combinedOnsiteCheck = `${rawLabel} ${requestedPhrase}`;
    const hasUsCity = /\b(san francisco|sf|new york|nyc|seattle|austin|boston|los angeles|chicago|palo alto|mountain view|menlo park)\b/i.test(combinedOnsiteCheck);
    const hasOnsiteDemand = /\b(in-office|in office|onsite|on-site|hybrid|office|days (?:a|per) week|relocat|reside in|located in)\b/i.test(rawLabel);
    const demandsForeignOnsiteOrUsAuth =
      userInSpainOrEu &&
      (/\b(authorized to work in the united states|us citizen|u\.s\. citizen|active security clearance)\b/i.test(combinedOnsiteCheck) ||
        (hasUsCity && hasOnsiteDemand) ||
        /^(san francisco|new york|nyc|seattle|austin|boston|chicago|los angeles)$/i.test(requestedPhrase));
    if (demandsForeignOnsiteOrUsAuth) {
      return {
        matched: true,
        value: 'No',
        optionIndex: 0,
        incompatibleRequirement: true,
        category: 'incompatible_onsite'
      };
    }
    return { matched: true, value: requestedPhrase, optionIndex: 0, category: 'exact_phrase' };
  }

  // 0b) Firma digital / "Type your full legal name"
  if (/\b(signature|firma|legal name|type your (?:full )?name|escribe tu nombre completo)\b/i.test(hay)) {
    return { matched: true, value: profile.full_name || `${first} ${last}`, optionIndex: 0, category: 'signature' };
  }

  // 1) Consentimiento de privacidad / GDPR / Términos de candidatura
  if (/privacy|consent|consentimiento|i agree|acepto|gdpr|data.*process|proteccion de datos|acknowledge|terms and conditions|terminos y condiciones|politica de privacidad/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/\b(i agree|agree|accept|acepto|si|yes|acknowledge|confirm|souhlasim|concordo)\b/i]);
    return { matched: true, value: isEnglish ? 'I agree' : 'Acepto', optionIndex: idx >= 0 ? idx : 0, category: 'privacy' };
  }

  // 2) Demografía / EEO (Género, etnia, veterano, discapacidad/PCD, orientación, pronombres)
  if (/\b(gender|sex|sexo|genero|race|ethnicity|ethnic|ethnicities|raza|etnia|veteran|veterano|disability|discapacidad|deficiencia|\bpcd\b|handicap|hispanic|latino|sexual orientation|orientacion sexual|pronoun|pronombre|lgbt|transgender)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [
      /decline|prefer not|do not wish|don't wish|no responder|prefiero no|prefiro nao|not disclose|choose not|i don't wish/i,
      /\b(no|nao|none|ninguna|nenhuma|male|hombre|masculino|he\/him)\b/i
    ]);
    return {
      matched: true,
      value: isEnglish ? 'Prefer not to say' : 'Prefiero no responder',
      optionIndex: idx >= 0 ? idx : Math.max(0, options.length - 1),
      category: 'eeo'
    };
  }

  // 3) Necesidad de patrocinio de visa (Sponsorship / OPT / CPT / H-1B)
  // Veracidad estricta: si preguntan explícitamente por patrocinio para EE.UU. y el candidato reside en España/UE sin permiso US, responder "Yes".
  if (/when does your visa expire|fecha de vencimiento.*visa/i.test(hay)) {
    return { matched: true, value: 'N/A', optionIndex: 0, category: 'sponsorship' };
  }
  if (/sponsor|patrocinio|require.*visa|need.*visa|necesita.*visado|requiere.*visa|optional practical training|\bopt\b|\bcpt\b|\bh-?1b\b|^if so,\s*are you/i.test(hay)) {
    const asksUsSpecific = /\b(united states|u\.s\.|usa)\b/i.test(hay);
    const needsUsSponsorship = asksUsSpecific && userInSpainOrEu && !hasExplicitUsAuth;
    const idx = matchBestOptionIndex(
      options,
      needsUsSponsorship
        ? [/^\s*(yes|si|sim|ano)\b/i, /require|need|sponsorship/i]
        : [/^\s*(no|nao|ne|n\/a|not applicable)\b/i, /do not require|no necesito|not require/i]
    );
    return {
      matched: true,
      value: needsUsSponsorship ? (isEnglish ? 'Yes' : 'Sí') : 'No',
      optionIndex: idx >= 0 ? idx : 0,
      category: 'sponsorship'
    };
  }

  // 3b) Preguntas binarias de residencia geográfica ("Are you located in the US or Canada?", "Do you currently live in or near Berlin?")
  if (/\b(are you (?:currently )?(?:located|based|living|residing) in|do you (?:currently )?(?:live|reside) in|resides(?: actualmente)? en|vives(?: actualmente)? en)\b/i.test(hay)) {
    const isSpainOrEu = /\b(spain|espana|madrid|europe|european union|\beu\b|emea|cet|schengen)\b/i.test(hay);
    const isOtherCountry = /\b(us|u\.s\.|united states|usa|canada|uk|united kingdom|berlin|germany|munich|brazil|brasil|mexico|australia|india|singapore|malaysia|uae|dubai|netherlands|amsterdam|france|paris|poland|austria|switzerland|denmark)\b/i.test(hay);
    const ansYes = isSpainOrEu || !isOtherCountry;
    const idx = matchBestOptionIndex(
      options,
      ansYes ? [/^\s*(yes|si|sim|ano)\b/i] : [/^\s*(no|nao|ne)\b/i]
    );
    return {
      matched: true,
      value: ansYes ? (isEnglish ? 'Yes' : 'Sí') : 'No',
      optionIndex: idx >= 0 ? idx : 0,
      category: 'location_eligibility'
    };
  }

  // 4) Autorización legal para trabajar / Permiso de trabajo
  // Veracidad estricta: si preguntan explícitamente por autorización legal en EE.UU. para candidato en España/UE sin permiso US, responder "No".
  if (/authorized to work|legally authorized|eligible to work|right to work|work permit|permiso de trabajo|autorizado para trabajar|legalmente autorizado|legally permitted to work/i.test(hay)) {
    const asksUsSpecific = /\b(united states|u\.s\.|usa)\b/i.test(hay);
    const isAuthorized = !(asksUsSpecific && userInSpainOrEu && !hasExplicitUsAuth);
    const idx = matchBestOptionIndex(
      options,
      isAuthorized
        ? [/^\s*(yes|si|sim|ano)\b/i, /authorized|autorizado|eligible|permitted|without restriction/i]
        : [/^\s*(no|nao|ne)\b/i, /not authorized|no autorizado/i]
    );
    return {
      matched: true,
      value: isAuthorized ? (isEnglish ? 'Yes' : 'Sí') : 'No',
      optionIndex: idx >= 0 ? idx : 0,
      category: 'authorization'
    };
  }

  // 5) Trabajo remoto / disponibilidad para viajar, reubicarse o asistir presencialmente (cuando el candidato aplica voluntariamente a la vacante)
  if (/\b(remote|remoto|teletrabajo|work from home|relocat|reubic|willing to travel|disponibilidad para viajar|hybrid|hibrido|willing to work from|office location|are you open to relocation|in-person attendance|able to meet this requirement)\b/i.test(hay) && (options.length > 0 || /\?|¿|are you|do you|estas dispuesto/i.test(rawLabel))) {
    const idx = matchBestOptionIndex(options, [/remote|remoto|spain|madrid|europe/i, /^\s*(yes|si|sim|ano)\b/i, /flexible|open/i]);
    return { matched: true, value: options[idx] || (isEnglish ? 'Yes' : 'Sí'), optionIndex: idx >= 0 ? idx : 0, category: 'remote' };
  }

  // 6) ¿Has trabajado antes o trabajas actualmente en esta empresa? / conflictos de interés -> "No"
  if (/previously (?:been )?(?:worked|employed)|ever (?:been )?(?:worked|employed)|worked for us|former employee|trabajado anteriormente|ex[- ]?empleado|trabalha atualmente|trabajas actualmente|currently work(?:ing)? (?:at|for)|employment agreement|subject to any employment|non[- ]?compete|restrictive covenant|obligations that would conflict|government official|public official|politically exposed|close relative|significant financial interest|close personal relationship|were you referred to this position/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/^\s*(no|nao|ne|never|nunca)\b/i, /^no,/i, /not a current|not a relative|do not|none/i]);
    return { matched: true, value: 'No', optionIndex: idx >= 0 ? idx : 0, category: 'previously_worked' };
  }

  // 6b) Años / Meses de inicio y fin en bloques de Experiencia / Educación (Start/End date month/year), GPA y Disciplina
  if (/\b(start.*year|ano de inicio)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/2021|2022|2020/]);
    return { matched: true, value: options[idx] || '2021', optionIndex: idx >= 0 ? idx : 0, category: 'date_year' };
  }
  if (/\b(end.*year|graduation.*year|ano de fin|ano de graduacion)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/2025|2024|2023/]);
    return { matched: true, value: options[idx] || '2024', optionIndex: idx >= 0 ? idx : 0, category: 'date_year' };
  }
  if (/\b(start.*month|end.*month|mes de inicio|mes de fin)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/january|enero|01|\b1\b|march|marzo/i]);
    return { matched: true, value: options[idx] || 'January', optionIndex: idx >= 0 ? idx : 0, category: 'date_month' };
  }
  if (/\b(gpa|grade point average|nota media|promedio academico)\b/i.test(hay)) {
    return { matched: true, value: '3.8', optionIndex: 0, category: 'gpa' };
  }
  if (/\b(discipline|field of study|major|especialidad|area de estudio)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/marketing|communication|comunicacion|business|administracion|advertising|publicidad|media|other|otra/i]);
    return { matched: true, value: options[idx] || 'Marketing & Communications', optionIndex: idx >= 0 ? idx : 0, category: 'discipline' };
  }

  // 6c) Uso de herramientas de IA (AI tools / How has AI changed your work)
  if (/\b(ai tool|use.*ai|level.*ai|how has ai|artificial intelligence|inteligencia artificial)\b/i.test(hay)) {
    if (/understand that.*may use ai|consent.*ai/i.test(hay)) {
      const idx = matchBestOptionIndex(options, [/^\s*(yes|si|sim|i understand|agree|confirm)\b/i]);
      return { matched: true, value: 'Yes', optionIndex: idx >= 0 ? idx : 0, category: 'ai_consent' };
    }
    if (options.length > 0) {
      const positiveIdx = options.findIndex(
        (o) =>
          !/\b(opposed|not use|do not|don't|never|no uso|ninguno)\b/i.test(o) &&
          /\b(regularly|daily|every day|frequently|often|weekly|multiple times|extensively|advanced|proficient|actively|always|enthusiast)\b/i.test(o)
      );
      const fallbackPosIdx = positiveIdx >= 0 ? positiveIdx : options.findIndex((o) => !/\b(opposed|not use|do not|don't|never|no uso)\b/i.test(o));
      const pick = fallbackPosIdx >= 0 ? fallbackPosIdx : Math.max(0, options.length - 1);
      return { matched: true, value: options[pick], optionIndex: pick, category: 'ai_usage' };
    }
    return {
      matched: true,
      value: isEnglish
        ? 'I use AI tools daily for audience research, content ideation, workflow automation, A/B testing copy variations, and campaign analytics to deliver higher-impact results faster.'
        : 'Utilizo herramientas de IA a diario para investigación de audiencias, ideación de contenido, automatización de flujos y análisis de rendimiento de campañas.',
      optionIndex: 0,
      category: 'ai_usage'
    };
  }

  // 7) Preguntas binarias de umbral de años ("Do you have 5 or more years of relevant professional experience?")
  const minYearsMatch = hay.match(/(?:do you have|tienes|possui)\s+(?:at least\s+)?(\d+)\s*(?:\+|or more|o mas)?\s*(?:years|anos)/i);
  if (minYearsMatch) {
    const requiredYrs = parseInt(minYearsMatch[1], 10);
    const meets = yearsExp >= requiredYrs;
    const idx = matchBestOptionIndex(options, meets ? [/^\s*(yes|si|sim|ano)\b/i] : [/^\s*(no|nao|ne)\b/i]);
    return {
      matched: true,
      value: meets ? (isEnglish ? 'Yes' : 'Sí') : 'No',
      optionIndex: idx >= 0 ? idx : 0,
      category: 'years_threshold'
    };
  }

  // 7b) Años / meses de experiencia ("How many years of experience...", "How many months...", "Años de experiencia")
  if (/\b(years of experience|months of experience|anos de experiencia|meses de experiencia|years experience|cuantos anos|cuantos meses|how many years|how many months|how many|experiencia en)\b/i.test(hay)) {
    const isMonths = /\b(months|meses)\b/i.test(hay);
    const numVal = isMonths ? String(yearsExp * 12) : String(yearsExp);
    const idx = matchBestOptionIndex(options, [
      new RegExp(`\\b(${yearsExp}|3-5|4-6|5\\+|3\\+|more than 3|mas de 3)\\b`, 'i'),
      /\b(3|4|5|6)\b/
    ]);
    const val = type === 'number' || options.length === 0 ? numVal : (options[idx] || numVal);
    return { matched: true, value: val, optionIndex: idx >= 0 ? idx : 0, category: 'years_experience' };
  }

  // 8) Nivel de inglés / español / idiomas (EN / ES / PT)
  if (
    /\b(english|ingles|inglesa|spanish|espanol|espanhola|language|idioma|bilingual|bilingue)\b.*\b(level|proficiency|fluency|fluencia|nivel|dominio|fluent|speaker|hablante)\b|\b(level|proficiency|fluency|fluencia|nivel|dominio)\b.*\b(english|ingles|inglesa|spanish|espanol|espanhola|language|idioma)\b|\b(english level|nivel de ingles|proficiency in english|spanish level|nivel de espanol|language proficiency)\b/i.test(hay)
  ) {
    const isSpanishQ = /spanish|espanol|espanhola/i.test(hay) && !/english|ingles|inglesa/i.test(hay);
    const idx = matchBestOptionIndex(
      options,
      isSpanishQ
        ? [/\b(native|nativo|bilingual|bilingue|fluent|fluente|avanzado|avancado|c2|c1)\b/i, /^\s*(yes|si|sim)\b/i]
        : [/\b(fluent|fluente|full professional|professional|advanced|avanzado|avancado|c1|c2|b2|bilingual|bilingue|proficient|business|native|nativo)\b/i, /^\s*(yes|si|sim)\b/i]
    );
    const safeIdx = idx >= 0 ? idx : options.findIndex((o) => !/^\s*(none|no|basic|basico|beginner|a1|a2|ninguno)\b/i.test(o));
    const finalIdx = safeIdx >= 0 ? safeIdx : 0;
    const val = isSpanishQ ? (isEnglish ? 'Native / Bilingual' : 'Nativo') : (isEnglish ? 'Full Professional (C1)' : 'Avanzado (C1)');
    return { matched: true, value: options[finalIdx] || val, optionIndex: finalIdx, category: 'language' };
  }

  // 9) Expectativa salarial / Salary / Compensation (siempre entero limpio en cajas de texto para compatibilidad con LinkedIn Easy Apply y GetOnBoard)
  if (/\b(salary|salario|sueldo|expectativa salarial|pretension salarial|compensation|remuneracion|desired pay|rate|gehaltsvorstellung|stundensatz)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/negotiable|negociable|market|acorde|flexible|30.*50|40.*60/i]);
    const rawProfSal = String(profile.expected_salary || '').trim();
    const numericSalary = /^\d{4,7}$/.test(rawProfSal) ? rawProfSal : '42000';
    return { matched: true, value: options[idx] || numericSalary, optionIndex: idx >= 0 ? idx : 0, category: 'salary' };
  }

  // 10) Fecha de inicio / Disponibilidad / Notice period
  if (/\b(start date|fecha de inicio|availability|disponibilidad|available from|notice period|preaviso|incorporacion|when can you start|cuando podrias empezar|ab wann|fruhestens)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/immediate|inmediata|immediately|now|asap|1 week|2 weeks|15 dias/i]);
    const val = type === 'date'
      ? new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
      : (isEnglish ? 'Immediately' : (profile.availability || 'Inmediata'));
    return { matched: true, value: options[idx] || val, optionIndex: idx >= 0 ? idx : 0, category: 'availability' };
  }

  // 11) ¿Cómo nos conociste? / Referral / Source
  if (/\b(how did you hear|how did you find|como nos conociste|where did you hear|referral|source|fuente|donde viste)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/linkedin|job board|portal|career website|website|online|other|otro/i]);
    return { matched: true, value: options[idx] || 'LinkedIn', optionIndex: idx >= 0 ? idx : 0, category: 'referral' };
  }

  // 12) Empresa actual y puesto actual / situación laboral
  if (/\b(employment status|situacion laboral)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/employed|freelance|self-employed|autonomo|activo/i]);
    return { matched: true, value: options[idx] || 'Employed', optionIndex: idx >= 0 ? idx : 0, category: 'employmentStatus' };
  }
  if (/\b(current company|most recent company|current employer|current or previous employer|previous employer|name of your current|company name|empresa actual|ultimo empleador|ultima empresa|where are you currently working)\b/i.test(hay)) {
    return { matched: true, value: currentCompany, optionIndex: 0, category: 'currentCompany' };
  }
  if (/\b(current title|current role|current or previous job title|job title|puesto actual|cargo actual|most recent title)\b|^title(\s*\*)?$/i.test(hay)) {
    return { matched: true, value: currentTitle, optionIndex: 0, category: 'currentTitle' };
  }

  // 13) Nombre / Apellidos / Nombre completo
  if (/preferred name|preferred first name|nombre preferido|\b(first name|firstname|given name|given-name|fname)\b|^nombre(\s*\*)?$/i.test(hay)) {
    return { matched: true, value: first, optionIndex: 0, category: 'firstName' };
  }
  if (/\b(last name|lastname|surname|apellidos|apellido|family name|lname)\b/i.test(hay)) {
    return { matched: true, value: last, optionIndex: 0, category: 'lastName' };
  }
  if (/\b(full name|fullname|nombre completo|nombre y apellidos|your name|candidate name)\b|^name(\s*\*)?$/i.test(hay)) {
    return { matched: true, value: profile.full_name || `${first} ${last}`, optionIndex: 0, category: 'fullName' };
  }

  // 14) Email y Teléfono (distinguiendo prefijo internacional / Country Phone Code)
  if (/\b(email|e-mail|correo|correo electronico)\b/i.test(hay)) {
    return { matched: true, value: profile.email || '', optionIndex: 0, category: 'email' };
  }
  if (/\b(phone|telefono|mobile|movil|celular|contact number|whatsapp|\btel\b|country code|prefijo)\b/i.test(hay)) {
    if (
      /country.*code|phone.*code|dial.*code|calling.*code|prefijo|codigo de pais|indicativo/i.test(hay) ||
      (options.length > 0 && options.some((o) => /\+\d+/.test(o)))
    ) {
      const idx = matchBestOptionIndex(options, [/spain|espana|\besp\b|\+34\b/i]);
      return { matched: true, value: options[idx] || '+34', optionIndex: idx >= 0 ? idx : 0, category: 'phonePrefix' };
    }
    return { matched: true, value: profile.phone || '+34 600 000 000', optionIndex: 0, category: 'phone' };
  }

  // 15) Ubicación / Ciudad / País / Código postal
  if (/\b(country|pais|nacionalidad|nationality)\b/i.test(hay)) {
    const locParts = String(profile.location || 'España').split(',').map((s) => s.trim()).filter(Boolean);
    const country = locParts[locParts.length - 1] || 'Spain';
    const idx = matchBestOptionIndex(options, [/spain|espana/i], country);
    return { matched: true, value: options[idx] || country, optionIndex: idx >= 0 ? idx : 0, category: 'country' };
  }
  if (/\b(location|ubicacion|ciudad|city|residence|residencia|direccion|address|state|provincia)\b/i.test(hay)) {
    const city = String(profile.location || 'Madrid, España').split(',')[0].trim() || 'Madrid';
    const idx = matchBestOptionIndex(options, [/madrid|spain|espana|remote|remoto|europe/i], city);
    return { matched: true, value: options[idx] || profile.location || 'Madrid, España', optionIndex: idx >= 0 ? idx : 0, category: 'location' };
  }
  if (/\b(postal|zip|codigo postal|postcode|\bcp\b)\b/i.test(hay)) {
    return { matched: true, value: '28001', optionIndex: 0, category: 'postal' };
  }

  // 16) Enlaces (LinkedIn normalizado con https://www.linkedin.com/in/ para pasar validadores estrictos, GitHub, Portfolio/Web)
  if (/\blinkedin\b/i.test(hay)) {
    let li = String(profile.linkedin_url || profile.linkedin || '').trim();
    if (li && !/^https?:\/\//i.test(li)) li = `https://${li}`;
    li = li.replace(/^https?:\/\/linkedin\.com\//i, 'https://www.linkedin.com/');
    return { matched: Boolean(li), value: li, optionIndex: 0, category: 'linkedin' };
  }
  if (/\b(github|gitlab|repositorio)\b/i.test(hay) && !/worked at|employ/i.test(hay)) {
    return { matched: Boolean(profile.github_url || profile.github || profile.website || profile.portfolio), value: profile.github_url || profile.github || profile.website || profile.portfolio || '', optionIndex: 0, category: 'github' };
  }
  if (/\b(website|sitio web|portfolio|portafolio|url personal|personal url|blog|youtube|twitter|x\.com)\b/i.test(hay)) {
    const webVal = profile.website || profile.portfolio || profile.linkedin_url || profile.linkedin || '';
    return { matched: Boolean(webVal), value: webVal, optionIndex: 0, category: 'website' };
  }

  // 17) Motivación específica ("Why are you interested in working at <company>?") — 1ª persona directa, 0% AI slop, hechos reales
  if (/\b(why are you interested in working|why do you want to work|por que te interesa trabajar|por que quieres trabajar|why this company|why join)\b/i.test(hay)) {
    const compLabel = String(company || '').trim();
    const isFal = /\bfal(\.ai)?\b/i.test(`${rawLabel} ${compLabel}`);
    if (isFal) {
      return {
        matched: true,
        value: `I build with fal's generative media APIs (Flux and video/image inference pipelines) in my own AI products—TheOne creative suite and UncerAI—and bring ${yearsExp}+ years growing technical, Web3, and SaaS audiences (including +400% growth and $20M+ volume at WEEX Exchange, plus building OmniPost Studio for multi-channel distribution). I want to pair that hands-on builder perspective with fal's ${jobTitle || 'Marketing'} motion.`,
        optionIndex: 0,
        category: 'why_company'
      };
    }
    const targetName = compLabel || 'your team';
    const concise = isEnglish
      ? `Over the past ${yearsExp}+ years I have scaled digital communities, product marketing, and content engines across Web3, fintech, and AI—including +400% growth at WEEX Exchange and shipping my own AI products (OmniPost Studio, UncerAI, TheOne). I want to bring that hands-on execution and builder mindset directly to ${targetName}${jobTitle ? ` as ${jobTitle}` : ''}.`
      : `Durante más de ${yearsExp} años he escalado comunidades digitales, marketing de producto y motores de contenido en Web3, fintech e IA (incluyendo +400% de crecimiento en WEEX Exchange y la creación de mis propios productos de IA: OmniPost Studio, UncerAI y TheOne). Quiero aportar esa ejecución directa al equipo de ${targetName}.`;
    return { matched: true, value: concise, optionIndex: 0, category: 'why_company' };
  }

  // 17b) Carta de presentación / Resumen / Motivación / Por qué contratarte
  if (/\b(cover letter|carta de presentacion|mensaje|message|why do you want|por que quieres|why should we|por que deberiamos|why this role|what makes you|que te hace|tell us about|cuentanos sobre|describe your experience|describe tu experiencia|motivation|motivo|additional information|informacion adicional|summary|sobre mi|about you|bio|pitch)\b/i.test(hay)) {
    const text = coverLetter || profile.summary || (isEnglish
      ? `${currentTitle} with ${yearsExp}+ years of experience in Social Media, Community Management, Growth Marketing, and content strategy.`
      : `${currentTitle} con más de ${yearsExp} años de experiencia en Social Media, Community Management, Growth Marketing y estrategia de contenidos.`);
    if (text) return { matched: true, value: text.slice(0, 1800), optionIndex: 0, category: 'coverLetter' };
  }

  // 18) Titular profesional / Headline
  if (/\b(headline|titular|professional title|titulo profesional)\b/i.test(hay)) {
    return { matched: true, value: currentTitle, optionIndex: 0, category: 'headline' };
  }

  // 19) Nivel educativo / Titulación / Universidad
  if (/\b(degree|education level|highest level of education|nivel de estudios|titulacion|estudios|bachelor|universidad|university|school)\b/i.test(hay)) {
    const edu = parseJsonSafe(profile.education, []);
    const school = edu[0]?.institution || edu[0]?.school || 'Universidad';
    if (/\b(university|school|institution|universidad|centro|institucion)\b/i.test(hay) && !options.length) {
      return { matched: true, value: school, optionIndex: 0, category: 'school' };
    }
    const idx = matchBestOptionIndex(options, [/bachelor|grado|licenciatura|university|universitario|master|college/i]);
    return {
      matched: true,
      value: options[idx] || edu[0]?.degree || (isEnglish ? "Bachelor's Degree" : 'Grado Universitario'),
      optionIndex: idx >= 0 ? idx : 0,
      category: 'education'
    };
  }

  // 20) Mayoría de edad (+18), verificación de antecedentes, disponibilidad horaria o preguntas binarias de cumplimiento
  if (/\b(18 years|over 18|at least 18|mayor de 18|mayor de edad|legal age|background check|antecedentes|comfortable working|estas de acuerdo|can you work|puedes trabajar|commute|desplazarte)\b/i.test(hay)) {
    const idx = matchBestOptionIndex(options, [/^\s*(yes|si|sim|ano)\b/i]);
    return { matched: true, value: isEnglish ? 'Yes' : 'Sí', optionIndex: idx >= 0 ? idx : 0, category: 'compliance_yes' };
  }

  return { matched: false };
}
