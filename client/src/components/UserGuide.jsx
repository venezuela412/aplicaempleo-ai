import React, { useState } from 'react';
import { BookOpen, Key, Compass, ShieldAlert, Cpu, FileText, Play, Wrench } from 'lucide-react';

// Ayuda: guía paso a paso alineada con las 4 pestañas actuales de la app
// (Inicio, Mi CV, Ofertas, Ajustes) y con el asistente de primer arranque.
const TABS = [
  { key: 'start', label: '🚀 Primeros pasos' },
  { key: 'brain', label: '🧠 Cerebro de IA' },
  { key: 'cv', label: '📄 Mi CV' },
  { key: 'sessions', label: '🔑 Cuentas de portales' },
  { key: 'daily', label: '🎮 Uso diario' },
  { key: 'trouble', label: '🛡️ Problemas' }
];

export default function UserGuide() {
  const [tab, setTab] = useState('start');

  return (
    <div className="glass-panel" style={{ maxWidth: '1000px', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '18px' }}>
        <BookOpen size={28} style={{ color: 'hsl(var(--accent))' }} />
        <h2 style={{ fontSize: '24px', margin: 0 }} className="gradient-text">Ayuda de AplicaEmpleo</h2>
      </div>

      <p style={{ color: 'hsl(var(--text-secondary))', marginBottom: '22px', fontSize: '14px', lineHeight: '1.6' }}>
        Todo lo que necesitas para que el robot busque trabajo por ti.
        Si es tu primera vez, sigue las pestañas en orden — o abre el <strong style={{ color: 'white' }}>Asistente de inicio</strong> desde el menú lateral.
      </p>

      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid hsla(var(--border-neon))', paddingBottom: '12px', marginBottom: '24px', flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className="btn-secondary"
            style={{
              padding: '8px 16px', fontSize: '13px',
              borderColor: tab === t.key ? 'hsl(var(--accent))' : 'transparent',
              background: tab === t.key ? 'rgba(6, 182, 212, 0.15)' : 'rgba(15, 23, 42, 0.3)'
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ lineHeight: '1.65', fontSize: '14px', color: 'hsl(var(--text-secondary))' }}>

        {tab === 'start' && (
          <div>
            <h3 style={h3s}><Compass size={18} style={{ color: 'hsl(var(--accent))' }} /> De cero a robot encendido en 4 pasos</h3>
            <div style={box}>
              <strong style={strongBlock}>Cómo abrir el programa</strong>
              <ol style={ol}>
                <li><strong style={w}>Opción recomendada:</strong> doble clic en <code style={code}>start-desktop.bat</code> (carpeta del proyecto). Se abre la aplicación de escritorio con todo incluido.</li>
                <li><strong style={w}>Alternativa (navegador):</strong> ejecuta <code style={code}>cd server && node server.js</code> y abre <code style={code}>http://localhost:3001</code>.</li>
                <li>La primera vez se abrirá el <strong style={w}>Asistente de inicio</strong>: síguelo paso a paso.</li>
              </ol>
            </div>
            <ol style={{ ...ol, marginTop: '14px' }}>
              <li><strong style={w}>Paso 1 — Cerebro de IA:</strong> instala Ollama (gratis) o pega una clave de Gemini/OpenAI en <em>Ajustes → Cerebro de IA</em>. Compruébalo con «Probar conexión».</li>
              <li><strong style={w}>Paso 2 — Mi CV:</strong> en la pestaña <em>Mi CV</em>, pega el texto de tu CV actual y pulsa «Leer mi CV con IA», o rellena el formulario paso a paso. Guarda.</li>
              <li><strong style={w}>Paso 3 — ¿Qué busco?:</strong> en <em>Inicio</em>, escribe los trabajos que quieres y dónde, marca las webs y pulsa <strong style={w}>Guardar</strong>.</li>
              <li><strong style={w}>Paso 4 — Cuentas:</strong> en <em>Ajustes → Cuentas de los portales</em>, pulsa «Iniciar sesión» en tus portales y entra con tus credenciales en la ventana de Chrome que se abre. Solo se hace una vez.</li>
            </ol>
            <p style={{ marginTop: '14px' }}>
              La tarjeta <strong style={w}>«Guía de inicio»</strong> de la pestaña Inicio te muestra en todo momento qué te falta. Cuando esté todo en verde, pulsa el gran botón <strong style={w}>ENCENDER EL ROBOT</strong> y él se pone a trabajar.
            </p>
          </div>
        )}

        {tab === 'brain' && (
          <div>
            <h3 style={h3s}><Cpu size={18} style={{ color: 'hsl(var(--accent))' }} /> Conectar la IA (obligatorio)</h3>
            <p style={{ marginBottom: '14px' }}>
              La IA es el corazón del sistema: adapta tu CV a cada oferta, escribe las cartas y responde las preguntas de los formularios. Sin ella, el robot no arranca.
            </p>
            <div style={box}>
              <strong style={strongBlock}>Opción A — Ollama (recomendada: gratis, privada, sin límites)</strong>
              <ol style={ol}>
                <li>Descarga el instalador desde <a href="https://ollama.com/download" target="_blank" rel="noreferrer" style={link}>ollama.com/download</a> e instálalo.</li>
                <li>Ollama queda funcionando en segundo plano (icono junto al reloj).</li>
                <li>Abre <strong style={w}>Ajustes → Cerebro de IA</strong>: debería aparecer «Ollama conectado» en verde.</li>
                <li>Pulsa <strong style={w}>Instalar</strong> en el modelo recomendado para tu equipo y después <strong style={w}>Usar</strong>.</li>
                <li><strong style={w}>Opcional — Motor rápido:</strong> instala también el mini-modelo de la tarjeta «Motor rápido». Responde al instante las preguntas cortas de los formularios.</li>
              </ol>
            </div>
            <div style={{ ...box, marginTop: '12px' }}>
              <strong style={strongBlock}>Opción B — Clave de un servicio de IA (Gemini u OpenAI)</strong>
              <ol style={ol}>
                <li>Consigue tu clave en <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" style={link}>Google AI Studio</a> o en la web de OpenAI.</li>
                <li>Pégala en <strong style={w}>Ajustes → Cerebro de IA</strong> y elige ese proveedor como principal.</li>
              </ol>
            </div>
            <p style={{ marginTop: '12px', fontSize: '13px' }}>
              <strong style={w}>Respaldo automático:</strong> si el cerebro principal falla (sin conexión, cuota agotada…), el sistema salta solo al siguiente disponible para no perder ninguna solicitud. Verifícalo cuando quieras con «Probar conexión».
            </p>
          </div>
        )}

        {tab === 'cv' && (
          <div>
            <h3 style={h3s}><FileText size={18} style={{ color: 'hsl(var(--accent))' }} /> Mi CV: base honesta, resultado a medida</h3>
            <ol style={ol}>
              <li><strong style={w}>Importar:</strong> pega el texto completo de tu CV actual en «¿Ya tienes un CV?» y pulsa <em>Leer mi CV con IA</em>. La IA rellena todo el formulario por ti. Revisa y corrige lo que haga falta.</li>
              <li><strong style={w}>Completar:</strong> recorre los 5 pasos (Mis datos, Habilidades, Experiencia, Estudios, Idiomas) y pulsa <strong style={w}>Guardar</strong>.</li>
              <li><strong style={w}>Mejorar:</strong> pulsa ✨ en cada logro para que la IA lo escriba mejor y con números — siempre a partir de lo que tú has escrito, <strong style={w}>sin inventar nada</strong>.</li>
              <li><strong style={w}>Descargar:</strong> «Exportar Europass» genera el PDF oficial europeo (y su XML). Para enviar, el robot usa el diseño que elijas en Inicio → Opciones avanzadas.</li>
            </ol>
            <div style={{ ...box, marginTop: '14px' }}>
              <strong style={strongBlock}>Regla de oro</strong>
              <p style={{ margin: 0 }}>
                Los filtros de las empresas penalizan los CV «demasiado perfectos» o con datos inventados. Por eso este sistema <strong style={w}>nunca se inventa experiencia</strong>: reordena, pone números y alinea tus logros reales con lo que pide cada oferta, con un texto que suena a persona y no a máquina.
              </p>
            </div>
          </div>
        )}

        {tab === 'sessions' && (
          <div>
            <h3 style={h3s}><Key size={18} style={{ color: 'hsl(var(--accent))' }} /> Cuentas: se entra una vez por portal</h3>
            <p style={{ marginBottom: '12px' }}>
              El robot trabaja con <strong style={w}>tu propio navegador y tus propias cuentas</strong> (como si fueras tú delante del PC). Nada de contraseñas en internet: todo se guarda en tu ordenador.
            </p>
            <ol style={ol}>
              <li>Ve a <strong style={w}>Ajustes → Cuentas de los portales</strong> y pulsa «Iniciar sesión» en el portal (LinkedIn, InfoJobs…).</li>
              <li>Se abre una ventana de Chrome: entra con tu usuario, contraseña y el código de verificación si te lo pide.</li>
              <li>Cuando veas tu página de inicio del portal, vuelve a la app y pulsa <strong style={w}>«Guardar sesión»</strong>. Listo para siempre (o hasta que el portal la caduque).</li>
            </ol>
            <div style={{ ...box, marginTop: '14px' }}>
              <strong style={strongBlock}>Webs sin cuenta: también se envían solas</strong>
              <p style={{ margin: '0 0 8px' }}>
                Muchas webs (RemoteOK, Remotive, The Muse, Arbeitnow, Jobicy…) no piden cuenta: el robot consulta sus listados públicos y, además de preparar CV y carta, <strong style={w}>envía la solicitud él mismo en la web de cada empresa</strong> (opción «Enviar también en webs de empresas», activada por defecto). Si una web exige crear cuenta, la oferta queda <strong style={w}>En cola</strong> en la pestaña Ofertas con el aviso «Necesita tu ayuda» y el motivo, para que decidas tú. Para <strong style={w}>Web3.career</strong> puedes pegar su clave gratuita en el panel «¿Qué busco?» de Inicio.
              </p>
              <p style={{ margin: 0, fontSize: '13px' }}>
                ⚠️ Apaga el robot mientras entras o sales de tus cuentas.
              </p>
            </div>
          </div>
        )}

        {tab === 'daily' && (
          <div>
            <h3 style={h3s}><Play size={18} style={{ color: 'hsl(var(--accent))' }} /> Tu rutina con el robot</h3>
            <div style={{ ...box, marginBottom: '14px' }}>
              <strong style={strongBlock}>Qué hace el robot con un solo botón</strong>
              <p style={{ margin: 0 }}>
                Al pulsar <strong style={w}>ENCENDER EL ROBOT</strong>, en cada vuelta: <strong style={w}>(a)</strong> busca ofertas en todas las webs que marcaste, <strong style={w}>(b)</strong> puntúa cuánto encaja cada una contigo y descarta las que no llegan a tu exigencia, <strong style={w}>(c)</strong> adapta tu CV y escribe la carta para cada una, <strong style={w}>(d)</strong> <strong style={w}>las envía él solo</strong> — en LinkedIn y también en las webs de las empresas (si una web pide crear cuenta, la deja En cola con un aviso en Ofertas), y <strong style={w}>(e)</strong> respeta siempre tu límite diario y su horario de trabajo.
              </p>
            </div>
            <ol style={ol}>
              <li><strong style={w}>Primera vez: Modo prueba.</strong> Actívalo en Inicio → Opciones avanzadas y pulsa ENCENDER. El robot hace todo el trabajo (buscar, puntuar, preparar CV) sin enviar nada de verdad — perfecto para ver cómo funciona.</li>
              <li><strong style={w}>Mira la pestaña Ofertas:</strong> ahí está cada oferta encontrada, su encaje y su estado. Las «En cola» sin aviso las envía el propio robot; las de «Necesita tu ayuda» explican por qué no pudo, y puedes lanzarlas con «Aplicar ahora con el robot».</li>
              <li><strong style={w}>Quita el Modo prueba</strong> cuando estés tranquilo: el robot empezará a enviar de verdad, dentro de su horario y de tu límite diario.</li>
              <li><strong style={w}>Apunta lo que pase:</strong> en Ofertas, marca si te llamaron, te rechazaron o te hicieron oferta. Con eso el robot aprende a elegir mejor.</li>
              <li><strong style={w}>Si el robot pide ayuda:</strong> a veces una web pide una comprobación. El robot se para y te avisa; resuélvela en su pantalla y pulsa «Ya está. Continuar».</li>
            </ol>
          </div>
        )}

        {tab === 'trouble' && (
          <div>
            <h3 style={h3s}><ShieldAlert size={18} style={{ color: 'hsl(var(--accent))' }} /> Para que no te bloqueen</h3>
            <ul style={{ paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
              <li><strong style={w}>Límite sensato:</strong> 15–20 envíos al día como máximo. 100 en una hora = cuenta marcada.</li>
              <li><strong style={w}>Ritmo humano:</strong> el robot ya hace pausas y se mueve como una persona; no lo aceleres sin motivo.</li>
              <li><strong style={w}>Horario:</strong> trabaja en horario laboral (8:00–20:00) para parecer actividad real.</li>
              <li><strong style={w}>Verdad por delante:</strong> nada funciona mejor que un CV honesto, concreto y bien escrito.</li>
            </ul>
            <h3 style={{ ...h3s, marginTop: '20px' }}><Wrench size={18} style={{ color: 'hsl(var(--accent))' }} /> Si algo falla</h3>
            <div style={box}>
              <ul style={{ paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '10px', margin: 0 }}>
                <li><strong style={w}>«Ollama no detectado»:</strong> mira si el icono de Ollama está junto al reloj; si no, ábrelo desde el menú inicio y pulsa «Recomprobar» en Ajustes → Cerebro de IA.</li>
                <li><strong style={w}>«Puerto 3001 en uso»:</strong> el programa ya está abierto en otra ventana. Usa esa (o ciérrala) en lugar de abrir otra.</li>
                <li><strong style={w}>La cuenta de un portal caducó:</strong> ve a Ajustes → Cuentas y vuelve a entrar en ese portal; el robot también te avisará si la encuentra cerrada.</li>
                <li><strong style={w}>No encuentra ofertas:</strong> añade más palabras en «Trabajos que quiero», marca más webs y baja la «Exigencia del filtro» a Amplio.</li>
                <li><strong style={w}>Envíos que fallan:</strong> abre «Ver actividad del robot» en Inicio — cada error queda apuntado con su motivo, y puedes reintentar desde Ofertas.</li>
              </ul>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}

const h3s = { color: 'white', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' };
const box = { background: 'rgba(15, 23, 42, 0.4)', padding: '16px', borderRadius: '10px', border: '1px solid hsla(var(--border-neon))' };
const ol = { paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '9px', margin: 0 };
const w = { color: 'white' };
const code = { color: 'hsl(var(--accent))', background: 'rgba(0,0,0,0.35)', padding: '2px 7px', borderRadius: '5px', fontSize: '12.5px' };
const link = { color: 'hsl(var(--accent))', fontWeight: 'bold' };
const strongBlock = { color: 'white', display: 'block', marginBottom: '8px' };
