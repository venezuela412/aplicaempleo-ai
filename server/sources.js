// Registro de fuentes de empleo. Cada fuente expone fetchJobs(opts) => [jobNormalizado].
// jobNormalizado: { source, title, company, description, url, applyUrl, location, remote, tags[], postedAt }

// Normaliza cualquier formato de fecha (ISO string, unix s, unix ms, "YYYY-MM-DD HH:mm:ss") a ISO.
// Devuelve null si no se puede interpretar (los nulls van al final al ordenar por frescura).
function toIso(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  let d = null;
  if (!isNaN(n) && String(v).trim() !== '') {
    // Unix en segundos (~10 dígitos) o milisegundos (~13 dígitos)
    if (n > 1e12) d = new Date(n);
    else if (n > 1e9) d = new Date(n * 1000);
  }
  if (!d) {
    const s = String(v).replace(' ', 'T');
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) d = parsed;
  }
  return d && !isNaN(d.getTime()) ? d.toISOString() : null;
}
//
// Fuentes confirmadas sin clave: RemoteOK, Arbeitnow (Europa), Jobicy (remoto).
// Web3.career requiere API key (el usuario la pega). "custom" admite cualquier feed JSON/RSS.

// Decodifica entidades HTML comunes, incluidas numéricas (&#8211; &#xe9; …)
// y variantes SIN punto y coma final que algunas APIs devuelven ("&lt;Job Position&gt").
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);?/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } })
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;?/gi, '&').replace(/&lt;?/gi, '<').replace(/&gt;?/gi, '>')
    .replace(/&quot;?/gi, '"').replace(/&apos;?/gi, "'").replace(/&#39;?/g, "'");
}

// Repara mojibake UTF-8 doble-codificado ("DiseÃ±ador" → "Diseñador").
// Solo re-decodifica si el texto muestra los patrones típicos (Ã/Â + continuación)
// y el resultado reduce esos artefactos; si no, devuelve el original intacto.
function fixMojibake(s) {
  const str = String(s || '');
  if (!/[ÃÂ][-¿€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ¡-ÿ]/.test(str)) return str;
  try {
    const repaired = Buffer.from(str, 'latin1').toString('utf8');
    const count = (t) => (t.match(/[ÃÂ]/g) || []).length + (t.match(/�/g) || []).length * 2;
    return count(repaired) < count(str) ? repaired : str;
  } catch { return str; }
}

// Limpieza estándar para CUALQUIER texto que venga de una fuente externa
// (título, empresa, ubicación…): entidades + mojibake + espacios.
function cleanText(s) {
  return fixMojibake(decodeEntities(String(s || ''))).replace(/\s+/g, ' ').trim();
}

function stripHtml(s) {
  const noTags = String(s || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return cleanText(noTags);
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'AplicaEmpleo/1.0 (+local-first)', Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchHtml(url, headers = {}, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,es;q=0.8,pt;q=0.7',
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Convierte fechas relativas ("38m ago", "2h ago", "Yesterday", "Today", "Oct, 23") a ISO
function parseRelativeOrLooseDate(raw) {
  const iso = toIso(raw);
  if (iso) return iso;
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  const now = Date.now();
  if (s === 'today' || s === 'hoy' || s === 'hoje' || s === 'dnes' || s === 'just now') {
    return new Date(now - 10 * 60000).toISOString();
  }
  if (s === 'yesterday' || s === 'ayer' || s === 'ontem' || s === 'včera' || s === 'vcera') {
    return new Date(now - 24 * 3600000).toISOString();
  }
  const mRel = s.match(/(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)\b/);
  if (mRel) {
    const n = parseInt(mRel[1], 10);
    const unit = mRel[2][0];
    const mult = unit === 'm' ? 60000 : unit === 'h' ? 3600000 : unit === 'd' ? 86400000 : 7 * 86400000;
    return new Date(now - n * mult).toISOString();
  }
  // "Oct, 23" o "Oct 23"
  const mMonth = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[,\s]+(\d{1,2})\b/i);
  if (mMonth) {
    const year = new Date().getFullYear();
    const d = new Date(`${mMonth[1]} ${mMonth[2]}, ${year}`);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

// Helper ligero con navegador secundario compartido en BrowserManager (Fase 2.7 - evita abrir un Chromium por fuente)
async function withHeadlessPage(fn, timeoutMs = 18000) {
  const { browserManager } = await import('./browser.js');
  return browserManager.withScraperPage(fn, timeoutMs);
}

function pickSearchQueries(keywords = [], max = 2, fallback = 'marketing') {
  const clean = (keywords || []).map(k => String(k || '').trim()).filter(Boolean);
  if (!clean.length) return [fallback];
  const out = [];
  const shortSingle = clean.find(k => !k.includes(' ') && k.length >= 3);
  const phrase = clean.find(k => k.includes(' '));
  if (shortSingle) out.push(shortSingle);
  if (phrase && !out.includes(phrase)) out.push(phrase);
  for (const k of clean) {
    if (out.length >= max) break;
    if (!out.includes(k)) out.push(k);
  }
  return out.slice(0, max);
}

// --- Parser RSS mínimo (sin dependencias) ---
function parseRss(xml) {
  const items = [];
  const itemRe = /<item[\s\S]*?<\/item>/gi;
  const block = xml.match(itemRe) || [];
  for (const it of block) {
    const g = (re) => { const m = it.match(re); return m ? m[1].trim() : ''; };
    const cd = (re) => {
      const m = it.match(re);
      if (!m) return '';
      return (m[1] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
    };
    const rawDescHtml = decodeEntities(cd(/<description[^>]*>([\s\S]*?)<\/description>/i));
    const itemLink = cd(/<link[^>]*>([\s\S]*?)<\/link>/i) || g(/<link[^>]*href="([^"]+)"/i);
    // Si la descripción pública del feed RSS ya incluye el enlace directo al ATS público de la empresa
    // (Greenhouse, Lever, Ashby, Workable, Recruitee, Breezy, BambooHR, SmartRecruiters, Teamtailor, Personio), usarlo directamente.
    const atsMatch = rawDescHtml.match(
      /https?:\/\/(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|[a-z0-9-]+\.recruitee\.com|[a-z0-9-]+\.breezy\.hr|[a-z0-9-]+\.bamboohr\.com|jobs\.smartrecruiters\.com|[a-z0-9-]+\.teamtailor\.com|[a-z0-9-]+\.jobs\.personio\.(?:de|com))\/[^\s"'<>]+/i
    );
    items.push({
      source: 'Custom',
      // La mayoría de feeds RSS de empleo omiten autor/creator: usar un
      // marcador para que filterJobs (que exige company) no descarte TODO el feed.
      title: stripHtml(cd(/<title[^>]*>([\s\S]*?)<\/title>/i)),
      company: stripHtml(g(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i) || g(/<author[^>]*>([\s\S]*?)<\/author>/i)) || 'Vía feed',
      description: stripHtml(rawDescHtml),
      url: itemLink,
      applyUrl: atsMatch ? atsMatch[0] : itemLink,
      location: g(/<location[^>]*>([\s\S]*?)<\/location>/i),
      remote: true,
      tags: [],
      postedAt: toIso(cd(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || cd(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i))
    });
  }
  return items;
}

const SOURCES = {
  remoteok: {
    label: 'RemoteOK', needsKey: false, region: 'Mundo (remoto)',
    async fetchJobs() {
      const data = await fetchJson('https://remoteok.com/api');
      const jobs = Array.isArray(data) ? data.slice(1) : [];
      return jobs.filter(j => j.position && j.company).map(j => {
        const abs = (u) => (u ? (String(u).startsWith('http') ? u : 'https://remoteok.com' + u) : '');
        const loc = cleanText(j.location);
        return {
          source: 'RemoteOK',
          title: cleanText(j.position), company: cleanText(j.company),
          description: stripHtml(j.description) + '. ' + (Array.isArray(j.tags) ? j.tags.join(', ') : ''),
          url: abs(j.url), applyUrl: abs(j.apply_now || j.url),
          location: loc,
          // Su API ya NO es solo-remoto: trae también presenciales (tiendas, hospitales…).
          // Solo es remoto si la ubicación lo dice o viene vacía.
          remote: !loc || /remote|anywhere|worldwide|global/i.test(loc),
          tags: Array.isArray(j.tags) ? j.tags : [],
          postedAt: toIso(j.date || j.epoch)
        };
      });
    }
  },

  remotive: {
    label: 'Remotive (Remoto)', needsKey: false, region: 'Mundo (remoto, EE.UU. incl.)',
    async fetchJobs({ keywords = [] } = {}) {
      // Un fetch por categoría + una búsqueda por la primera frase clave
      const urls = ['https://remotive.com/api/remote-jobs?category=marketing&limit=60'];
      const phrase = keywords.find(k => k.includes(' ')) || keywords[0];
      if (phrase) urls.push(`https://remotive.com/api/remote-jobs?search=${encodeURIComponent(phrase)}&limit=40`);
      const seen = new Set(); const out = [];
      for (const u of urls) {
        try {
          const data = await fetchJson(u);
          for (const j of (data.jobs || [])) {
            if (!j.title || !j.company_name || seen.has(j.url)) continue;
            seen.add(j.url);
            out.push({
              source: 'Remotive',
              title: cleanText(j.title), company: cleanText(j.company_name),
              description: stripHtml(j.description).slice(0, 6000),
              url: j.url || '', applyUrl: j.url || '',
              location: cleanText(j.candidate_required_location || ''),
              remote: true, tags: Array.isArray(j.tags) ? j.tags : [],
              postedAt: toIso(j.publication_date)
            });
          }
        } catch { /* una URL caída no rompe la fuente */ }
      }
      return out;
    }
  },

  themuse: {
    label: 'The Muse (EE.UU.)', needsKey: false, region: 'EE.UU. principalmente',
    async fetchJobs() {
      // Categorías de marketing/comunicación, 2 páginas cada una (~80 ofertas)
      const cats = ['Advertising and Marketing', 'Media, PR, and Communications'];
      const seen = new Set(); const out = [];
      for (const cat of cats) {
        for (let page = 1; page <= 2; page++) {
          try {
            const data = await fetchJson(`https://www.themuse.com/api/public/jobs?category=${encodeURIComponent(cat)}&page=${page}`);
            for (const j of (data.results || [])) {
              const url = j.refs && j.refs.landing_page;
              if (!j.name || !j.company || !j.company.name || !url || seen.has(url)) continue;
              seen.add(url);
              const locs = (j.locations || []).map(l => l.name).join('; ');
              out.push({
                source: 'TheMuse',
                title: cleanText(j.name), company: cleanText(j.company.name),
                description: stripHtml(j.contents || '').slice(0, 6000),
                url, applyUrl: url,
                location: cleanText(locs),
                remote: /flexible|remote/i.test(locs),
                tags: (j.levels || []).map(l => l.name),
                postedAt: toIso(j.publication_date)
              });
            }
          } catch { /* página caída: seguir */ }
        }
      }
      return out;
    }
  },

  getonboard: {
    label: 'GetOnBoard (LATAM)', needsKey: false, region: 'Latinoamérica y España',
    async fetchJobs({ keywords = [] } = {}) {
      const cats = ['marketing-digital', 'diseno-ux', 'programacion'];
      const seen = new Set(); const out = [];
      const parseItem = (it) => {
        const a = it.attributes || {};
        const url = (it.links && it.links.public_url) || (it.id ? `https://www.getonbrd.com/jobs/${it.id}` : '');
        if (!a.title || !url || seen.has(url)) return;
        seen.add(url);
        const company = a.company && a.company.data && a.company.data.attributes && a.company.data.attributes.name;
        const asList = (v) => {
          if (Array.isArray(v)) return v.map(x => (x && typeof x === 'object') ? (x.name || x.city || Object.values(x).find(s => typeof s === 'string') || '') : String(x || '')).filter(Boolean).join(', ');
          if (v && typeof v === 'object') return Object.values(v).filter(s => typeof s === 'string').join(', ');
          return String(v || '');
        };
        const cities = asList(a.location_cities);
        const countries = asList(a.countries);
        out.push({
          source: 'GetOnBoard',
          title: cleanText(a.title), company: cleanText(company || 'Vía GetOnBoard'),
          description: stripHtml(`${a.description_headline || ''} ${a.description || ''} ${a.functions || ''} ${a.desirable || ''}`).slice(0, 6000),
          url, applyUrl: url,
          location: cleanText([cities, countries, 'Latinoamérica'].filter(Boolean).join(' · ')),
          remote: !!a.remote,
          tags: Array.isArray(a.tags) ? a.tags : [],
          postedAt: toIso(a.published_at)
        });
      };
      for (const q of pickSearchQueries(keywords, 2, '')) {
        if (!q) continue;
        try {
          const data = await fetchJson(`https://www.getonbrd.com/api/v0/search/jobs?query=${encodeURIComponent(q)}&per_page=30&expand=%5B%22company%22%5D`, { 'User-Agent': BROWSER_UA });
          for (const it of (data.data || [])) parseItem(it);
        } catch { /* seguir con categorías */ }
      }
      for (const cat of cats) {
        try {
          const data = await fetchJson(`https://www.getonbrd.com/api/v0/categories/${cat}/jobs?per_page=40&expand=%5B%22company%22%5D`, { 'User-Agent': BROWSER_UA });
          for (const it of (data.data || [])) parseItem(it);
        } catch (e) { console.warn(`[GetOnBoard] categoría ${cat}: ${e.message}`); }
      }
      return out;
    }
  },

  workingnomads: {
    label: 'Working Nomads (Remoto)', needsKey: false, region: 'Mundo (remoto)',
    async fetchJobs() {
      const data = await fetchJson('https://www.workingnomads.com/api/exposed_jobs/');
      return (Array.isArray(data) ? data : []).filter(j => j.title && j.company_name).map(j => ({
        source: 'WorkingNomads',
        title: cleanText(j.title), company: cleanText(j.company_name),
        description: stripHtml(j.description || '').slice(0, 6000),
        url: j.url || '', applyUrl: j.url || '',
        location: cleanText(j.location || ''), remote: true,
        tags: String(j.tags || '').split(',').map(s => s.trim()).filter(Boolean),
        postedAt: toIso(j.pub_date)
      }));
    }
  },

  weworkremotely: {
    label: 'WeWorkRemotely', needsKey: false, region: 'Mundo (remoto, EE.UU. incl.)',
    async fetchJobs() {
      const feeds = [
        'https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss',
        'https://weworkremotely.com/remote-jobs.rss',
        'https://weworkremotely.com/categories/remote-design-jobs.rss',
        'https://weworkremotely.com/categories/remote-management-and-finance-jobs.rss',
        'https://weworkremotely.com/categories/remote-customer-support-jobs.rss'
      ];
      const seen = new Set();
      const out = [];
      for (const feedUrl of feeds) {
        try {
          const res = await fetch(feedUrl, {
            headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(15000)
          });
          if (!res.ok) continue;
          const items = parseRss(await res.text());
          for (const it of items) {
            if (!it.url || seen.has(it.url)) continue;
            seen.add(it.url);
            const m = it.title.match(/^([^:]{2,60}):\s*(.+)$/);
            out.push({
              ...it,
              source: 'WeWorkRemotely',
              company: m ? cleanText(m[1]) : it.company,
              title: m ? cleanText(m[2]) : it.title,
              remote: true
            });
          }
        } catch { /* seguir con el siguiente feed */ }
      }
      return out;
    }
  },

  arbeitnow: {
    label: 'Arbeitnow (Europa)', needsKey: false, region: 'Europa / Remoto',
    async fetchJobs() {
      const data = await fetchJson('https://www.arbeitnow.com/api/job-board-api');
      return (data.data || []).map(j => ({
        source: 'Arbeitnow',
        title: cleanText(j.title), company: cleanText(j.company_name),
        description: stripHtml(j.description),
        url: j.url || '', applyUrl: j.url || '',
        location: cleanText(j.location), remote: !!j.remote,
        tags: Array.isArray(j.tags) ? j.tags : [],
        postedAt: toIso(j.created_at)
      }));
    }
  },

  jobicy: {
    label: 'Jobicy (Remoto)', needsKey: false, region: 'Mundo (remoto)',
    async fetchJobs() {
      const data = await fetchJson('https://jobicy.com/api/v2/remote-jobs');
      return (data.jobs || []).map(j => ({
        source: 'Jobicy',
        title: cleanText(j.jobTitle), company: cleanText(j.companyName),
        description: stripHtml(j.jobDescription || j.jobExcerpt || ''),
        url: j.url || '', applyUrl: j.url || '',
        location: cleanText(Array.isArray(j.jobGeo) ? j.jobGeo.join(', ') : (j.jobGeo || '')),
        remote: true, tags: Array.isArray(j.jobIndustry) ? j.jobIndustry : [],
        postedAt: toIso(j.pubDate)
      }));
    }
  },

  web3career: {
    label: 'Web3.career', needsKey: true, region: 'Web3 / Crypto',
    async fetchJobs({ apiKey, keywords }) {
      if (!apiKey) throw new Error('Web3.career requiere una API key (configúrala en el panel)');
      // Endpoint documentado; el usuario aporta su clave. Best-effort: tolera variaciones de esquema.
      const base = 'https://web3.career/api/jobs';
      const qs = new URLSearchParams({ limit: '50' });
      if (keywords && keywords.length) qs.set('keyword', keywords[0]);
      let data;
      try { data = await fetchJson(`${base}?${qs.toString()}`, { Authorization: `Bearer ${apiKey}` }); }
      catch { data = await fetchJson(`${base}?${qs.toString()}`, { 'X-API-Key': apiKey }); }
      const jobs = data.jobs || data.data || (Array.isArray(data) ? data : []);
      return jobs.filter(j => j).map(j => ({
        source: 'Web3.career',
        title: cleanText(j.title || j.position || j.job_title),
        company: cleanText(j.company || j.company_name),
        description: stripHtml(j.description || j.job_description || ''),
        url: j.url || j.link || '', applyUrl: j.apply_url || j.url || '',
        location: cleanText(j.location || j.region || ''), remote: j.remote !== false,
        tags: Array.isArray(j.tags) ? j.tags : [],
        postedAt: toIso(j.date || j.created_at || j.published_at || j.posted_at)
      }));
    }
  },

  companyboards: {
    label: 'Portales de empresas (Ashby / Greenhouse / Lever)', needsKey: false, region: 'Mundo (IA / Web3 / Tech)',
    // Empleos publicados DENTRO de la web de cada empresa (su página "Careers"),
    // leídos de las APIs públicas oficiales (Ashby, Greenhouse y Lever).
    // Máxima conversión: formulario público directo sin anti-bot de agregadores.
    async fetchJobs({ keywords = [], extraSlugs = '' } = {}) {
      const GH_DEFAULT = ['coinbase', 'binance', 'stripe', 'reddit', 'gitlab', 'discord', 'duolingo', 'figma', 'cloudflare', 'anthropic'];
      const ASHBY_DEFAULT = ['fal-ai', 'linear', 'perplexity', 'elevenlabs', 'ramp', 'replit', 'notion', 'supabase'];
      const LEVER_DEFAULT = ['ledger'];
      const gh = new Set(GH_DEFAULT);
      const ashby = new Set(ASHBY_DEFAULT);
      const lever = new Set(LEVER_DEFAULT);
      // El usuario puede añadir más: "empresa" (greenhouse), "ashby:empresa" o "lever:empresa"
      for (const raw of String(extraSlugs || '').split(',').map(s => s.trim()).filter(Boolean)) {
        if (raw.startsWith('lever:')) lever.add(raw.slice(6));
        else if (raw.startsWith('ashby:')) ashby.add(raw.slice(6));
        else gh.add(raw.replace(/^greenhouse:/, ''));
      }
      const pretty = (slug) => slug.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
      const titleMatches = (title, dept = '') => relevanceHits({ title: `${title} ${dept}`, description: '' }, keywords).length > 0;
      const out = [];

      for (const slug of ashby) {
        try {
          const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
          const matches = (data.jobs || []).filter(j => j.title && titleMatches(j.title, j.department || j.team || '')).slice(0, 8);
          for (const j of matches) {
            const loc = cleanText(j.location || '');
            const url = j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}/application`;
            out.push({
              source: 'CompanyBoards',
              title: cleanText(j.title),
              company: pretty(slug),
              description: stripHtml(j.descriptionHtml || j.descriptionPlain || '').slice(0, 6000),
              url: j.jobUrl || url,
              applyUrl: url,
              location: loc,
              remote: Boolean(j.isRemote) || /remote|anywhere|worldwide/i.test(loc),
              tags: [j.department, j.team].filter(Boolean),
              postedAt: toIso(j.publishedAt)
            });
          }
        } catch { /* empresa caída: seguir */ }
      }

      for (const slug of gh) {
        try {
          const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
          const matches = (data.jobs || []).filter(j => j.title && titleMatches(j.title)).slice(0, 6);
          for (const j of matches) {
            let description = '';
            try {
              const detail = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${j.id}`);
              description = stripHtml(decodeEntities(detail.content || '')).slice(0, 6000);
            } catch { /* sin detalle: el título ya casó */ }
            const loc = cleanText(j.location && j.location.name);
            out.push({
              source: 'CompanyBoards',
              title: cleanText(j.title), company: pretty(slug),
              description, url: j.absolute_url || '', applyUrl: j.absolute_url || '',
              location: loc, remote: /remote|anywhere|worldwide/i.test(loc),
              tags: [], postedAt: toIso(j.updated_at)
            });
          }
        } catch { /* empresa caída: seguir */ }
      }

      for (const slug of lever) {
        try {
          const data = await fetchJson(`https://api.lever.co/v0/postings/${slug}?mode=json&limit=100`);
          for (const j of (Array.isArray(data) ? data : []).filter(j => j.text && titleMatches(j.text)).slice(0, 6)) {
            const loc = cleanText(j.categories && j.categories.location);
            out.push({
              source: 'CompanyBoards',
              title: cleanText(j.text), company: pretty(slug),
              description: cleanText(j.descriptionPlain || '').slice(0, 6000),
              url: j.hostedUrl || '', applyUrl: j.hostedUrl || '',
              location: loc, remote: /remote|anywhere|worldwide/i.test(loc),
              tags: [], postedAt: toIso(j.createdAt)
            });
          }
        } catch { /* empresa caída: seguir */ }
      }
      return out;
    }
  },

  // ═══ PORTALES CRIPTO / WEB3 ═════════════════════════════════════════════
  remote3: {
    label: 'Remote3 (Web3)', needsKey: false, region: 'Web3 / Crypto (Remoto)',
    async fetchJobs({ keywords = [] } = {}) {
      const urls = [
        'https://remote3.co/remote-web3-jobs',
        'https://remote3.co/jobs/marketing-jobs',
        'https://remote3.co/jobs/social-media-manager-jobs',
        'https://remote3.co/jobs/copywriting-jobs',
        'https://remote3.co/jobs/project-manager-jobs'
      ];
      if (keywords.some(k => /dev|engineer|solidity|rust|frontend|backend|fullstack/i.test(k))) {
        urls.push('https://remote3.co/jobs/front-end-developer-jobs');
      }
      const seen = new Set();
      const out = [];
      for (const pageUrl of urls.slice(0, 3)) {
        try {
          const html = await fetchHtml(pageUrl);
          const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,"(.*?)"\]\)/gs)].map(m => {
            try { return JSON.parse('"' + m[1] + '"'); } catch { return ''; }
          });
          // Mapa de referencias RSC ($17, $18...) para descripciones largas
          const refMap = {};
          for (const c of chunks) {
            const mRef = c.match(/^([0-9a-f]+):([\s\S]+)$/i);
            if (mRef) refMap['$' + mRef[1]] = mRef[2];
          }
          for (const c of chunks) {
            const idx = c.indexOf('"initialJobs":[');
            if (idx === -1) continue;
            // Extraer el array JSON de initialJobs balanceando corchetes
            const arrStart = c.indexOf('[', idx);
            if (arrStart === -1) continue;
            let depth = 0, inStr = false, esc = false, arrEnd = -1;
            for (let i = arrStart; i < c.length; i++) {
              const ch = c[i];
              if (esc) { esc = false; continue; }
              if (ch === '\\') { esc = true; continue; }
              if (ch === '"') { inStr = !inStr; continue; }
              if (!inStr) {
                if (ch === '[') depth++;
                else if (ch === ']') { depth--; if (depth === 0) { arrEnd = i; break; } }
              }
            }
            if (arrEnd === -1) continue;
            const jobs = JSON.parse(c.slice(arrStart, arrEnd + 1));
            for (const j of (Array.isArray(jobs) ? jobs : [])) {
              const company = cleanText((j.companies && j.companies.name) || 'Web3 Company');
              let title = cleanText(j.title || '');
              title = title.replace(/^Job Application for\s+/i, '').replace(new RegExp(`\\s+at\\s+${escapeReSrc(company)}$`, 'i'), '').trim();
              const url = j.slug ? `https://remote3.co/jobs/${j.slug}` : (j.apply_url || '');
              const applyUrl = j.apply_url || url;
              if (!title || !url || seen.has(url)) continue;
              seen.add(url);
              let rawDesc = String(j.description || '');
              if (rawDesc.startsWith('$') && refMap[rawDesc]) rawDesc = refMap[rawDesc];
              let cats = [];
              try { cats = Array.isArray(j.categories) ? j.categories : JSON.parse(j.categories || '[]'); } catch { cats = []; }
              const loc = cleanText(j.location || 'Worldwide');
              out.push({
                source: 'Remote3',
                title, company,
                description: (stripHtml(rawDesc) + ' ' + cats.join(' ')).trim().slice(0, 6000),
                url, applyUrl,
                location: loc,
                remote: j.is_worldwide !== false || /remote|worldwide|global|anywhere/i.test(loc),
                tags: cats,
                postedAt: toIso(j.live_at || j.created_at)
              });
            }
          }
        } catch { /* continuar con la siguiente categoría */ }
      }
      return out;
    }
  },

  cryptocurrencyjobs: {
    label: 'CryptocurrencyJobs.co', needsKey: false, region: 'Web3 / Crypto',
    async fetchJobs() {
      const out = [];
      const seen = new Set();
      // 1) Intentar feed RSS oficial (/index.xml)
      try {
        const xml = await fetchHtml('https://cryptocurrencyjobs.co/index.xml');
        if (!/laliga|bloqueo-de-ips/i.test(xml) && /<item[\s>]/i.test(xml)) {
          for (const it of parseRss(xml)) {
            if (!it.title || !it.url || seen.has(it.url)) continue;
            seen.add(it.url);
            const mAt = it.title.match(/^(.+?)\s+at\s+([^|-]+)$/i);
            out.push({
              ...it,
              source: 'CryptocurrencyJobs',
              title: mAt ? cleanText(mAt[1]) : it.title,
              company: mAt ? cleanText(mAt[2]) : (it.company !== 'Vía feed' ? it.company : 'Crypto Company'),
              remote: true
            });
          }
        }
      } catch { /* fallback a HTML / Playwright */ }
      if (out.length > 0) return out;

      // 2) Fallback HTML en páginas de categoría
      for (const pathUrl of ['https://cryptocurrencyjobs.co/marketing/', 'https://cryptocurrencyjobs.co/remote/', 'https://cryptocurrencyjobs.co/']) {
        try {
          const html = await fetchHtml(pathUrl);
          if (/laliga|bloqueo-de-ips/i.test(html)) break;
          const cardRe = /<li[^>]*class="[^"]*ais-Hits-item[^"]*"[\s\S]*?<\/li>|<article[\s\S]*?<\/article>/gi;
          for (const card of (html.match(cardRe) || [])) {
            const mHref = card.match(/<h[23][^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!mHref) continue;
            const url = mHref[1].startsWith('http') ? mHref[1] : `https://cryptocurrencyjobs.co${mHref[1]}`;
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(mHref[2]);
            const mComp = card.match(/<h[34][^>]*>([\s\S]*?)<\/h[34]>/i);
            const company = mComp ? stripHtml(mComp[1]) : 'Crypto Company';
            out.push({
              source: 'CryptocurrencyJobs',
              title, company,
              description: stripHtml(card).slice(0, 2000),
              url, applyUrl: url,
              location: /remote/i.test(card) ? 'Remote' : 'Global / Crypto',
              remote: true,
              tags: ['crypto', 'web3'],
              postedAt: null
            });
          }
        } catch { /* ignore */ }
      }
      return out;
    }
  },

  beincrypto: {
    label: 'BeInCrypto Jobs', needsKey: false, region: 'Web3 / Crypto',
    async fetchJobs() {
      const out = [];
      const seen = new Set();
      // Intentar HTTP directo primero; si Cloudflare bloquea, usar Playwright headless
      try {
        const data = await fetchJson('https://jobs.beincrypto.com/api/offers', { 'User-Agent': BROWSER_UA });
        for (const o of (data.offers || [])) {
          const url = o.careers_url || (o.slug ? `https://beincrypto.com/jobs/v/${o.slug}` : '');
          if (!o.title || !url || seen.has(url)) continue;
          seen.add(url);
          out.push({
            source: 'BeInCrypto',
            title: cleanText(o.title),
            company: cleanText(o.company_name || o.department || 'BeInCrypto'),
            description: stripHtml(o.description || o.requirements || '').slice(0, 6000),
            url, applyUrl: o.careers_apply_url || url,
            location: cleanText(o.location || o.city || 'Remote'),
            remote: o.remote !== false,
            tags: Array.isArray(o.tags) ? o.tags : ['crypto', 'web3'],
            postedAt: toIso(o.published_at || o.created_at)
          });
        }
      } catch { /* Cloudflare Challenge → usar Playwright */ }
      if (out.length > 0) return out;

      try {
        const items = await withHeadlessPage(async (page) => {
          await page.goto('https://beincrypto.com/jobs/', { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(2200);
          return await page.evaluate(() => {
            const links = [...document.querySelectorAll('a[href*="/v/"], a[href*="/o/"], a[href*="/jobs/"]')];
            return links.map(a => {
              const href = a.getAttribute('href') || '';
              const card = a.closest('div, li, article') || a;
              return {
                title: (a.innerText || '').trim(),
                href: href.startsWith('http') ? href : `https://beincrypto.com${href.startsWith('/') ? '' : '/'}${href}`,
                text: (card.innerText || '').trim()
              };
            }).filter(x => x.title.length > 3 && (/\/v\/|\/o\//.test(x.href)));
          });
        });
        for (const it of (items || [])) {
          if (seen.has(it.href)) continue;
          seen.add(it.href);
          out.push({
            source: 'BeInCrypto',
            title: cleanText(it.title.split('\n')[0]),
            company: 'BeInCrypto',
            description: cleanText(it.text).slice(0, 3000),
            url: it.href, applyUrl: it.href,
            location: 'Remote',
            remote: true,
            tags: ['crypto', 'web3'],
            postedAt: new Date().toISOString()
          });
        }
      } catch (e) { console.warn(`[BeInCrypto] ${e.message}`); }
      return out;
    }
  },

  // ═══ BRASIL (GUPY & VAGAS) ══════════════════════════════════════════════
  gupy: {
    label: 'Gupy (Brasil)', needsKey: false, region: 'Brasil / LATAM',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const seen = new Set();
      const out = [];
      for (const q of queries) {
        try {
          const html = await fetchHtml(`https://portal.gupy.io/job-search/term=${encodeURIComponent(q)}`);
          const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
          if (!m) continue;
          const nextData = JSON.parse(m[1]);
          const list = nextData?.props?.pageProps?.initialJobList?.data || nextData?.props?.pageProps?.jobs || [];
          for (const j of list) {
            const url = j.jobUrl || (j.id ? `https://portal.gupy.io/job/${j.id}` : '');
            if (!j.name || !url || seen.has(url)) continue;
            seen.add(url);
            const locParts = [j.city, j.state, j.country || 'Brasil'].filter(Boolean);
            const isRemote = j.workplaceType === 'remote' || !!j.isRemoteWork;
            if (isRemote) locParts.unshift('Remoto');
            out.push({
              source: 'Gupy',
              title: cleanText(j.name),
              company: cleanText(j.careerPageName || j.companyName || 'Empresa Gupy'),
              description: stripHtml(j.description || '').slice(0, 6000),
              url, applyUrl: url,
              location: cleanText(locParts.join(' · ')),
              remote: isRemote,
              tags: j.type ? [j.type] : [],
              postedAt: toIso(j.publishedDate || j.createdAt)
            });
          }
        } catch (e) { console.warn(`[Gupy] query "${q}": ${e.message}`); }
      }
      return out;
    }
  },

  vagas: {
    label: 'Vagas.com.br (Brasil)', needsKey: false, region: 'Brasil',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const seen = new Set();
      const out = [];
      for (const q of queries) {
        try {
          const slug = fold(q).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'marketing';
          const html = await fetchHtml(`https://www.vagas.com.br/vagas-de-${encodeURIComponent(slug)}`);
          const cards = html.match(/<li[^>]*class="[^"]*\bvaga\b[^"]*"[\s\S]*?<\/li>/gi) || [];
          for (const card of cards) {
            const mLink = card.match(/<a[^>]*class="[^"]*link-detalhes-vaga[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
                       || card.match(/<a[^>]*href="(\/vagas\/v\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!mLink) continue;
            const url = mLink[1].startsWith('http') ? mLink[1] : `https://www.vagas.com.br${mLink[1]}`;
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(mLink[2]);
            const mComp = card.match(/<span[^>]*class="[^"]*emprVaga[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
            const company = mComp ? stripHtml(mComp[1]) : 'Empresa Vagas.com.br';
            const mDesc = card.match(/<div[^>]*class="[^"]*detalhes[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
            const description = mDesc ? stripHtml(mDesc[1]).slice(0, 4000) : title;
            const mLoc = card.match(/<span[^>]*class="[^"]*vaga-local[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
            const loc = cleanText((mLoc ? stripHtml(mLoc[1]) : '') || 'Brasil');
            out.push({
              source: 'Vagas.com.br',
              title, company, description,
              url, applyUrl: url,
              location: loc.includes('Brasil') ? loc : `${loc} · Brasil`,
              remote: /remoto|home\s*office|teletrabalho/i.test(loc + ' ' + description),
              tags: [],
              postedAt: null
            });
          }
        } catch (e) { console.warn(`[Vagas.com.br] query "${q}": ${e.message}`); }
      }
      return out;
    }
  },

  // ═══ MALASIA (JOBSTREET & HIREDLY) ══════════════════════════════════════
  jobstreet: {
    label: 'JobStreet (Malasia)', needsKey: false, region: 'Malasia / Asia',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const seen = new Set();
      const out = [];
      for (const q of queries) {
        try {
          const apiUrl = `https://my.jobstreet.com/api/jobsearch/v5/search?siteKey=MY-Main&sourcesystem=houston&keywords=${encodeURIComponent(q)}&pageSize=30`;
          const data = await fetchJson(apiUrl, { 'User-Agent': BROWSER_UA });
          for (const j of (data.data || [])) {
            const id = j.id;
            const url = id ? `https://my.jobstreet.com/job/${id}` : '';
            const title = cleanText(j.title);
            const company = cleanText(j.companyName || (j.advertiser && j.advertiser.description) || 'JobStreet Employer');
            if (!title || !url || seen.has(url)) continue;
            seen.add(url);
            const locs = (j.locations || []).map(l => l.label || l.countryCode).filter(Boolean).join(', ');
            const bullets = Array.isArray(j.bulletPoints) ? j.bulletPoints.join('. ') : '';
            const workArr = j.workArrangements && Array.isArray(j.workArrangements.data)
              ? j.workArrangements.data.map(w => w.label && w.label.text).filter(Boolean).join(', ')
              : '';
            const desc = stripHtml([j.teaser, bullets, workArr].filter(Boolean).join(' — ')).slice(0, 5000);
            out.push({
              source: 'JobStreet MY',
              title, company, description: desc || title,
              url, applyUrl: url,
              location: cleanText([locs, 'Malaysia'].filter(Boolean).join(' · ')),
              remote: /remote|work from home|hybrid/i.test(`${locs} ${workArr} ${desc}`),
              tags: [],
              postedAt: toIso(j.listingDate)
            });
          }
        } catch (e) { console.warn(`[JobStreet] query "${q}": ${e.message}`); }
      }
      return out;
    }
  },

  hiredly: {
    label: 'Hiredly (Malasia)', needsKey: false, region: 'Malasia / Asia',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const seen = new Set();
      const out = [];
      for (const q of queries) {
        try {
          const html = await fetchHtml(`https://my.hiredly.com/jobs?search=${encodeURIComponent(q)}`);
          const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
          if (!m) continue;
          const nextData = JSON.parse(m[1]);
          const jobs = nextData?.props?.pageProps?.jobs || [];
          for (const j of jobs) {
            const url = j.slug ? `https://my.hiredly.com/jobs/${j.slug}` : (j.externalJobUrl || '');
            const applyUrl = j.externalJobUrl || url;
            const title = cleanText(j.title);
            const company = cleanText((j.company && j.company.name) || j.aggregatedCompanyName || 'Hiredly Employer');
            if (!title || !url || seen.has(url)) continue;
            seen.add(url);
            const skills = Array.isArray(j.skills) ? j.skills.map(s => s && s.name).filter(Boolean) : [];
            const loc = cleanText([j.stateRegion, j.location, 'Malaysia'].filter(Boolean).join(' · '));
            const desc = stripHtml([j.gptSummary, skills.join(', ')].filter(Boolean).join(' — ')).slice(0, 5000);
            out.push({
              source: 'Hiredly MY',
              title, company, description: desc || title,
              url, applyUrl,
              location: loc,
              remote: !!(j.globalHirePreferences && j.globalHirePreferences.workingArrangementRemote) || /remote|hybrid/i.test(`${loc} ${desc}`),
              tags: skills,
              postedAt: toIso(j.activeAt)
            });
          }
        } catch (e) { console.warn(`[Hiredly] query "${q}": ${e.message}`); }
      }
      return out;
    }
  },

  // ═══ REPÚBLICA CHECA (JOBS.CZ, EXPATS.CZ, JOBSPIN.CZ) ═══════════════════
  jobscz: {
    label: 'Jobs.cz (Chequia)', needsKey: false, region: 'República Checa / Europa',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const seen = new Set();
      const out = [];
      for (const q of queries) {
        try {
          const html = await fetchHtml(`https://www.jobs.cz/prace/?q%5B%5D=${encodeURIComponent(q)}`);
          const cards = html.match(/<article[^>]*class="[^"]*SearchResultCard[^"]*"[\s\S]*?<\/article>/gi) || [];
          for (const card of cards) {
            const mLink = card.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*SearchResultCard__titleLink[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
                       || card.match(/<h2[^>]*class="[^"]*SearchResultCard__title[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!mLink) continue;
            const url = decodeEntities(mLink[1]);
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(mLink[2]);
            const mComp = card.match(/<span translate="no">([\s\S]*?)<\/span>/i);
            const company = mComp ? stripHtml(mComp[1]) : 'Jobs.cz Employer';
            const mLoc = card.match(/data-test="serp-locality"[^>]*>([\s\S]*?)<\/li>/i);
            const loc = cleanText([(mLoc ? stripHtml(mLoc[1]) : 'Praha'), 'Czech Republic'].filter(Boolean).join(' · '));
            const mStatus = card.match(/class="[^"]*SearchResultCard__status[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
            const statusTxt = mStatus ? stripHtml(mStatus[1]) : '';
            out.push({
              source: 'Jobs.cz',
              title, company,
              description: stripHtml(card).slice(0, 3000),
              url, applyUrl: url,
              location: loc,
              remote: /home\s*office|z domova|remote/i.test(card),
              tags: [],
              postedAt: parseRelativeOrLooseDate(statusTxt)
            });
          }
        } catch (e) { console.warn(`[Jobs.cz] query "${q}": ${e.message}`); }
      }
      return out;
    }
  },

  expatscz: {
    label: 'Expats.cz (Chequia)', needsKey: false, region: 'República Checa / Inglés',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const urls = queries.map(q => `https://www.expats.cz/jobs/offers?q=${encodeURIComponent(q)}`);
      urls.push('https://www.expats.cz/jobs');
      const seen = new Set();
      const out = [];
      for (const u of urls) {
        try {
          const html = await fetchHtml(u);
          const cards = html.match(/<article>[\s\S]*?<\/article>/gi) || [];
          for (const card of cards) {
            const mLink = card.match(/<h3>\s*<a[^>]*href="(\/jobs\/offer\/[^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h3>/i);
            if (!mLink) continue;
            const url = `https://www.expats.cz${mLink[1]}`;
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(mLink[2]);
            const mComp = card.match(/<a[^>]*href="\/jobs\/offers\?u=\d+"[^>]*>([\s\S]*?)<\/a>/i)
                       || card.match(/<img[^>]*alt="([^"]+)"/i);
            const company = mComp ? stripHtml(mComp[1]) : 'Expats.cz Employer';
            const mCity = card.match(/<a[^>]*href="\/jobs\/offers\/(prague|brno|ostrava|czech-republic|remote)"[^>]*>([\s\S]*?)<\/a>/i);
            const city = mCity ? stripHtml(mCity[2]) : 'Prague';
            const mAge = card.match(/<div class="extras[^"]*">[\s\S]*?<span>([\s\S]*?)<\/span>/i);
            const ageTxt = mAge ? stripHtml(mAge[1]) : '';
            out.push({
              source: 'Expats.cz',
              title, company,
              description: stripHtml(card).slice(0, 3000),
              url, applyUrl: url,
              location: `${city} · Czech Republic`,
              remote: /remote|home office/i.test(card),
              tags: ['english'],
              postedAt: parseRelativeOrLooseDate(ageTxt)
            });
          }
        } catch (e) { console.warn(`[Expats.cz] ${e.message}`); }
      }
      return out;
    }
  },

  jobspin: {
    label: 'Jobspin.cz (Chequia)', needsKey: false, region: 'República Checa / Multilingüe',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, '');
      const apiUrls = [
        'https://www.jobspin.cz/wp-json/wp/v2/job-listings?per_page=35',
        ...queries.filter(Boolean).map(q => `https://www.jobspin.cz/wp-json/wp/v2/job-listings?per_page=25&search=${encodeURIComponent(q)}`)
      ];
      const seen = new Set();
      const out = [];
      for (const u of apiUrls) {
        try {
          const data = await fetchJson(u, { 'User-Agent': BROWSER_UA });
          for (const j of (Array.isArray(data) ? data : [])) {
            const url = j.link || '';
            const title = cleanText(j.title && j.title.rendered);
            if (!title || !url || seen.has(url)) continue;
            seen.add(url);
            const meta = j.meta || {};
            const company = cleanText(meta._company_name || 'Jobspin Employer');
            const loc = cleanText([meta._job_location || 'Prague', 'Czech Republic'].join(' · '));
            const applyUrl = (meta._application && /^https?:\/\//i.test(meta._application)) ? meta._application : url;
            const desc = stripHtml((j.content && j.content.rendered) || (j.excerpt && j.excerpt.rendered) || '').slice(0, 6000);
            out.push({
              source: 'Jobspin.cz',
              title, company, description: desc || title,
              url, applyUrl,
              location: loc,
              remote: !!meta._remote_position || /remote|hybrid|home office/i.test(`${loc} ${desc}`),
              tags: [],
              postedAt: toIso(j.date_gmt || j.date)
            });
          }
        } catch (e) { console.warn(`[Jobspin.cz] ${e.message}`); }
      }
      return out;
    }
  },

  // ═══ CHINA (ECHINACITIES, SMARTSHANGHAI, HIREDCHINA, ZHIPIN, LIEPIN) ═════
  echinacities: {
    label: 'eChinacities', needsKey: false, region: 'China / Asia',
    async fetchJobs({ keywords = [] } = {}) {
      const queries = pickSearchQueries(keywords, 2, 'marketing');
      const urls = [
        ...queries.map(q => `https://jobs.echinacities.com/jobs/search?keyword=${encodeURIComponent(q)}`),
        'https://jobs.echinacities.com/Shanghai-jobs',
        'https://jobs.echinacities.com/Shenzhen-jobs',
        'https://jobs.echinacities.com/Beijing-jobs'
      ];
      const seen = new Set();
      const out = [];
      for (const u of urls.slice(0, 3)) {
        try {
          const html = await fetchHtml(u);
          // Soportar tanto tarjetas de listado principal como bloques Hot Jobs (<li...><a href="...jobchapter/ID">...)
          const liMatches = html.match(/<li[^>]*>[\s\S]*?jobchapter\/\d+[\s\S]*?<\/li>/gi) || [];
          for (const li of liMatches) {
            const mA = li.match(/<a[^>]*href="([^"]*jobchapter\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!mA) continue;
            const rawHref = mA[1].trim();
            const url = rawHref.startsWith('http') ? rawHref : `https:${rawHref.startsWith('//') ? rawHref : '//jobs.echinacities.com' + rawHref}`;
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(mA[2]);
            if (!title) continue;
            const mDate = li.match(/<i>([\s\S]*?)<\/i>/i);
            const mCity = li.match(/<span>([\s\S]*?)<\/span>/i);
            const city = mCity ? stripHtml(mCity[1]) : 'China';
            const mComp = li.match(/class="[^"]*company[^"]*"[^>]*>([\s\S]*?)<\//i);
            const company = mComp ? stripHtml(mComp[1]) : 'eChinacities Employer';
            out.push({
              source: 'eChinacities',
              title, company,
              description: stripHtml(li).slice(0, 3000),
              url, applyUrl: url,
              location: `${city} · China`,
              remote: /remote|online/i.test(`${title} ${city}`),
              tags: ['china'],
              postedAt: parseRelativeOrLooseDate(mDate ? stripHtml(mDate[1]) : '')
            });
          }
        } catch (e) { console.warn(`[eChinacities] ${e.message}`); }
      }
      return out;
    }
  },

  smartshanghai: {
    label: 'SmartShanghai Jobs', needsKey: false, region: 'China (Shanghai)',
    async fetchJobs() {
      const urls = ['https://www.smartshanghai.com/jobs/'];
      const seen = new Set();
      const out = [];
      for (const u of urls) {
        try {
          const html = await fetchHtml(u);
          const cards = html.match(/<article[^>]*class="[^"]*job-card[^"]*"[\s\S]*?<\/article>/gi) || [];
          for (const card of cards) {
            const mLink = card.match(/<a[^>]*href="(https?:\/\/www\.smartshanghai\.com\/jobs\/[^"]+)"/i);
            if (!mLink) continue;
            const url = mLink[1];
            if (seen.has(url)) continue;
            seen.add(url);
            const mTitle = card.match(/class="[^"]*__title[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i);
            const mComp = card.match(/class="[^"]*__company-name[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
            const title = mTitle ? stripHtml(mTitle[1]) : '';
            const company = mComp ? stripHtml(mComp[1]) : 'SmartShanghai Employer';
            if (!title) continue;
            out.push({
              source: 'SmartShanghai',
              title, company,
              description: stripHtml(card).slice(0, 3000),
              url, applyUrl: url,
              location: 'Shanghai · China',
              remote: /remote/i.test(card),
              tags: ['shanghai', 'china'],
              postedAt: new Date().toISOString()
            });
          }
        } catch (e) { console.warn(`[SmartShanghai] ${e.message}`); }
      }
      return out;
    }
  },

  hiredchina: {
    label: 'HiredChina', needsKey: false, region: 'China / Expats',
    async fetchJobs() {
      const out = [];
      const seen = new Set();
      try {
        const items = await withHeadlessPage(async (page) => {
          await page.goto('https://www.hiredchina.com/en/jobs', { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(2500);
          return await page.evaluate(() => {
            return [...document.querySelectorAll('a[href*="/en/job/"]')].map(a => ({
              href: a.getAttribute('href') || '',
              text: (a.innerText || '').trim()
            })).filter(x => x.text.length > 5);
          });
        });
        for (const it of (items || [])) {
          const cleanHref = it.href.split('?')[0];
          const url = cleanHref.startsWith('http') ? cleanHref : `https://www.hiredchina.com${cleanHref}`;
          if (seen.has(url)) continue;
          seen.add(url);
          const lines = it.text.split('\n').map(l => l.trim()).filter(Boolean);
          const title = cleanText(lines[0] || '');
          const company = cleanText(lines[1] || 'HiredChina Employer');
          const locLine = lines.find(l => /China|Beijing|Shanghai|Shenzhen|Guangzhou|Hangzhou|Remote/i.test(l)) || 'China';
          const ageLine = lines.find(l => /\b(\d+[mhdw]\s*ago|yesterday|today)\b/i.test(l)) || '';
          if (!title) continue;
          out.push({
            source: 'HiredChina',
            title, company,
            description: cleanText(lines.join(' · ')),
            url, applyUrl: url,
            location: cleanText(locLine),
            remote: /remote/i.test(it.text),
            tags: ['china'],
            postedAt: parseRelativeOrLooseDate(ageLine) || new Date().toISOString()
          });
        }
      } catch (e) { console.warn(`[HiredChina] ${e.message}`); }
      return out;
    }
  },

  zhipin: {
    label: 'BOSS Zhipin (China)', needsKey: false, region: 'China',
    async fetchJobs({ keywords = [] } = {}) {
      const q = pickSearchQueries(keywords, 1, 'marketing')[0];
      const out = [];
      const seen = new Set();
      try {
        const items = await withHeadlessPage(async (page) => {
          await page.goto(`https://www.zhipin.com/web/geek/job?query=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(2000);
          return await page.evaluate(() => {
            return [...document.querySelectorAll('.job-card-wrapper, li.job-card-box, a[href*="/job_detail/"]')].map(el => {
              const a = el.tagName === 'A' ? el : el.querySelector('a[href*="/job_detail/"], a');
              const titleEl = el.querySelector('.job-name, .job-title') || a;
              const compEl = el.querySelector('.company-name, .boss-name');
              const areaEl = el.querySelector('.job-area');
              return {
                title: (titleEl?.innerText || '').trim(),
                company: (compEl?.innerText || 'Zhipin Employer').trim(),
                location: (areaEl?.innerText || 'China').trim(),
                href: a?.getAttribute('href') || '',
                desc: (el.innerText || '').trim()
              };
            }).filter(x => x.title && x.href);
          });
        });
        for (const it of (items || [])) {
          const url = it.href.startsWith('http') ? it.href : `https://www.zhipin.com${it.href}`;
          if (seen.has(url)) continue;
          seen.add(url);
          out.push({
            source: 'Zhipin',
            title: cleanText(it.title),
            company: cleanText(it.company),
            description: cleanText(it.desc).slice(0, 3000),
            url, applyUrl: url,
            location: cleanText(`${it.location} · China`),
            remote: /remote|远程/i.test(it.desc),
            tags: ['china'],
            postedAt: new Date().toISOString()
          });
        }
      } catch (e) { console.warn(`[Zhipin] ${e.message}`); }
      return out;
    }
  },

  liepin: {
    label: 'Liepin (China)', needsKey: false, region: 'China',
    async fetchJobs({ keywords = [] } = {}) {
      const q = pickSearchQueries(keywords, 1, 'marketing')[0];
      const out = [];
      const seen = new Set();
      try {
        const items = await withHeadlessPage(async (page) => {
          await page.goto(`https://www.liepin.com/zhaopin/?key=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(2000);
          return await page.evaluate(() => {
            return [...document.querySelectorAll('.job-list-item, .job-card-pc-container, a[href*="liepin.com/job/"], a[href*="liepin.com/a/"]')].map(el => {
              const a = el.tagName === 'A' ? el : el.querySelector('a[href*="/job/"], a[href*="/a/"], a');
              const titleEl = el.querySelector('.job-title-box, .ellipsis-1') || a;
              const compEl = el.querySelector('.company-name');
              const areaEl = el.querySelector('.job-dq-box, .ellipsis-1');
              return {
                title: (titleEl?.innerText || '').trim(),
                company: (compEl?.innerText || 'Liepin Employer').trim(),
                location: (areaEl?.innerText || 'China').trim(),
                href: a?.getAttribute('href') || '',
                desc: (el.innerText || '').trim()
              };
            }).filter(x => x.title && x.href);
          });
        });
        for (const it of (items || [])) {
          const url = it.href.startsWith('http') ? it.href : `https:${it.href.startsWith('//') ? it.href : '//www.liepin.com' + it.href}`;
          if (seen.has(url)) continue;
          seen.add(url);
          out.push({
            source: 'Liepin',
            title: cleanText(it.title),
            company: cleanText(it.company),
            description: cleanText(it.desc).slice(0, 3000),
            url, applyUrl: url,
            location: cleanText(`${it.location} · China`),
            remote: /remote|远程/i.test(it.desc),
            tags: ['china'],
            postedAt: new Date().toISOString()
          });
        }
      } catch (e) { console.warn(`[Liepin] ${e.message}`); }
      return out;
    }
  },

  // ═══ PARAGUAY / LATAM (PIVOTS.COM.PY & BUMERAN.COM.PY) ═════════════════
  pivots: {
    label: 'Pivots (Paraguay)', needsKey: false, region: 'Paraguay / LATAM',
    async fetchJobs({ keywords = [] } = {}) {
      const q = pickSearchQueries(keywords, 1, 'marketing')[0];
      const urls = [
        `https://www.pivots.com.py/empleos?q=${encodeURIComponent(q)}`,
        'https://www.pivots.com.py/empleos',
        'https://www.pivots.com.py/'
      ];
      const seen = new Set();
      const out = [];
      for (const u of urls) {
        try {
          const html = await fetchHtml(u, {}, 10000);
          const links = [...html.matchAll(/<a[^>]*href="([^"]*(?:empleo|trabajo|vaga|job|oferta)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];
          for (const m of links) {
            const rawUrl = m[1];
            const url = rawUrl.startsWith('http') ? rawUrl : `https://www.pivots.com.py${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
            const title = stripHtml(m[2]);
            if (!title || title.length < 4 || seen.has(url)) continue;
            seen.add(url);
            out.push({
              source: 'Pivots PY',
              title, company: 'Pivots Paraguay',
              description: title,
              url, applyUrl: url,
              location: 'Asunción · Paraguay',
              remote: /remoto|remote|hibrido/i.test(title),
              tags: ['paraguay'],
              postedAt: new Date().toISOString()
            });
          }
          if (out.length > 0) break;
        } catch { /* dominio no disponible o sin respuesta directa */ }
      }
      return out;
    }
  },

  bumeran: {
    label: 'Bumeran (Paraguay / LATAM)', needsKey: false, region: 'Paraguay / LATAM',
    async fetchJobs({ keywords = [] } = {}) {
      const q = pickSearchQueries(keywords, 1, 'marketing')[0];
      const slug = fold(q).replace(/[^a-z0-9]+/g, '-') || 'marketing';
      const urls = [
        `https://www.bumeran.com.py/empleos-busqueda-${slug}.html`,
        `https://www.bumeran.com.ar/empleos-busqueda-${slug}.html`
      ];
      const seen = new Set();
      const out = [];
      for (const u of urls) {
        try {
          const html = await fetchHtml(u, {}, 10000);
          const baseOrigin = new URL(u).origin;
          const links = [...html.matchAll(/<a[^>]*href="(\/empleos\/[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi)];
          for (const m of links) {
            const url = `${baseOrigin}${m[1]}`;
            if (seen.has(url)) continue;
            seen.add(url);
            const title = stripHtml(m[2]);
            if (!title || title.length < 4) continue;
            out.push({
              source: 'Bumeran',
              title, company: 'Empresa Bumeran',
              description: title,
              url, applyUrl: url,
              location: baseOrigin.endsWith('.py') ? 'Paraguay · Latinoamérica' : 'Latinoamérica',
              remote: /remoto|remote|home office/i.test(title),
              tags: ['latam'],
              postedAt: new Date().toISOString()
            });
          }
          if (out.length > 0) break;
        } catch { /* intentar siguiente dominio Bumeran */ }
      }
      return out;
    }
  },

  custom: {
    label: 'Feed personalizado', needsKey: false, region: 'Cualquiera',
    async fetchJobs({ feedUrl }) {
      if (!feedUrl) throw new Error('Falta la URL del feed personalizado');
      const res = await fetch(feedUrl, {
        headers: { 'User-Agent': 'AplicaEmpleo/1.0', Accept: 'application/json, application/rss+xml, text/xml, */*' },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      // Intentar JSON primero
      try {
        const j = JSON.parse(txt);
        const arr = Array.isArray(j) ? j : (j.jobs || j.data || j.items || j.results || []);
        return arr.filter(x => x && typeof x === 'object').map(x => ({
          source: 'Custom',
          title: cleanText(x.title || x.position || x.jobTitle || x.headline),
          company: cleanText(x.company || x.company_name || x.companyName || x.organization),
          description: stripHtml(x.description || x.job_description || x.summary || x.excerpt || ''),
          url: x.url || x.link || x.apply_url || '',
          applyUrl: x.apply_url || x.applyUrl || x.url || x.link || '',
          location: cleanText(x.location || x.location_name || x.region || ''),
          remote: x.remote !== false && /remote|remoto/i.test(String(x.location || '') + String(x.tags || '')),
          tags: Array.isArray(x.tags) ? x.tags : [],
          postedAt: toIso(x.date || x.created_at || x.pubDate || x.posted_at || x.published_at)
        }));
      } catch { /* no era JSON → intentar RSS */ }
      return parseRss(txt);
    }
  }
};

export const SOURCE_LIST = Object.entries(SOURCES).map(([key, s]) => ({ key, label: s.label, needsKey: s.needsKey, region: s.region }));

// ---------------------------------------------------------------
// RELEVANCIA. Lección aprendida con datos reales: las TAGS de algunas APIs
// (RemoteOK) son basura ("marketing" en una zapatería) → NUNCA se usan para
// casar. Reglas:
//   - keyword de UNA palabra: solo casa como PALABRA COMPLETA en el TÍTULO.
//   - frase multi-palabra ("social media"): casa en título o descripción.
// Todo plegado (sin acentos, minúsculas). Devuelve nº de keywords que casan.
// ---------------------------------------------------------------
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function escapeReSrc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Traducciones multilingües (ES↔EN↔PT↔CZ) de términos de búsqueda habituales: el usuario
// escribe "social media" y también casan "redes sociales", "midias sociais", "redes sociais".
const KEYWORD_XLAT = {
  'social media': ['redes sociales', 'midias sociais', 'redes sociais', 'new media', 'social strategist'],
  'redes sociales': ['social media', 'midias sociais', 'redes sociais'],
  'social media manager': ['gestor de redes sociales', 'responsable de redes sociales', 'analista de midias sociais', 'social media specialist', 'social media lead'],
  'community manager': ['gestor de comunidad', 'community lead', 'community mod', 'community specialist', 'community operations'],
  'community': ['comunidad', 'comunidade', 'ambassador', 'kol', 'influencer', 'engagement'],
  'comunidad': ['community', 'comunidade'],
  'marketing': ['mercadotecnia', 'marketing digital', 'digital marketing', 'comunicacao', 'communications', 'campaigns', 'paid media', 'performance marketing', 'demand generation'],
  'content marketing': ['marketing de contenidos', 'marketing de conteudo'],
  'marketing de contenidos': ['content marketing', 'marketing de conteudo'],
  'content': ['contenido', 'contenidos', 'conteudo', 'content creator', 'copywriting', 'editorial', 'storyteller'],
  'contenido': ['content', 'conteudo'],
  'growth': ['crecimiento', 'growth hacking', 'user acquisition', 'retention'],
  'branding': ['marca', 'brand', 'brand manager', 'public relations', 'pr manager', 'communications'],
  'moderator': ['moderador', 'moderacion'],
  'moderador': ['moderator'],
  'crypto': ['cripto', 'criptomonedas', 'web3', 'blockchain', 'defi', 'token', 'fintech'],
  'cripto': ['crypto', 'web3', 'blockchain'],
  'web3': ['crypto', 'blockchain', 'defi', 'nft', 'token'],
  'copywriter': ['redactor', 'redactora', 'redator', 'copywriting'],
  'redactor': ['copywriter', 'redator', 'copywriting'],
  'designer': ['disenador', 'disenadora', 'graphic designer'],
  'disenador': ['designer', 'graphic designer'],
  'developer': ['desarrollador', 'programador', 'desenvolvedor', 'software engineer'],
  'desarrollador': ['developer', 'programador', 'desenvolvedor'],
  'sales': ['ventas', 'vendas', 'business development'],
  'ventas': ['sales', 'vendas'],
  'customer support': ['atencion al cliente', 'soporte', 'suporte ao cliente'],
  'atencion al cliente': ['customer support', 'suporte ao cliente']
};

// Expande la lista de keywords con sus traducciones (idempotente, sin duplicados)
export function expandKeywords(keywords = []) {
  const base = keywords.map(k => fold(k).trim()).filter(Boolean);
  const set = new Set(base);
  for (const k of base) for (const t of (KEYWORD_XLAT[k] || [])) set.add(fold(t));
  return [...set];
}

export function relevanceHits(job, keywords = []) {
  const kw = expandKeywords(keywords);
  const title = fold(job.title);
  const hits = [];
  for (const k of kw) {
    if (k.includes(' ')) {
      // El GATE es solo-título: mencionar "social media" en la descripción no
      // convierte a un Property Manager en oferta de social media. La descripción
      // solo aporta desempate en la ORDENACIÓN (ver relevanceScore).
      if (title.includes(k)) hits.push(k);
    } else {
      if (new RegExp(`(^|[^a-z0-9])${escapeReSrc(k)}([^a-z0-9]|$)`).test(title)) hits.push(k);
    }
  }
  return hits;
}

// Puntuación fina para ORDENAR (no para filtrar): título pesa 3, descripción 1.
export function relevanceScore(job, keywords = []) {
  const kw = expandKeywords(keywords);
  const title = fold(job.title);
  const desc = fold(job.description || '').slice(0, 8000);
  let score = 0;
  for (const k of kw) {
    const inTitle = k.includes(' ') ? title.includes(k) : new RegExp(`(^|[^a-z0-9])${escapeReSrc(k)}([^a-z0-9]|$)`).test(title);
    if (inTitle) score += 3;
    else if (desc.includes(k)) score += 1;
  }
  return score;
}

// País/región: detección por patrón + sinónimos multirregión (EE.UU., España, LATAM, Brasil, Paraguay, Europa, Chequia, China, Malasia).
const LOCATION_SYNONYMS = [
  { keys: ['estados unidos', 'united states', 'usa', 'ee.uu', 'eeuu', 'us'], test: (loc) => /,\s*[A-Z]{2}(\s|;|$)/.test(loc) || /united states|usa\b|u\.s\./i.test(loc) },
  { keys: ['espana', 'spain'], test: (loc) => /spain|espana|madrid|barcelona|valencia|sevilla|bilbao|malaga|zaragoza/i.test(fold(loc)) },
  { keys: ['mexico'], test: (loc) => /mexico|cdmx|guadalajara|monterrey/i.test(fold(loc)) },
  { keys: ['paraguay'], test: (loc) => /paraguay|asuncion|ciudad del este|encarnacion|central/i.test(fold(loc)) },
  { keys: ['brasil', 'brazil'], test: (loc) => /brasil|brazil|sao paulo|rio de janeiro|curitiba|belo horizonte|porto alegre|brasilia/i.test(fold(loc)) },
  { keys: ['latinoamerica', 'latam', 'latin america'], test: (loc) => /latam|latin ?america|latinoamerica|argentina|colombia|chile|peru|mexico|uruguay|paraguay|brasil|brazil|ecuador|bolivia|venezuela|costa rica|guatemala|panama|republica dominicana/i.test(fold(loc)) },
  { keys: ['republica checa', 'chequia', 'czech', 'czech republic', 'czechia'], test: (loc) => /czech|cesk|praha|prague|brno|ostrava|plzen/i.test(fold(loc)) },
  { keys: ['europa', 'europe'], test: (loc) => /europe|europa|germany|france|netherlands|portugal|italy|spain|poland|ireland|belgium|austria|czech|praha|prague|brno|emea/i.test(fold(loc)) },
  { keys: ['china'], test: (loc) => /china|shanghai|beijing|shenzhen|guangzhou|hangzhou|chengdu|nanjing|wuhan|suzhou|tianjin|hong kong/i.test(fold(loc)) },
  { keys: ['malasia', 'malaysia'], test: (loc) => /malaysia|malasia|kuala lumpur|penang|selangor|petaling jaya|johor|cyberjaya|klang/i.test(fold(loc)) },
  { keys: ['asia'], test: (loc) => /asia|china|malaysia|singapore|hong kong|shanghai|beijing|shenzhen|kuala lumpur|penang|apac/i.test(fold(loc)) }
];

function locationMatches(job, wanted) {
  const locText = fold(job.location);
  if (wanted === 'remoto' || wanted === 'remote') {
    return job.remote || /remote|remoto|anywhere|worldwide|flexible|home office|teletrabalho|z domova/i.test(locText);
  }
  const syn = LOCATION_SYNONYMS.find(s => s.keys.includes(wanted));
  if (syn) return syn.test(String(job.location || ''));
  return locText.includes(wanted);
}

// Profesiones claramente ajenas cuando el usuario NO busca desarrollo/ingeniería/ciencia de datos/ventas puras:
// una keyword suelta ("growth", "community", "crypto") puede casar en "Senior Software Engineer, Growth" o "Data Scientist".
// Si las propias keywords del usuario incluyen términos de ingeniería/desarrollo, NO se excluyen.
const HARD_EXCLUDE_TITLES = /software engineer|developer|desarrollador|programador|backend|frontend|full.?stack|devops|site reliability|\bsre\b|data engineer|data scientist|data science|machine learning|\bml engineer|\bai engineer|qa engineer|quality assurance|security engineer|cloud engineer|systems engineer|network engineer|blockchain engineer|smart contract|protocol engineer|rust engineer|\bsolidity\b|\bjava\b|python developer|ios developer|android developer|mobile engineer|solutions architect|enterprise account executive|account executive|\bsdr\b|\bbdr\b|sales development representative|physician|doctor|nurse|enfermer|driver|courier|repartidor|accountant|contador|auditor|attorney|abogad|legal counsel|general counsel|paralegal|compliance officer|actuary|mechanic|electrician|welder|soldador|chef|cook|cocinero|warehouse|almacen/i;

// Prácticas/becas/estudiantes cuando el usuario busca puestos profesionales (no internship):
const HARD_EXCLUDE_INTERN = /\b(intern|internship|est[aá]gio|estagi[aá]ri[oa]|working student|werkstudent|praktikum|becari[oa]|pasante|pasant[ií]a|accelerator program)\b/i;

// Junior / Trainee / Entry-level / Asistente cuando el usuario tiene perfil senior:
const HARD_EXCLUDE_JUNIOR = /(?:^|[^a-z0-9])(jr\.?|junior|trainee|entry[- ]level|asistente|assistant)(?:$|[^a-z0-9])/i;

// Product Manager / Product Owner / Industria Farmacéutica (sin excluir Product Marketing Manager):
const HARD_EXCLUDE_PM_PHARMA = /\b(product manager|product owner|\bpm\b|scrum master|agile coach|industria farmaceutica|pharmaceutical)\b/i;

// Requisitos duros de nacionalidad o idiomas extranjeros que el candidato (ES nativo + EN fluido) no posee:
const HARD_EXCLUDE_ELIGIBILITY = /\b(uae nationals|emirati nationals|saudi nationals|qatar nationals|us citizens only|u\.s\. citizens only|active secret clearance|ts\/sci|polygraph)\b|\b(dutch|german|french|danish|swedish|norwegian|finnish|polish|czech|slovak|hungarian|romanian|bulgarian|greek|turkish|chinese|mandarin|cantonese|japanese|korean|arabic|russian|hebrew|hindi|thai|vietnamese|indonesian|malay|tagalog)\s*(speaking|speaker|fluent|native|language|market|[bc][12])\b|\b(native|fluent|speaking)\s+(dutch|german|french|danish|swedish|norwegian|finnish|polish|czech|chinese|mandarin|japanese|korean|arabic|russian|turkish)\b/i;

// Países/ciudades fuera de España/Remoto Europa que implican rechazo por ubicación cuando no están en targetLocations:
const FOREIGN_NON_TARGET_LOCATIONS = /\b(turkiye|turkey|istanbul|ankara|sao paulo|rio de janeiro|curitiba|belo horizonte|brasilia|brasil|brazil|colombia|bogota|medellin|cali|mexico|cdmx|monterrey|guadalajara|argentina|buenos aires|chile|santiago|peru|lima|paraguay|asuncion|uruguay|montevideo|costa rica|panama|india|bangalore|mumbai|delhi|hyderabad|philippines|manila|indonesia|jakarta|vietnam|ho chi minh|south east asia|southeast asia|nigeria|lagos|kenya|nairobi|south africa|johannesburg|cape town|egypt|cairo|pakistan|karachi|lahore|bangladesh|dhaka|malaysia|kuala lumpur|singapore|china|shanghai|beijing|shenzhen|hong kong|japan|tokyo|korea|seoul|taiwan|taipei|australia|sydney|melbourne|canada|toronto|vancouver|montreal)\b/i;

const NON_SPAIN_EU_CITIES = /\b(berlin|munich|munchen|hamburg|frankfurt|cologne|koln|stuttgart|dusseldorf|vienna|wien|zurich|geneva|amsterdam|rotterdam|utrecht|paris|lyon|brussels|dublin|london|manchester|warsaw|krakow|prague|praha|stockholm|copenhagen|oslo|helsinki|milan|milano|rome|roma|lisbon|lisboa|porto)\b/i;

function getFluentLanguages(userProfile = null) {
  const fluent = new Set(['es', 'en']);
  if (!userProfile || !userProfile.languages) return fluent;
  let langs = [];
  try {
    langs = typeof userProfile.languages === 'string' ? JSON.parse(userProfile.languages) : userProfile.languages;
  } catch {
    langs = [];
  }
  if (!Array.isArray(langs)) return fluent;
  for (const item of langs) {
    const lName = fold(item?.language || item || '');
    const lvl = fold(item?.level || 'fluent');
    if (/\b(basic|basico|beginner|elemental|nociones|a1|a2)\b/.test(lvl)) continue;
    if (/german|deutsch|aleman/.test(lName)) fluent.add('de');
    if (/french|francais|frances/.test(lName)) fluent.add('fr');
    if (/portugues|portuguese/.test(lName)) fluent.add('pt');
    if (/dutch|nederlands|holandes|neerlandes/.test(lName)) fluent.add('nl');
    if (/italian|italiano/.test(lName)) fluent.add('it');
    if (/turkish|turco|turkce/.test(lName)) fluent.add('tr');
  }
  return fluent;
}

// Verifica elegibilidad dura de una oferta frente a las keywords, idiomas del perfil y ubicaciones objetivo
export function isJobEligible(job, keywords = [], userProfile = null, targetLocations = '') {
  const title = String(job?.title || job?.job_title || '');
  const location = String(job?.location || '');
  const description = String(job?.description || job?.job_description || '');
  const foldedTitle = fold(title);
  const foldedHeader = fold(`${title} ${location}`);
  const foldedFull = fold(`${title} ${location} ${description}`);

  const kwList = (keywords || []).map(k => String(k).trim()).filter(Boolean);
  const userTargetsExcludedProfession = kwList.some(k => HARD_EXCLUDE_TITLES.test(k) || /\b(dev|eng|react|node|java|python|solidity|rust|golang|ios|android|data scientist|account executive)\b/i.test(k));
  const userTargetsIntern = kwList.some(k => HARD_EXCLUDE_INTERN.test(k));
  const userTargetsJunior = kwList.some(k => HARD_EXCLUDE_JUNIOR.test(k));
  const userTargetsPm = kwList.some(k => HARD_EXCLUDE_PM_PHARMA.test(fold(k)));

  if (!userTargetsExcludedProfession && (HARD_EXCLUDE_TITLES.test(title) || HARD_EXCLUDE_TITLES.test(foldedTitle))) {
    return false;
  }
  if (!userTargetsIntern && (HARD_EXCLUDE_INTERN.test(title) || HARD_EXCLUDE_INTERN.test(foldedTitle))) {
    return false;
  }
  if (!userTargetsJunior && (HARD_EXCLUDE_JUNIOR.test(title) || HARD_EXCLUDE_JUNIOR.test(foldedTitle))) {
    return false;
  }
  if (!userTargetsPm && (HARD_EXCLUDE_PM_PHARMA.test(title) || HARD_EXCLUDE_PM_PHARMA.test(foldedTitle))) {
    return false;
  }
  if (HARD_EXCLUDE_ELIGIBILITY.test(title) || HARD_EXCLUDE_ELIGIBILITY.test(foldedFull)) {
    return false;
  }

  // Filtro de idiomas extranjeros en título y descripción respecto a user_profile.languages
  const fluentLangs = getFluentLanguages(userProfile);
  if (!fluentLangs.has('de')) {
    if (
      /\([mwfd]\/[mwfd]\/[mwfd]\)/i.test(title) ||
      /\b(deutsch|deutschkenntnisse|fliessend deutsch|verhandlungssicher(?:es)? deutsch|muttersprache deutsch|deutsch [bc][12]|german [bc][12]|wir suchen|deine aufgaben|dein profil|was wir bieten)\b/i.test(foldedFull)
    ) {
      return false;
    }
  }
  if (!fluentLangs.has('pt')) {
    if (
      /sênior|ênfase|criação|conteúdo|estágio|mídias/i.test(title) ||
      /\b(portugues fluente|fluente em portugues|portuguese speaking|fluent portuguese|native portuguese|midias sociais|analista de midias|vaga afirmativa|requisitos obrigatorios|ensino superior completo|criador de conteudo|banco de talentos|enfase em)\b/i.test(foldedFull) ||
      /\b(midias sociais|pleno|estagio|criador de conteudo|banco de talentos)\b/i.test(foldedTitle)
    ) {
      return false;
    }
  }
  if (!fluentLangs.has('fr')) {
    if (/\b(french speaking|french speaker|fluent french|native french|parlant francais|francais courant|nous recherchons|vos missions|profil recherche)\b/i.test(foldedFull)) {
      return false;
    }
  }
  if (!fluentLangs.has('nl')) {
    if (/\b(dutch speaking|dutch speaker|fluent dutch|native dutch|vloeiend nederlands|wij zoeken|jouw profiel)\b/i.test(foldedFull)) {
      return false;
    }
  }

  // Filtro de ubicación presencial/híbrida o país/ciudad fuera de España/Remoto Europa
  const targetLocStr = fold(
    Array.isArray(targetLocations) ? targetLocations.join(' ') : String(targetLocations || 'Remoto, España, Madrid, Europa')
  );
  const foreignMatch = foldedHeader.match(FOREIGN_NON_TARGET_LOCATIONS);
  if (foreignMatch && !targetLocStr.includes(foreignMatch[1].toLowerCase())) {
    return false;
  }

  const euCityMatch = foldedHeader.match(NON_SPAIN_EU_CITIES);
  if (euCityMatch && !targetLocStr.includes(euCityMatch[1].toLowerCase())) {
    const isOnsiteOrHybrid = /\b(hibrido|hybrid|on-site|onsite|presencial|in-office|office-based)\b/i.test(foldedFull);
    const isExplicitlyRemote = /\b(remote|remoto|teletrabajo|anywhere|worldwide)\b/i.test(foldedHeader);
    if (isOnsiteOrHybrid || !isExplicitlyRemote) {
      return false;
    }
  }

  if (
    /\b(hibrido|hybrid|on-site|onsite|presencial|in-office|office-based)\b/i.test(foldedHeader) &&
    !/\b(spain|espana|madrid)\b/i.test(foldedHeader)
  ) {
    return false;
  }

  return true;
}

// Fuentes regionales dedicadas: cuando el usuario activa explícitamente un portal
// de China, Malasia, Brasil, Chequia o Paraguay, sus ofertas ya pertenecen a esa región
// objetivo aunque la cadena general de `locations` solo mencionara España/Remoto/LATAM.
const REGIONAL_SOURCES = new Set([
  'eChinacities', 'SmartShanghai', 'HiredChina', 'Zhipin', 'Liepin',
  'JobStreet MY', 'Hiredly MY',
  'Gupy', 'Vagas.com.br',
  'Jobs.cz', 'Expats.cz', 'Jobspin.cz',
  'Pivots PY', 'Bumeran',
  'Remote3', 'CryptocurrencyJobs', 'BeInCrypto'
]);

export function filterJobs(jobs, { keywords = [], locations = [], userProfile = null } = {}) {
  const loc = locations.map(l => fold(l).trim()).filter(Boolean);
  const kwList = keywords.map(k => String(k).trim()).filter(Boolean);
  return jobs.filter(j => {
    if (!j.title || !j.company) return false;
    if (!isJobEligible(j, kwList, userProfile, loc)) return false;
    const hits = kwList.length ? relevanceHits(j, kwList) : [];
    const kwOk = !kwList.length || hits.length > 0;
    if (!kwOk) return false;
    const locOk = !loc.length || REGIONAL_SOURCES.has(j.source) || loc.some(l => locationMatches(j, l));
    return locOk;
  });
}

// Ejecuta una fuente concreta de forma segura (nunca rompe el ciclo)
export async function runSource(key, opts = {}) {
  const src = SOURCES[key];
  if (!src) throw new Error(`Fuente desconocida: ${key}`);
  return src.fetchJobs(opts);
}

// Ordena ofertas por frescura (postedAt desc). Las ofertas sin fecha van al final,
// conservando su orden relativo. Clave del "modo minuto 0": aplicar primero a lo recién publicado.
export function sortByFreshness(jobs) {
  return [...jobs].sort((a, b) => {
    const ta = a.postedAt ? Date.parse(a.postedAt) : NaN;
    const tb = b.postedAt ? Date.parse(b.postedAt) : NaN;
    if (isNaN(ta) && isNaN(tb)) return 0;
    if (isNaN(ta)) return 1;
    if (isNaN(tb)) return -1;
    return tb - ta;
  });
}

// ---------------------------------------------------------------
// ESCÁNER UNIVERSAL DE PÁGINAS /CAREERS (Ashby, Greenhouse, Lever, HTML)
// Acepta cualquier URL de empresa (ej. https://fal.ai/careers, https://jobs.ashbyhq.com/fal-ai,
// https://boards.greenhouse.io/stripe, https://jobs.lever.co/ledger) y devuelve las vacantes reales
// con su departamento, descripción completa y enlace directo al formulario de postulación.
// ---------------------------------------------------------------
async function fetchAshbyBoard(slug, companyFallback = '') {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`);
  const list = Array.isArray(data?.jobs) ? data.jobs : [];
  const companyName = companyFallback || slug.replace(/-ai$/i, '').replace(/-/g, ' ');
  return list.map((j) => ({
    source: 'CareersScan',
    ats: 'ashby',
    title: cleanText(j.title),
    company: cleanText(companyName),
    department: cleanText(j.department || j.team || 'General'),
    team: cleanText(j.team || j.department || ''),
    description: stripHtml(j.descriptionHtml || j.descriptionPlain || '').slice(0, 6500),
    url: j.jobUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}`,
    applyUrl: j.applyUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}/application`,
    location: cleanText(j.location || ''),
    remote: Boolean(j.isRemote) || /remote|anywhere|worldwide/i.test(String(j.location || '')),
    tags: [j.department, j.team, j.employmentType].filter(Boolean),
    postedAt: toIso(j.publishedAt)
  }));
}

async function fetchGreenhouseBoard(slug, companyFallback = '') {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
  const list = Array.isArray(data?.jobs) ? data.jobs : [];
  const companyName = companyFallback || slug.charAt(0).toUpperCase() + slug.slice(1);
  return list.map((j) => {
    const dept = (j.departments || []).map((d) => d.name).filter(Boolean).join(', ') || 'General';
    const loc = cleanText(j.location?.name || '');
    return {
      source: 'CareersScan',
      ats: 'greenhouse',
      title: cleanText(j.title),
      company: cleanText(companyName),
      department: cleanText(dept),
      team: cleanText(dept),
      description: stripHtml(decodeEntities(j.content || '')).slice(0, 6500),
      url: j.absolute_url || '',
      applyUrl: j.absolute_url || '',
      location: loc,
      remote: /remote|anywhere|worldwide/i.test(loc),
      tags: (j.departments || []).map((d) => d.name).filter(Boolean),
      postedAt: toIso(j.updated_at)
    };
  });
}

async function fetchLeverBoard(slug, companyFallback = '') {
  const data = await fetchJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`);
  const list = Array.isArray(data) ? data : [];
  const companyName = companyFallback || slug.charAt(0).toUpperCase() + slug.slice(1);
  return list.map((j) => {
    const dept = cleanText(j.categories?.department || j.categories?.team || 'General');
    const loc = cleanText(j.categories?.location || '');
    return {
      source: 'CareersScan',
      ats: 'lever',
      title: cleanText(j.text),
      company: cleanText(companyName),
      department: dept,
      team: cleanText(j.categories?.team || ''),
      description: cleanText(j.descriptionPlain || '').slice(0, 6500),
      url: j.hostedUrl || '',
      applyUrl: j.applyUrl || (j.hostedUrl ? `${j.hostedUrl.replace(/\/+$/, '')}/apply` : ''),
      location: loc,
      remote: /remote|anywhere|worldwide/i.test(loc),
      tags: [j.categories?.department, j.categories?.team, j.categories?.commitment].filter(Boolean),
      postedAt: toIso(j.createdAt)
    };
  });
}

export async function scanCareersUrl(rawUrl, { department = '', keywords = [] } = {}) {
  const cleanUrl = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error('La URL de carreras debe empezar por http:// o https://');
  }

  const parsed = new URL(cleanUrl);
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  const baseBrand = host.split('.')[0];
  const prettyBrand = baseBrand.length <= 4 ? baseBrand : baseBrand.charAt(0).toUpperCase() + baseBrand.slice(1);

  let ats = null;
  let slug = null;
  let allJobs = [];

  // 1) URL directa a un ATS conocido (Ashby / Greenhouse / Lever)
  if (host === 'jobs.ashbyhq.com' && pathParts[0]) {
    ats = 'ashby';
    slug = pathParts[0];
    allJobs = await fetchAshbyBoard(slug);
  } else if (/^(?:boards|job-boards)\.greenhouse\.io$/i.test(host) && pathParts[0]) {
    ats = 'greenhouse';
    slug = pathParts[0];
    allJobs = await fetchGreenhouseBoard(slug);
  } else if (/^jobs\.(?:eu\.)?lever\.co$/i.test(host) && pathParts[0]) {
    ats = 'lever';
    slug = pathParts[0];
    allJobs = await fetchLeverBoard(slug);
  } else {
    // 2) Página /careers propia de la empresa: analizar HTML para descubrir referencias embebidas a Ashby / Greenhouse / Lever
    let html = '';
    try {
      html = await fetchHtml(cleanUrl, {}, 12000);
    } catch { /* seguir con sondeo por slugs derivados del dominio */ }

    const ashbyMatch =
      html.match(/(?:jobs\.ashbyhq\.com|api\.ashbyhq\.com\/posting-api\/job-board)\/([a-z0-9][a-z0-9._-]{1,60})/i) ||
      html.match(/"ashbyHostedJobsPageName"\s*:\s*"([a-z0-9._-]+)"/i);
    const ghMatch =
      html.match(/(?:boards(?:-api)?|job-boards)\.greenhouse\.io\/(?:v1\/boards\/|embed\/job_board\?for=)?([a-z0-9][a-z0-9_-]{1,60})/i);
    const leverMatch =
      html.match(/(?:jobs\.(?:eu\.)?lever\.co|api\.lever\.co\/v0\/postings)\/([a-z0-9][a-z0-9_-]{1,60})/i);

    if (ashbyMatch) {
      try {
        ats = 'ashby';
        slug = ashbyMatch[1];
        allJobs = await fetchAshbyBoard(slug, prettyBrand);
      } catch {}
    }
    if (!allJobs.length && ghMatch) {
      try {
        ats = 'greenhouse';
        slug = ghMatch[1];
        allJobs = await fetchGreenhouseBoard(slug, prettyBrand);
      } catch {}
    }
    if (!allJobs.length && leverMatch) {
      try {
        ats = 'lever';
        slug = leverMatch[1];
        allJobs = await fetchLeverBoard(slug, prettyBrand);
      } catch {}
    }

    // 3) Sondeo directo de APIs públicas por slug del dominio (ej. fal.ai → "fal-ai", "fal")
    if (!allJobs.length) {
      const slugCandidates = [...new Set([
        host.replace(/\./g, '-'),
        baseBrand,
        `${baseBrand}-ai`,
        `${baseBrand}hq`,
        `${baseBrand}labs`
      ].filter((s) => s && s.length >= 2))];

      for (const cand of slugCandidates) {
        if (allJobs.length) break;
        const probes = await Promise.allSettled([
          fetchAshbyBoard(cand, prettyBrand).then((jobs) => ({ ats: 'ashby', slug: cand, jobs })),
          fetchGreenhouseBoard(cand, prettyBrand).then((jobs) => ({ ats: 'greenhouse', slug: cand, jobs })),
          fetchLeverBoard(cand, prettyBrand).then((jobs) => ({ ats: 'lever', slug: cand, jobs }))
        ]);
        const hit = probes.find((p) => p.status === 'fulfilled' && p.value.jobs.length > 0);
        if (hit) {
          ats = hit.value.ats;
          slug = hit.value.slug;
          allJobs = hit.value.jobs;
        }
      }
    }

    // 4) Respaldo HTML: extraer enlaces directos a vacantes en la propia página /careers
    if (!allJobs.length && html) {
      ats = 'html';
      slug = baseBrand;
      const seen = new Set();
      const linkMatches = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const m of linkMatches) {
        const rawHref = decodeEntities(m[1]);
        const txt = stripHtml(m[2]);
        if (!txt || txt.length < 4 || txt.length > 120) continue;
        let abs = '';
        try { abs = new URL(rawHref, cleanUrl).href; } catch { continue; }
        if (seen.has(abs)) continue;
        if (!/(ashbyhq\.com|greenhouse\.io|lever\.co|workable\.com|recruitee\.com|\/careers\/[^/?#]+|\/jobs\/[^/?#]+)/i.test(abs)) {
          continue;
        }
        seen.add(abs);
        allJobs.push({
          source: 'CareersScan',
          ats: 'html',
          title: txt,
          company: prettyBrand,
          department: 'General',
          team: '',
          description: txt,
          url: abs,
          applyUrl: abs,
          location: '',
          remote: /remote|remoto/i.test(txt),
          tags: [],
          postedAt: null
        });
      }
    }
  }

  // Departamentos disponibles antes de filtrar (útil para chips rápidos en la UI)
  const departments = [...new Set(allJobs.map((j) => j.department).filter(Boolean))].sort();

  // Filtrar por departamento y/o keywords opcionales
  const deptNorm = fold(department).trim();
  const kwList = (Array.isArray(keywords) ? keywords : String(keywords || '').split(','))
    .map((k) => fold(k).trim())
    .filter(Boolean);

  const matched = allJobs.filter((j) => {
    if (deptNorm) {
      const deptHay = fold(`${j.department || ''} ${j.team || ''}`);
      if (!deptHay.includes(deptNorm)) return false;
    }
    if (kwList.length > 0) {
      const textHay = fold(`${j.title || ''} ${j.department || ''} ${j.team || ''}`);
      if (!kwList.some((k) => textHay.includes(k))) return false;
    }
    return true;
  });

  return {
    url: cleanUrl,
    ats: ats || 'unknown',
    slug: slug || baseBrand,
    company: allJobs[0]?.company || prettyBrand,
    departments,
    totalFound: allJobs.length,
    matchedCount: matched.length,
    jobs: matched
  };
}
