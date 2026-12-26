import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  X, ChevronRight, ChevronLeft, CheckCircle, AlertCircle, Cpu, FileText,
  KeyRound, Rocket, Compass, RefreshCw, ShieldCheck, ExternalLink, Eye, EyeOff, Sparkles
} from 'lucide-react';
import { fetchSetupStatus } from '../setupStatus';
import ModelExplorer from './ModelExplorer';

// Asistente de primer arranque: guía al usuario por los 4 requisitos del sistema
// con explicaciones claras y comprobación de estado en vivo.
export default function SetupWizard({ apiConfig, setApiConfig, onNavigate, onFinish }) {
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const stepHeadingRef = useRef(null);

  const refresh = useCallback(async () => {
    const s = await fetchSetupStatus(apiConfig);
    setStatus(s);
    return s;
  }, [apiConfig]);

  useEffect(() => {
    refresh();
    // Mover foco al encabezado del nuevo paso para navegación accesible sin recarga (modern-web-guidance: forms)
    const t = setTimeout(() => {
      stepHeadingRef.current?.focus?.();
    }, 30);
    return () => clearTimeout(t);
  }, [step]);

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/llm/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(apiConfig)
      });
      const data = await res.json();
      setTestResult(data);
    } catch (err) {
      setTestResult({ ok: false, error: err.message });
    } finally {
      setTesting(false);
    }
  };

  const goTo = (view) => { onNavigate(view); };

  const llm = status?.llm;
  const stepMeta = [
    { label: 'Bienvenida' },
    { label: 'Cerebro IA' },
    { label: 'Tu CV' },
    { label: 'Cuentas' },
    { label: 'Listo' }
  ];

  return (
    <div className="wizard-overlay">
      <div className="glass-panel wizard-modal">
        <button className="wizard-close" onClick={() => onFinish(false)} aria-label="Cerrar asistente"><X size={16} /></button>

        {/* Progreso accesible multi-paso */}
        <nav aria-label="Progreso de configuración inicial">
          <ol className="wizard-dots" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {stepMeta.map((m, i) => (
              <li
                key={m.label}
                aria-current={i === step ? 'step' : undefined}
                className={`wizard-dot ${i === step ? 'now' : ''} ${i < step ? 'past' : ''}`}
              >
                <span className="wizard-dot-num">{i < step ? '✓' : i + 1}</span>
                <span className="wizard-dot-label">{m.label}</span>
              </li>
            ))}
          </ol>
        </nav>

        {/* PASO 0: BIENVENIDA */}
        {step === 0 && (
          <div className="wizard-body">
            <div className="wizard-icon-hero"><Compass size={30} /></div>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="wizard-title" style={{ outline: 'none' }}>Bienvenido a AplicaEmpleo AI</h2>
            <p className="wizard-text">
              En 3 minutos dejas tu piloto automático listo: busca vacantes de todo el mundo, adapta tu currículum en 1 página sin clichés robóticos y postula por ti con ritmo seguro.
            </p>
            <div className="wizard-features">
              <div className="wizard-feature">
                <ShieldCheck size={18} />
                <strong>100% en tu ordenador</strong>
                <span>Tu CV, tus cookies y tus claves nunca salen de tu PC.</span>
              </div>
              <div className="wizard-feature">
                <FileText size={18} />
                <strong>0% AI Slop</strong>
                <span>Destaca tus logros reales sin inventar nada ni sonar a robot.</span>
              </div>
              <div className="wizard-feature">
                <KeyRound size={18} />
                <strong>Escudo anti-bloqueo</strong>
                <span>Ritmo humano natural en LinkedIn y aislamiento automático de CAPTCHAs.</span>
              </div>
            </div>
          </div>
        )}

        {/* PASO 1: CEREBRO IA */}
        {step === 1 && (() => {
          const providers = llm?.providers || [];
          const activeProv = apiConfig.provider || 'ollama';
          const selectedCloud = providers.find((p) => p.id === activeProv) || providers[0] || {
            id: 'gemini', label: 'Google Gemini', keyField: 'geminiKey', defaultModel: 'gemini-4-carbon', docsUrl: 'https://aistudio.google.com/apikey'
          };
          const ollamaModels = llm?.models || [];
          return (
            <div className="wizard-body">
              <div className="wizard-icon-hero"><Cpu size={30} /></div>
              <h2 ref={stepHeadingRef} tabIndex={-1} className="wizard-title" style={{ outline: 'none' }}>Paso 1 · Conecta el cerebro de IA</h2>
              <p className="wizard-text">
                Elige <strong>Ollama Local</strong> (gratis en tu PC) o cualquiera de los <strong>14 proveedores de API</strong>
                (Gemini, OpenRouter, OrcaRouter, Venice AI, ChatGPT/OpenAI, Claude, DeepSeek, Kimi, Z.ai, Groq, Grok/xAI, Mistral, Together o API personalizada).
              </p>

              {status && (
                <div className={`wizard-status ${status.ollamaReady ? 'ok' : 'pending'}`}>
                  {status.ollamaReady ? <CheckCircle size={17} /> : <AlertCircle size={17} />}
                  <div>
                    {status.ollamaReady ? (
                      <><strong>Ollama conectado</strong> — {ollamaModels.length} modelo(s) local(es) ({ollamaModels.map((m) => m.name).join(', ')}).</>
                    ) : llm?.running ? (
                      <><strong>Ollama está abierto pero sin modelos.</strong> Ve a <em>Ajustes → Cerebro de IA</em> o usa una API key abajo.</>
                    ) : (
                      <><strong>Ollama no detectado.</strong> Instálalo desde <span className="wizard-inline-link" onClick={() => window.open('https://ollama.com/download', '_blank')}>ollama.com <ExternalLink size={11} /></span> o conecta una API key abajo.</>
                    )}
                  </div>
                </div>
              )}

              <div className="wizard-cloud" style={{ marginTop: 10, padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.09)' }}>
                <div className="wizard-cloud-fields" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label>Proveedor de IA activo
                    <select
                      className="form-input"
                      value={activeProv}
                      onChange={(e) => {
                        const nextProv = e.target.value;
                        if (nextProv === 'ollama') {
                          setApiConfig({ ...apiConfig, provider: 'ollama', model: ollamaModels[0]?.name || '' });
                        } else {
                          const meta = providers.find((p) => p.id === nextProv);
                          setApiConfig({ ...apiConfig, provider: nextProv, model: meta?.defaultModel || '' });
                        }
                      }}
                    >
                      <option value="ollama">Ollama Local (gratis e ilimitado en tu PC)</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}{p.badge ? ` — ${p.badge}` : ''}</option>
                      ))}
                    </select>
                  </label>

                  {activeProv !== 'ollama' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <label htmlFor="wizard-api-key">Clave API de {selectedCloud.label}</label>
                          {selectedCloud.docsUrl && (
                            <a href={selectedCloud.docsUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: 'hsl(var(--accent))' }}>
                              Obtener clave <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            id="wizard-api-key"
                            type={showKey ? 'text' : 'password'}
                            className="form-input"
                            placeholder={`Pega tu API Key de ${selectedCloud.label}…`}
                            value={apiConfig[selectedCloud.keyField] || ''}
                            autocorrect="off"
                            autocapitalize="none"
                            spellCheck={false}
                            onChange={(e) => setApiConfig({
                              ...apiConfig,
                              provider: selectedCloud.id,
                              [selectedCloud.keyField]: e.target.value
                            })}
                          />
                          <button
                            type="button"
                            onClick={() => setShowKey((v) => !v)}
                            aria-pressed={showKey}
                            aria-label={showKey ? 'Ocultar clave API' : 'Mostrar clave API'}
                            className="btn-secondary"
                            style={{ padding: '0 12px', flexShrink: 0 }}
                          >
                            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                      </div>

                      {selectedCloud.customUrlField && (
                        <label>URL Base (compatible con OpenAI `/v1`)
                          <input
                            type="url"
                            className="form-input"
                            placeholder={selectedCloud.baseUrl || 'https://.../v1'}
                            value={apiConfig[selectedCloud.customUrlField] || ''}
                            autocorrect="off"
                            autocapitalize="none"
                            spellCheck={false}
                            onChange={(e) => setApiConfig({
                              ...apiConfig,
                              [selectedCloud.customUrlField]: e.target.value
                            })}
                          />
                        </label>
                      )}
                    </>
                  )}

                  <ModelExplorer
                    apiConfig={apiConfig}
                    providerMeta={activeProv === 'ollama' ? null : selectedCloud}
                    compact
                    onSelectModel={(modelId) => setApiConfig({ ...apiConfig, provider: activeProv, model: modelId })}
                  />
                  {activeProv !== 'ollama' && selectedCloud.note && (
                    <p className="wizard-hint" style={{ margin: 0 }}>{selectedCloud.note}</p>
                  )}
                </div>
              </div>

              <div className="wizard-actions-inline">
                <button className="btn-secondary" onClick={refresh}><RefreshCw size={14} /> Recomprobar</button>
                <button className="btn-secondary" onClick={testConnection} disabled={testing}>
                  {testing ? 'Probando…' : 'Probar conexión IA'}
                </button>
              </div>
              {testResult && (
                <div className={`wizard-status ${testResult.ok ? 'ok' : 'pending'}`}>
                  {testResult.ok ? <CheckCircle size={17} /> : <AlertCircle size={17} />}
                  <div>{testResult.ok
                    ? <><strong>Conexión correcta</strong> vía {testResult.provider}{testResult.model ? ` · ${testResult.model}` : ''}.</>
                    : <>Fallo: {testResult.error}</>}</div>
                </div>
              )}
            </div>
          );
        })()}

        {/* PASO 2: CV */}
        {step === 2 && (
          <div className="wizard-body">
            <div className="wizard-icon-hero"><FileText size={30} /></div>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="wizard-title" style={{ outline: 'none' }}>Paso 2 · Crea tu CV</h2>
            <p className="wizard-text">
              El robot necesita tu CV para trabajar. Lo más fácil: <strong>copia y pega el texto</strong>
              de tu CV actual y la IA rellena el formulario sola. También puedes escribirlo paso a paso.
              Luego podrás descargarlo en diseño <strong>Moderno</strong> o <strong>Europass</strong> (el oficial europeo).
            </p>
            {status && (
              <div className={`wizard-status ${status.cvOk ? 'ok' : 'pending'}`}>
                {status.cvOk ? <CheckCircle size={17} /> : <AlertCircle size={17} />}
                <div>{status.cvOk
                  ? <><strong>CV completo.</strong> {status.profile?.full_name} · {(status.experience || []).length} trabajo(s) · {(status.skills || []).length} habilidad(es).</>
                  : <><strong>CV incompleto.</strong> Hace falta al menos: nombre, email, el «Sobre mí» y un trabajo.</>}</div>
              </div>
            )}
            <button type="button" className="btn-primary" onClick={() => goTo('cv-alchemist')}>
              Abrir Mi CV <ChevronRight size={15} />
            </button>
            <p className="wizard-hint">El asistente se cerrará; vuelve a abrirlo desde «Calibración inicial» en el menú lateral.</p>
          </div>
        )}

        {/* PASO 3: SESIONES */}
        {step === 3 && (
          <div className="wizard-body">
            <div className="wizard-icon-hero"><KeyRound size={30} /></div>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="wizard-title" style={{ outline: 'none' }}>Paso 3 · Entra en tus portales</h2>
            <p className="wizard-text">
              Para enviar solicitudes por ti, el robot usa <strong>tu cuenta</strong> de cada portal (LinkedIn, GetOnBoard…).
              Solo tienes que entrar <strong>una vez</strong>: se abre una ventana de Chrome,
              entras con tu usuario y contraseña, y queda guardado en tu ordenador.
            </p>
            {status && (
              <div className={`wizard-status ${status.sessionOk ? 'ok' : 'pending'}`}>
                {status.sessionOk ? <CheckCircle size={17} /> : <AlertCircle size={17} />}
                <div>{status.sessionOk
                  ? <><strong>{status.sessionCount} portal(es) con la cuenta guardada.</strong></>
                  : <><strong>Aún no has entrado en ningún portal.</strong> No pasa nada: al encender el robot, él abrirá la página de acceso y te avisará para que entres una sola vez.</>}</div>
              </div>
            )}
            <button type="button" className="btn-primary" onClick={() => goTo('sessions')}>
              Abrir Ajustes → Cuentas <ChevronRight size={15} />
            </button>
            <p className="wizard-hint">Importante: apaga el robot mientras entras o sales de tus cuentas.</p>
          </div>
        )}

        {/* PASO 4: LISTO */}
        {step === 4 && (
          <div className="wizard-body">
            <div className="wizard-icon-hero ok"><Rocket size={30} /></div>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="wizard-title" style={{ outline: 'none' }}>Resumen de tu sistema</h2>
            <div className="wizard-summary">
              <SummaryRow ok={status?.brainOk} label="Cerebro de IA conectado" view="llm-hub" goTo={goTo} />
              <SummaryRow ok={status?.cvOk} label="Mi CV completo" view="cv-alchemist" goTo={goTo} />
              <SummaryRow ok={status?.configOk} label="«¿Qué busco?» guardado" view="dashboard" goTo={goTo} />
              <SummaryRow ok={status?.sessionOk} label="Cuenta de un portal guardada" view="sessions" goTo={goTo} />
            </div>
            <p className="wizard-text" style={{ marginTop: 14 }}>
              {status?.allDone
                ? '¡Todo listo! Consejo: activa el «Modo prueba» la primera vez para ver cómo trabaja el robot sin enviar nada de verdad.'
                : 'Puedes terminar ahora y completar lo que falta cuando quieras: la «Guía de inicio» de la pestaña Inicio te lo recordará.'}
            </p>
          </div>
        )}

        {/* NAVEGACIÓN */}
        <div className="wizard-nav">
          <div>
            {step > 0 && step < 4 && (
              <button type="button" className="wizard-skip" onClick={() => onFinish(false)}>Omitir asistente</button>
            )}
          </div>
          <div className="wizard-nav-btns">
            {step > 0 && (
              <button type="button" className="btn-secondary" onClick={() => setStep(step - 1)}>
                <ChevronLeft size={15} /> Atrás
              </button>
            )}
            {step < 4 ? (
              <button type="button" className="btn-primary" onClick={() => setStep(step + 1)}>
                {step === 0 ? 'Empezar' : 'Siguiente'} <ChevronRight size={15} />
              </button>
            ) : (
              <button type="button" className="btn-primary" onClick={() => onFinish(true)}>
                <Sparkles size={15} /> Ir a Inicio
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SummaryRow({ ok, label, view, goTo }) {
  return (
    <div className={`wizard-status ${ok ? 'ok' : 'pending'}`}>
      {ok ? <CheckCircle size={17} /> : <AlertCircle size={17} />}
      <div style={{ flex: 1 }}>{label}</div>
      {!ok && <button className="wizard-mini-link" onClick={() => goTo(view)}>Completar</button>}
    </div>
  );
}
