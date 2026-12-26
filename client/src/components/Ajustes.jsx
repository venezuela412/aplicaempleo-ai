import React, { useState } from 'react';
import { KeyRound, Cpu, LifeBuoy, ChevronDown } from 'lucide-react';
import Sessions from './Sessions';
import LLMHub from './LLMHub';
import UserGuide from './UserGuide';

// AJUSTES — acordeón que agrupa lo que antes eran 3 pestañas sueltas:
// cuentas de portales (Sessions), cerebro de IA (LLMHub) y ayuda (UserGuide).
// IMPORTANTE: los hijos se mantienen SIEMPRE montados (ocultos con CSS) para
// que sus listeners de WebSocket (session_update, pull_progress…) no se pierdan.
const SECTIONS = [
  { key: 'cuentas', Icon: KeyRound, title: 'Cuentas de los portales', sub: 'Entra una vez en LinkedIn, InfoJobs… y el robot recuerda tu sesión.' },
  { key: 'cerebro', Icon: Cpu, title: 'Cerebro de IA', sub: 'El motor que escribe tu CV y tus cartas. Gratis con Ollama o con una clave.' },
  { key: 'ayuda', Icon: LifeBuoy, title: 'Ayuda', sub: 'Cómo funciona todo, paso a paso y sin tecnicismos.' }
];

export default function Ajustes({ socket, apiConfig, setApiConfig }) {
  const [open, setOpen] = useState('cuentas');

  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));

  const renderBody = (key) => {
    if (key === 'cuentas') return <Sessions socket={socket} />;
    if (key === 'cerebro') return <LLMHub socket={socket} apiConfig={apiConfig} setApiConfig={setApiConfig} />;
    return <UserGuide />;
  };

  return (
    <div className="accordion">
      {SECTIONS.map(({ key, Icon, title, sub }) => {
        const isOpen = open === key;
        return (
          <div key={key} className={`glass-panel accordion-item ${isOpen ? 'open' : ''}`}>
            <button
              type="button"
              className="accordion-head"
              onClick={() => toggle(key)}
              aria-expanded={isOpen}
            >
              <span className="accordion-icon"><Icon size={20} /></span>
              <span className="accordion-titles">
                <strong>{title}</strong>
                <span>{sub}</span>
              </span>
              <ChevronDown size={18} className={`accordion-caret ${isOpen ? 'rot' : ''}`} />
            </button>
            {/* Montado siempre; solo se oculta con CSS (display) */}
            <div className="accordion-body" style={{ display: isOpen ? 'block' : 'none' }}>
              {renderBody(key)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
