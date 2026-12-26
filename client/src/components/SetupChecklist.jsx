import React, { useEffect, useState, useCallback } from 'react';
import { CheckCircle, Circle, ChevronRight, GraduationCap, RefreshCw, X } from 'lucide-react';
import { fetchSetupStatus } from '../setupStatus';

// Tarjeta "Guía de inicio" del Dashboard: muestra en vivo los 4 requisitos de
// configuración y lleva a cada vista con un clic. Desaparece al completarse todo.
export default function SetupChecklist({ apiConfig, onNavigate }) {
  const [status, setStatus] = useState(null);
  const [hidden, setHidden] = useState(false);

  const refresh = useCallback(async () => {
    setStatus(await fetchSetupStatus(apiConfig));
  }, [apiConfig]);

  useEffect(() => { refresh(); }, [refresh]);

  if (!status || status.allDone || hidden) return null;

  const rows = [
    { key: 'brain', ok: status.brainOk, title: 'Conecta el cerebro de IA', desc: 'Ollama (gratis, en tu PC) o una clave de Gemini/OpenRouter/Venice.', view: 'ia', cta: 'Abrir Cerebro IA' },
    { key: 'cv', ok: status.cvOk, title: 'Completa tu CV', desc: 'Nombre, email, el «Sobre mí» y al menos un trabajo.', view: 'cv', cta: 'Abrir Mi CV' },
    { key: 'config', ok: status.configOk, title: 'Di qué buscas', desc: 'Rellena «¿Qué busco?» aquí abajo y pulsa «Guardar».', view: null, cta: null },
    { key: 'session', ok: status.sessionOk, title: 'Cuentas de portales y Gmail', desc: 'Guarda sesiones y activa el Auto-Verificador de Gmail para códigos OTP.', view: 'cuentas', cta: 'Abrir Cuentas' }
  ];

  return (
    <div className="glass-panel setup-card">
      <div className="setup-head">
        <div className="setup-title">
          <GraduationCap size={18} style={{ color: 'hsl(var(--accent))' }} />
          Guía de inicio — te falta{pstatus(status.doneCount)}
        </div>
        <div className="setup-head-btns">
          <span className="setup-progress">{status.doneCount}/4</span>
          <button className="setup-icon-btn" onClick={refresh} title="Recomprobar"><RefreshCw size={13} /></button>
          <button className="setup-icon-btn" onClick={() => setHidden(true)} title="Ocultar"><X size={13} /></button>
        </div>
      </div>
      <div className="setup-track"><div className="setup-fill" style={{ width: `${(status.doneCount / 4) * 100}%` }} /></div>
      <div className="setup-rows">
        {rows.map((r) => (
          <div key={r.key} className={`setup-row ${r.ok ? 'done' : ''}`}>
            {r.ok
              ? <CheckCircle size={17} style={{ color: '#10b981', flexShrink: 0 }} />
              : <Circle size={17} style={{ color: 'hsl(var(--text-muted))', flexShrink: 0 }} />}
            <div className="setup-row-text">
              <strong>{r.title}</strong>
              <span>{r.desc}</span>
            </div>
            {!r.ok && r.view && (
              <button className="setup-go" onClick={() => onNavigate(r.view)}>
                {r.cta} <ChevronRight size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function pstatus(n) {
  const left = 4 - n;
  return left === 1 ? ' 1 paso' : ` ${left} pasos`;
}
