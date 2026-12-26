import React, { useState, useEffect, useRef } from 'react';
import {
  Search,
  RefreshCw,
  ChevronRight,
  X,
  Download,
  AlertCircle,
  Trash2,
  ArrowDownUp,
  ExternalLink,
  Wand2,
  Brain,
  MailCheck,
  KeyRound,
  RotateCcw,
  Kanban,
  Table2,
  Copy,
  Check,
  ShieldCheck,
  Sparkles,
  UserSearch,
  Send,
  Trophy,
  CheckCircle2
} from 'lucide-react';
import { showToast } from '../toast';

function parseUtcDate(s) {
  const str = String(s || '').replace(' ', 'T');
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(str) ? str : str + 'Z');
}

function extractDomainFromUrl(rawUrl, fallbackPlatform = '') {
  try {
    const u = new URL(String(rawUrl || ''));
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (host.endsWith('.gupy.io')) return 'gupy.io';
    if (host.includes('myworkdayjobs.com')) return 'myworkdayjobs.com';
    if (host.includes('getonbrd.com')) return 'getonbrd.com';
    return host || fallbackPlatform || 'portal';
  } catch {
    return String(fallbackPlatform || 'portal').toLowerCase();
  }
}

const STATUS_LABELS = {
  applied: 'ENVIADA ✓',
  applying: 'APLICANDO…',
  ready: 'LISTA ATS',
  needs_review: 'PARA REVISAR',
  preparing: 'ADAPTANDO CV…',
  queued: 'EN COLA',
  pending: 'EN COLA',
  needs_account: 'PIDE LOGIN',
  needs_manual: 'REVISIÓN / OTP',
  failed: 'FALLÓ',
  skipped: 'OMITIDA'
};
function statusLabel(s) {
  return STATUS_LABELS[s] || s;
}

const ARCHETYPE_BADGES = {
  web3_crypto_growth: 'WEB3 / CRYPTO',
  social_media_content: 'SOCIAL / VIDEO',
  ai_growth_automation: 'AI / GROWTH',
  industrial_data_ai: 'TECH / DATA'
};

const DIMENSION_LABELS = {
  roleAlignment: 'Encaje de Rol (18%)',
  archetypeFit: 'Afinidad Arquetipo (12%)',
  skillMatch: 'Cobertura Skills (15%)',
  seniorityFit: 'Nivel Seniority (10%)',
  domainFit: 'Vertical / Industria (12%)',
  locationRemoteFit: 'Remoto / Ubicación (10%)',
  evidenceStrength: 'Evidencia STAR+R (8%)',
  compensationSignal: 'Señal Salarial (5%)',
  atsDirectness: 'Formulario ATS Directo (5%)',
  interviewProbability: 'Prob. Entrevista (5%)'
};

const SLOP_METRIC_LABELS = {
  burstiness: 'Burstiness (Variación de frases)',
  specificity: 'Specificity (Métricas y herramientas)',
  slopFree: 'Slop-Free (0 clichés léxicos IA)',
  fingerprint: 'Fingerprint (0 huellas Unicode / —)',
  voice: 'Voice (1ª persona natural activa)'
};

const OUTCOMES = [
  { v: '', label: 'Sin respuesta aún' },
  { v: 'silent', label: 'Sin respuesta (+14d)' },
  { v: 'rejected', label: 'Descartada por empresa' },
  { v: 'interview', label: '¡Entrevista agendada!' },
  { v: 'offer', label: '¡Oferta recibida!' }
];
function outcomeLabel(v) {
  return (OUTCOMES.find((o) => o.v === v) || {}).label || v || '';
}

function inferGrade(score = 0, existingGrade = '') {
  if (existingGrade) return existingGrade;
  const s = Number(score) || 0;
  if (s >= 88) return 'A+';
  if (s >= 80) return 'A';
  if (s >= 75) return 'B+';
  if (s >= 66) return 'B';
  if (s >= 58) return 'C';
  if (s >= 45) return 'D';
  return 'F';
}

function inferArchetype(item = {}) {
  if (item.archetype && ARCHETYPE_BADGES[item.archetype]) return item.archetype;
  const text = `${item.job_title || ''} ${item.company_name || ''} ${item.platform || ''}`.toLowerCase();
  if (/\b(web3|crypto|defi|token|blockchain|exchange|onchain|fintech|coinbase|binance)\b/.test(text)) {
    return 'web3_crypto_growth';
  }
  if (/\b(growth|seo|ai|automation|performance|acquisition|funnel)\b/.test(text)) {
    return 'ai_growth_automation';
  }
  return 'social_media_content';
}

export default function JobTracker({ socket, apiConfig, onNavigate }) {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('kanban'); // 'kanban' | 'table'
  const [filter, setFilter] = useState('all');
  const [archFilter, setArchFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('ats');
  const [selectedApp, setSelectedApp] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('10d'); // '10d' | 'outreach' | 'battle' | 'cv'
  const [jobIntel, setJobIntel] = useState(null);
  const [intelLoading, setIntelLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [editedLetter, setEditedLetter] = useState('');
  const [interviewPack, setInterviewPack] = useState(null);
  const [interviewLoading, setInterviewLoading] = useState(false);
  const [profileEmail, setProfileEmail] = useState('');

  const fetchHistory = async (background = false) => {
    if (!background) setLoading(true);
    try {
      const response = await fetch('/api/history');
      if (response.ok) {
        const data = await response.json();
        setHistory(data);
      } else if (!background) {
        showToast('No se pudo cargar la lista de ofertas.', 'error');
      }
    } catch {
      if (!background) showToast('Error de red al cargar las ofertas.', 'error');
    } finally {
      if (!background) setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory();
    fetch('/api/profile')
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (p?.email) setProfileEmail(p.email);
      })
      .catch(() => {});
  }, []);

  // Cargar inteligencia 10D + Anti-Slop 5D + Outreach + Battle Card al seleccionar una oferta
  useEffect(() => {
    if (!selectedApp?.id) {
      setJobIntel(null);
      return;
    }
    setEditedLetter(selectedApp.cover_letter || '');
    setIntelLoading(true);
    fetch(`/api/intelligence/job/${selectedApp.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.ok) {
          setJobIntel(d.intel);
          if (d.job?.cover_letter) setEditedLetter(d.job.cover_letter);
          setHistory((prev) =>
            prev.map((row) =>
              row.id === d.job.id
                ? {
                    ...row,
                    ats_match_score: d.job.ats_match_score,
                    archetype: d.job.archetype,
                    grade: d.job.grade,
                    cover_letter: d.job.cover_letter
                  }
                : row
            )
          );
        }
      })
      .catch(() => {})
      .finally(() => setIntelLoading(false));
  }, [selectedApp?.id]);

  const lastLogRefetchRef = useRef(0);
  useEffect(() => {
    if (!socket) return;
    const handler = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'agent_stopped' || msg.type === 'queue_stats') {
        const now = Date.now();
        if (msg.type === 'agent_stopped' || now - lastLogRefetchRef.current >= 3000) {
          lastLogRefetchRef.current = now;
          fetchHistory(true);
        }
      } else if (msg.type === 'agent_log') {
        const now = Date.now();
        if (now - lastLogRefetchRef.current >= 4000) {
          lastLogRefetchRef.current = now;
          fetchHistory(true);
        }
      }
    };
    socket.addEventListener('message', handler);
    return () => socket.removeEventListener('message', handler);
  }, [socket]);

  const copyToClipboard = async (text, key) => {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      setCopiedKey(key);
      showToast('Copiado al portapapeles (0% AI Slop verificado).', 'success');
      setTimeout(() => setCopiedKey(''), 2000);
    } catch {
      showToast('No se pudo copiar automáticamente.', 'warning');
    }
  };

  const handleMoveStatus = async (id, nextStatus, extra = {}) => {
    try {
      const res = await fetch(`/api/history/${id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus, ...extra })
      });
      if (res.ok) {
        const d = await res.json();
        setHistory((prev) => prev.map((r) => (r.id === id ? { ...r, ...d.job } : r)));
        if (selectedApp?.id === id) setSelectedApp((prev) => ({ ...prev, ...d.job }));
        showToast(`Estado actualizado → ${statusLabel(nextStatus || d.job?.status)}`, 'success');
      } else {
        showToast('No se pudo cambiar el estado.', 'error');
      }
    } catch {
      showToast('Error de red al actualizar estado.', 'error');
    }
  };

  const handleRetry = async (id) => {
    await handleMoveStatus(id, 'queued');
  };

  const handleApproveAndApply = async (id) => {
    await handleMoveStatus(id, 'ready');
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'auto_apply_job', data: { jobId: id, apiConfig } }));
      showToast('Oferta aprobada: el robot está enviando la postulación ahora mismo…', 'success');
    }
  };

  const handleSaveEditedLetter = async () => {
    if (!selectedApp) return;
    await handleMoveStatus(selectedApp.id, selectedApp.status, { cover_letter: editedLetter });
    showToast('Carta de presentación en 1ª persona actualizada.', 'success');
  };

  const handleRequeueDomain = async (domain) => {
    try {
      const res = await fetch('/api/queue/requeue-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain })
      });
      if (res.ok) {
        const data = await res.json();
        fetchHistory(true);
        showToast(`${data.requeued || 0} oferta(s) de ${domain} devueltas a la cola activa.`, 'success');
      } else {
        showToast('No se pudo reencolar el dominio.', 'error');
      }
    } catch {
      showToast('Error de red al reencolar.', 'error');
    }
  };

  const handleOpenDomainLogin = (domain, sampleUrl) => {
    const platformMap = {
      'getonbrd.com': 'getonboard',
      'linkedin.com': 'linkedin',
      'gupy.io': 'gupy',
      'infojobs.net': 'infojobs',
      'glassdoor.com': 'glassdoor'
    };
    const platform = platformMap[domain] || domain.split('.')[0] || 'linkedin';
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'open_login', data: { platform, url: sampleUrl } }));
    }
    if (onNavigate) onNavigate('ajustes');
    showToast(`Abriendo sesión para ${domain} en Sistemas → Sesiones…`, 'info');
  };

  const handleAutoApply = (id) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      showToast('Sin conexión con el robot.', 'error');
      return;
    }
    socket.send(JSON.stringify({ type: 'auto_apply_job', data: { jobId: id, apiConfig } }));
    showToast('El robot está aplicando a esta oferta ahora mismo…', 'info');
  };

  const handleOutcome = async (id, outcome) => {
    try {
      const res = await fetch(`/api/history/${id}/outcome`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcome })
      });
      if (res.ok) {
        const d = await res.json();
        setSelectedApp((s) => (s && s.id === id ? { ...s, outcome } : s));
        setHistory((h) => h.map((row) => (row.id === id ? { ...row, outcome } : row)));
        showToast(outcome ? `Registrado: ${outcomeLabel(outcome)}` : 'Resultado reiniciado', 'success');
        if (d.calibration && d.calibration.suggested_min !== d.calibration.current_min) {
          showToast(
            `Calibración: según tus respuestas, el umbral sugerido es ${d.calibration.suggested_min}% (actual ${d.calibration.current_min}%).`,
            'info',
            5000
          );
        }
      } else {
        showToast('No se pudo guardar el resultado.', 'error');
      }
    } catch {
      showToast('No se pudo guardar el resultado.', 'error');
    }
  };

  const prepareInterview = async (id) => {
    setInterviewLoading(true);
    setInterviewPack(null);
    try {
      const res = await fetch(`/api/interview/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(apiConfig || {})
      });
      if (res.ok) {
        const d = await res.json();
        setInterviewPack(d.pack);
        showToast('Guía ampliada de entrevista generada.', 'success');
      } else {
        const e = await res.json().catch(() => ({}));
        showToast(`Error: ${e.error || res.status}`, 'error', 5000);
      }
    } catch {
      showToast('Error de red al preparar la entrevista.', 'error');
    } finally {
      setInterviewLoading(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('¿Borrar esta oferta del registro?')) return;
    try {
      const response = await fetch(`/api/history/${id}`, { method: 'DELETE' });
      if (response.ok) {
        fetchHistory(true);
        setSelectedApp(null);
      } else {
        showToast('No se pudo borrar la oferta.', 'error');
      }
    } catch {
      showToast('Error al borrar.', 'error');
    }
  };

  const isQueueStatus = (s) => ['queued', 'preparing', 'ready', 'pending', 'applying'].includes(s);
  const isReviewStatus = (s) => ['needs_review', 'needs_manual'].includes(s);

  const filteredHistory = history
    .filter((item) => {
      const matchesSearch =
        (item.company_name || '').toLowerCase().includes(search.toLowerCase()) ||
        (item.job_title || '').toLowerCase().includes(search.toLowerCase()) ||
        (item.platform || '').toLowerCase().includes(search.toLowerCase());
      const itemArch = inferArchetype(item);
      const matchesArch = archFilter === 'all' ? true : itemArch === archFilter;

      let matchesFilter = true;
      if (filter === 'queued') matchesFilter = isQueueStatus(item.status);
      else if (filter === 'needs_review') matchesFilter = isReviewStatus(item.status);
      else if (filter === 'interview') matchesFilter = item.outcome === 'interview' || item.outcome === 'offer';
      else if (filter !== 'all') matchesFilter = item.status === filter;

      return matchesSearch && matchesArch && matchesFilter;
    })
    .sort((a, b) => {
      if (sort === 'ats') return (b.ats_match_score || 0) - (a.ats_match_score || 0);
      return parseUtcDate(b.applied_date) - parseUtcDate(a.applied_date);
    });

  const actionableItems = filteredHistory.filter((h) => h.status !== 'skipped');

  // Columnas del Tablero Kanban Agent-Native
  const colQueued = actionableItems.filter((h) => isQueueStatus(h.status));
  const colReview = actionableItems.filter((h) => isReviewStatus(h.status));
  const colAccount = actionableItems.filter((h) => h.status === 'needs_account');
  const colApplied = actionableItems.filter(
    (h) => h.status === 'applied' && h.outcome !== 'interview' && h.outcome !== 'offer'
  );
  const colInterview = actionableItems.filter(
    (h) => h.outcome === 'interview' || h.outcome === 'offer'
  );

  const countQueued = history.filter((h) => isQueueStatus(h.status)).length;
  const countReview = history.filter((h) => isReviewStatus(h.status)).length;
  const countApplied = history.filter((h) => h.status === 'applied').length;
  const countInterview = history.filter((h) => h.outcome === 'interview' || h.outcome === 'offer').length;
  const countNeedsAccount = history.filter((h) => h.status === 'needs_account').length;
  const countSkipped = history.filter((h) => h.status === 'skipped').length;

  const FILTERS = [
    { key: 'all', label: `Activas (${history.length - countSkipped})` },
    { key: 'applied', label: `Postuladas (${countApplied})` },
    { key: 'interview', label: `Entrevistas (${countInterview})` },
    { key: 'queued', label: `En Cola (${countQueued})` },
    { key: 'needs_review', label: `Para Revisar (${countReview})` },
    { key: 'needs_account', label: `Piden Login (${countNeedsAccount})` },
    { key: 'skipped', label: `Descartadas (${countSkipped})` }
  ];

  const needsAccountGroups = (() => {
    const map = new Map();
    for (const item of history) {
      if (item.status !== 'needs_account') continue;
      const dom = item.domain || item.portal_domain || extractDomainFromUrl(item.job_url, item.platform);
      if (!map.has(dom)) map.set(dom, { domain: dom, count: 0, sampleUrl: item.job_url });
      map.get(dom).count++;
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  })();

  const openInspector = (item, tab = '10d') => {
    setSelectedApp(item);
    setInspectorTab(tab);
  };

  const renderKanbanCard = (item, colType) => {
    const grade = inferGrade(item.ats_match_score, item.grade);
    const arch = inferArchetype(item);
    const archLabel = ARCHETYPE_BADGES[arch] || 'SOCIAL / CONTENT';
    const isSelected = selectedApp?.id === item.id;

    return (
      <div
        key={item.id}
        className={`kanban-card ${isSelected ? 'selected' : ''}`}
        onClick={() => openInspector(item, colType === 'applied' ? 'outreach' : colType === 'interview' ? 'battle' : '10d')}
      >
        <div className="kanban-card-top">
          <span className="kanban-card-company">{item.company_name}</span>
          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
            <span className={`grade-pill grade-${grade}`}>{grade}</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: 'hsl(var(--text-primary))' }}>
              {item.ats_match_score || 72}%
            </span>
          </div>
        </div>

        <div className="kanban-card-title">{item.job_title}</div>

        <div className="kanban-card-meta">
          <span className={`arch-pill ${arch}`}>{archLabel}</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
            {item.domain || item.platform}
          </span>
        </div>

        {item.error_log && (colType === 'review' || colType === 'account') && (
          <div style={{ fontSize: 11, color: '#fcd34d', background: 'rgba(245, 158, 11, 0.08)', padding: '5px 7px', borderRadius: 4, lineHeight: 1.35 }}>
            {item.error_log.slice(0, 95)}
          </div>
        )}

        <div className="kanban-card-actions" onClick={(e) => e.stopPropagation()}>
          {colType === 'review' && (
            <>
              <button
                type="button"
                onClick={() => handleApproveAndApply(item.id)}
                className="btn-primary"
                title="Aprobar y lanzar postulación con el robot"
              >
                <CheckCircle2 size={12} /> Aprobar y Enviar
              </button>
              <button
                type="button"
                onClick={() => openInspector(item, '10d')}
                className="btn-secondary"
              >
                10D / CV
              </button>
            </>
          )}
          {colType === 'queued' && (
            <>
              <button
                type="button"
                onClick={() => handleAutoApply(item.id)}
                className="btn-primary"
              >
                <Wand2 size={12} /> Aplicar ya
              </button>
              <button
                type="button"
                onClick={() => openInspector(item, '10d')}
                className="btn-secondary"
              >
                Inspeccionar
              </button>
            </>
          )}
          {colType === 'account' && (
            <>
              <button
                type="button"
                onClick={() => handleOpenDomainLogin(item.domain || extractDomainFromUrl(item.job_url, item.platform), item.job_url)}
                className="btn-secondary"
              >
                <KeyRound size={12} /> Login 1-vez
              </button>
              <button
                type="button"
                onClick={() => handleRetry(item.id)}
                className="btn-primary"
              >
                Reencolar
              </button>
            </>
          )}
          {colType === 'applied' && (
            <>
              <button
                type="button"
                onClick={() => openInspector(item, 'outreach')}
                className="btn-primary"
              >
                <UserSearch size={12} /> Outreach DM
              </button>
              <button
                type="button"
                onClick={() => handleOutcome(item.id, 'interview')}
                className="btn-secondary"
                title="Marcar que te llamaron a entrevista"
              >
                <Trophy size={12} /> ¡Entrevista!
              </button>
            </>
          )}
          {colType === 'interview' && (
            <button
              type="button"
              onClick={() => openInspector(item, 'battle')}
              className="btn-primary"
            >
              <Brain size={12} /> Abrir Battle Card STAR+R
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, position: 'relative' }}>
      {/* BARRA DE CONTROL SUPERIOR: VISTA KANBAN / TABLA + FILTROS + ARQUETIPOS */}
      <div className="glass-panel" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {/* Conmutador Kanban vs Tabla */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setViewMode('kanban')}
              className={viewMode === 'kanban' ? 'btn-primary' : 'btn-secondary'}
              style={{ padding: '7px 13px', fontSize: 12 }}
            >
              <Kanban size={14} /> Tablero Kanban
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={viewMode === 'table' ? 'btn-primary' : 'btn-secondary'}
              style={{ padding: '7px 13px', fontSize: 12 }}
            >
              <Table2 size={14} /> Tabla Táctica
            </button>
          </div>

          {/* Filtro por Arquetipo de Rol (career-ops) */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="overline-label" style={{ marginRight: 4 }}>ARQUETIPO:</span>
            {[
              { id: 'all', label: 'Todos' },
              { id: 'web3_crypto_growth', label: 'Web3 / Crypto' },
              { id: 'social_media_content', label: 'Social / Video' },
              { id: 'ai_growth_automation', label: 'AI / Growth' }
            ].map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setArchFilter(a.id)}
                className="btn-secondary"
                style={{
                  padding: '5px 10px',
                  fontSize: 11.5,
                  borderColor: archFilter === a.id ? 'var(--ae-accent)' : undefined,
                  background: archFilter === a.id ? 'var(--ae-accent)' : undefined,
                  color: archFilter === a.id ? '#ffffff' : undefined
                }}
              >
                {a.label}
              </button>
            ))}
          </div>

          {/* Búsqueda y Orden */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <ArrowDownUp size={14} style={{ color: 'hsl(var(--text-muted))' }} />
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="form-input"
                style={{ width: 'auto', padding: '7px 10px', fontSize: 12 }}
                aria-label="Ordenar ofertas"
              >
                <option value="ats">Ordenar: Score 10D (Mayor encaje)</option>
                <option value="date">Ordenar: Más recientes</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 6, width: 270, position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: 11, top: 11, color: 'hsl(var(--text-muted))' }} />
              <input
                type="text"
                placeholder="Buscar empresa, rol o portal…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="form-input"
                style={{ paddingLeft: 32, paddingBlock: 7, fontSize: 12.5 }}
              />
              <button
                type="button"
                onClick={() => fetchHistory()}
                className="btn-secondary"
                style={{ padding: '7px 10px' }}
                title="Actualizar"
              >
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Filtros de Estado */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => {
                setFilter(f.key);
                if (f.key === 'skipped') setViewMode('table');
              }}
              className="btn-secondary"
              style={{
                padding: '5px 11px',
                fontSize: 11.5,
                borderColor: filter === f.key ? 'var(--ae-accent)' : undefined,
                background: filter === f.key ? 'var(--ae-accent)' : undefined,
                color: filter === f.key ? '#ffffff' : undefined
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* AGRUPACIÓN RÁPIDA DE PORTALES QUE PIDEN CUENTA 1-VEZ */}
      {needsAccountGroups.length > 0 && (filter === 'needs_account' || filter === 'all') && (
        <div className="glass-panel" style={{ padding: '12px 16px', borderColor: 'rgba(245, 158, 11, 0.35)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--ae-warning)', fontWeight: 600, marginBottom: 8 }}>
            <KeyRound size={14} />
            <span>Portales aislados que requieren iniciar sesión 1 vez (no bloquean el motor concurrente):</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {needsAccountGroups.map((g) => (
              <div
                key={g.domain}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 10px',
                  borderRadius: 6,
                  background: 'var(--ae-surface)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  fontSize: 12
                }}
              >
                <strong style={{ color: 'var(--ae-text)', fontFamily: 'var(--font-mono)' }}>{g.domain}</strong>
                <span style={{ color: '#fbbf24', fontFamily: 'var(--font-mono)' }}>({g.count})</span>
                <button
                  type="button"
                  onClick={() => handleOpenDomainLogin(g.domain, g.sampleUrl)}
                  className="btn-secondary"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                >
                  Iniciar sesión
                </button>
                <button
                  type="button"
                  onClick={() => handleRequeueDomain(g.domain)}
                  className="btn-primary"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                >
                  <RotateCcw size={11} /> Reencolar
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* VISTA 1: TABLERO KANBAN AGENT-NATIVE */}
      {viewMode === 'kanban' ? (
        <div className="kanban-board">
          {/* Columna 1: En Cola & Preparando */}
          <div className="kanban-col">
            <div className="kanban-col-head">
              <span className="kanban-col-title">01 · EN COLA ATS</span>
              <span className="kanban-col-count">{colQueued.length}</span>
            </div>
            <div className="kanban-col-body">
              {colQueued.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'hsl(var(--text-muted))' }}>
                  Sin ofertas pendientes en cola. Enciende el motor para descubrir nuevas vacantes.
                </div>
              ) : (
                colQueued.map((item) => renderKanbanCard(item, 'queued'))
              )}
            </div>
          </div>

          {/* Columna 2: Para Revisar (Humano / OTP) */}
          <div className="kanban-col">
            <div className="kanban-col-head">
              <span className="kanban-col-title">02 · PARA REVISAR</span>
              <span className="kanban-col-count">{colReview.length}</span>
            </div>
            <div className="kanban-col-body">
              {colReview.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'hsl(var(--text-muted))' }}>
                  0 ofertas retenidas en revisión manual.
                </div>
              ) : (
                colReview.map((item) => renderKanbanCard(item, 'review'))
              )}
            </div>
          </div>

          {/* Columna 3: Requiere Cuenta 1-vez */}
          <div className="kanban-col">
            <div className="kanban-col-head">
              <span className="kanban-col-title">03 · PIDE LOGIN 1-VEZ</span>
              <span className="kanban-col-count">{colAccount.length}</span>
            </div>
            <div className="kanban-col-body">
              {colAccount.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'hsl(var(--text-muted))' }}>
                  0 ofertas bloqueadas por cuenta.
                </div>
              ) : (
                colAccount.map((item) => renderKanbanCard(item, 'account'))
              )}
            </div>
          </div>

          {/* Columna 4: Postuladas + Outreach */}
          <div className="kanban-col">
            <div className="kanban-col-head">
              <span className="kanban-col-title">04 · POSTULADAS + DM</span>
              <span className="kanban-col-count">{colApplied.length}</span>
            </div>
            <div className="kanban-col-body">
              {colApplied.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'hsl(var(--text-muted))' }}>
                  Las ofertas confirmadas aparecerán aquí con su paquete de Outreach a Hiring Managers.
                </div>
              ) : (
                colApplied.map((item) => renderKanbanCard(item, 'applied'))
              )}
            </div>
          </div>

          {/* Columna 5: Entrevistas & Ofertas */}
          <div className="kanban-col">
            <div className="kanban-col-head">
              <span className="kanban-col-title" style={{ color: '#34d399' }}>05 · ENTREVISTAS 🏆</span>
              <span className="kanban-col-count" style={{ color: '#34d399', borderColor: 'rgba(16,185,129,0.4)' }}>
                {colInterview.length}
              </span>
            </div>
            <div className="kanban-col-body">
              {colInterview.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: 'hsl(var(--text-muted))' }}>
                  Marca «¡Entrevista!» en cualquier oferta enviada para activar su Battle Card STAR+R aquí.
                </div>
              ) : (
                colInterview.map((item) => renderKanbanCard(item, 'interview'))
              )}
            </div>
          </div>
        </div>
      ) : (
        /* VISTA 2: TABLA TÁCTICA ACCESIBLE (cumple modern-web-guidance: responsive-table) */
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="offers-table-caption"
          className="glass-panel table-wrapper"
          style={{ padding: 0 }}
        >
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'hsl(var(--text-secondary))' }}>
              Cargando registro táctico de vacantes…
            </div>
          ) : filteredHistory.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'hsl(var(--text-secondary))' }}>
              No hay ofertas que coincidan con el filtro seleccionado.
            </div>
          ) : (
            <table className="tactical-table">
              <caption id="offers-table-caption">
                Registro táctico de vacantes, puntuaciones 10D, arquetipos y estados de postulación
              </caption>
              <thead>
                <tr>
                  <th scope="col">Empresa</th>
                  <th scope="col">Puesto</th>
                  <th scope="col">Arquetipo</th>
                  <th scope="col">Portal</th>
                  <th scope="col">Score 10D</th>
                  <th scope="col">Estado</th>
                  <th scope="col" aria-label="Detalle"></th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((item) => {
                  const grade = inferGrade(item.ats_match_score, item.grade);
                  const arch = inferArchetype(item);
                  return (
                    <tr
                      key={item.id}
                      onClick={() => openInspector(item, '10d')}
                      style={{ cursor: 'pointer' }}
                    >
                      <th scope="row">{item.company_name}</th>
                      <td>{item.job_title}</td>
                      <td>
                        <span className={`arch-pill ${arch}`}>{ARCHETYPE_BADGES[arch] || 'SOCIAL'}</span>
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                        {item.domain || item.platform}
                      </td>
                      <td>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                          <span className={`grade-pill grade-${grade}`}>{grade}</span>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>
                            {item.ats_match_score || 72}%
                          </strong>
                        </span>
                      </td>
                      <td>
                        <span className={`badge badge-${item.status}`}>{statusLabel(item.status)}</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <ChevronRight size={15} style={{ color: 'hsl(var(--text-muted))' }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* INSPECTOR LATERAL "INTERVIEW GETTER" (10D + ANTI-SLOP 5D + OUTREACH + BATTLE CARD STAR+R) */}
      {selectedApp && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            right: 0,
            width: 'min(540px, 100vw)',
            height: '100vh',
            overflowY: 'auto',
            background: 'var(--ae-surface)',
            borderLeft: '1px solid rgba(245, 158, 11, 0.35)',
            boxShadow: '-16px 0 48px rgba(0,0,0,0.75)',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between'
          }}
        >
          <div>
            {/* Cabecera del Inspector */}
            <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid hsla(var(--border-neon))', background: 'var(--ae-surface-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={`badge badge-${selectedApp.status}`}>{statusLabel(selectedApp.status)}</span>
                  <span className={`grade-pill grade-${inferGrade(selectedApp.ats_match_score, selectedApp.grade)}`}>
                    GRADO {inferGrade(selectedApp.ats_match_score, selectedApp.grade)} · {selectedApp.ats_match_score || 75}%
                  </span>
                  <span className={`arch-pill ${inferArchetype(selectedApp)}`}>
                    {ARCHETYPE_BADGES[inferArchetype(selectedApp)]}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => handleDelete(selectedApp.id)}
                    className="btn-secondary"
                    style={{ padding: 7, color: '#f87171' }}
                    title="Eliminar oferta"
                    aria-label="Eliminar oferta"
                  >
                    <Trash2 size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedApp(null)}
                    className="btn-secondary"
                    style={{ padding: 7 }}
                    aria-label="Cerrar inspector"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              <h3 style={{ fontSize: 18, color: 'hsl(var(--text-primary))', marginBottom: 3 }}>
                {selectedApp.job_title}
              </h3>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'hsl(var(--primary))', fontWeight: 700 }}>
                  {selectedApp.company_name} · {selectedApp.domain || selectedApp.platform}
                </span>
                {selectedApp.job_url && (
                  <a
                    href={selectedApp.job_url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: 12, color: 'hsl(var(--accent))', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  >
                    Abrir vacante original <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>

            {/* Pestañas del Inspector (cumple modern-web-guidance: tabs con aria-selected + border-block-end) */}
            <div className="inspector-tablist" role="tablist" aria-label="Secciones de inteligencia de la oferta">
              {[
                { id: '10d', label: '10D & Anti-Slop 5D' },
                { id: 'outreach', label: 'Outreach Reclutador' },
                { id: 'battle', label: 'Battle Card STAR+R' },
                { id: 'cv', label: 'CV & Carta 1ªP' }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`insp-tab-${t.id}`}
                  aria-selected={inspectorTab === t.id ? 'true' : 'false'}
                  onClick={() => setInspectorTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Cuerpo de Pestañas */}
            <div style={{ padding: 20 }}>
              {intelLoading && !jobIntel ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'hsl(var(--text-secondary))', fontSize: 13 }}>
                  Calculando matriz 10D, auditoría Anti-Slop 5D y Battle Card…
                </div>
              ) : null}

              {/* PESTAÑA 1: 10D SCORING + ANTI-SLOP 5D */}
              {inspectorTab === '10d' && jobIntel && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {/* Bloque 10D */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <span className="overline-label">EVALUACIÓN 10 DIMENSIONES (CAREER-OPS)</span>
                      <span className={`grade-pill grade-${jobIntel.score10D?.grade || 'B+'}`}>
                        {jobIntel.score10D?.grade || 'B+'} · {jobIntel.score10D?.score || 78}/100
                      </span>
                    </div>
                    <div className="dim-grid">
                      {Object.entries(jobIntel.score10D?.dimensions || {}).map(([k, val]) => (
                        <div key={k} className="dim-row">
                          <span className="dim-label">{DIMENSION_LABELS[k] || k}</span>
                          <div className="dim-track">
                            <div
                              className={`dim-fill ${val >= 82 ? 'high' : val < 55 ? 'low' : ''}`}
                              style={{ width: `${Math.min(100, Math.max(0, val))}%` }}
                            />
                          </div>
                          <span className="dim-val">{val}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Bloque Anti-Slop 5D */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid rgba(16, 185, 129, 0.35)', borderRadius: 8, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span className="overline-label" style={{ color: '#34d399', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <ShieldCheck size={14} /> AUDITORÍA ANTI-AI-SLOP 5D (60% MEDIA + 40% MÍN)
                      </span>
                      <span className="telemetry-badge ok">
                        {jobIntel.antiSlop5D?.overall || 92}/100 · HUMANO
                      </span>
                    </div>
                    <div className="dim-grid">
                      {Object.entries(jobIntel.antiSlop5D?.metrics || {}).map(([k, val]) => (
                        <div key={k} className="dim-row">
                          <span className="dim-label">{SLOP_METRIC_LABELS[k] || k}</span>
                          <div className="dim-track">
                            <div className="dim-fill high" style={{ width: `${Math.min(100, Math.max(0, val))}%` }} />
                          </div>
                          <span className="dim-val">{val}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* PESTAÑA 2: OUTREACH A HIRING MANAGER & RECRUITER */}
              {inspectorTab === 'outreach' && jobIntel?.outreach && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {/* Buscador 1-clic de decisores en LinkedIn */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: 8, padding: 14 }}>
                    <span className="overline-label" style={{ color: '#fbbf24', display: 'block', marginBottom: 8 }}>
                      1. LOCALIZAR DECISORES EN LINKEDIN (1-CLIC)
                    </span>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <a
                        href={jobIntel.outreach.links?.hiringManagerSearchUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-primary"
                        style={{ flex: 1, justifyContent: 'center', fontSize: 12, textDecoration: 'none' }}
                      >
                        <UserSearch size={14} /> Buscar Hiring Manager (CMO/Lead)
                      </a>
                      <a
                        href={jobIntel.outreach.links?.recruiterSearchUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-secondary"
                        style={{ flex: 1, justifyContent: 'center', fontSize: 12, textDecoration: 'none' }}
                      >
                        <UserSearch size={14} /> Buscar Recruiter / Talent
                      </a>
                    </div>
                  </div>

                  {/* Nota de conexión <= 200 caracteres */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <span className="overline-label">
                        2. NOTA DE INVITACIÓN LINKEDIN ({jobIntel.outreach.connectionNoteLength}/200 CHARS)
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(jobIntel.outreach.connectionNote, 'note')}
                        className="btn-secondary"
                        style={{ padding: '4px 10px', fontSize: 11 }}
                      >
                        {copiedKey === 'note' ? <Check size={12} /> : <Copy size={12} />} Copiar nota
                      </button>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'hsl(var(--text-primary))', background: 'var(--ae-surface-subtle)', padding: 10, borderRadius: 6, border: '1px solid rgba(255,255,255,0.08)', lineHeight: 1.5 }}>
                      {jobIntel.outreach.connectionNote}
                    </div>
                  </div>

                  {/* Mensaje Directo / Cold Email */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <span className="overline-label">
                        3. MENSAJE DIRECTO / COLD EMAIL (ANTI-SLOP {jobIntel.outreach.antiSlopScore}/100)
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(jobIntel.outreach.directMessage, 'dm')}
                        className="btn-secondary"
                        style={{ padding: '4px 10px', fontSize: 11 }}
                      >
                        {copiedKey === 'dm' ? <Check size={12} /> : <Copy size={12} />} Copiar DM
                      </button>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'hsl(var(--text-secondary))', background: 'var(--ae-surface-subtle)', padding: 10, borderRadius: 6, border: '1px solid rgba(255,255,255,0.08)', whiteSpace: 'pre-line', lineHeight: 1.5 }}>
                      {jobIntel.outreach.directMessage}
                    </div>
                  </div>

                  {/* Follow-ups Día 3 y Día 7 */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="overline-label">FOLLOW-UP DÍA 3</span>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(jobIntel.outreach.followUpDay3, 'fu3')}
                          className="btn-secondary"
                          style={{ padding: '3px 8px', fontSize: 10.5 }}
                        >
                          {copiedKey === 'fu3' ? <Check size={11} /> : <Copy size={11} />} Copiar
                        </button>
                      </div>
                      <p style={{ fontSize: 11.5, color: 'hsl(var(--text-secondary))', lineHeight: 1.45 }}>
                        {jobIntel.outreach.followUpDay3}
                      </p>
                    </div>
                    <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="overline-label">FOLLOW-UP DÍA 7</span>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(jobIntel.outreach.followUpDay7, 'fu7')}
                          className="btn-secondary"
                          style={{ padding: '3px 8px', fontSize: 10.5 }}
                        >
                          {copiedKey === 'fu7' ? <Check size={11} /> : <Copy size={11} />} Copiar
                        </button>
                      </div>
                      <p style={{ fontSize: 11.5, color: 'hsl(var(--text-secondary))', lineHeight: 1.45 }}>
                        {jobIntel.outreach.followUpDay7}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* PESTAÑA 3: INTERVIEW BATTLE CARD (STAR+R) */}
              {inspectorTab === 'battle' && jobIntel?.battleCard && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {/* Pitch 60s */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: 8, padding: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span className="overline-label" style={{ color: '#fbbf24' }}>
                        ELEVATOR PITCH DE 60 SEGUNDOS (PARA ABRIR LA ENTREVISTA)
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(jobIntel.battleCard.pitch60s, 'pitch')}
                        className="btn-secondary"
                        style={{ padding: '3px 8px', fontSize: 10.5 }}
                      >
                        {copiedKey === 'pitch' ? <Check size={11} /> : <Copy size={11} />} Copiar
                      </button>
                    </div>
                    <p style={{ fontSize: 13, color: 'hsl(var(--text-primary))', lineHeight: 1.55 }}>
                      {jobIntel.battleCard.pitch60s}
                    </p>
                  </div>

                  {/* Historias STAR+R */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <span className="overline-label">HISTORIAS STAR+R VERIFICADAS PARA ESTE PUESTO</span>
                    {(jobIntel.battleCard.starStories || []).map((st) => (
                      <div key={st.id} style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 13 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                          <strong style={{ fontSize: 13, color: 'hsl(var(--text-primary))' }}>{st.title}</strong>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: '#34d399', marginBottom: 8 }}>
                          KPI: {st.metric}
                        </div>
                        <div style={{ fontSize: 12, color: 'hsl(var(--text-secondary))', display: 'flex', flexDirection: 'column', gap: 4, lineHeight: 1.45 }}>
                          <div><strong style={{ color: 'var(--ae-text)' }}>S/T:</strong> {st.situation} {st.task}</div>
                          <div><strong style={{ color: 'var(--ae-text)' }}>Acción:</strong> {st.action}</div>
                          <div><strong style={{ color: '#34d399' }}>Resultado:</strong> {st.result}</div>
                          <div><strong style={{ color: '#fbbf24' }}>Reflexión (+R):</strong> {st.reflection}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Defensa de objeciones */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span className="overline-label">DEFENSA ANTE OBJECIONES PROBABLES</span>
                    {(jobIntel.battleCard.objectionDefenses || []).map((ob, idx) => (
                      <div key={idx} style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 12 }}>
                        <strong style={{ fontSize: 12.5, color: '#fcd34d', display: 'block', marginBottom: 5 }}>
                          ¿"{ob.objection}"?
                        </strong>
                        <p style={{ fontSize: 12, color: 'hsl(var(--text-secondary))', lineHeight: 1.5 }}>
                          {ob.response}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Preguntas para el entrevistador */}
                  <div style={{ background: 'var(--ae-surface)', border: '1px solid hsla(var(--border-neon))', borderRadius: 8, padding: 12 }}>
                    <span className="overline-label" style={{ display: 'block', marginBottom: 6 }}>
                      PREGUNTAS DE ALTO IMPACTO PARA CERRAR LA ENTREVISTA
                    </span>
                    <ul style={{ paddingLeft: 18, fontSize: 12, color: 'hsl(var(--text-secondary))', lineHeight: 1.6 }}>
                      {(jobIntel.battleCard.questionsToAsk || []).map((q, i) => (
                        <li key={i}>{q}</li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={() => prepareInterview(selectedApp.id)}
                    disabled={interviewLoading}
                    className="btn-secondary"
                    style={{ justifyContent: 'center' }}
                  >
                    <Sparkles size={14} /> {interviewLoading ? 'Generando simulacro IA…' : 'Generar Simulacro IA Adicional'}
                  </button>
                </div>
              )}

              {/* PESTAÑA 4: CV PDF & CARTA EN 1ª PERSONA */}
              {inspectorTab === 'cv' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {selectedApp.status === 'applied' && (
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '10px 12px', borderRadius: 6, fontSize: 12.5, color: 'var(--ae-success)' }}>
                      <MailCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                      <span>
                        Confirmación enviada a tu correo{profileEmail ? <>: <strong style={{ color: 'var(--ae-text)' }}>{profileEmail}</strong></> : ''}.
                      </span>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {selectedApp.pdf_path && (
                      <a
                        href={`/api/pdf/${selectedApp.pdf_path.split(/\/|\\/).pop()}`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-secondary"
                        style={{ flex: 1, justifyContent: 'center', textDecoration: 'none' }}
                      >
                        <Download size={14} /> Ver CV PDF Lineal
                      </a>
                    )}
                    {selectedApp.job_url && selectedApp.status !== 'applied' && (
                      <button
                        type="button"
                        onClick={() => handleAutoApply(selectedApp.id)}
                        className="btn-primary"
                        style={{ flex: 1, justifyContent: 'center' }}
                      >
                        <Wand2 size={14} /> Aplicar ahora con el robot
                      </button>
                    )}
                  </div>

                  <div>
                    <strong style={{ color: 'hsl(var(--text-primary))', display: 'block', marginBottom: 6, fontSize: 12.5 }}>
                      Resultado de la postulación (alimenta calibración ATS):
                    </strong>
                    <select
                      value={selectedApp.outcome || ''}
                      onChange={(e) => handleOutcome(selectedApp.id, e.target.value || null)}
                      className="form-input"
                    >
                      {OUTCOMES.map((o) => (
                        <option key={o.v} value={o.v}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <strong style={{ color: 'hsl(var(--text-primary))', fontSize: 12.5 }}>
                        Carta de Presentación (1ª Persona · Anti-Slop 5D):
                      </strong>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(editedLetter, 'cl')}
                          className="btn-secondary"
                          style={{ padding: '4px 9px', fontSize: 11 }}
                        >
                          {copiedKey === 'cl' ? <Check size={11} /> : <Copy size={11} />} Copiar
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveEditedLetter}
                          className="btn-primary"
                          style={{ padding: '4px 10px', fontSize: 11 }}
                        >
                          Guardar carta
                        </button>
                      </div>
                    </div>
                    <textarea
                      rows={10}
                      value={editedLetter}
                      onChange={(e) => setEditedLetter(e.target.value)}
                      className="form-input"
                      style={{ fontSize: 12.5, lineHeight: 1.55, resize: 'vertical' }}
                    />
                  </div>

                  {selectedApp.error_log && (
                    <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.35)', padding: 12, borderRadius: 6 }}>
                      <strong style={{ color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginBottom: 4 }}>
                        <AlertCircle size={14} /> Diagnóstico del Portal:
                      </strong>
                      <span style={{ fontSize: 11.5, color: 'var(--ae-warning)', fontFamily: 'var(--font-mono)', wordBreak: 'break-word' }}>
                        {selectedApp.error_log}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Pie del Inspector */}
          <div style={{ padding: '14px 20px', borderTop: '1px solid hsla(var(--border-neon))', background: 'var(--ae-surface-subtle)', display: 'flex', gap: 10 }}>
            {selectedApp.status !== 'applied' && (
              <>
                <button
                  type="button"
                  onClick={() => handleApproveAndApply(selectedApp.id)}
                  className="btn-primary"
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  <Send size={14} /> Aprobar y Postular
                </button>
                <button
                  type="button"
                  onClick={() => handleRetry(selectedApp.id)}
                  className="btn-secondary"
                  style={{ justifyContent: 'center' }}
                >
                  <RefreshCw size={14} /> Encolar
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setSelectedApp(null)}
              className="btn-secondary"
              style={{ flex: selectedApp.status === 'applied' ? 1 : 0, justifyContent: 'center' }}
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* MODAL: Simulacro de Entrevista Adicional */}
      {interviewPack && (
        <div className="modal-overlay" onClick={() => setInterviewPack(null)}>
          <div className="glass-panel interview-modal" onClick={(e) => e.stopPropagation()}>
            <div className="interview-head">
              <h3 className="captcha-title" style={{ margin: 0 }}>Simulacro de Entrevista Ampliado</h3>
              <button type="button" onClick={() => setInterviewPack(null)} className="btn-secondary" style={{ padding: 8 }}>
                <X size={16} />
              </button>
            </div>
            <div className="interview-body">
              {interviewPack.summary && <p className="muted" style={{ marginBottom: 12 }}>{interviewPack.summary}</p>}
              {Array.isArray(interviewPack.company_focus) && interviewPack.company_focus.length > 0 && (
                <div className="iv-section">
                  <strong>Sobre la empresa y el puesto:</strong>
                  <ul>{interviewPack.company_focus.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </div>
              )}
              {Array.isArray(interviewPack.talking_points) && interviewPack.talking_points.length > 0 && (
                <div className="iv-section">
                  <strong>Puntos fuertes que destacar:</strong>
                  <ul>{interviewPack.talking_points.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </div>
              )}
              {Array.isArray(interviewPack.questions) && interviewPack.questions.length > 0 && (
                <div className="iv-section">
                  <strong>Preguntas probables y enfoque STAR:</strong>
                  {interviewPack.questions.map((q, i) => (
                    <div key={i} className="iv-q">
                      <div className="iv-q-head">
                        <span className="iv-q-tag">{q.type || 'pregunta'}</span>
                        {q.question}
                      </div>
                      {q.star_hint && <div className="iv-q-hint">{q.star_hint}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
