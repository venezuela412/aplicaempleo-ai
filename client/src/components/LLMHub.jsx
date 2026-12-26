import React, { useState, useEffect, useRef } from 'react';
import { Cpu, Download, Sparkles, CheckCircle, AlertTriangle, Key, Loader, Zap, Plug, MonitorSmartphone, MemoryStick, ExternalLink, Cloud, HardDrive, Eye, EyeOff } from 'lucide-react';
import { showToast } from '../toast';
import ModelExplorer from './ModelExplorer';

// Mini-modelo local recomendado para el "Motor rápido": responde al instante las
// preguntas cortas de los formularios (debe coincidir con RECOMMENDED_FAST_MODEL del servidor).
const FAST_MODEL = 'qwen3:1.7b';

export default function LLMHub({ socket, apiConfig, setApiConfig }) {
  const [status, setStatus] = useState({ running: false, models: [], providers: [], error: 'Cargando…' });
  const [hardware, setHardware] = useState(null);
  const [localModels, setLocalModels] = useState([]);
  const [pullingModel, setPullingModel] = useState(null);
  const [pullProgress, setPullProgress] = useState({ status: '', percentage: 0 });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [showActiveKey, setShowActiveKey] = useState(false);
  const activePanelRef = useRef(null);

  const fetchStatus = async () => {
    try {
      const res = await fetch('/api/llm/status');
      if (res.ok) setStatus(await res.json());
      else setStatus((s) => ({ ...s, running: false, error: 'El backend no responde' }));
    } catch { setStatus((s) => ({ ...s, running: false, error: 'Error de red' })); }
  };

  const fetchHardware = async () => {
    try {
      const res = await fetch('/api/system/hardware');
      if (res.ok) {
        const data = await res.json();
        setHardware(data.hardware);
        setLocalModels(data.models || []);
      }
    } catch { /* hardware best-effort */ }
  };

  useEffect(() => {
    fetchStatus();
    fetchHardware();
    // Si el socket cambió (reconexión) el progreso de una descarga en curso ya
    // no llegará a este listener: liberar el estado para no dejar los botones
    // de instalación bloqueados para siempre.
    setPullingModel(null);
    const interval = setInterval(fetchStatus, 15000);
    if (socket) {
      const handler = (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; /* mensaje no JSON */ }
        if (msg.type === 'pull_progress') setPullProgress(msg.data);
        if (msg.type === 'pull_success') { setPullingModel(null); setPullProgress({ status: 'Descarga exitosa', percentage: 100 }); fetchStatus(); showToast(`Modelo ${msg.data.modelName} instalado.`, 'success'); }
        if (msg.type === 'pull_error') { setPullingModel(null); showToast(`Error al descargar modelo: ${msg.data.error}`, 'error', 5000); }
      };
      const onClose = () => setPullingModel(null);
      socket.addEventListener('message', handler);
      socket.addEventListener('close', onClose);
      return () => {
        socket.removeEventListener('message', handler);
        socket.removeEventListener('close', onClose);
        clearInterval(interval);
      };
    }
    return () => clearInterval(interval);
  }, [socket]);

  // Seguridad extra: si una descarga deja de reportar progreso durante 60s
  // (WS caído, Ollama colgado…), liberar el estado. Cada pull_progress reinicia
  // este temporizador porque pullProgress cambia.
  useEffect(() => {
    if (!pullingModel) return undefined;
    const stallTimer = setTimeout(() => {
      setPullingModel(null);
      showToast('La descarga dejó de reportar progreso (60s). Comprueba Ollama y vuelve a intentarlo.', 'error', 6000);
    }, 60000);
    return () => clearTimeout(stallTimer);
  }, [pullingModel, pullProgress]);

  const triggerPull = (modelName) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) { showToast('WebSocket desconectado. Verifica el backend.', 'error'); return; }
    setPullingModel(modelName);
    setPullProgress({ status: 'Iniciando descarga…', percentage: 0 });
    socket.send(JSON.stringify({ type: 'pull_model', data: { modelName } }));
  };

  // Comparación EXACTA por nombre completo (familia:variante). Comparar solo la
  // familia marcaba como instaladas variantes que no lo están (ej: tener
  // qwen3:8b no significa tener qwen3:1.7b). Ollama registra los tags sin
  // variante como "familia:latest", por eso se acepta también ese alias.
  const isModelInstalled = (tag) => (status.models || []).some((m) => {
    const name = m.name || '';
    return name === tag || (!tag.includes(':') && name === `${tag}:latest`);
  });

  const testConnection = async () => {
    setTesting(true); setTestResult(null);
    try {
      const res = await fetch('/api/llm/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(apiConfig) });
      const data = await res.json();
      setTestResult(data);
      showToast(data.ok ? `Conexión OK: ${data.provider} · ${data.model}` : `Fallo: ${data.error}`, data.ok ? 'success' : 'error', data.ok ? 3500 : 6000);
    } catch (e) {
      setTestResult({ ok: false, error: e.message });
      showToast('No se pudo probar la conexión.', 'error');
    } finally { setTesting(false); }
  };

  const provider = apiConfig.provider || 'ollama';
  const set = (patch) => setApiConfig({ ...apiConfig, ...patch });
  const activeProviderLabel = provider === 'ollama' ? 'Ollama Local' : (status.providers.find((p) => p.id === provider)?.label || provider);
  const fallbackText = provider === 'ollama'
    ? (() => {
        const fb = (status.providers || []).find((p) => apiConfig[p.keyField]);
        return fb ? `Ollama → ${fb.label}` : 'Ollama (sin respaldo cloud: añade una clave abajo)';
      })()
    : (status.running ? `${activeProviderLabel} → Ollama local` : `${activeProviderLabel} (Ollama no disponible como respaldo)`);

  // Orden del catálogo local: recomendado primero, luego los que caben por calidad, luego el resto
  const sortedLocal = [...localModels].sort((a, b) =>
    (b.recommended - a.recommended) || (b.fitsRam - a.fitsRam) || (b.quality - a.quality) || (a.sizeGb - b.sizeGb)
  );

  return (
    <div className="llm-stack">
      {/* 0. TU EQUIPO */}
      <div className="glass-panel hw-panel">
        <div className="llm-head">
          <div className="llm-head-left"><MonitorSmartphone size={24} style={{ color: 'hsl(var(--accent))' }} /><h2>Tu equipo</h2></div>
          <button className="setup-icon-btn" onClick={fetchHardware} title="Re-detectar hardware"><Loader size={13} /></button>
        </div>
        {hardware ? (
          <div className="hw-chips">
            <span className="hw-chip"><MemoryStick size={14} /> RAM: <strong>{hardware.ramGb} GB</strong></span>
            <span className="hw-chip"><Cpu size={14} /> CPU: <strong>{hardware.cpuCores} hilos</strong></span>
            {hardware.gpus.length > 0 ? (
              hardware.gpus.map((g, i) => (
                <span key={i} className="hw-chip"><HardDrive size={14} /> {g.name} · <strong>{g.vramGb} GB VRAM{g.estimated ? ' (est.)' : ''}</strong></span>
              ))
            ) : (
              <span className="hw-chip muted"><HardDrive size={14} /> GPU dedicada no detectada — los modelos irán por CPU</span>
            )}
          </div>
        ) : (
          <p className="muted">Detectando hardware…</p>
        )}
      </div>

      {/* 1. CEREBRO LOCAL (OLLAMA) */}
      <div className="glass-panel">
        <div className="llm-head">
          <div className="llm-head-left"><Cpu size={26} style={{ color: 'hsl(var(--accent))' }} /><h2>Cerebro de IA local (Ollama)</h2></div>
          <div className="ollama-status">
            <span className="status-dot" style={{ background: status.running ? '#10b981' : '#ef4444', boxShadow: status.running ? '0 0 10px #10b981' : '0 0 10px #ef4444' }} />
            {status.running ? 'OLLAMA CONECTADO' : 'OLLAMA DESCONECTADO'}
          </div>
        </div>

        {!status.running ? (
          <div className="warn-box">
            <div className="warn-title"><AlertTriangle size={18} /> No se detecta Ollama activo</div>
            Ollama ejecuta modelos 100% locales, privados y gratuitos sin límite de tokens en tu propio equipo.
            Si ya lo instalaste, ábrelo desde el menú inicio (queda en la bandeja del sistema) y pulsa el botón de refresco.
            <div style={{ marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <a href="https://ollama.com/download" target="_blank" rel="noreferrer" className="btn-primary"><Download size={16} /> Descargar Ollama</a>
              <button className="btn-secondary" onClick={fetchStatus}><Plug size={14} /> Recomprobar</button>
            </div>
          </div>
        ) : (
          <div>
            {(status.models || []).length > 0 && (
              <div className="glass-panel" style={{ marginBottom: 14, padding: 14, background: 'rgba(16, 185, 129, 0.05)', border: '1px solid rgba(16, 185, 129, 0.22)' }}>
                <h4 style={{ margin: '0 0 8px 0', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckCircle size={15} style={{ color: '#10b981' }} /> Modelos ya instalados en tu Ollama ({status.models.length})
                </h4>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(status.models || []).map((inst) => {
                    const isAct = provider === 'ollama' && apiConfig.model === inst.name;
                    const sizeGb = inst.size ? `${(inst.size / 1e9).toFixed(1)} GB` : '';
                    return (
                      <button
                        key={inst.name}
                        onClick={() => { set({ provider: 'ollama', model: inst.name }); showToast(`Modelo local ${inst.name} activado.`, 'success'); }}
                        className={isAct ? 'btn-primary active-model' : 'btn-secondary'}
                        style={{ fontSize: 12, padding: '6px 12px' }}
                      >
                        <Zap size={13} /> {inst.name}{sizeGb ? ` · ${sizeGb}` : ''} {isAct ? '(Activo)' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <p className="muted">
              Catálogo ajustado a tu hardware{hardware ? ` (${hardware.ramGb} GB RAM${hardware.maxVramGb ? `, ${hardware.maxVramGb} GB VRAM` : ''})` : ''}.
              El <strong style={{ color: 'var(--ae-text)' }}>RECOMENDADO</strong> es el mejor modelo que tu equipo mueve con comodidad.
              Biblioteca completa en <a href="https://ollama.com/library" target="_blank" rel="noreferrer" style={{ color: 'hsl(var(--accent))' }}>ollama.com/library <ExternalLink size={11} /></a>.
            </p>
            <div className="model-grid">
              {sortedLocal.map((m) => {
                const installed = isModelInstalled(m.tag);
                const active = provider === 'ollama' && (apiConfig.model || '').startsWith(m.tag.split(':')[0]);
                return (
                  <div key={m.tag} className={`glass-panel model-card ${!m.fitsRam ? 'model-card-dim' : ''}`}>
                    <div className="model-card-head">
                      <div><h4>{m.name}</h4><span className="muted-sm">{m.author} · {m.sizeGb} GB · pide {m.minRamGb} GB RAM</span></div>
                      <div className="model-badges">
                        {m.recommended && <span className="badge badge-reco">RECOMENDADO</span>}
                        {m.gpuBoost && <span className="badge badge-gpu">GPU</span>}
                        {installed
                          ? <span className="badge badge-applied"><CheckCircle size={11} /> Instalado</span>
                          : m.fitsRam
                            ? <span className={`badge ${m.comfort === 'comfortable' ? 'badge-fit' : 'badge-tight'}`}>{m.comfort === 'comfortable' ? 'Cómodo' : 'Justo'}</span>
                            : <span className="badge badge-pending">Grande p/ tu RAM</span>}
                      </div>
                    </div>
                    <p className="model-note">{m.note}</p>
                    <div className="model-card-actions">
                      <button disabled={installed || pullingModel !== null} onClick={() => triggerPull(m.tag)} className="btn-secondary"><Download size={14} /> {installed ? 'Listo' : 'Instalar'}</button>
                      <button disabled={!installed} onClick={() => { set({ provider: 'ollama', model: m.tag }); showToast(`${m.name} activado.`, 'success'); }} className={`btn-primary ${active ? 'active-model' : ''}`}><Zap size={14} /> {active ? 'Activo' : 'Usar'}</button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Motor rápido: mini-modelo para responder formularios al instante */}
            {(() => {
              const fastInstalled = isModelInstalled(FAST_MODEL);
              return (
                <div className="glass-panel model-card" style={{ marginTop: 14, background: 'rgba(6, 182, 212, 0.04)', border: '1px solid rgba(6, 182, 212, 0.18)' }}>
                  <div className="model-card-head">
                    <div>
                      <h4 style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Zap size={15} style={{ color: 'hsl(var(--accent))' }} /> Motor rápido (opcional)</h4>
                      <span className="muted-sm">Qwen 3 1.7B · ~1.4 GB · corre en cualquier PC</span>
                    </div>
                    <div className="model-badges">
                      {fastInstalled && <span className="badge badge-applied"><CheckCircle size={11} /> Instalado</span>}
                    </div>
                  </div>
                  <p className="model-note">
                    Un mini-modelo local que contesta al instante las preguntas cortas de los formularios de
                    postulación (años de experiencia, disponibilidad, sí/no…) sin esperar al modelo grande,
                    que queda reservado para adaptar CV y cartas. Recomendado: <strong style={{ color: 'var(--ae-text)' }}>{FAST_MODEL}</strong>.
                    El sistema lo usa automáticamente en cuanto está instalado.
                  </p>
                  <div className="model-card-actions">
                    <button disabled={fastInstalled || pullingModel !== null} onClick={() => triggerPull(FAST_MODEL)} className="btn-secondary">
                      <Download size={14} /> {fastInstalled ? 'Listo' : 'Instalar en 1 clic'}
                    </button>
                  </div>
                </div>
              );
            })()}

            {pullingModel && (
              <div className="pull-progress">
                <div className="pull-head"><Loader size={16} className="spin" /> Descargando {pullingModel}…<span>{pullProgress.percentage}%</span></div>
                <div className="pull-track"><div className="pull-fill" style={{ width: `${pullProgress.percentage}%` }} /></div>
                <span className="muted-sm">Estado: {pullProgress.status}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. PROVEEDORES CLOUD + CLASIFICADOR EN UN SOLO FLUJO UNIFICADO */}
      <div className="glass-panel" ref={activePanelRef}>
        <div className="llm-head">
          <div className="llm-head-left">
            <Cloud size={24} style={{ color: 'hsl(var(--accent))' }} />
            <h2>Proveedor Activo & Selector de Modelos (2026)</h2>
          </div>
          <span className="badge badge-ready">
            {activeProviderLabel.toUpperCase()}
          </span>
        </div>

        <p className="muted" style={{ marginBottom: 12 }}>
          Elige un proveedor (local o cualquiera de los 14 proveedores cloud), pega tu API Key si aplica y selecciona el modelo filtrando por <strong>Recomendados</strong>, <strong>TOP Inteligencia (Artificial Analysis)</strong>, <strong>GRATIS ($0)</strong> o <strong>Nuevos (2026)</strong>.
        </p>

        {/* Selector visual de proveedores en 1 clic */}
        <div className="provider-pill-grid" role="group" aria-label="Seleccionar proveedor de IA">
          <button
            type="button"
            onClick={() => {
              const localMdl = status.models?.[0]?.name || 'qwen3:14b';
              set({ provider: 'ollama', model: localMdl });
            }}
            aria-pressed={provider === 'ollama'}
            className={`provider-select-chip ${provider === 'ollama' ? 'active' : ''}`}
          >
            <span className={`prov-dot ${status.running ? 'ok' : ''}`} aria-hidden="true" />
            <span>Ollama Local</span>
            <small>PC</small>
          </button>

          {(status.providers || []).map((p) => {
            const isAct = provider === p.id;
            const hasKey = !!(apiConfig[p.keyField]);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  const nextModel = isAct && apiConfig.model ? apiConfig.model : p.defaultModel;
                  set({ provider: p.id, model: nextModel });
                }}
                aria-pressed={isAct}
                className={`provider-select-chip ${isAct ? 'active' : ''}`}
                title={p.note || p.label}
              >
                <span className={`prov-dot ${hasKey ? 'ok' : ''}`} aria-hidden="true" />
                <span>{p.label.replace(/\s*\(.*\)$/, '')}</span>
                {p.badge && <small>{p.badge}</small>}
              </button>
            );
          })}
        </div>

        {(() => {
          const activeMeta = (status.providers || []).find((x) => x.id === provider) || null;
          return (
            <>
              {activeMeta && (
                <div className="provider-key-banner">
                  <div className="field" style={{ flex: 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <label htmlFor="active-provider-key" style={{ fontWeight: 600 }}>
                        API Key de {activeMeta.label}
                      </label>
                      {activeMeta.docsUrl && (
                        <a
                          href={activeMeta.docsUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 11.5, color: 'hsl(var(--accent))', textTransform: 'none', letterSpacing: 0 }}
                        >
                          Obtener clave en {activeMeta.label} <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <input
                        id="active-provider-key"
                        name={activeMeta.keyField}
                        type={showActiveKey ? 'text' : 'password'}
                        value={apiConfig[activeMeta.keyField] || ''}
                        onChange={(e) => set({ [activeMeta.keyField]: e.target.value })}
                        placeholder={`Pega aquí tu API Key de ${activeMeta.label}… (se guarda solo en tu PC)`}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        className="form-input"
                      />
                      <button
                        type="button"
                        onClick={() => setShowActiveKey((v) => !v)}
                        aria-pressed={showActiveKey}
                        aria-label={showActiveKey ? 'Ocultar clave API' : 'Mostrar clave API'}
                        className="btn-secondary"
                        style={{ padding: '0 12px', flexShrink: 0 }}
                      >
                        {showActiveKey ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    {activeMeta.note && (
                      <span className="muted-sm" style={{ marginTop: 4, display: 'block' }}>{activeMeta.note}</span>
                    )}
                  </div>

                  {activeMeta.customUrlField && (
                    <div className="field" style={{ flex: '1 1 260px' }}>
                      <label htmlFor="active-provider-baseurl">
                        URL Base OpenAI-compatible (`/v1`)
                      </label>
                      <input
                        id="active-provider-baseurl"
                        name={activeMeta.customUrlField}
                        type="url"
                        value={apiConfig[activeMeta.customUrlField] || ''}
                        onChange={(e) => set({ [activeMeta.customUrlField]: e.target.value })}
                        placeholder={activeMeta.baseUrl || 'http://localhost:1234/v1'}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        className="form-input"
                        style={{ marginTop: 4 }}
                      />
                    </div>
                  )}
                </div>
              )}

              <ModelExplorer
                apiConfig={apiConfig}
                providerMeta={activeMeta}
                onSelectModel={(modelId) => set({ model: modelId })}
              />
            </>
          );
        })()}

        <div className="provider-actions" style={{ marginTop: 16 }}>
          <button type="button" onClick={testConnection} disabled={testing} className="btn-primary">
            <Plug size={16} /> {testing ? 'Probando conexión…' : 'Probar conexión con este modelo'}
          </button>
          {testResult && (
            <div className={`test-result ${testResult.ok ? 'ok' : 'err'}`} role="status">
              {testResult.ok
                ? <><CheckCircle size={16} /> OK — {testResult.provider} · {testResult.model}{testResult.hasFallback ? ' (+ respaldo)' : ''}{testResult.sample ? ` · "${testResult.sample}"` : ''}</>
                : <><AlertTriangle size={16} /> {testResult.error}</>}
            </div>
          )}
        </div>

        <div className="fallback-info">
          <Sparkles size={14} style={{ color: 'hsl(var(--accent))' }} />
          Cadena de respaldo automática: {fallbackText}.
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } } .spin { animation: spin 1.5s linear infinite; }`}</style>
    </div>
  );
}
