import React, { useState, useEffect, useRef } from 'react';
import { KeyRound, Globe, Trash2, Save, LogIn, X, ShieldCheck, ExternalLink, Monitor, Send, RefreshCw, Cookie, CheckCircle, AlertTriangle, Upload, Sparkles, FileText } from 'lucide-react';
import { showToast } from '../toast';

export default function Sessions({ socket }) {
  const [data, setData] = useState({ open: null, browser: null, sites: [] });
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [openingKey, setOpeningKey] = useState(null);
  const [savingKey, setSavingKey] = useState(null);
  const [verifyingKey, setVerifyingKey] = useState(null);
  const [verifyingAll, setVerifyingAll] = useState(false);

  // Estado del visor interactivo integrado (para iniciar sesión dentro de Mullvad sin ventana externa)
  const [frame, setFrame] = useState(null);
  const [typeText, setTypeText] = useState('');
  const [navUrl, setNavUrl] = useState('');
  const [magicLinkUrl, setMagicLinkUrl] = useState('');
  const [uploadingCv, setUploadingCv] = useState(false);
  const [autoFilling, setAutoFilling] = useState(false);
  const imgRef = useRef(null);
  const localFileInputRef = useRef(null);

  // Estado del importador de cookies (JSON / cabecera Cookie / token directo)
  const [cookiePlatform, setCookiePlatform] = useState('linkedin');
  const [cookieText, setCookieText] = useState('');
  const [importingCookies, setImportingCookies] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(false);
  const cookieBoxRef = useRef(null);

  // Estado del Auto-Verificador de Correo (IMAP TLS para códigos de Greenhouse, Glassdoor, enlaces mágicos…)
  const [emailCfg, setEmailCfg] = useState({
    email: '',
    appPassword: '',
    appPasswordMasked: '',
    hasPassword: false,
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    enabled: false,
    syncProfileEmail: true,
    lastStatus: ''
  });
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);

  const fetchEmailVerifier = async () => {
    try {
      const res = await fetch('/api/email-verifier');
      if (res.ok) {
        const d = await res.json();
        if (d.config) {
          setEmailCfg((prev) => ({ ...prev, ...d.config, appPassword: '' }));
        }
      }
    } catch {}
  };

  const handleSaveEmailVerifier = async (e) => {
    e?.preventDefault();
    setSavingEmail(true);
    try {
      const res = await fetch('/api/email-verifier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailCfg.email,
          appPassword: emailCfg.appPassword || undefined,
          imapHost: emailCfg.imapHost,
          imapPort: emailCfg.imapPort,
          enabled: true,
          syncProfileEmail: emailCfg.syncProfileEmail
        })
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'No se pudo guardar.');
      setEmailCfg((prev) => ({ ...prev, ...d.config, appPassword: '' }));
      showToast(
        `✅ Auto-Verificador activado para ${d.config.email}${d.requeued ? ` (${d.requeued} ofertas de Greenhouse reencoladas)` : ''}.`,
        'success',
        6000
      );
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error', 6500);
    } finally {
      setSavingEmail(false);
    }
  };

  const handleTestEmailVerifier = async () => {
    setTestingEmail(true);
    showToast(`Probando lectura IMAP TLS en ${emailCfg.email}…`, 'info', 4000);
    try {
      const res = await fetch('/api/email-verifier/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailCfg.email,
          appPassword: emailCfg.appPassword || undefined,
          imapHost: emailCfg.imapHost,
          imapPort: emailCfg.imapPort
        })
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'Fallo de conexión IMAP.');
      if (d.config) setEmailCfg((prev) => ({ ...prev, ...d.config }));
      showToast(`✅ Conexión Gmail verificada: ${d.inboxTotal} correos detectados en la bandeja de ${d.email}.`, 'success', 6500);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error', 8000);
    } finally {
      setTestingEmail(false);
    }
  };

  const refresh = async () => {
    try {
      const res = await fetch('/api/sessions');
      if (res.ok) setData(await res.json());
    } catch { /* silencioso */ }
  };

  const fetchFrame = async () => {
    try {
      const res = await fetch('/api/sessions/frame');
      if (!res.ok) return;
      const f = await res.json();
      if (f && f.open) {
        setFrame(f);
        if (f.url && !navUrl) setNavUrl(f.url);
      } else {
        setFrame(null);
      }
    } catch {}
  };

  useEffect(() => { refresh(); fetchFrame(); fetchEmailVerifier(); }, []);

  useEffect(() => {
    if (!data.open) {
      setFrame(null);
      return undefined;
    }
    fetchFrame();
    const timer = setInterval(fetchFrame, 1100);
    return () => clearInterval(timer);
  }, [data.open]);

  useEffect(() => {
    if (!socket) return;
    const h = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'session_update') refresh();
      } catch { /* mensaje no JSON: ignorar */ }
    };
    socket.addEventListener('message', h);
    return () => socket.removeEventListener('message', h);
  }, [socket]);

  const openLogin = async (platform, url) => {
    setOpeningKey(platform);
    setNavUrl(url);
    if (data.sites.some((s) => s.key === platform)) {
      setCookiePlatform(platform);
    }
    showToast(`Cargando pantalla de acceso de ${platform}…`, 'info', 3000);
    try {
      const res = await fetch('/api/sessions/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, url })
      });
      const json = await res.json();
      if (!res.ok || json.ok === false) {
        showToast(json.error || 'No se pudo abrir la sesión de login.', 'error', 6000);
      } else {
        if (json.status) setData(json.status);
        await fetchFrame();
        showToast(`Pantalla de ${platform} lista. Inicia sesión primero y luego pulsa «Verificar y Guardar».`, 'success', 5500);
      }
    } catch (e) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setOpeningKey(null);
    }
  };

  const sendInput = async (payload) => {
    try {
      const res = await fetch('/api/sessions/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const f = await res.json();
        if (f && f.open) setFrame(f);
      }
    } catch {}
  };

  const handleImageClick = (e) => {
    if (!imgRef.current || !frame) return;
    const rect = imgRef.current.getBoundingClientRect();
    const scaleX = (frame.vw || 1280) / rect.width;
    const scaleY = (frame.vh || 800) / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    sendInput({ kind: 'click', x, y });
  };

  const handleSendText = async (e) => {
    if (e) e.preventDefault();
    if (!typeText) return;
    const toSend = typeText;
    setTypeText('');
    await sendInput({ kind: 'type', text: toSend });
  };

  const handleSendOtpSubmit = async () => {
    if (!typeText) return;
    const toSend = typeText;
    setTypeText('');
    await sendInput({ kind: 'otp', text: toSend, submitAfter: true });
    showToast('Código/texto enviado y pulsado Enter.', 'info', 2500);
  };

  const handleOpenMagicLink = async (e) => {
    if (e) e.preventDefault();
    const clean = magicLinkUrl.trim();
    if (!clean) {
      showToast('Pega primero el enlace de verificación (https://…) recibido en tu correo.', 'error');
      return;
    }
    setMagicLinkUrl('');
    showToast('Abriendo enlace de verificación dentro de la sesión del robot…', 'info', 3500);
    await sendInput({ kind: 'goto', url: clean });
  };

  const handleViewerKeyDown = (e) => {
    // Permitir Ctrl+V / Cmd+V (lo gestiona onPaste)
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (e.key.length === 1) {
      sendInput({ kind: 'type', text: e.key });
    } else if (['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      sendInput({ kind: 'key', key: e.key });
    }
  };

  const handleViewerPaste = (e) => {
    const pasted = e.clipboardData?.getData('text');
    if (pasted) {
      e.preventDefault();
      sendInput({ kind: 'type', text: pasted });
      showToast('Texto/código pegado en la sesión.', 'info', 2000);
    }
  };

  const handleUploadGeneratedCv = async () => {
    setUploadingCv(true);
    showToast('Generando tu CV Base en PDF e inyectándolo en el portal…', 'info', 4000);
    try {
      const res = await fetch('/api/sessions/upload-cv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const json = await res.json();
      if (json.frame?.open) setFrame(json.frame);
      if (!res.ok || json.ok === false) {
        showToast(`❌ ${json.error || 'No se pudo subir el CV.'}`, 'error', 6000);
      } else if (json.uploadedCount > 0) {
        showToast(`✅ CV (${json.fileName}) subido directamente al portal.`, 'success', 5500);
      } else {
        showToast(`📎 CV (${json.fileName}) preparado: haz clic ahora en el botón «Subir CV / Seleccionar archivo» dentro de la imagen y se adjuntará solo.`, 'info', 6500);
      }
    } catch (e) {
      showToast(`Error subiendo CV: ${e.message}`, 'error');
    } finally {
      setUploadingCv(false);
    }
  };

  const handleUploadLocalFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingCv(true);
    showToast(`Subiendo ${file.name} al portal…`, 'info', 4000);
    try {
      const base64Data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/sessions/upload-cv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, base64Data })
      });
      const json = await res.json();
      if (json.frame?.open) setFrame(json.frame);
      if (!res.ok || json.ok === false) {
        showToast(`❌ ${json.error || 'No se pudo subir el archivo.'}`, 'error', 6000);
      } else if (json.uploadedCount > 0) {
        showToast(`✅ Archivo ${json.fileName} subido directamente al portal.`, 'success', 5500);
      } else {
        showToast(`📎 ${json.fileName} listo: haz clic en «Subir CV / Seleccionar archivo» dentro del visor y se adjuntará automáticamente.`, 'info', 6500);
      }
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    } finally {
      setUploadingCv(false);
    }
  };

  const handleAutoFillProfile = async () => {
    setAutoFilling(true);
    showToast('🤖 Rellenando formulario y subiendo tu CV con IA…', 'info', 5000);
    try {
      const apiConfig = (() => {
        try { return JSON.parse(localStorage.getItem('aplicaempleo_llm_config') || '{}'); } catch { return {}; }
      })();
      const res = await fetch('/api/sessions/autofill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiConfig })
      });
      const json = await res.json();
      if (json.frame?.open) setFrame(json.frame);
      if (!res.ok || json.ok === false) {
        showToast(`❌ ${json.error || 'No se pudo autocompletar.'}`, 'error', 6000);
      } else {
        showToast(`✅ ¡Listo! ${json.filled || 0} campo(s) rellenados con tus datos e IA${json.uploadedCount ? ' + CV en PDF adjuntado' : ''}. Revisa y pulsa Guardar en el portal.`, 'success', 6500);
      }
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    } finally {
      setAutoFilling(false);
    }
  };

  const saveLogin = async (platform) => {
    setSavingKey(platform);
    showToast(`Verificando si realmente has iniciado sesión en ${platform}…`, 'info', 3500);
    try {
      const res = await fetch('/api/sessions/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (!res.ok || json.ok === false) {
        await fetchFrame();
        showToast(`❌ No se guardó: ${json.error || 'Aún no has iniciado sesión en el portal.'}`, 'error', 7000);
      } else {
        setFrame(null);
        showToast(`✅ Sesión de ${platform} VERIFICADA (${json.cookieCount || 1} cookies activas) y guardada.`, 'success', 5500);
      }
    } catch (e) {
      showToast(`Error al verificar/guardar sesión: ${e.message}`, 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const verifyOne = async (platform) => {
    setVerifyingKey(platform);
    showToast(`Comprobando en vivo la sesión de ${platform}…`, 'info', 4000);
    try {
      const res = await fetch('/api/sessions/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (res.ok && json.ok) {
        showToast(`✅ ${platform}: Sesión ACTIVA y verificada (${json.result?.cookieCount || 1} cookies).`, 'success', 5500);
      } else {
        showToast(`❌ ${platform}: ${json.error || 'Sesión NO activa o caducada.'}`, 'error', 6500);
      }
    } catch (e) {
      showToast(`Error verificando ${platform}: ${e.message}`, 'error');
    } finally {
      setVerifyingKey(null);
    }
  };

  const verifyAllSessions = async () => {
    setVerifyingAll(true);
    showToast('Comprobando en vivo todas las sesiones guardadas…', 'info', 5000);
    try {
      const res = await fetch('/api/sessions/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (res.ok && json.ok) {
        const list = json.results || [];
        const okCount = list.filter((r) => r.ok).length;
        showToast(`Verificación completada: ${okCount} de ${list.length} sesiones funcionan de verdad (las falsas/caducadas se han limpiado).`, okCount > 0 ? 'success' : 'error', 6500);
      } else {
        showToast(json.error || 'No se pudieron verificar las sesiones.', 'error');
      }
    } catch (e) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setVerifyingAll(false);
    }
  };

  const closeLogin = async () => {
    try {
      const res = await fetch('/api/sessions/close', { method: 'POST' });
      const json = await res.json();
      if (json.status) setData(json.status);
      setFrame(null);
      showToast('Visor de login cerrado.', 'info');
    } catch {}
  };

  const openNativeBrowserLogin = async (platform, url) => {
    setNativeBusy(true);
    if (data.sites.some((s) => s.key === platform)) setCookiePlatform(platform);
    try {
      const res = await fetch('/api/sessions/open-native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, url })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (!res.ok || json.ok === false) {
        showToast(`⚠️ ${json.error || 'No se pudo abrir la ventana nativa.'}`, 'error', 7000);
      } else {
        setFrame(null);
        showToast(`🖥️ Ventana nativa abierta en tu escritorio (${json.native?.browser || 'Navegador'}). Inicia sesión allí y luego pulsa «Ya inicié sesión → Verificar».`, 'success', 7500);
      }
    } catch (e) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setNativeBusy(false);
    }
  };

  const finishNativeBrowserLogin = async (platform) => {
    setNativeBusy(true);
    showToast(`Cerrando ventana nativa y verificando cookies guardadas de ${platform}…`, 'info', 4500);
    try {
      const res = await fetch('/api/sessions/finish-native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (res.ok && json.ok) {
        showToast(`✅ ¡Sesión de ${platform} verificada y guardada con éxito!`, 'success', 6000);
      } else {
        showToast(`❌ ${json.error || 'Aún no se detectó sesión iniciada. Asegúrate de completar el login antes de verificar.'}`, 'error', 7000);
      }
    } catch (e) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setNativeBusy(false);
    }
  };

  const handleImportCookies = async () => {
    if (!cookieText.trim()) {
      showToast('Pega primero tus cookies (JSON, cabecera Cookie: o valor de li_at).', 'error');
      return;
    }
    setImportingCookies(true);
    showToast(`Inyectando cookies y verificando acceso real en ${cookiePlatform}…`, 'info', 4500);
    try {
      const site = data.sites.find((s) => s.key === cookiePlatform);
      const res = await fetch('/api/sessions/cookies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: cookiePlatform,
          cookies: cookieText,
          url: site?.url || ''
        })
      });
      const json = await res.json();
      if (json.status) setData(json.status);
      if (!res.ok || json.ok === false) {
        showToast(`❌ ${json.error || 'Las cookies no son válidas o han caducado.'}`, 'error', 7000);
      } else {
        setCookieText('');
        showToast(`✅ ¡Verificado! ${json.count} cookie(s) funcionan en ${cookiePlatform}.`, 'success', 5500);
      }
    } catch (e) {
      showToast(`Error importando cookies: ${e.message}`, 'error');
    } finally {
      setImportingCookies(false);
    }
  };

  const openCustom = () => {
    if (!customUrl) { showToast('Introduce la URL del portal.', 'error'); return; }
    openLogin(customName || 'custom', customUrl);
  };

  const wipe = async () => {
    if (!window.confirm('Esto borrará TODAS las sesiones guardadas (te desconectará de todos los portales). ¿Continuar?')) return;
    try {
      const res = await fetch('/api/sessions', { method: 'DELETE' });
      if (res.ok) { showToast('Sesiones borradas.', 'success'); refresh(); }
    } catch { showToast('No se pudieron borrar las sesiones.', 'error'); }
  };

  const fmt = (iso) => iso ? new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  const openPlatform = data.open?.platform;
  const isCustomOpen = !!openPlatform && !data.sites.some((s) => s.key === openPlatform);
  const browserName = data.browser?.name || 'Brave / Chromium';

  return (
    <div className="sessions-wrap">
      <div className="glass-panel sessions-intro">
        <ShieldCheck size={22} style={{ color: 'hsl(var(--accent))' }} />
        <div>
          <strong>Motor detectado: {browserName} · Verificación real de sesiones, Cookies y Correo Automático</strong>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            El sistema guarda tus cookies persistentes, <strong>omite automáticamente Glassdoor</strong> mientras no haya verificador de correo activo y resuelve códigos de seguridad de Greenhouse (8 caracteres), OTPs y enlaces mágicos al conectar tu Gmail de trabajo abajo.
          </p>
        </div>
      </div>

      {/* AUTO-VERIFICADOR DE CORREO (GREENHOUSE 8-CHAR, OTPs Y ENLACES MÁGICOS) */}
      <div className="glass-panel" style={{ border: emailCfg.enabled ? '1px solid rgba(16,185,129,0.45)' : '1px solid rgba(245,158,11,0.35)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <div className="side-title" style={{ margin: 0 }}>
            <Sparkles size={18} style={{ color: 'hsl(var(--accent))' }} />
            <span>Auto-lector automático de códigos Gmail ({emailCfg.email || 'sin correo aún'})</span>
          </div>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 99,
              background: emailCfg.enabled ? 'var(--ae-success-soft)' : 'var(--ae-warning-soft)',
              color: emailCfg.enabled ? 'var(--ae-success)' : 'var(--ae-warning)'
            }}
          >
            {emailCfg.enabled ? '● Activo · lee códigos y enlaces solo' : '○ Falta tu contraseña de aplicación (16 letras)'}
          </span>
        </div>

        <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
          <strong>En 3 pasos fáciles:</strong> 1) Entra en{' '}
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" style={{ color: 'var(--ae-accent)', fontWeight: 600 }}>
            myaccount.google.com/apppasswords
          </a>{' '}
          con tu Gmail para empleos · 2) Crea una <em>Contraseña de aplicación</em> (16 letras) · 3) Pégala abajo y pulsa Guardar. Así el robot confirma los códigos de <strong>Greenhouse</strong>, <strong>Glassdoor</strong> y enlaces mágicos automáticamente (se guarda 100% en tu PC).
        </p>

        <form onSubmit={handleSaveEmailVerifier} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            <input
              type="email"
              className="form-input"
              value={emailCfg.email}
              onChange={(e) => setEmailCfg({ ...emailCfg, email: e.target.value })}
              placeholder="tu.correo.empleos@gmail.com"
            />
            <input
              type="password"
              className="form-input"
              value={emailCfg.appPassword}
              onChange={(e) => setEmailCfg({ ...emailCfg, appPassword: e.target.value })}
              placeholder={
                emailCfg.hasPassword
                  ? `Guardada (${emailCfg.appPasswordMasked}) — pega otra para cambiar`
                  : 'Contraseña de aplicación Google (ej: abcd efgh ijkl mnop)'
              }
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'hsl(var(--text-secondary))', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={!!emailCfg.syncProfileEmail}
                onChange={(e) => setEmailCfg({ ...emailCfg, syncProfileEmail: e.target.checked })}
              />
              <span>Usar también <strong>{emailCfg.email}</strong> como email en mis formularios y CV para que los códigos lleguen aquí</span>
            </label>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" disabled={testingEmail} onClick={handleTestEmailVerifier} className="btn-secondary">
                <RefreshCw size={14} /> {testingEmail ? 'Probando IMAP…' : '🔌 Probar conexión Gmail'}
              </button>
              <button type="submit" disabled={savingEmail} className="btn-primary">
                <Save size={14} /> {savingEmail ? 'Guardando…' : '💾 Guardar y Activar Auto-Verificador'}
              </button>
            </div>
          </div>
          {emailCfg.lastStatus && (
            <div className="muted-sm" style={{ color: '#34d399' }}>Estado: {emailCfg.lastStatus}</div>
          )}
        </form>
      </div>

      {/* BANNER DE VENTANA NATIVA REAL ABIERTA EN WINDOWS */}
      {data.nativeOpen && (
        <div
          className="glass-panel"
          style={{
            border: '1.5px solid #10b981',
            background: 'rgba(16, 185, 129, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12
          }}
        >
          <div>
            <strong style={{ color: '#34d399', fontSize: 14 }}>
              🖥️ Ventana real de {data.nativeOpen.browser} abierta para {data.nativeOpen.label} (sin bloqueo Cloudflare)
            </strong>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              1) Completa tu login normalmente en la ventana que se abrió en Windows · 2) Cuando ya estés dentro de tu cuenta, pulsa el botón verde de la derecha para guardar y verificar tu sesión:
            </p>
          </div>
          <button
            type="button"
            disabled={nativeBusy}
            onClick={() => finishNativeBrowserLogin(data.nativeOpen.platform)}
            className="btn-primary"
          >
            <CheckCircle size={15} /> {nativeBusy ? 'Verificando sesión…' : '✅ Ya inicié sesión → Cerrar ventana y Guardar'}
          </button>
        </div>
      )}

      {/* VISOR INTERACTIVO INTEGRADO DENTRO DE LA PÁGINA (FUNCIONA EN MULLVAD SIN CHROME EXTERNO) */}
      {data.open && (
        <div className="glass-panel" style={{ border: '1px solid hsl(var(--accent))', padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Monitor size={18} style={{ color: 'hsl(var(--accent))' }} />
              <strong>Sesión en vivo: {openPlatform}</strong>
              <span className="muted-sm">({frame?.url || data.open?.url})</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={fetchFrame} className="btn-secondary" title="Refrescar imagen"><RefreshCw size={14} /></button>
              <button disabled={savingKey === openPlatform} onClick={() => saveLogin(openPlatform)} className="btn-primary">
                <Save size={15} /> {savingKey === openPlatform ? 'Verificando login…' : 'Verificar y Guardar sesión'}
              </button>
              <button onClick={closeLogin} className="btn-secondary"><X size={15} /> Cerrar</button>
            </div>
          </div>

          {/* 1. Barra de Enlace Mágico / Link de verificación por correo */}
          <form onSubmit={handleOpenMagicLink} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            <input
              type="text"
              className="form-input"
              style={{ flex: '1 1 280px' }}
              placeholder="🔗 ¿Te enviaron un link de verificación al correo? Copia y pega aquí la URL (https://…)…"
              value={magicLinkUrl}
              onChange={(e) => setMagicLinkUrl(e.target.value)}
            />
            <button type="submit" className="btn-secondary">
              <Globe size={14} /> Abrir link en esta sesión
            </button>
          </form>

          {/* 2. Barra de Código de Verificación (OTP) / Email / Contraseña */}
          <form onSubmit={handleSendText} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            <input
              type="text"
              className="form-input"
              style={{ flex: '1 1 260px' }}
              placeholder="🔢 Pega aquí el código de verificación del correo (incluso de 6 casillas), tu email o contraseña…"
              value={typeText}
              onChange={(e) => setTypeText(e.target.value)}
            />
            <button type="submit" className="btn-primary"><Send size={14} /> Escribir / Rellenar código</button>
            <button type="button" className="btn-primary" onClick={handleSendOtpSubmit} title="Rellena el código y pulsa Enter automáticamente">
              Código + Enter ↵
            </button>
            <button type="button" className="btn-secondary" onClick={() => sendInput({ kind: 'key', key: 'Tab' })}>Tab ⇥</button>
            <button type="button" className="btn-secondary" onClick={() => sendInput({ kind: 'key', key: 'Enter' })}>Enter ↵</button>
            <button type="button" className="btn-secondary" onClick={() => sendInput({ kind: 'key', key: 'Backspace' })}>⌫</button>
            <button type="button" className="btn-secondary" onClick={() => sendInput({ kind: 'scroll', deltaY: 320 })}>Bajar ↓</button>
            <button type="button" className="btn-secondary" onClick={() => sendInput({ kind: 'scroll', deltaY: -320 })}>Subir ↑</button>
          </form>

          {/* 3. Barra de Subida de CV y Autocompletado de Perfil con IA */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, padding: '8px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <span className="muted-sm" style={{ fontWeight: 600 }}>¿El portal pide rellenar tu perfil o subir tu CV?</span>
            <button
              type="button"
              disabled={autoFilling}
              onClick={handleAutoFillProfile}
              className="btn-primary"
              title="Rellena automáticamente todos los campos de esta pantalla con tus datos + IA y adjunta tu CV Base en PDF"
            >
              <Sparkles size={14} /> {autoFilling ? 'Rellenando con IA…' : '🤖 Rellenar todo con IA + Subir mi CV'}
            </button>
            <button
              type="button"
              disabled={uploadingCv}
              onClick={handleUploadGeneratedCv}
              className="btn-secondary"
              title="Genera un PDF limpio desde Ajustes → Mi CV Base y lo inyecta en el campo de archivo del portal"
            >
              <FileText size={14} /> {uploadingCv ? 'Subiendo…' : '📄 Inyectar mi CV Base (PDF)'}
            </button>
            <button
              type="button"
              disabled={uploadingCv}
              onClick={() => localFileInputRef.current?.click()}
              className="btn-secondary"
              title="Elige un archivo PDF o DOCX de tu ordenador para inyectarlo en el portal"
            >
              <Upload size={14} /> 📁 Subir PDF desde mi PC
            </button>
            <input
              ref={localFileInputRef}
              type="file"
              accept=".pdf,.doc,.docx"
              style={{ display: 'none' }}
              onChange={handleUploadLocalFile}
            />
          </div>

          {(frame?.isChallenge || frame?.hasTurnstile) && (
            <div
              role="alert"
              style={{
                marginBottom: 10,
                padding: '12px 14px',
                borderRadius: 8,
                background: 'rgba(245, 158, 11, 0.14)',
                border: '1px solid rgba(245, 158, 11, 0.55)',
                fontSize: 12.5,
                lineHeight: 1.45,
                color: '#fde68a'
              }}
            >
              <strong>🛡️ ¿Por qué sale «La verificación falló» de Cloudflare en {openPlatform}?</strong>
              <p style={{ margin: '4px 0 8px', color: 'hsl(var(--text-primary))' }}>
                Cloudflare Turnstile detecta que este visor integrado está controlado por Playwright y <strong>rechaza siempre el formulario aunque escribas bien tu contraseña</strong>. Para entrar sin ese error tienes dos formas directas:
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <button
                  type="button"
                  disabled={nativeBusy}
                  onClick={() => openNativeBrowserLogin(openPlatform, frame?.url || data.open?.url)}
                  className="btn-primary"
                  style={{ padding: '7px 12px', fontSize: 12 }}
                >
                  <Monitor size={13} /> 🖥️ Abrir en ventana real de {browserName} (Recomendado · sin Playwright)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (data.sites.some((s) => s.key === openPlatform)) setCookiePlatform(openPlatform);
                    cookieBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  className="btn-secondary"
                  style={{ padding: '7px 12px', fontSize: 12 }}
                >
                  <Cookie size={13} /> 🍪 O pegar cookies desde mi navegador habitual
                </button>
                <button
                  type="button"
                  onClick={closeLogin}
                  className="btn-secondary"
                  style={{ padding: '7px 12px', fontSize: 12 }}
                >
                  <X size={13} /> Cerrar visor
                </button>
              </div>
            </div>
          )}

          {frame?.img ? (
            <div
              tabIndex={0}
              onKeyDown={handleViewerKeyDown}
              onPaste={handleViewerPaste}
              title="Haz clic aquí para enfocar: puedes teclear o pulsar Ctrl+V directamente sobre la imagen"
              style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.12)', background: '#000', cursor: 'crosshair', outline: 'none' }}
            >
              <img
                ref={imgRef}
                src={frame.img}
                alt={`Login ${openPlatform}`}
                onClick={handleImageClick}
                style={{ width: '100%', height: 'auto', display: 'block' }}
              />
            </div>
          ) : (
            <p className="muted">Cargando pantalla interactiva de {openPlatform}…</p>
          )}
        </div>
      )}

      {/* IMPORTADOR DIRECTO DE COOKIES DESDE BRAVE / MULLVAD */}
      <div className="glass-panel" ref={cookieBoxRef}>
        <div className="side-title"><Cookie size={18} style={{ color: 'hsl(var(--accent))' }} /> Importar y Verificar Cookies de mi navegador (Brave o Mullvad)</div>
        <p className="muted" style={{ marginTop: 0, marginBottom: 10, fontSize: 13 }}>
          Pega aquí las cookies de tu sesión abierta (JSON de <em>Cookie-Editor</em>, cabecera <code>Cookie: clave=valor; ...</code> de F12 → Red, o el valor de <code>li_at</code> para LinkedIn). El robot las inyectará y <strong>comprobará en vivo que el portal te reconoce como logueado</strong>:
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select
              className="form-input"
              style={{ maxWidth: 260 }}
              value={cookiePlatform}
              onChange={(e) => setCookiePlatform(e.target.value)}
            >
              {data.sites.map((s) => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleImportCookies}
              disabled={importingCookies}
              className="btn-primary"
            >
              <Cookie size={15} /> {importingCookies ? 'Verificando cookies…' : 'Inyectar y Verificar Cookies'}
            </button>
          </div>
          <textarea
            className="form-input"
            rows={3}
            placeholder={'Pega aquí el JSON de cookies ([{ "name": "li_at", "value": "..." }]), la cabecera "Cookie: ..." o el valor de tu cookie de sesión…'}
            value={cookieText}
            onChange={(e) => setCookieText(e.target.value)}
          />
        </div>
      </div>

      <div className="glass-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          <div className="side-title" style={{ margin: 0 }}>
            <KeyRound size={18} style={{ color: 'hsl(var(--accent))' }} /> Portales con cuenta de candidato
          </div>
          <button
            type="button"
            onClick={verifyAllSessions}
            disabled={verifyingAll}
            className="btn-secondary"
            style={{ fontSize: 12, padding: '6px 12px' }}
          >
            <RefreshCw size={13} /> {verifyingAll ? 'Comprobando todas…' : '🔍 Verificar todas las guardadas'}
          </button>
        </div>

        <div className="sessions-list">
          {data.sites.map((s) => {
            const isOpen = openPlatform === s.key;
            const isVerifying = verifyingKey === s.key;
            const isSaving = savingKey === s.key;
            return (
              <div key={s.key} className={`session-row ${isOpen ? 'open' : ''}`}>
                <div className="session-info">
                  <span className="session-label">{s.label}</span>
                  <span className="session-status">
                    {isOpen ? (
                      <span className="dot-live">● Pantalla interactiva abierta arriba</span>
                    ) : s.lastLogin && s.verified ? (
                      <span style={{ color: '#10b981', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <CheckCircle size={13} /> Verificada activa ({s.cookieCount || 1} cookies) · {fmt(s.verifiedAt || s.lastLogin)}
                      </span>
                    ) : s.lastLogin && !s.verified ? (
                      <span style={{ color: '#f59e0b', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <AlertTriangle size={13} /> Guardada sin verificar ({fmt(s.lastLogin)}) — pulsa «Comprobar»
                      </span>
                    ) : s.lastError ? (
                      <span style={{ color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <AlertTriangle size={13} /> {s.lastError}
                      </span>
                    ) : (
                      'Sin sesión guardada'
                    )}
                  </span>
                </div>
                <div className="session-actions">
                  <a href={s.url} target="_blank" rel="noreferrer" className="btn-secondary session-mini" title="Abrir web en pestaña nueva"><ExternalLink size={14} /></a>
                  <button
                    disabled={isVerifying}
                    onClick={() => verifyOne(s.key)}
                    className="btn-secondary session-btn"
                    title="Comprobar si el navegador recuerda tu sesión en este portal"
                  >
                    <RefreshCw size={14} /> {isVerifying ? 'Comprobando…' : 'Comprobar'}
                  </button>
                  <button
                    disabled={nativeBusy}
                    onClick={() => openNativeBrowserLogin(s.key, s.url)}
                    className="btn-secondary session-btn"
                    title="Abre una ventana normal de tu navegador (sin Playwright) para portales con Cloudflare como Web3.career, Indeed o WeWorkRemotely"
                  >
                    <Monitor size={14} /> Ventana real
                  </button>
                  <button disabled={openingKey === s.key} onClick={() => openLogin(s.key, s.url)} className="btn-secondary session-btn">
                    <LogIn size={15} /> {openingKey === s.key ? 'Cargando…' : (s.lastLogin && s.verified ? 'Re-entrar' : 'Iniciar sesión')}
                  </button>
                  {isOpen && (
                    <button disabled={isSaving} onClick={() => saveLogin(s.key)} className="btn-primary session-btn">
                      <Save size={15} /> {isSaving ? 'Verificando…' : 'Verificar y Guardar'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="glass-panel">
        <div className="side-title"><Globe size={18} style={{ color: 'hsl(var(--accent))' }} /> Portal personalizado</div>
        <div className="custom-login">
          <input className="form-input" placeholder="Nombre (ej: Taleo, Workday, Greenhouse…)" value={customName} onChange={(e) => setCustomName(e.target.value)} />
          <input className="form-input" placeholder="https://portal-de-empleo.com/login" value={customUrl} onChange={(e) => setCustomUrl(e.target.value)} />
          <button onClick={openCustom} className="btn-primary"><LogIn size={15} /> Abrir visor aquí</button>
        </div>
        {isCustomOpen && (
          <div className="session-row open" style={{ marginTop: '12px' }}>
            <div className="session-info">
              <span className="session-label">{openPlatform}</span>
              <span className="session-status"><span className="dot-live">● Abierta arriba</span> — cuando termines de entrar, verifica y guarda la sesión</span>
            </div>
            <div className="session-actions">
              <button disabled={savingKey === openPlatform} onClick={() => saveLogin(openPlatform)} className="btn-primary session-btn">
                <Save size={15} /> {savingKey === openPlatform ? 'Verificando…' : 'Verificar y Guardar'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="sessions-footer">
        {data.open && <button onClick={closeLogin} className="btn-secondary"><X size={15} /> Cerrar visor de login</button>}
        <button onClick={wipe} className="btn-secondary danger"><Trash2 size={15} /> Borrar todas las sesiones</button>
      </div>
    </div>
  );
}
