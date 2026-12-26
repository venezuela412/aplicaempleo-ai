import React, { useState, useEffect } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  ChevronLeft,
  ChevronRight,
  CheckCircle,
  AlertTriangle,
  Info,
  X,
  Compass,
  Briefcase,
  FileText,
  KeyRound,
  Sparkles,
  ShieldCheck,
  Sun,
  Moon
} from 'lucide-react';
import { themes, defaultThemeSlug } from './astryx-themes';

import Dashboard from './components/Dashboard';
import CVAlchemist from './components/CVAlchemist';
import JobTracker from './components/JobTracker';
import Sessions from './components/Sessions';
import LLMHub from './components/LLMHub';
import SetupWizard from './components/SetupWizard';

// Escudo global contra pantallas en negro: si cualquier subcomponente falla en renderizado,
// muestra una tarjeta amigable de recuperación sin desmontar la aplicación.
class UIErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error('[UIErrorBoundary]', error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="glass-panel" style={{ padding: 28, margin: 20, maxWidth: 640 }}>
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertTriangle size={20} style={{ color: 'var(--ae-danger)' }} /> Algo falló en {this.props.zone || 'esta pantalla'}
          </h3>
          <p className="muted" style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, marginTop: 8 }}>
            {String(this.state.error?.message || this.state.error)}
          </p>
          <div style={{ marginTop: 16 }}>
            <Button
              variant="primary"
              label="Volver al inicio"
              onClick={() => {
                this.setState({ error: null });
                this.props.onRecover?.();
              }}
            />
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// 5 destinos claros en lenguaje cotidiano (ELI5 — cero jerga técnica innecesaria)
const NAV = [
  {
    key: 'inicio',
    label: 'Inicio',
    shortDesc: 'Piloto automático',
    Icon: Compass,
    title: 'Tu piloto automático de empleo',
    sub: 'Sube tu CV, escribe qué trabajo buscas y deja que el asistente postule en varios portales a la vez con ritmo humano seguro.'
  },
  {
    key: 'ofertas',
    label: 'Postulaciones',
    shortDesc: 'Enviadas y entrevistas',
    Icon: Briefcase,
    title: 'Tus postulaciones y entrevistas',
    sub: 'Mira qué solicitudes ya se enviaron, cuáles esperan tu visto bueno y copia mensajes humanos listos para los reclutadores.'
  },
  {
    key: 'cv',
    label: 'Mi CV',
    shortDesc: 'PDF de 1 página',
    Icon: FileText,
    title: 'Tu currículum en 1 página',
    sub: 'Sube tu PDF una sola vez. La IA adapta tus logros reales a cada oferta sin inventar nada y con escritura 100% humana.'
  },
  {
    key: 'cuentas',
    label: 'Cuentas y Gmail',
    shortDesc: 'Sesiones y códigos',
    Icon: KeyRound,
    title: 'Tus cuentas y lector automático de Gmail',
    sub: 'Guarda tu sesión de LinkedIn y conecta tu correo de empleos para confirmar códigos de seguridad sin hacer nada.'
  },
  {
    key: 'ia',
    label: 'Cerebro IA',
    shortDesc: 'Modelos gratis o nube',
    Icon: Sparkles,
    title: 'Elige tu inteligencia artificial',
    sub: 'Usa un modelo gratuito en tu PC (Ollama) o elige entre los mejores modelos en la nube clasificados por calidad y precio.'
  }
];

const LEGACY_VIEWS = {
  dashboard: 'inicio',
  'cv-alchemist': 'cv',
  tracker: 'ofertas',
  sessions: 'cuentas',
  ajustes: 'cuentas',
  'llm-hub': 'ia',
  plan: 'inicio',
  guide: 'inicio'
};

export default function App() {
  const [activeView, setActiveView] = useState('inicio');
  const [socket, setSocket] = useState(null);
  const [isAutopilotActive, setIsAutopilotActive] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [toasts, setToasts] = useState([]);
  const [intelOverview, setIntelOverview] = useState({ avgAntiSlop: 96, grades: [], archetypes: [] });
  const [showWizard, setShowWizard] = useState(() => !localStorage.getItem('aplicaempleo_setup_v1'));

  // Modo visual Apple/Astryx (Claro elegante por defecto, con cambio instantáneo a Oscuro Pro)
  const [themeMode, setThemeMode] = useState(() => {
    const saved = localStorage.getItem('aplicaempleo_theme_mode');
    return saved === 'dark' || saved === 'light' ? saved : 'light';
  });

  useEffect(() => {
    localStorage.setItem('aplicaempleo_theme_mode', themeMode);
    document.documentElement.dataset.theme = themeMode;
    document.documentElement.style.colorScheme = themeMode;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', themeMode === 'dark' ? '#0b0c10' : '#f5f5f7');
  }, [themeMode]);

  const [apiConfig, setApiConfig] = useState(() => {
    const defaults = {
      provider: 'ollama', model: '', apiKey: '',
      geminiKey: '', openrouterKey: '', orcarouterKey: '', veniceKey: '',
      openaiKey: '', anthropicKey: '', deepseekKey: '', kimiKey: '', zaiKey: '',
      groqKey: '', xaiKey: '', mistralKey: '', togetherKey: '', customKey: '',
      customBaseUrl: '', orcarouterBaseUrl: ''
    };
    const saved = localStorage.getItem('aplicaempleo_api_config');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return { ...defaults, ...parsed };
      } catch {
        return defaults;
      }
    }
    return defaults;
  });

  useEffect(() => {
    localStorage.setItem('aplicaempleo_api_config', JSON.stringify(apiConfig));
    if (socket && socket.readyState === 1) {
      try {
        socket.send(JSON.stringify({ type: 'sync_api_config', data: { apiConfig } }));
      } catch {}
    }
  }, [apiConfig, socket]);

  useEffect(() => {
    const fetchOverview = () => {
      fetch('/api/intelligence/overview')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.ok) setIntelOverview(d);
        })
        .catch(() => {});
    };
    fetchOverview();
    const timer = setInterval(fetchOverview, 18000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let alive = true;
    let reconnectTimer = null;
    const connectWs = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const host = window.location.hostname || 'localhost';
      const wsUrl = window.location.port === '3000'
        ? `${proto}://${host}:3001`
        : `${proto}://${window.location.host}`;
      const ws = new WebSocket(wsUrl);
      ws.onopen = () => { if (alive) setSocket(ws); };
      ws.onclose = () => {
        if (!alive) return;
        setSocket(null);
        reconnectTimer = setTimeout(connectWs, 3000);
      };
      ws.onerror = () => {};
      return ws;
    };
    const ws = connectWs();
    return () => {
      alive = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { ws.close(); } catch {}
    };
  }, []);

  useEffect(() => {
    const handler = (e) => {
      const { id, message, type, duration } = e.detail;
      setToasts((prev) => [...prev, { id, message, type }]);
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), duration);
    };
    window.addEventListener('aplicaempleo:toast', handler);
    return () => window.removeEventListener('aplicaempleo:toast', handler);
  }, []);

  useEffect(() => {
    const onResize = () => { if (window.innerWidth < 960) setIsSidebarOpen(false); };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const active = NAV.find((n) => n.key === activeView) || NAV[0];

  const renderNavButton = (item, mobile = false) => {
    const isActive = activeView === item.key;
    const NavIcon = item.Icon;
    return (
      <button
        key={item.key}
        type="button"
        onClick={() => setActiveView(item.key)}
        className={isActive ? 'nav-item active' : 'nav-item'}
        title={item.label}
        aria-label={item.label}
        aria-current={isActive ? 'page' : undefined}
      >
        <span className="nav-icon-wrap" aria-hidden="true">
          <NavIcon size={18} strokeWidth={isActive ? 2.25 : 1.9} />
        </span>
        {(mobile || isSidebarOpen) && (
          <span className="nav-text-wrap">
            <span className="nav-label-main">{item.label}</span>
            {!mobile && <small className="nav-label-sub">{item.shortDesc}</small>}
          </span>
        )}
      </button>
    );
  };

  const dismissToast = (id) => setToasts((prev) => prev.filter((t) => t.id !== id));

  const closeWizard = () => {
    localStorage.setItem('aplicaempleo_setup_v1', 'done');
    setShowWizard(false);
  };
  const openWizard = () => setShowWizard(true);
  const navigate = (view) => {
    setShowWizard(false);
    setActiveView(LEGACY_VIEWS[view] || view);
  };

  return (
    <Theme theme={themes[defaultThemeSlug]} mode={themeMode}>
      <div className={`app-shell theme-${themeMode}`}>
        {/* 1. BARRA LATERAL LIMPIA ESTILO APPLE / META ASTRYX */}
        <aside className="sidebar" style={{ width: isSidebarOpen ? 264 : 76 }}>
          <div className="sidebar-top">
            <div className="sidebar-head">
              {isSidebarOpen && (
                <div className="brand-block">
                  <div className="logo">
                    <span className="logo-mark" aria-hidden="true">A</span>
                    <span className="logo-copy">
                      <strong>AplicaEmpleo</strong>
                      <small>Piloto Automático IA</small>
                    </span>
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={() => setIsSidebarOpen(!isSidebarOpen)}
                className="collapse-btn"
                aria-label={isSidebarOpen ? 'Contraer menú lateral' : 'Expandir menú lateral'}
              >
                {isSidebarOpen ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
              </button>
            </div>

            <nav className="nav-list" aria-label="Navegación principal">
              {NAV.map((item) => renderNavButton(item))}
            </nav>
          </div>

          {isSidebarOpen && (
            <div className="sidebar-foot">
              <div className="theme-switcher-wrap">
                <SegmentedControl
                  value={themeMode}
                  onChange={setThemeMode}
                  label="Tema visual"
                  size="sm"
                  layout="fill"
                >
                  <SegmentedControlItem value="light" label="Claro" icon={<Sun size={13} />} />
                  <SegmentedControlItem value="dark" label="Oscuro" icon={<Moon size={13} />} />
                </SegmentedControl>
              </div>

              <button
                type="button"
                onClick={openWizard}
                className="wizard-reopen"
                title="Abrir guía rápida de 3 minutos"
              >
                <Sparkles size={14} /> Guía rápida (3 min)
              </button>

              <div className="session-card">
                <div className="telemetry-row">
                  <span className="session-label">Voz humana</span>
                  <span className="telemetry-badge ok">{intelOverview.avgAntiSlop || 96}/100</span>
                </div>
                <div className="telemetry-row" style={{ marginTop: 8 }}>
                  <span className="session-label">Estado motor</span>
                  <span className="status-inline">
                    <StatusDot
                      variant={socket ? 'success' : 'warning'}
                      label={socket ? 'Conectado' : 'Reconectando'}
                      isPulsing={!!socket}
                    />
                    <strong>{socket ? 'Listo' : 'Conectando'}</strong>
                  </span>
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* 2. ÁREA DE CONTENIDO PRINCIPAL */}
        <main className="main-content">
          <header className="page-header">
            <div className="page-header-copy">
              <h1 className="page-title">{active.title}</h1>
              <p className="page-subtitle">{active.sub}</p>
            </div>
            <div className="header-telemetry">
              <div
                className="telemetry-pill safe-pill"
                title="Cadencia humana con variación natural, presupuesto horario en LinkedIn y aislamiento automático ante CAPTCHAs"
              >
                <ShieldCheck size={15} />
                <span>Protección anti-bloqueo activa</span>
              </div>
              <div
                className="telemetry-pill"
                title="Puntuación de naturalidad humana en CVs y cartas (0% clichés robóticos)"
              >
                <span>Calidad humana: <strong>{intelOverview.avgAntiSlop || 96}%</strong></span>
              </div>
              <div className={`conn-pill ${socket ? 'on' : 'off'}`}>
                <StatusDot
                  variant={socket ? 'success' : 'error'}
                  label={socket ? 'Motor conectado' : 'Motor desconectado'}
                  isPulsing={!!socket && isAutopilotActive}
                />
                <span>{isAutopilotActive ? 'Piloto activo' : socket ? 'En línea' : 'Reconectando'}</span>
              </div>
            </div>
          </header>

          <section className="view-area">
            <UIErrorBoundary zone="el panel principal" onRecover={() => setActiveView('inicio')}>
              <div style={{ display: activeView === 'inicio' ? 'block' : 'none' }}>
                <Dashboard
                  socket={socket}
                  isAutopilotActive={isAutopilotActive}
                  setIsAutopilotActive={setIsAutopilotActive}
                  apiConfig={apiConfig}
                  onNavigate={navigate}
                  intelOverview={intelOverview}
                />
              </div>
              <div style={{ display: activeView === 'cv' ? 'block' : 'none' }}>
                <CVAlchemist apiConfig={apiConfig} />
              </div>
              <div style={{ display: activeView === 'ofertas' ? 'block' : 'none' }}>
                <JobTracker socket={socket} apiConfig={apiConfig} onNavigate={navigate} />
              </div>
              <div style={{ display: activeView === 'cuentas' ? 'block' : 'none' }}>
                <Sessions socket={socket} />
              </div>
              <div style={{ display: activeView === 'ia' ? 'block' : 'none' }}>
                <LLMHub socket={socket} apiConfig={apiConfig} setApiConfig={setApiConfig} />
              </div>
            </UIErrorBoundary>
          </section>
        </main>

        {/* 3. BARRA INFERIOR NATIVA (móvil) */}
        <nav className="mobile-tabbar" aria-label="Navegación móvil">
          {NAV.map((item) => renderNavButton(item, true))}
        </nav>

        {/* 4. NOTIFICACIONES TOAST */}
        <div className="toast-host" aria-live="polite">
          {toasts.map((t) => {
            const Icon = t.type === 'success' ? CheckCircle : t.type === 'error' || t.type === 'warning' ? AlertTriangle : Info;
            return (
              <div key={t.id} className={`toast toast-${t.type}`}>
                <Icon size={17} />
                <span>{t.message}</span>
                <button type="button" onClick={() => dismissToast(t.id)} className="toast-close" aria-label="Cerrar"><X size={14} /></button>
              </div>
            );
          })}
        </div>

        {/* 5. ASISTENTE DE PRIMER ARRANQUE (3 minutos) */}
        {showWizard && (
          <UIErrorBoundary zone="la guía rápida" onRecover={closeWizard}>
            <SetupWizard
              apiConfig={apiConfig}
              setApiConfig={setApiConfig}
              onNavigate={navigate}
              onFinish={closeWizard}
            />
          </UIErrorBoundary>
        )}
      </div>
    </Theme>
  );
}
