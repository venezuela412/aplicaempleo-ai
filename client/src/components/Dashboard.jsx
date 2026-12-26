import React, { useState, useEffect, useRef } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Stepper, Step } from '@astryxdesign/core/Stepper';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import {
  Play,
  Square,
  Terminal,
  ShieldAlert,
  ShieldCheck,
  CheckCircle,
  Trash2,
  Search,
  Send,
  Inbox,
  Trophy,
  Cpu,
  Activity,
  PlayCircle,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal
} from 'lucide-react';
import { showToast } from '../toast';
import { fetchSetupStatus } from '../setupStatus';
import LiveBrowser from './LiveBrowser';
import CareersSniper from './CareersSniper';

const RECOMMENDED_SOURCE_KEYS = new Set([
  'companyboards',
  'linkedin',
  'getonboard',
  'remoteok',
  'remotive',
  'arbeitnow',
  'remote3',
  'beincrypto'
]);

const LOG_LEVELS = [
  { key: 'all', label: 'Todo', color: 'var(--ae-text-secondary)' },
  { key: 'success', label: 'Éxitos', color: 'var(--ae-success)' },
  { key: 'warning', label: 'Avisos', color: 'var(--ae-warning)' },
  { key: 'error', label: 'Errores', color: 'var(--ae-danger)' }
];

const STRICTNESS = [
  { value: '55', num: 55, label: 'Amplio (55%)', hint: 'más volumen de ofertas' },
  { value: '65', num: 65, label: 'Equilibrado (65%)', hint: 'buen encaje' },
  { value: '75', num: 75, label: 'Solo las mejores (75%)', hint: 'máxima calidad · recomendado' }
];

const SOURCES = [
  { key: 'linkedin', emoji: '💼', label: 'LinkedIn', note: 'con tu sesión · ritmo protegido' },
  { key: 'companyboards', emoji: '🏛️', label: 'Empresas directas (ATS)', note: 'fal.ai, Linear, Perplexity, Stripe…' },
  { key: 'infojobs', emoji: '🇪🇸', label: 'InfoJobs', note: 'España' },
  { key: 'remoteok', emoji: '🌍', label: 'RemoteOK', note: 'remoto global' },
  { key: 'remotive', emoji: '🌐', label: 'Remotive', note: 'remoto tech' },
  { key: 'themuse', emoji: '🇺🇸', label: 'The Muse', note: 'EE.UU.' },
  { key: 'getonboard', emoji: '🌎', label: 'GetOnBoard', note: 'Latinoamérica' },
  { key: 'weworkremotely', emoji: '🏝️', label: 'We Work Remotely', note: 'remoto' },
  { key: 'workingnomads', emoji: '🎒', label: 'Working Nomads', note: 'remoto' },
  { key: 'arbeitnow', emoji: '🇪🇺', label: 'Arbeitnow', note: 'Europa' },
  { key: 'jobicy', emoji: '🛰️', label: 'Jobicy', note: 'remoto' },
  { key: 'remote3', emoji: '⚡', label: 'Remote3', note: 'Web3 / cripto' },
  { key: 'cryptocurrencyjobs', emoji: '₿', label: 'CryptocurrencyJobs', note: 'Web3 / cripto' },
  { key: 'beincrypto', emoji: '📰', label: 'BeInCrypto Jobs', note: 'cripto / media' },
  { key: 'web3career', emoji: '🪙', label: 'Web3.career', note: 'Web3 (clave API)' },
  { key: 'gupy', emoji: '🇧🇷', label: 'Gupy', note: 'Brasil' },
  { key: 'vagas', emoji: '🇧🇷', label: 'Vagas.com.br', note: 'Brasil' },
  { key: 'jobstreet', emoji: '🇲🇾', label: 'JobStreet', note: 'Malasia' },
  { key: 'hiredly', emoji: '🇲🇾', label: 'Hiredly', note: 'Malasia' },
  { key: 'jobscz', emoji: '🇨🇿', label: 'Jobs.cz', note: 'Rep. Checa' },
  { key: 'expatscz', emoji: '🇨🇿', label: 'Expats.cz', note: 'Rep. Checa' },
  { key: 'jobspin', emoji: '🇨🇿', label: 'Jobspin.cz', note: 'Rep. Checa' },
  { key: 'hiredchina', emoji: '🇨🇳', label: 'HiredChina', note: 'China' },
  { key: 'echinacities', emoji: '🇨🇳', label: 'eChinacities', note: 'China' },
  { key: 'smartshanghai', emoji: '🇨🇳', label: 'SmartShanghai', note: 'China' },
  { key: 'zhipin', emoji: '🇨🇳', label: 'BOSS Zhipin', note: 'China' },
  { key: 'liepin', emoji: '🇨🇳', label: 'Liepin', note: 'China' },
  { key: 'pivots', emoji: '🇵🇾', label: 'Pivots', note: 'Paraguay' },
  { key: 'bumeran', emoji: '🇵🇾', label: 'Bumeran', note: 'LATAM' },
  { key: 'glassdoor', emoji: '🏢', label: 'Glassdoor', note: 'con Gmail activo' },
  { key: 'custom', emoji: '🔗', label: 'Mi propia fuente', note: 'pega un RSS o JSON' }
];

function humanStatus({ socketOk, active, captcha, lastLog, activeTabsCount }) {
  if (!socketOk) return { text: 'Conectando con el motor local…', tone: 'muted' };
  if (!active) return { text: 'En pausa. Cuando quieras, pulsa «Buscar y postular por mí».', tone: 'muted' };
  if (activeTabsCount > 1) {
    return { text: `Postulando a la vez en ${activeTabsCount} portales con ritmo seguro…`, tone: 'ok' };
  }
  if (captcha) return { text: 'Un portal pidió una comprobación (los demás siguen trabajando).', tone: 'warn' };
  const msg = String(lastLog?.message || '');
  const quoted = (msg.match(/[«"“]([^»"”]{2,60})[»"”]/) || [])[1];
  if (/postulaci[oó]n completada|postulaci[oó]n confirmada/i.test(msg)) return { text: quoted ? `¡Enviada y confirmada! «${quoted}» ya tiene tu CV.` : '¡Solicitud enviada y confirmada!', tone: 'ok' };
  if (/enviando solicitud|iniciando solicitud|cargando cv|rellenando|easy apply|aplicando/i.test(msg)) return { text: quoted ? `Rellenando solicitud para «${quoted}»…` : 'Rellenando solicitudes automáticamente…', tone: 'ok' };
  if (/adaptando|carta de presentaci[oó]n|revisor|compilar|preparando/i.test(msg)) return { text: quoted ? `Adaptando tu CV para «${quoted}»…` : 'Adaptando tu CV sin clichés de IA…', tone: 'ok' };
  if (/dry run|modo prueba/i.test(msg)) return { text: 'Modo prueba: preparando CVs sin enviar nada real.', tone: 'ok' };
  if (/l[ií]mite diario/i.test(msg)) return { text: 'Tope diario alcanzado. Mañana continúa solo.', tone: 'muted' };
  if (/franja horaria|en espera/i.test(msg)) return { text: 'Descansando fuera de tu horario configurado.', tone: 'muted' };
  if (/busc|ciclo|vacantes|analizando|ofertas candidatas|navegador listo|cosecha/i.test(msg)) return { text: 'Buscando nuevas ofertas y preparando postulaciones…', tone: 'ok' };
  if (lastLog?.status === 'error') return { text: 'Una oferta falló, pero el resto sigue avanzando.', tone: 'warn' };
  if (msg) return { text: msg, tone: 'ok' };
  return { text: 'Piloto encendido y protegiendo tus cuentas…', tone: 'ok' };
}

export default function Dashboard({ socket, isAutopilotActive, setIsAutopilotActive, apiConfig, onNavigate, intelOverview }) {
  const [searchConfig, setSearchConfig] = useState({
    keywords: '', locations: '', platforms: '{}', ai_strictness: 'conservative', max_applications_per_day: 0,
    work_hours_start: 0, work_hours_end: 23, min_ats_score: 75, cycle_interval_minutes: 5, dry_run: 0, cv_reviewer: 0,
    cv_show_photo: 1, cv_template: 'modern', speed_mode: 1, headless_browser: 1, auto_apply_external: 1,
    max_parallel_tabs: 0, llm_concurrency: 4, linkedin_min_gap_sec: 25
  });
  const [setupStatus, setSetupStatus] = useState(null);
  const [runState, setRunState] = useState({ applied_today: 0, last7: [], totals: {}, queue: null });
  const [queueStats, setQueueStats] = useState(null);
  const [workerState, setWorkerState] = useState({ tabs: [], maxTabs: 6, prepActive: 0, applyActive: 0 });
  const [portalState, setPortalState] = useState({ paused: [], active: {}, safety: null });
  const [activeTabId, setActiveTabId] = useState(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [logs, setLogs] = useState([]);
  const [captchaAlert, setCaptchaAlert] = useState(null);
  const [captchaMinimized, setCaptchaMinimized] = useState(true);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserFrame, setBrowserFrame] = useState(null);
  const [gridFrames, setGridFrames] = useState([]);
  const [focusNonce, setFocusNonce] = useState(0);
  const [advOpen, setAdvOpen] = useState(false);
  const [showAllSources, setShowAllSources] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [guideSteps, setGuideSteps] = useState(null);
  const [saveStatus, setSaveStatus] = useState(false);
  const [logFilter, setLogFilter] = useState('all');
  const debounceRef = useRef(null);
  const logConsoleEndRef = useRef(null);
  const searchPanelRef = useRef(null);

  const fetchConfig = async () => {
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const data = await res.json();
        setSearchConfig((prev) => ({ ...prev, ...data }));
        setConfigLoaded(true);
        setIsAutopilotActive(data.is_active === 1);
      }
    } catch (err) { console.error('Error al cargar config:', err); }
  };

  const fetchRunState = async () => {
    try {
      const [rsRes, qsRes] = await Promise.all([
        fetch('/api/run-state').catch(() => null),
        fetch('/api/queue/stats').catch(() => null)
      ]);
      if (rsRes && rsRes.ok) {
        const data = await rsRes.json();
        setRunState(data);
        if (data.queue) setQueueStats(data.queue);
      }
      if (qsRes && qsRes.ok) {
        const qs = await qsRes.json();
        setQueueStats(qs);
        if (qs.portalState) setPortalState(qs.portalState);
      }
    } catch {}
  };

  const scheduleRefresh = () => {
    if (debounceRef.current) return;
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      fetchRunState();
    }, 2000);
  };

  useEffect(() => {
    fetchConfig();
    fetchRunState();
    fetchSetupStatus(apiConfig).then(setSetupStatus).catch(() => {});
    const poll = setInterval(fetchRunState, 10000);
    return () => clearInterval(poll);
  }, [apiConfig]);

  const PORTAL_LABELS = {
    linkedin: 'LinkedIn',
    getonboard: 'GetOnBoard',
    infojobs: 'InfoJobs',
    glassdoor: 'Glassdoor',
    indeed: 'Indeed',
    web3career: 'Web3.career',
    computrabajo: 'Computrabajo'
  };
  const portalFromReason = (reason) => {
    const m = String(reason || '').match(/^(?:login|captcha):(.+)$/);
    return m ? (PORTAL_LABELS[m[1]] || m[1]) : null;
  };

  const fireSystemNotification = (title, body) => {
    try {
      if (!('Notification' in window)) return;
      const spawn = () => {
        const n = new Notification(title, { body, tag: 'aplicaempleo-help' });
        n.onclick = () => { window.focus(); n.close(); };
      };
      if (Notification.permission === 'granted') spawn();
      else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then((p) => { if (p === 'granted') spawn(); });
      }
    } catch {}
  };

  const fetchGuideSteps = async (alertData) => {
    setGuideSteps({ loading: true, steps: [], ai: false });
    try {
      const res = await fetch('/api/llm/guide', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: alertData?.reason, url: alertData?.url, apiConfig })
      });
      const data = await res.json();
      setGuideSteps({ loading: false, steps: data.steps || [], ai: !!data.ai });
    } catch {
      setGuideSteps({ loading: false, steps: [], ai: false });
    }
  };

  useEffect(() => {
    if (!socket) return;
    const handleWsMessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'agent_log') {
        setLogs((prev) => [...prev.slice(-499), msg.data]);
        scheduleRefresh();
      }
      if (msg.type === 'status_snapshot') {
        setIsAutopilotActive(!!msg.data?.agentRunning);
        setBrowserOpen(!!msg.data?.browserOpen);
        if (msg.data?.queueStats) setQueueStats(msg.data.queueStats);
        if (msg.data?.workerState) setWorkerState(msg.data.workerState);
        if (msg.data?.portalState) setPortalState(msg.data.portalState);
        if (Array.isArray(msg.data?.recentLogs) && msg.data.recentLogs.length > 0) {
          setLogs(msg.data.recentLogs);
        }
        if (msg.data?.pendingIntervention) {
          setCaptchaAlert(msg.data.pendingIntervention);
          fetchGuideSteps(msg.data.pendingIntervention);
        }
        fetchConfig();
        fetchRunState();
      }
      if (msg.type === 'queue_stats' && msg.data) {
        setQueueStats(msg.data);
        if (Array.isArray(msg.data.tabs)) {
          setWorkerState((prev) => ({ ...prev, tabs: msg.data.tabs }));
        }
        if (msg.data.portalState) setPortalState(msg.data.portalState);
      }
      if (msg.type === 'worker_state' && msg.data) setWorkerState(msg.data);
      if (msg.type === 'portal_state' && msg.data) setPortalState(msg.data);
      if (msg.type === 'captcha_required') {
        setCaptchaMinimized(true);
        setCaptchaAlert(msg.data);
        const portal = msg.data?.portalKey || portalFromReason(msg.data?.reason);
        fireSystemNotification(
          'Portal en pausa segura',
          portal
            ? `${portal} pidió una verificación humana. El resto de portales sigue funcionando.`
            : 'Un portal pidió una verificación humana. Los demás siguen funcionando.'
        );
        fetchGuideSteps(msg.data);
      }
      if (msg.type === 'intervention_timeout' || msg.type === 'intervention_resolved') {
        setCaptchaAlert(null);
        setGuideSteps(null);
      }
      if (msg.type === 'browser_state') {
        setBrowserOpen(!!msg.data?.open);
        if (!msg.data?.open) {
          setBrowserFrame(null);
          setGridFrames([]);
        }
      }
      if (msg.type === 'browser_frame') {
        setBrowserFrame(msg.data || null);
        if (msg.data?.tabId) setActiveTabId(msg.data.tabId);
      }
      if (msg.type === 'browser_grid_frames') {
        setGridFrames(Array.isArray(msg.data?.tiles) ? msg.data.tiles : []);
      }
      if (msg.type === 'agent_stopped') {
        setIsAutopilotActive(false);
        setCaptchaAlert(null);
        setGridFrames([]);
        setWorkerState({ tabs: [], maxTabs: 6, prepActive: 0, applyActive: 0 });
        fetchRunState();
      }
    };
    socket.addEventListener('message', handleWsMessage);
    try { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'get_status' })); } catch {}
    return () => socket.removeEventListener('message', handleWsMessage);
  }, [socket]);

  useEffect(() => {
    const body = logConsoleEndRef.current?.closest('.console-body');
    if (!body) return;
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
    if (nearBottom) body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
  }, [logs]);

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    if (!configLoaded) {
      showToast('Espera un segundo mientras se cargan tus ajustes…', 'warning');
      fetchConfig();
      return;
    }
    try {
      const res = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(searchConfig) });
      if (res.ok) {
        setSaveStatus(true);
        setTimeout(() => setSaveStatus(false), 2200);
        fetchConfig();
        fetchSetupStatus(apiConfig).then(setSetupStatus).catch(() => {});
        showToast('Preferencias guardadas y aplicadas al instante.', 'success');
      } else { showToast('No se pudo guardar. Inténtalo de nuevo.', 'error'); }
    } catch { showToast('Error de red al guardar.', 'error'); }
  };

  const toggleAutopilot = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      showToast('Sin conexión con el motor local. Comprueba que la ventana del servidor está abierta.', 'error', 5000);
      return;
    }
    if (isAutopilotActive) {
      socket.send(JSON.stringify({ type: 'stop_agent' }));
      setIsAutopilotActive(false);
      setLogs((prev) => [...prev, { timestamp: new Date().toISOString(), message: 'Piloto automático pausado por ti.', status: 'warning' }]);
    } else {
      setLogs([{ timestamp: new Date().toISOString(), message: 'Piloto automático encendido con protección de cuenta activa.', status: 'success' }]);
      setIsAutopilotActive(true);
      socket.send(JSON.stringify({ type: 'start_agent', data: { apiConfig } }));
      showToast('¡En marcha! Buscando y postulando en paralelo con ritmo humano.', 'success');
      try {
        if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      } catch {}
    }
  };

  const resolveCaptcha = () => {
    if (socket) {
      socket.send(JSON.stringify({ type: 'resolve_captcha', data: { portalKey: captchaAlert?.portalKey || null } }));
      setCaptchaAlert(null);
      setGuideSteps(null);
    }
  };

  const skipIntervention = () => {
    if (socket) {
      socket.send(JSON.stringify({
        type: 'skip_intervention',
        data: { disablePortal: true, portalKey: captchaAlert?.portalKey || null }
      }));
      setCaptchaAlert(null);
      setGuideSteps(null);
      fetchConfig();
      showToast('Portal omitido. Los demás portales siguen aplicando.', 'info');
    }
  };

  const resumePortalNow = (portal) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'resume_portal', data: { portal } }));
      if (!captchaAlert || captchaAlert.domain === portal || captchaAlert.portalKey === portal || /linkedin/i.test(portal)) {
        setCaptchaAlert(null);
        setGuideSteps(null);
      }
      showToast(`Portal ${portal} reanudado.`, 'success');
    }
  };

  const openPortalInLiveBrowser = (portal = 'linkedin.com', url = '', reason = 'login:linkedin') => {
    setCaptchaMinimized(true);
    setBrowserOpen(true);
    setFocusNonce((n) => n + 1);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'open_intervention_tab',
        data: {
          portal: portal || captchaAlert?.domain || captchaAlert?.portalKey || 'linkedin.com',
          url: url || captchaAlert?.url || 'https://www.linkedin.com/login',
          reason: reason || captchaAlert?.reason || 'login:linkedin'
        }
      }));
      socket.send(JSON.stringify({ type: 'browser_watch', data: { on: true } }));
    }
    setTimeout(() => {
      document.querySelector('.live-browser-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 150);
    showToast('Abriendo la página en el visor en vivo…', 'info');
  };

  const selectWorkerTab = (tabId) => {
    setActiveTabId(tabId);
    setBrowserOpen(true);
    setFocusNonce((n) => n + 1);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'set_live_tab', data: { tabId } }));
      socket.send(JSON.stringify({ type: 'browser_watch', data: { on: true, tabId } }));
    }
  };

  let activePlatforms = {};
  try { activePlatforms = JSON.parse(searchConfig.platforms || '{}'); } catch { activePlatforms = {}; }

  const maxApps = Number(searchConfig.max_applications_per_day) || 0;
  const appliedToday = queueStats?.applied_today ?? runState.applied_today ?? 0;
  const totals = runState.totals || {};

  const bySt = queueStats?.byStatus || queueStats || {};
  const qQueued = bySt.queued ?? 0;
  const qPreparing = bySt.preparing ?? 0;
  const qReady = bySt.ready ?? queueStats?.readyNow ?? 0;
  const qApplying = bySt.applying ?? queueStats?.applyingNow ?? 0;
  const qNeedsAccount = bySt.needs_account ?? queueStats?.needsAccount ?? 0;
  const actionableWaiting = queueStats
    ? (queueStats.actionableQueued ?? (qQueued + qPreparing + qReady + qApplying))
    : (totals.pending || 0);
  const totalApplied = queueStats?.appliedTotal ?? bySt.applied ?? totals.applied ?? 0;

  const activeTabs = Array.isArray(workerState?.tabs)
    ? workerState.tabs
    : (Array.isArray(queueStats?.tabs) ? queueStats.tabs : []);
  const filteredLogs = logFilter === 'all' ? logs : logs.filter((l) => l.status === logFilter);

  const lastLog = logs.length ? logs[logs.length - 1] : null;
  const status = humanStatus({
    socketOk: !!socket,
    active: isAutopilotActive,
    captcha: !!captchaAlert,
    lastLog,
    activeTabsCount: activeTabs.length
  });

  const minScore = Number(searchConfig.min_ats_score) || 75;
  const nearestPreset = STRICTNESS.reduce((best, p) =>
    Math.abs(p.num - minScore) < Math.abs(best.num - minScore) ? p : best, STRICTNESS[2]);

  const togglePlatform = (key) => {
    const updated = { ...activePlatforms };
    updated[key] = { ...(updated[key] || {}), active: !(updated[key]?.active) };
    setSearchConfig({ ...searchConfig, platforms: JSON.stringify(updated) });
  };

  const setPlatformField = (key, field, value) => {
    const updated = { ...activePlatforms };
    updated[key] = { ...(updated[key] || {}), [field]: value };
    setSearchConfig({ ...searchConfig, platforms: JSON.stringify(updated) });
  };

  const pausedPortals = Array.isArray(portalState?.paused)
    ? portalState.paused
    : (Array.isArray(portalState) ? portalState.filter((p) => p.paused || p.domain) : []);

  const safety = portalState?.safety || queueStats?.safetyStatus || {
    shieldActive: true,
    mode: 'Ritmo humano protegido',
    linkedinGapSec: Number(searchConfig.linkedin_min_gap_sec) || 25,
    linkedinHourlyUsed: 0,
    linkedinHourlyCap: 18,
    cooldowns: [],
    pausedCount: pausedPortals.length
  };

  // Progreso ELI5 en 3 pasos ultra-simples
  const cvReady = setupStatus ? setupStatus.cvOk : true;
  const searchReady = Boolean(String(searchConfig.keywords || '').trim());
  const eli5ActiveStep = !cvReady ? 0 : !searchReady ? 1 : 2;

  const handleEli5StepClick = (idx) => {
    if (idx === 0) onNavigate?.('cv');
    else if (idx === 1) searchPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else if (idx === 2 && !isAutopilotActive) toggleAutopilot();
  };

  return (
    <div className="dashboard-grid">
      {/* BARRA ELI5 DE 3 PASOS (Astryx Stepper) */}
      <div className="glass-panel eli5-stepper-card">
        <div className="eli5-stepper-head">
          <span className="overline-label">ASÍ DE FÁCIL · 3 PASOS</span>
          {setupStatus && !setupStatus.brainOk && (
            <button type="button" className="eli5-inline-cta" onClick={() => onNavigate?.('ia')}>
              Conectar cerebro IA →
            </button>
          )}
        </div>
        <Stepper
          activeStep={eli5ActiveStep}
          onStepClick={handleEli5StepClick}
          label="Tres pasos para empezar a postular"
          density="compact"
        >
          <Step
            step={0}
            label="1. Sube tu CV"
            description={cvReady ? 'CV listo en 1 página' : 'Toca aquí para subir tu PDF'}
            status={cvReady ? 'success' : 'accent'}
          />
          <Step
            step={1}
            label="2. Di qué buscas"
            description={searchReady ? searchConfig.keywords.slice(0, 34) : 'Puesto y ciudad o remoto'}
            status={searchReady ? 'success' : 'accent'}
          />
          <Step
            step={2}
            label="3. Enciende el piloto"
            description={isAutopilotActive ? 'Postulando ahora mismo' : 'Pulsa «Buscar y postular por mí»'}
            status={isAutopilotActive ? 'success' : 'accent'}
          />
        </Stepper>
      </div>

      {/* HERO APPLE + 4 TARJETAS DE ESTADO */}
      <div className="command-deck">
        <div className="glass-panel tactical-launch-card">
          <div>
            <div className="launch-header">
              <span className="overline-label">PILOTO AUTOMÁTICO</span>
              <Badge
                variant={isAutopilotActive ? 'success' : 'info'}
                label={isAutopilotActive ? 'En marcha' : `Calidad ≥ ${minScore}%`}
              />
            </div>
            <h2 className="launch-title">
              {isAutopilotActive ? 'Buscando y postulando por ti' : 'Todo listo para conseguir entrevistas'}
            </h2>
            <p className="launch-desc">
              El asistente adapta tu currículum de 1 página a cada oferta (0% textos robóticos), rellena los formularios por ti en varios portales a la vez y respeta tiempos humanos para cuidar tus cuentas.
            </p>
          </div>

          <div className="launch-controls">
            <div className="hero-cta-row">
              <Button
                variant={isAutopilotActive ? 'destructive' : 'primary'}
                size="lg"
                elevation="low"
                width="100%"
                label={isAutopilotActive ? 'Pausar piloto automático' : 'Buscar y postular por mí'}
                icon={isAutopilotActive ? <Square size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
                onClick={toggleAutopilot}
              />
            </div>

            <div className={`robot-status ${status.tone}`} aria-live="polite">
              <StatusDot
                variant={status.tone === 'ok' ? 'success' : status.tone === 'warn' ? 'warning' : 'neutral'}
                label={status.text}
                isPulsing={isAutopilotActive}
              />
              <span className="robot-status-text">{status.text}</span>
            </div>

            {/* ESCUDO ANTI-BLOQUEO ÉTICO EN TIEMPO REAL */}
            <div className="safety-shield-strip">
              <div className="safety-shield-title">
                <ShieldCheck size={15} />
                <strong>Escudo anti-bloqueo activo</strong>
                <span className="safety-pill-tag">{safety.mode || 'Ritmo humano protegido'}</span>
              </div>
              <div className="safety-shield-meta">
                <span>LinkedIn: pausa de {safety.linkedinGapSec}s + variación natural ({safety.linkedinHourlyUsed}/{safety.linkedinHourlyCap} esta hora)</span>
                <span>·</span>
                <span>Si una web pide CAPTCHA, solo se pausa esa y las demás siguen</span>
              </div>
            </div>

            {(searchConfig.dry_run === 1 || searchConfig.dry_run === true) && (
              <div className="hero-flag">
                Modo prueba encendido: prepara CVs y cartas, pero no pulsa Enviar.
              </div>
            )}
          </div>
        </div>

        <div className="telemetry-grid-4">
          <div className="telemetry-card">
            <div className="telemetry-card-head">
              <span>ENVIADAS HOY</span>
              <Send size={15} style={{ color: 'var(--ae-success)' }} />
            </div>
            <div className="telemetry-card-num" style={{ color: 'var(--ae-success)' }}>{appliedToday}</div>
            <div className="telemetry-card-sub">
              {maxApps <= 0 || maxApps >= 500 ? 'Sin límite diario' : `Tope diario: ${maxApps}`}
            </div>
          </div>

          <div
            className="telemetry-card telemetry-card-click"
            onClick={() => onNavigate && onNavigate('ofertas')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' && onNavigate) onNavigate('ofertas'); }}
            title="Ver cola de postulaciones"
          >
            <div className="telemetry-card-head">
              <span>EN COLA</span>
              <Inbox size={15} style={{ color: 'var(--ae-accent)' }} />
            </div>
            <div className="telemetry-card-num" style={{ color: 'var(--ae-accent)' }}>{actionableWaiting}</div>
            <div className="telemetry-card-sub">
              {qReady > 0 || qApplying > 0
                ? `${qReady} listas · ${qApplying} aplicando ahora`
                : `${queueStats?.needsManual || 0} por revisar · ${qNeedsAccount} piden cuenta`}
            </div>
          </div>

          <div
            className="telemetry-card telemetry-card-click"
            onClick={() => onNavigate && onNavigate('ofertas')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' && onNavigate) onNavigate('ofertas'); }}
            title="Ver confirmadas y entrevistas"
          >
            <div className="telemetry-card-head">
              <span>CONFIRMADAS</span>
              <Trophy size={15} style={{ color: 'var(--ae-warning)' }} />
            </div>
            <div className="telemetry-card-num">
              {totalApplied}
              <span className="telemetry-card-accent">
                ({queueStats?.interviewsTotal || 0} entrev.)
              </span>
            </div>
            <div className="telemetry-card-sub">Verificadas + mensajes a reclutadores</div>
          </div>

          <div className="telemetry-card">
            <div className="telemetry-card-head">
              <span>CALIDAD HUMANA</span>
              <CheckCircle size={15} style={{ color: 'var(--ae-success)' }} />
            </div>
            <div className="telemetry-card-num" style={{ color: 'var(--ae-success)' }}>
              {intelOverview?.avgAntiSlop || 96}<span className="telemetry-card-denom">/100</span>
            </div>
            <div className="telemetry-card-sub">
              Sin clichés IA · 100% tus datos reales
            </div>
          </div>
        </div>
      </div>

      {/* ESCÁNER DIRECTO /CAREERS EN 1 CLIC */}
      <CareersSniper onEnqueued={fetchRunState} onNavigate={onNavigate} />

      {/* TRABAJADORES EN VIVO Y PORTALES EN PAUSA */}
      {(isAutopilotActive || activeTabs.length > 0 || pausedPortals.length > 0) && (
        <div className="glass-panel" style={{ padding: '18px 22px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: activeTabs.length > 0 || pausedPortals.length > 0 ? 14 : 0 }}>
            <div className="side-title" style={{ margin: 0 }}>
              <Cpu size={18} style={{ color: 'var(--ae-success)' }} />
              <span>Trabajando ahora mismo</span>
              <span className="muted-sm" style={{ marginLeft: 4 }}>
                ({activeTabs.length} / {workerState?.maxTabs || 6} portales en paralelo · {workerState?.prepActive || 0} preparando CV)
              </span>
            </div>
            {qNeedsAccount > 0 && (
              <Button
                size="sm"
                variant="secondary"
                label={`${qNeedsAccount} ofertas esperan tu cuenta →`}
                onClick={() => onNavigate && onNavigate('ofertas')}
              />
            )}
          </div>

          {activeTabs.length > 0 ? (
            <div className="worker-live-grid">
              {activeTabs.map((t, i) => {
                const isSelected = String(activeTabId || browserFrame?.tabId) === String(t.tabId);
                const elapsed = t.startedAt ? Math.max(1, Math.round((Date.now() - t.startedAt) / 1000)) : (t.elapsedSec || 1);
                const tabTitle = t.title || t.jobTitle || t.label || 'Procesando oferta…';
                return (
                  <div
                    key={t.tabId || i}
                    onClick={() => selectWorkerTab(t.tabId)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter') selectWorkerTab(t.tabId); }}
                    className={`worker-live-card ${isSelected ? 'selected' : ''}`}
                    title="Toca para ver esta pestaña en grande"
                  >
                    <div className="worker-live-head">
                      <strong>#{i + 1} · {t.portal || t.domain || 'Portal'}</strong>
                      <span>{elapsed}s</span>
                    </div>
                    <div className="worker-live-title">{tabTitle}</div>
                    <div className="worker-live-step">
                      <Activity size={12} />
                      <span>{t.step || 'Navegando…'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="muted-sm">
              {isAutopilotActive
                ? 'Preparando la siguiente tanda de ofertas para abrir varias pestañas a la vez…'
                : 'Pulsa «Buscar y postular por mí» para ver las postulaciones en vivo aquí.'}
            </div>
          )}

          {pausedPortals.length > 0 && (
            <div className="paused-portals-bar">
              <span className="paused-portals-label">En pausa segura (los demás siguen):</span>
              {pausedPortals.map((p) => {
                const portalKey = p.domain || p.portal;
                const remSec = p.remainingSec ?? Math.round((p.remainingMs || 0) / 1000);
                const minsLeft = Math.max(1, Math.ceil(remSec / 60));
                return (
                  <div key={portalKey} className="paused-portal-chip">
                    <span><strong>{portalKey}</strong> ({minsLeft} min)</span>
                    <Button
                      size="sm"
                      variant="primary"
                      label="Resolver aquí"
                      onClick={() => openPortalInLiveBrowser(portalKey, p.url || '', p.reason || 'login:linkedin')}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      label="Reanudar"
                      icon={<PlayCircle size={12} />}
                      onClick={() => resumePortalNow(portalKey)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PANTALLA EN VIVO */}
      <LiveBrowser
        socket={socket}
        browserOpen={browserOpen || isAutopilotActive || activeTabs.length > 0 || !!browserFrame || gridFrames.length > 0}
        frame={browserFrame}
        gridFrames={gridFrames}
        focusNonce={focusNonce}
        tabs={activeTabs}
        activeTabId={activeTabId}
        onSelectTab={(id) => setActiveTabId(id)}
      />

      {/* ¿QUÉ TRABAJO BUSCAS? — ELI5 */}
      <div className="glass-panel config-panel" ref={searchPanelRef}>
        <div className="side-title">
          <Search size={18} style={{ color: 'var(--ae-accent)' }} /> ¿Qué trabajo quieres encontrar?
        </div>
        <form onSubmit={handleSaveConfig} className="config-form">
          <div className="form-row">
            <label>Puestos que buscas
              <input
                type="text"
                value={searchConfig.keywords}
                onChange={(e) => setSearchConfig({ ...searchConfig, keywords: e.target.value })}
                className="form-input"
                placeholder="Ej: marketing, social media, product designer, developer…"
              />
              <span className="field-help">Separa varios puestos con comas.</span>
            </label>
            <label>¿Dónde quieres trabajar?
              <input
                type="text"
                value={searchConfig.locations}
                onChange={(e) => setSearchConfig({ ...searchConfig, locations: e.target.value })}
                className="form-input"
                placeholder="Ej: Remoto, España, Estados Unidos, México…"
              />
              <span className="field-help">Escribe «Remoto» para buscar ofertas de todo el mundo.</span>
            </label>
          </div>

          <div className="form-row">
            <label>¿Qué tan estricto debe ser el filtro?
              <div style={{ marginTop: 4 }}>
                <SegmentedControl
                  value={nearestPreset.value}
                  onChange={(val) => setSearchConfig({ ...searchConfig, min_ats_score: Number(val) || 75 })}
                  label="Nivel de exigencia del filtro"
                  layout="fill"
                >
                  {STRICTNESS.map((p) => (
                    <SegmentedControlItem key={p.value} value={p.value} label={p.label} />
                  ))}
                </SegmentedControl>
              </div>
              <span className="field-help">{nearestPreset.hint} · solo enviamos a ofertas que encajen con tu perfil.</span>
            </label>
            <label>Máximo de envíos al día
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="number"
                  min={0}
                  max={99999}
                  value={searchConfig.max_applications_per_day ?? 0}
                  onChange={(e) => setSearchConfig({ ...searchConfig, max_applications_per_day: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                  className="form-input input-small"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  label="Sin límite (0)"
                  onClick={() => setSearchConfig({ ...searchConfig, max_applications_per_day: 0 })}
                />
              </div>
              <span className="field-help">
                {maxApps <= 0 || maxApps >= 500
                  ? 'Sin límite artificial (LinkedIn siempre mantiene su ritmo seguro automático).'
                  : `Parará automáticamente al llegar a ${maxApps} envíos hoy.`}
              </span>
            </label>
          </div>

          <div>
            <div className="sources-head-row">
              <span className="sources-title" style={{ marginBottom: 0 }}>Portales recomendados (rápidos y sin bloqueos)</span>
              <button
                type="button"
                className="sources-extra-toggle"
                onClick={() => setShowAllSources(!showAllSources)}
                aria-expanded={showAllSources}
              >
                {showAllSources ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                <span>{showAllSources ? 'Ver solo recomendados' : `Ver ${SOURCES.length - RECOMMENDED_SOURCE_KEYS.size} portales extra`}</span>
              </button>
            </div>
            <div className="source-grid">
              {SOURCES.filter((s) => showAllSources || RECOMMENDED_SOURCE_KEYS.has(s.key)).map((s) => {
                const on = !!activePlatforms[s.key]?.active;
                return (
                  <label key={s.key} className={`source-check ${on ? 'on' : ''}`}>
                    <input type="checkbox" checked={on} onChange={() => togglePlatform(s.key)} />
                    <span className="source-emoji">{s.emoji}</span>
                    <span className="source-name">{s.label}<small>{s.note}</small></span>
                  </label>
                );
              })}
            </div>

            {activePlatforms.web3career?.active && (
              <label className="field-inline" style={{ marginTop: 10 }}>Clave de Web3.career (opcional)
                <input type="password" className="form-input" value={activePlatforms.web3career?.apiKey || ''} onChange={(e) => setPlatformField('web3career', 'apiKey', e.target.value)} placeholder="Pega aquí tu API key de web3.career" />
              </label>
            )}
            {activePlatforms.custom?.active && (
              <label className="field-inline" style={{ marginTop: 10 }}>Tu enlace propio (JSON o RSS)
                <input type="text" className="form-input" value={activePlatforms.custom?.feedUrl || ''} onChange={(e) => setPlatformField('custom', 'feedUrl', e.target.value)} placeholder="https://portal.com/feed.json o /rss.xml" />
              </label>
            )}
          </div>

          {/* AJUSTES AVANZADOS Y PROTECCIÓN DE CUENTA */}
          <div className="adv-block">
            <button type="button" className="adv-toggle" onClick={() => setAdvOpen(!advOpen)} aria-expanded={advOpen}>
              <SlidersHorizontal size={14} />
              <span>Ajustes avanzados y velocidad anti-bloqueo {advOpen ? '▴' : '▾'}</span>
            </button>
            {advOpen && (
              <div className="adv-content">
                <div className="form-row">
                  <label>Pestañas trabajando a la vez (0 = Automático)
                    <input
                      type="number"
                      min={0}
                      max={8}
                      value={searchConfig.max_parallel_tabs ?? 0}
                      onChange={(e) => setSearchConfig({ ...searchConfig, max_parallel_tabs: Math.max(0, Math.min(8, parseInt(e.target.value, 10) || 0)) })}
                      className="form-input input-small"
                    />
                    <span className="field-help">0 calcula el máximo seguro según la RAM de tu PC.</span>
                  </label>
                  <label>Pausa mínima en LinkedIn (segundos)
                    <input
                      type="number"
                      min={12}
                      max={180}
                      value={searchConfig.linkedin_min_gap_sec ?? 25}
                      onChange={(e) => setSearchConfig({ ...searchConfig, linkedin_min_gap_sec: Math.max(12, Math.min(180, parseInt(e.target.value, 10) || 25)) })}
                      className="form-input input-small"
                    />
                    <span className="field-help">Recomendado ≥25 s. Se añade variación natural aleatoria para proteger tu cuenta.</span>
                  </label>
                </div>

                <div className="form-row">
                  <label>CVs adaptándose a la vez con IA
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={searchConfig.llm_concurrency ?? 3}
                      onChange={(e) => setSearchConfig({ ...searchConfig, llm_concurrency: Math.max(1, Math.min(6, parseInt(e.target.value, 10) || 3)) })}
                      className="form-input input-small"
                    />
                    <span className="field-help">Recomendado: 3 en nube, 1–2 con Ollama local.</span>
                  </label>
                  <label>Buscar nuevas ofertas cada (minutos)
                    <input
                      type="number"
                      min={2}
                      max={60}
                      value={searchConfig.cycle_interval_minutes ?? 5}
                      onChange={(e) => setSearchConfig({ ...searchConfig, cycle_interval_minutes: Math.max(2, Math.min(60, parseInt(e.target.value, 10) || 5)) })}
                      className="form-input input-small"
                    />
                    <span className="field-help">Cada cuántos minutos revisa vacantes nuevas.</span>
                  </label>
                </div>

                <div className="astryx-switches-grid">
                  <Switch
                    label="Modo prueba (sin enviar)"
                    description="Prepara CVs y cartas, pero no envía nada real."
                    value={searchConfig.dry_run === 1 || searchConfig.dry_run === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, dry_run: v ? 1 : 0 })}
                  />
                  <Switch
                    label="Trabajar en segundo plano"
                    description="Sin ventanas emergentes; míralo cuando quieras aquí."
                    value={searchConfig.headless_browser === 1 || searchConfig.headless_browser === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, headless_browser: v ? 1 : 0 })}
                  />
                  <Switch
                    label="Incluir mi foto en el CV"
                    description="Recomendado en Europa/LATAM; opcional en EE.UU."
                    value={searchConfig.cv_show_photo === 1 || searchConfig.cv_show_photo === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, cv_show_photo: v ? 1 : 0 })}
                  />
                  <Switch
                    label="Postular en webs de empresas (ATS)"
                    description="Greenhouse, Ashby, Lever, Workable y GetOnBoard."
                    value={searchConfig.auto_apply_external === 1 || searchConfig.auto_apply_external === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, auto_apply_external: v ? 1 : 0 })}
                  />
                  <Switch
                    label="Doble revisión humana con IA"
                    description="Un segundo pase pule tu CV antes de enviarlo."
                    value={searchConfig.cv_reviewer === 1 || searchConfig.cv_reviewer === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, cv_reviewer: v ? 1 : 0 })}
                  />
                  <Switch
                    label="Priorizar vacantes recientes"
                    description="Ataca primero ofertas frescas de hoy."
                    value={searchConfig.speed_mode === 1 || searchConfig.speed_mode === true}
                    onChange={(v) => setSearchConfig({ ...searchConfig, speed_mode: v ? 1 : 0 })}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="config-actions">
            <Button type="submit" variant="primary" label="Guardar preferencias" icon={<CheckCircle size={15} />} />
            {saveStatus && <div className="inline-success"><CheckCircle size={14} /> ¡Guardado y aplicado!</div>}
          </div>
        </form>
      </div>

      {/* REGISTRO DE ACTIVIDAD (plegado por defecto para mantener la vista ultra limpia) */}
      <div className="glass-panel console-panel">
        <div
          className="side-title config-toggle"
          onClick={() => setConsoleOpen(!consoleOpen)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter') setConsoleOpen(!consoleOpen); }}
          style={{ marginBottom: consoleOpen ? 14 : 0 }}
        >
          <Terminal size={17} style={{ color: 'var(--ae-accent)' }} />
          <span>Registro detallado de actividad ({logs.length})</span>
          <span className="config-caret">{consoleOpen ? 'Ocultar ▲' : 'Ver detalle ▼'}</span>
        </div>
        {consoleOpen && (
          <>
            <div className="console-head">
              <div className="console-filters">
                {LOG_LEVELS.map((lvl) => (
                  <button
                    key={lvl.key}
                    type="button"
                    onClick={() => setLogFilter(lvl.key)}
                    className={`log-filter ${logFilter === lvl.key ? 'on' : ''}`}
                  >
                    {lvl.label}
                  </button>
                ))}
                <button type="button" onClick={() => setLogs([])} className="log-clear" title="Limpiar registro"><Trash2 size={14} /></button>
              </div>
            </div>
            <div className="console-body">
              {filteredLogs.length === 0 ? (
                <span className="console-empty">Aquí aparecerá paso a paso todo lo que haga tu piloto automático.</span>
              ) : (
                filteredLogs.map((log, i) => (
                  <div
                    key={i}
                    className={`console-line log-${log.status || 'info'}`}
                  >
                    <span className="console-ts">[{log.timestamp && !isNaN(Date.parse(log.timestamp)) ? new Date(log.timestamp).toLocaleTimeString() : '—'}]</span> {log.message}
                  </div>
                ))
              )}
              <div ref={logConsoleEndRef} />
            </div>
          </>
        )}
      </div>

      {/* BANNER FLOTANTE NO BLOQUEANTE */}
      {captchaAlert && captchaMinimized && (
        <div className="floating-intervention-bar" role="status">
          <ShieldAlert size={18} style={{ color: 'var(--ae-warning)', flexShrink: 0 }} />
          <span className="floating-intervention-text">
            <strong>{captchaAlert.portalKey || captchaAlert.domain || portalFromReason(captchaAlert.reason) || 'Un portal'}</strong> pidió verificación (los demás siguen aplicando):
          </span>
          <Button
            size="sm"
            variant="primary"
            label="Resolver en visor"
            onClick={() => openPortalInLiveBrowser(captchaAlert.domain || captchaAlert.portalKey || 'linkedin.com', captchaAlert.url || '', captchaAlert.reason || 'login:linkedin')}
          />
          <Button size="sm" variant="secondary" label="Ya está · Reanudar" icon={<CheckCircle size={13} />} onClick={resolveCaptcha} />
          <Button size="sm" variant="ghost" label="Omitir portal" onClick={skipIntervention} />
          <button type="button" onClick={() => setCaptchaMinimized(false)} className="log-clear" style={{ fontSize: 12 }}>Detalles</button>
        </div>
      )}

      {/* MODAL DETALLADO (solo si el usuario abre Detalles) */}
      {captchaAlert && !captchaMinimized && (
        <div className="modal-overlay">
          <div className="glass-panel captcha-modal">
            <ShieldAlert size={44} style={{ color: 'var(--ae-warning)' }} />
            <h3 className="captcha-title">
              {portalFromReason(captchaAlert.reason)
                ? `Inicia sesión en ${portalFromReason(captchaAlert.reason)}`
                : `Comprobación humana en ${captchaAlert.portalKey || 'el portal'}`}
            </h3>
            <p className="captcha-text">
              Solo pausamos este portal para cuidar tu cuenta; <strong>todos los demás portales siguen trabajando en paralelo</strong>.
            </p>
            {captchaAlert.screenshot && (
              <img src={captchaAlert.screenshot} alt="Vista del portal" className="captcha-screenshot" />
            )}
            <ol className="captcha-steps">
              {guideSteps?.loading && <li className="captcha-steps-loading">Preparando guía paso a paso…</li>}
              {!guideSteps?.loading && (guideSteps?.steps || []).map((s, i) => <li key={i}>{s}</li>)}
            </ol>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Button variant="primary" label="Resolver en el visor" onClick={() => openPortalInLiveBrowser(captchaAlert.domain || captchaAlert.portalKey || 'linkedin.com', captchaAlert.url || '', captchaAlert.reason || 'login:linkedin')} />
              <Button variant="secondary" label="Ya está · Reanudar" icon={<CheckCircle size={15} />} onClick={resolveCaptcha} />
              <Button variant="ghost" label="Omitir este portal" onClick={skipIntervention} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
