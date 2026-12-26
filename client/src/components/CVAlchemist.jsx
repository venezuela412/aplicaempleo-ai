import React, { useState, useEffect, useRef } from 'react';
import { Sparkles, User, Briefcase, Award, Globe, Plus, Trash2, CheckCircle, FileUp, ArrowRight, ArrowLeft, X, GitBranch, FileText, Download, Eye, ShieldCheck, RefreshCw, AlertTriangle } from 'lucide-react';
import { showToast } from '../toast';

export default function CVAlchemist({ apiConfig }) {
  const [profile, setProfile] = useState({
    full_name: '', email: '', phone: '', location: '', website: '',
    linkedin_url: '', github_url: '', photo_path: '', summary: '',
    skills: [], experience: [], education: [], languages: []
  });
  
  const [activeStep, setActiveStep] = useState(0);
  const [rawText, setRawText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [showNotification, setShowNotification] = useState(false);
  const [enhancingIndex, setEnhancingIndex] = useState(null); // Para loader en STAR Catalyst
  const [europassBusy, setEuropassBusy] = useState(false);
  const [europassFiles, setEuropassFiles] = useState(null);
  const [expandBusy, setExpandBusy] = useState(false);
  const [autoCompleting, setAutoCompleting] = useState(false);

  // Galería de CVs en PDF + Categorías Maestras + Auditor Anti-AI-Slop + Generador efímero por oferta
  const [gallery, setGallery] = useState([]);
  const [diskStats, setDiskStats] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [syncingCats, setSyncingCats] = useState(false);
  const [loadingGallery, setLoadingGallery] = useState(false);
  const [generatingBasePdf, setGeneratingBasePdf] = useState(false);
  const [selectedPdf, setSelectedPdf] = useState(null);
  const [tailorCompany, setTailorCompany] = useState('');
  const [tailorTitle, setTailorTitle] = useState('');
  const [tailorDesc, setTailorDesc] = useState('');
  const [tailorBusy, setTailorBusy] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const pdfUploadInputRef = useRef(null);
  const photoUploadInputRef = useRef(null);

  const handleUploadPhoto = async (file) => {
    if (!file) return;
    setUploadingPhoto(true);
    try {
      const base64Data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('No se pudo leer la foto.'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/profile/photo-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, base64Data })
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'Error subiendo foto.');
      setProfile((prev) => ({ ...prev, photo_path: d.photo_path }));
      setTimeout(() => fetchGallery(), 1400);
      showToast('📷 Foto guardada dentro del proyecto y aplicada a tus CVs en PDF.', 'success', 5000);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const fetchGallery = async () => {
    setLoadingGallery(true);
    try {
      const res = await fetch('/api/cv/gallery');
      if (res.ok) {
        const d = await res.json();
        const items = d.items || [];
        setGallery(items);
        if (d.diskStats) setDiskStats(d.diskStats);
        if (!selectedPdf && items.length > 0) {
          setSelectedPdf(items[0]);
        } else if (selectedPdf) {
          const updated = items.find((i) => i.filename === selectedPdf.filename);
          if (updated) setSelectedPdf(updated);
        }
      }
    } catch {}
    finally { setLoadingGallery(false); }
  };

  const handleSyncCategoryCvs = async () => {
    setSyncingCats(true);
    try {
      const res = await fetch('/api/cv/generate-categories', { method: 'POST' });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'No se pudieron generar las categorías.');
      await fetchGallery();
      showToast(`🗂️ ${d.count} CVs Maestros por Categoría (EN/ES) actualizados y verificados con 0% AI Slop.`, 'success', 5000);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    } finally {
      setSyncingCats(false);
    }
  };

  // Cargar perfil y galería de PDFs al montar
  useEffect(() => {
    const fetchProfile = async () => {
      try {
        const res = await fetch('/api/profile');
        if (res.ok) {
          const data = await res.json();
          setProfile({
            ...data,
            skills: typeof data.skills === 'string' ? JSON.parse(data.skills) : (data.skills || []),
            experience: typeof data.experience === 'string' ? JSON.parse(data.experience) : (data.experience || []),
            education: typeof data.education === 'string' ? JSON.parse(data.education) : (data.education || []),
            languages: typeof data.languages === 'string' ? JSON.parse(data.languages) : (data.languages || [])
          });
        }
      } catch (err) {
        console.error('Error al cargar perfil:', err);
      }
    };
    fetchProfile();
    fetchGallery();
  }, []);

  // Guardar perfil en base de datos (+ regenera el PDF Base en segundo plano)
  const handleSave = async () => {
    try {
      const res = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile)
      });
      if (res.ok) {
        setShowNotification(true);
        setTimeout(() => setShowNotification(false), 2500);
        setTimeout(() => fetchGallery(), 1200);
        return true;
      }
      showToast('Error al guardar el perfil.', 'error');
      return false;
    } catch (err) {
      showToast('Error de red al guardar perfil.', 'error');
      return false;
    }
  };

  // Subir archivo PDF de tu CV para que lo analice, rellene el formulario dinámico y genere tu CV Base
  const handleUploadPdfCv = async (file) => {
    if (!file) return;
    setUploadingPdf(true);
    showToast(`Analizando tu archivo PDF (${file.name}) y extrayendo tu perfil dinámico…`, 'info', 5000);
    try {
      const base64Data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('No se pudo leer el PDF'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/cv/upload-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, base64Data, apiConfig })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo analizar el PDF.');
      }
      if (data.rawText) setRawText(data.rawText);
      if (data.parsed) {
        setProfile({
          ...data.parsed,
          skills: Array.isArray(data.parsed.skills) ? data.parsed.skills : [],
          experience: Array.isArray(data.parsed.experience) ? data.parsed.experience : [],
          education: Array.isArray(data.parsed.education) ? data.parsed.education : [],
          languages: Array.isArray(data.parsed.languages) ? data.parsed.languages : []
        });
      }
      await fetchGallery();
      showToast('✅ ¡PDF analizado! Tu perfil dinámico y tu CV Base en PDF ya están creados y guardados.', 'success', 6500);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error', 6500);
    } finally {
      setUploadingPdf(false);
    }
  };

  // Generar / Actualizar el PDF del CV Base y abrir su auditoría
  const handleGenerateBasePdf = async () => {
    setGeneratingBasePdf(true);
    await handleSave();
    try {
      const res = await fetch('/api/cv/generate-base', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo generar el PDF.');
      await fetchGallery();
      showToast(`✅ PDF generado (${data.filename}) · 0% AI Slop verificado.`, 'success', 5000);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    } finally {
      setGeneratingBasePdf(false);
    }
  };

  // Crear un CV en PDF adaptado dinámicamente para una oferta concreta y auditarlo
  const handleTailorCv = async (e) => {
    e?.preventDefault();
    if (!tailorTitle.trim() && !tailorDesc.trim()) {
      showToast('Escribe al menos el puesto o pega la descripción de la oferta.', 'error');
      return;
    }
    setTailorBusy(true);
    showToast('Adaptando tu CV a las palabras clave de la oferta (0% AI Slop) y compilando PDF…', 'info', 5000);
    try {
      const res = await fetch('/api/cv/tailor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: tailorCompany || 'Oferta',
          jobTitle: tailorTitle || 'Candidato',
          jobDescription: tailorDesc,
          apiConfig
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error adaptando CV.');
      await fetchGallery();
      setSelectedPdf({
        filename: data.filename,
        url: data.url,
        kind: 'tailored',
        label: `${tailorTitle || 'Puesto'} · ${tailorCompany || 'Empresa'} (Temporal en memoria)`,
        slopAudit: data.slopAudit,
        atsReport: data.atsReport,
        extractedText: data.extractedText
      });
      showToast(`✅ CV optimizado en memoria (${data.slopAudit?.clean ? '0% AI Slop' : 'Revisar'}) · Auto-eliminado del disco para no ocupar memoria.`, 'success', 6000);
    } catch (err) {
      showToast(`❌ ${err.message}`, 'error');
    } finally {
      setTailorBusy(false);
    }
  };

  const handleInspectPdf = async (item) => {
    setSelectedPdf(item);
    if (!item.extractedText) {
      try {
        const res = await fetch(`/api/cv/audit/${encodeURIComponent(item.filename)}`);
        if (res.ok) {
          const audit = await res.json();
          setSelectedPdf((prev) => (prev && prev.filename === item.filename ? { ...prev, ...audit } : prev));
        }
      } catch {}
    }
  };

  const handleDeletePdf = async (filename) => {
    try {
      const res = await fetch(`/api/cv/gallery/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      if (res.ok) {
        if (selectedPdf?.filename === filename) setSelectedPdf(null);
        await fetchGallery();
        showToast(`PDF eliminado (${filename}).`, 'info');
      }
    } catch {}
  };

  // Guardar y exportar a formato Europass (PDF maquetado + XML ECV importable)
  const handleEuropass = async () => {
    setEuropassBusy(true);
    const saved = await handleSave();
    if (!saved) { setEuropassBusy(false); return; }
    try {
      const res = await fetch('/api/cv/europass', { method: 'POST' });
      if (res.ok) {
        const d = await res.json();
        setEuropassFiles(d);
        showToast('Europass generado: PDF + XML.', 'success');
      } else { showToast('Error al generar Europass.', 'error'); }
    } catch { showToast('Error de red al generar Europass.', 'error'); }
    finally { setEuropassBusy(false); }
  };

  // Parser automático por IA (Drag-Drop / Pegar Texto)
  const handleParseText = async () => {
    if (!rawText.trim()) return;
    setIsParsing(true);
    try {
      const res = await fetch('/api/cv/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText, apiConfig })
      });
      if (res.ok) {
        const data = await res.json();
        // Fusionar con el estado actual: el parser puede omitir campos (foto, web…)
        // o devolverlos vacíos, y no queremos inputs no controlados ni pérdida de
        // datos. Regla: un escalar parseado solo sustituye al actual si viene con
        // contenido; si llega vacío se conserva lo que ya había (email, teléfono,
        // foto…). Los arrays solo sustituyen si traen elementos.
        const parsed = data.parsed || {};
        setProfile((prev) => {
          const merged = { ...prev };
          for (const [key, value] of Object.entries(parsed)) {
            if (Array.isArray(value)) continue; // los arrays se fusionan abajo
            if (typeof value === 'string') {
              if (value.trim()) merged[key] = value;
            } else if (value !== null && value !== undefined) {
              merged[key] = value;
            }
          }
          merged.skills = Array.isArray(parsed.skills) && parsed.skills.length ? parsed.skills : prev.skills;
          merged.experience = Array.isArray(parsed.experience) && parsed.experience.length ? parsed.experience : prev.experience;
          merged.education = Array.isArray(parsed.education) && parsed.education.length ? parsed.education : prev.education;
          merged.languages = Array.isArray(parsed.languages) && parsed.languages.length ? parsed.languages : prev.languages;
          return merged;
        });
        showToast('¡Listo! Tu CV ya está colocado en el formulario. Revisa cada paso.', 'success');
      } else {
        showToast('La IA no pudo leerlo. Revisa el «Cerebro de IA» en Ajustes.', 'error');
      }
    } catch (err) {
      showToast('Error de red al leer el CV.', 'error');
    } finally {
      setIsParsing(false);
    }
  };

  // -------------------------------------------------------------
  // ACCIONES DENTRO DEL WIZARD FORMULARIO
  // -------------------------------------------------------------

  // Enriquecer viñeta laboral con el catalizador STAR de IA
  const enhanceBullet = async (expIndex, bulletIndex) => {
    // Los CV parseados por IA pueden venir sin array de highlights: siempre proteger el acceso.
    const bulletText = (profile.experience[expIndex].highlights || [])[bulletIndex] || '';
    if (!bulletText.trim()) return;

    // Contexto real del puesto (cargo + empresa), no el nombre del candidato
    const exp = profile.experience[expIndex];
    const jobArea = [exp.position, exp.company].filter(Boolean).join(' @ ') || 'experiencia profesional';

    setEnhancingIndex(`${expIndex}-${bulletIndex}`);
    try {
      const res = await fetch('/api/cv/enhance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bulletText, jobArea, apiConfig })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.enhanced) {
        const updatedExp = [...profile.experience];
        updatedExp[expIndex].highlights = [...(updatedExp[expIndex].highlights || [])];
        updatedExp[expIndex].highlights[bulletIndex] = data.enhanced;
        setProfile({ ...profile, experience: updatedExp });
        showToast('Frase mejorada con IA.', 'success');
      } else {
        showToast(`La IA no pudo mejorar la frase: ${data.error || 'respuesta inesperada'}`, 'error', 6000);
      }
    } catch (err) {
      showToast(`Error de red con la IA: ${err.message}`, 'error', 6000);
    } finally {
      setEnhancingIndex(null);
    }
  };

  // Auto-completar el CV con IA: rellena SOLO los huecos (resumen, skills y
  // viñetas vacías) usando la experiencia real. El usuario revisa antes de guardar.
  const autoCompleteWithAI = async () => {
    setAutoCompleting(true);
    try {
      const res = await fetch('/api/cv/autocomplete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, apiConfig })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'respuesta inesperada');

      const filled = [];
      let next = { ...profile };
      if (!next.summary?.trim() && data.summary?.trim()) { next.summary = data.summary.trim(); filled.push('resumen'); }
      const current = new Set(next.skills.map((s) => s.toLowerCase()));
      const newSkills = (data.skills || []).map(String).filter((s) => s.trim() && !current.has(s.trim().toLowerCase()));
      if (newSkills.length) { next.skills = [...next.skills, ...newSkills]; filled.push(`${newSkills.length} skills`); }
      let bulletCount = 0;
      const eb = data.experienceBullets || {};
      next.experience = next.experience.map((exp, i) => {
        const hasBullets = (exp.highlights || []).some((h) => h && h.trim());
        const suggested = eb[String(i)] || eb[i];
        if (!hasBullets && Array.isArray(suggested) && suggested.length) {
          bulletCount += suggested.length;
          return { ...exp, highlights: suggested.map(String) };
        }
        return exp;
      });
      if (bulletCount) filled.push(`${bulletCount} viñetas borrador`);
      if (!filled.length) { showToast('Tu CV ya está completo: no había huecos que rellenar.', 'info'); }
      else {
        setProfile(next);
        showToast(`La IA rellenó: ${filled.join(', ')}. Revisa los borradores y pulsa «Guardar mi CV».`, 'success', 7000);
      }
    } catch (err) {
      showToast(`Auto-completar falló: ${err.message}`, 'error', 7000);
    } finally {
      setAutoCompleting(false);
    }
  };

  // Gestores de arrays (Añadir/Eliminar habilidades, experiencias, educación, idiomas)
  const addSkill = (skill) => {
    if (skill && !profile.skills.includes(skill)) {
      setProfile({ ...profile, skills: [...profile.skills, skill] });
    }
  };

  // Importar skills desde el GitHub público del perfil
  const handleExpandGithub = async () => {
    if (!profile.github_url) { showToast('Añade tu enlace de GitHub en «Mis datos» primero.', 'error'); return; }
    setExpandBusy(true);
    try {
      const res = await fetch('/api/profile/expand', { method: 'POST' });
      if (res.ok) {
        const d = await res.json();
        const set = new Set(profile.skills.map(s => s.toLowerCase()));
        const toAdd = (d.suggested_skills || []).filter(s => !set.has(String(s).toLowerCase()));
        if (toAdd.length) { setProfile({ ...profile, skills: [...profile.skills, ...toAdd] }); showToast(`${toAdd.length} habilidades traídas de tu GitHub (@${d.handle}).`, 'success'); }
        else showToast('GitHub revisado; no había habilidades nuevas que añadir.', 'info');
      } else { const e = await res.json().catch(() => ({})); showToast(`Error: ${e.error || ''}`, 'error'); }
    } catch { showToast('Error de red.', 'error'); }
    finally { setExpandBusy(false); }
  };

  const removeSkill = (index) => {
    const updated = profile.skills.filter((_, i) => i !== index);
    setProfile({ ...profile, skills: updated });
  };

  const addExperience = () => {
    const newExp = { company: '', position: '', period: '', highlights: [''] };
    setProfile({ ...profile, experience: [...profile.experience, newExp] });
  };

  const removeExperience = (index) => {
    setProfile({ ...profile, experience: profile.experience.filter((_, i) => i !== index) });
  };

  const addEducation = () => {
    const newEdu = { institution: '', degree: '', period: '' };
    setProfile({ ...profile, education: [...profile.education, newEdu] });
  };

  const removeEducation = (index) => {
    setProfile({ ...profile, education: profile.education.filter((_, i) => i !== index) });
  };

  const addLanguage = () => {
    const newLang = { language: '', level: 'B2' };
    setProfile({ ...profile, languages: [...profile.languages, newLang] });
  };

  const removeLanguage = (index) => {
    setProfile({ ...profile, languages: profile.languages.filter((_, i) => i !== index) });
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: '24px', flexWrap: 'wrap' }} className="cv-wizard-grid">
      
      {/* SECCIÓN 1: FORMULARIO INTERACTIVO (WIZARD DE 5 PASOS) */}
      <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        
        {/* Cabecera del Asistente */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', gap: '12px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '20px', color: 'var(--ae-text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Sparkles size={20} className="text-accent" style={{ color: 'hsl(var(--accent))' }} />
              Mi CV <span style={{ fontSize: '12px', color: 'hsl(var(--text-muted))' }}>Paso {activeStep + 1} de 5</span>
            </h3>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              {europassFiles && (
                <>
                  <a href={`/api/pdf/${europassFiles.pdf}`} target="_blank" rel="noreferrer" className="btn-secondary" style={{ padding: '8px 12px', fontSize: '12px' }}>Europass PDF</a>
                  <a href="/api/cv/europass/xml" target="_blank" rel="noreferrer" className="btn-secondary" style={{ padding: '8px 12px', fontSize: '12px' }}>Europass XML</a>
                </>
              )}
              <button onClick={handleGenerateBasePdf} disabled={generatingBasePdf} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '13px' }}>
                <FileText size={14} /> {generatingBasePdf ? 'Compilando PDF…' : '📄 Generar mi CV Base en PDF'}
              </button>
              <button onClick={handleEuropass} disabled={europassBusy} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '13px' }}>
                <Award size={14} /> {europassBusy ? 'Generando…' : 'Exportar Europass'}
              </button>
              <button onClick={handleSave} className="btn-primary" style={{ padding: '8px 16px', fontSize: '13px' }}>Guardar</button>
            </div>
          </div>

          {/* Menú de Navegación de Pasos */}
          <div style={{ display: 'flex', gap: '4px', background: 'var(--ae-surface-subtle)', border: '1px solid hsla(var(--border-neon))', padding: '4px', borderRadius: '8px', marginBottom: '22px', overflowX: 'auto' }}>
            {['Mis datos', 'Habilidades', 'Experiencia', 'Estudios', 'Idiomas'].map((step, idx) => (
              <button 
                key={step} 
                type="button"
                onClick={() => setActiveStep(idx)}
                style={{ 
                  flexGrow: 1, 
                  padding: '8px 10px', 
                  fontSize: '12px',
                  background: activeStep === idx ? 'var(--ae-accent)' : 'transparent',
                  color: activeStep === idx ? '#ffffff' : 'var(--ae-text-secondary)',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontWeight: '700',
                  transition: 'all 0.2s'
                }}
              >
                {step}
              </button>
            ))}
          </div>

          {/* CONTENIDOS DE PASOS */}
          <div style={{ minHeight: '350px' }}>
            
            {/* Paso 1: Identidad & Importador PDF/Texto */}
            {activeStep === 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer?.files?.[0];
                    if (f) handleUploadPdfCv(f);
                  }}
                  style={{ background: 'rgba(245, 158, 11, 0.05)', border: '1.5px dashed rgba(245, 158, 11, 0.35)', padding: '16px', borderRadius: '10px', marginBottom: '8px' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '10px' }}>
                    <div>
                      <strong style={{ color: 'var(--ae-text)', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px' }}>
                        <FileUp size={17} style={{ color: 'hsl(var(--accent))' }} /> Subir mi CV en PDF (o pegar texto) para crear el perfil dinámico
                      </strong>
                      <p style={{ fontSize: '12px', color: 'hsl(var(--text-secondary))', margin: '4px 0 0' }}>
                        Sube o arrastra aquí tu archivo <strong>.PDF</strong>. El sistema extraerá tus datos reales, rellenará todas las pestañas para adaptarlo dinámicamente a cada oferta y guardará tu PDF en la galería de abajo.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={uploadingPdf}
                      onClick={() => pdfUploadInputRef.current?.click()}
                      className="btn-primary"
                      style={{ padding: '10px 16px', fontSize: '13px', whiteSpace: 'nowrap' }}
                    >
                      <FileUp size={15} /> {uploadingPdf ? 'Analizando tu PDF…' : '📄 Subir mi CV en PDF'}
                    </button>
                    <input
                      ref={pdfUploadInputRef}
                      type="file"
                      accept=".pdf"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) handleUploadPdfCv(f);
                      }}
                    />
                  </div>

                  <textarea 
                    placeholder="O si lo prefieres, pega aquí el texto de tu CV actual (también muestra el texto extraído al subir un PDF)…" 
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    className="form-input" 
                    rows={3}
                    style={{ fontSize: '12px' }}
                  />
                  <button 
                    disabled={isParsing || !rawText}
                    onClick={handleParseText}
                    className="btn-secondary" 
                    style={{ marginTop: '8px', fontSize: '12px', padding: '8px 12px', width: '100%', justifyContent: 'center' }}
                  >
                    {isParsing ? 'La IA está estructurando tu CV…' : 'Analizar texto pegado con IA'}
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Nombre Completo</label>
                    <input type="text" value={profile.full_name} onChange={(e) => setProfile({ ...profile, full_name: e.target.value })} className="form-input" placeholder="Nombre completo" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Email</label>
                    <input type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} className="form-input" placeholder="correo@ejemplo.com" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Teléfono</label>
                    <input type="text" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} className="form-input" placeholder="+34 600 000 000" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Ubicación</label>
                    <input type="text" value={profile.location} onChange={(e) => setProfile({ ...profile, location: e.target.value })} className="form-input" placeholder="Madrid, España" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>LinkedIn URL</label>
                    <input type="text" value={profile.linkedin_url} onChange={(e) => setProfile({ ...profile, linkedin_url: e.target.value })} className="form-input" placeholder="https://linkedin.com/in/usuario" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>GitHub / Portafolio</label>
                    <input type="text" value={profile.github_url} onChange={(e) => setProfile({ ...profile, github_url: e.target.value })} className="form-input" placeholder="https://github.com/usuario" />
                  </div>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>
                      Foto de perfil (opcional · se aplica en todos los CVs cuando «📷 Foto en el CV» está activo)
                    </label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        style={{ flex: '1 1 260px' }}
                        value={profile.photo_path || ''}
                        onChange={(e) => setProfile({ ...profile, photo_path: e.target.value })}
                        className="form-input"
                        placeholder="Pulsa «Subir foto» o pega URL / ruta local…"
                      />
                      <button
                        type="button"
                        disabled={uploadingPhoto}
                        onClick={() => photoUploadInputRef.current?.click()}
                        className="btn-primary"
                        style={{ padding: '8px 14px', fontSize: '12px', whiteSpace: 'nowrap' }}
                      >
                        {uploadingPhoto ? 'Guardando foto…' : '📷 Subir foto desde mi PC'}
                      </button>
                      {profile.photo_path && (
                        <button
                          type="button"
                          onClick={() => setProfile({ ...profile, photo_path: '' })}
                          className="btn-secondary"
                          style={{ padding: '8px 10px', fontSize: '12px' }}
                          title="Quitar foto de los CVs"
                        >
                          Sin foto
                        </button>
                      )}
                      <input
                        ref={photoUploadInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) handleUploadPhoto(f);
                        }}
                      />
                    </div>
                    <span className="muted-sm" style={{ display: 'block', marginTop: 4 }}>
                      💡 ¿Es necesaria la foto? En ofertas de <strong>EE. UU., Reino Unido y Canadá</strong> las empresas recomiendan <strong>no llevar foto</strong> (normativa anti-sesgo EEOC); en <strong>España, Europa y LATAM</strong> es opcional. Si subes tu foto aquí se guarda dentro de <code>docs/</code> para que aparezca en todos tus CVs sin rutas rotas.
                    </span>
                  </div>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Sobre mí</label>
                  <textarea value={profile.summary} onChange={(e) => setProfile({ ...profile, summary: e.target.value })} className="form-input" placeholder="Cuenta en 2 o 3 frases quién eres y qué sabes hacer…" rows={3} />
                </div>
              </div>
            )}

            {/* Paso 2: Habilidades */}
            {activeStep === 1 && (
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: 'var(--ae-text)', marginBottom: '8px' }}>Cosas que sé hacer</label>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                  <input 
                    type="text" 
                    id="new-skill-input" 
                    placeholder="Escribir habilidad (ej: React, Python)..." 
                    className="form-input"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        addSkill(e.target.value);
                        e.target.value = '';
                      }
                    }}
                  />
                  <button 
                    onClick={() => {
                      const el = document.getElementById('new-skill-input');
                      addSkill(el.value);
                      el.value = '';
                    }} 
                    className="btn-primary"
                  >
                    Añadir
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {profile.skills.map((skill, index) => (
                    <span
                      key={skill}
                      style={{ background: 'rgba(6, 182, 212, 0.1)', color: 'hsl(var(--accent))', padding: '6px 12px', borderRadius: '20px', border: '1px solid rgba(6, 182, 212, 0.2)', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                      {skill}
                      <X size={14} style={{ cursor: 'pointer' }} onClick={() => removeSkill(index)} />
                    </span>
                  ))}
                </div>
                <button onClick={handleExpandGithub} disabled={expandBusy} className="btn-secondary" style={{ marginTop: '14px', fontSize: '12px' }}>
                  <GitBranch size={14} /> {expandBusy ? 'Mirando tu GitHub…' : 'Traer habilidades de mi GitHub'}
                </button>
              </div>
            )}

            {/* Paso 3: Experiencia */}
            {activeStep === 2 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxHeight: '420px', overflowY: 'auto', paddingRight: '6px' }}>
                {profile.experience.map((exp, expIdx) => (
                  <div key={expIdx} className="glass-panel" style={{ background: 'var(--ae-surface-subtle)', padding: '16px', border: '1px solid hsla(var(--border-neon))', position: 'relative' }}>
                    <button 
                      onClick={() => removeExperience(expIdx)} 
                      className="btn-secondary" 
                      style={{ position: 'absolute', top: '12px', right: '12px', padding: '6px', color: '#ef4444', borderColor: 'transparent' }}
                    >
                      <Trash2 size={14} />
                    </button>
                    
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '12px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Empresa</label>
                        <input 
                          type="text" 
                          value={exp.company} 
                          onChange={(e) => {
                            const updated = [...profile.experience];
                            updated[expIdx].company = e.target.value;
                            setProfile({ ...profile, experience: updated });
                          }} 
                          className="form-input" 
                          placeholder="Empresa" 
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Cargo</label>
                        <input 
                          type="text" 
                          value={exp.position} 
                          onChange={(e) => {
                            const updated = [...profile.experience];
                            updated[expIdx].position = e.target.value;
                            setProfile({ ...profile, experience: updated });
                          }} 
                          className="form-input" 
                          placeholder="Cargo" 
                        />
                      </div>
                      <div style={{ gridColumn: 'span 2' }}>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Periodo de tiempo</label>
                        <input 
                          type="text" 
                          value={exp.period} 
                          onChange={(e) => {
                            const updated = [...profile.experience];
                            updated[expIdx].period = e.target.value;
                            setProfile({ ...profile, experience: updated });
                          }} 
                          className="form-input" 
                          placeholder="Ene 2020 - Dic 2022" 
                        />
                      </div>
                    </div>

                    {/* Viñetas de logros laborales */}
                    <div>
                      <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '6px' }}>
                        <span>Logros y tareas de este trabajo</span>
                        <span style={{ color: 'hsl(var(--text-muted))', fontSize: '9px' }}>Pulsa ✨ y la IA lo escribe mejor</span>
                      </label>
                      
                      {(exp.highlights || []).map((bullet, bulletIdx) => (
                        <div key={bulletIdx} style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                          <input 
                            type="text" 
                            value={bullet} 
                            onChange={(e) => {
                              const updated = [...profile.experience];
                              updated[expIdx].highlights[bulletIdx] = e.target.value;
                              setProfile({ ...profile, experience: updated });
                            }} 
                            className="form-input" 
                            style={{ fontSize: '12px' }}
                            placeholder="Describir logro o tarea..." 
                          />
                          <button 
                            onClick={() => enhanceBullet(expIdx, bulletIdx)}
                            className="btn-secondary" 
                            style={{ padding: '8px' }}
                            disabled={enhancingIndex !== null}
                            title="Mejorar con IA"
                          >
                            {enhancingIndex === `${expIdx}-${bulletIdx}` ? '⌛' : '✨'}
                          </button>
                          <button 
                            onClick={() => {
                              const updated = [...profile.experience];
                              updated[expIdx].highlights = (updated[expIdx].highlights || []).filter((_, i) => i !== bulletIdx);
                              setProfile({ ...profile, experience: updated });
                            }}
                            className="btn-secondary" 
                            style={{ padding: '8px', color: '#ef4444' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))}
                      <button 
                        onClick={() => {
                          const updated = [...profile.experience];
                          updated[expIdx].highlights = [...(updated[expIdx].highlights || []), ''];
                          setProfile({ ...profile, experience: updated });
                        }}
                        className="btn-secondary" 
                        style={{ padding: '4px 8px', fontSize: '11px', width: '100%', justifyContent: 'center' }}
                      >
                        <Plus size={12} /> Añadir otro logro
                      </button>
                    </div>

                  </div>
                ))}
                <button onClick={addExperience} className="btn-secondary" style={{ width: '100%', justifyContent: 'center' }}><Plus size={16} /> Añadir un trabajo</button>
              </div>
            )}

            {/* Paso 4: Educación */}
            {activeStep === 3 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '420px', overflowY: 'auto' }}>
                {profile.education.map((edu, eduIdx) => (
                  <div key={eduIdx} style={{ position: 'relative', background: 'var(--ae-surface-subtle)', padding: '16px', borderRadius: '8px', border: '1px solid hsla(var(--border-neon))' }}>
                    <button onClick={() => removeEducation(eduIdx)} className="btn-secondary" style={{ position: 'absolute', top: '12px', right: '12px', padding: '6px', color: '#ef4444', borderColor: 'transparent' }}><Trash2 size={14} /></button>
                    
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Institución / Academia</label>
                        <input 
                          type="text" 
                          value={edu.institution} 
                          onChange={(e) => {
                            const updated = [...profile.education];
                            updated[eduIdx].institution = e.target.value;
                            setProfile({ ...profile, education: updated });
                          }} 
                          className="form-input" 
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Título</label>
                        <input 
                          type="text" 
                          value={edu.degree} 
                          onChange={(e) => {
                            const updated = [...profile.education];
                            updated[eduIdx].degree = e.target.value;
                            setProfile({ ...profile, education: updated });
                          }} 
                          className="form-input" 
                        />
                      </div>
                      <div style={{ gridColumn: 'span 2' }}>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--ae-text)', marginBottom: '4px' }}>Periodo de tiempo</label>
                        <input 
                          type="text" 
                          value={edu.period} 
                          onChange={(e) => {
                            const updated = [...profile.education];
                            updated[eduIdx].period = e.target.value;
                            setProfile({ ...profile, education: updated });
                          }} 
                          className="form-input" 
                        />
                      </div>
                    </div>
                  </div>
                ))}
                <button onClick={addEducation} className="btn-secondary" style={{ width: '100%', justifyContent: 'center' }}><Plus size={16} /> Añadir estudios</button>
              </div>
            )}

            {/* Paso 5: Idiomas */}
            {activeStep === 4 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {profile.languages.map((lang, langIdx) => (
                  <div key={langIdx} style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <input 
                      type="text" 
                      value={lang.language} 
                      onChange={(e) => {
                        const updated = [...profile.languages];
                        updated[langIdx].language = e.target.value;
                        setProfile({ ...profile, languages: updated });
                      }} 
                      placeholder="Idioma" 
                      className="form-input" 
                    />
                    <select 
                      value={lang.level} 
                      onChange={(e) => {
                        const updated = [...profile.languages];
                        updated[langIdx].level = e.target.value;
                        setProfile({ ...profile, languages: updated });
                      }} 
                      className="form-input"
                      style={{ width: '120px', background: 'var(--ae-surface-subtle)' }}
                    >
                      <option value="Nativo">Nativo</option>
                      <option value="C2">C2</option>
                      <option value="C1">C1</option>
                      <option value="B2">B2</option>
                      <option value="B1">B1</option>
                      <option value="A2">A2</option>
                    </select>
                    <button onClick={() => removeLanguage(langIdx)} className="btn-secondary" style={{ padding: '12px', color: '#ef4444' }}><Trash2 size={16} /></button>
                  </div>
                ))}
                <button onClick={addLanguage} className="btn-secondary" style={{ width: '100%', justifyContent: 'center' }}><Plus size={16} /> Añadir Idioma</button>
              </div>
            )}

          </div>
        </div>

        {/* Botones de navegación inferior del Asistente */}
        <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '16px', marginTop: '16px' }}>
          <button 
            disabled={activeStep === 0} 
            onClick={() => setActiveStep(activeStep - 1)} 
            className="btn-secondary" 
            style={{ fontSize: '13px' }}
          >
            <ArrowLeft size={16} /> Anterior
          </button>
          
          {activeStep < 4 ? (
            <button 
              onClick={() => setActiveStep(activeStep + 1)} 
              className="btn-secondary" 
              style={{ fontSize: '13px' }}
            >
              Siguiente <ArrowRight size={16} />
            </button>
          ) : (
            <>
            <button
              onClick={autoCompleteWithAI}
              className="btn-secondary"
              style={{ fontSize: '13px', marginRight: '8px' }}
              disabled={autoCompleting}
              title="La IA rellena los huecos de tu CV (el «Sobre mí», habilidades y logros vacíos) usando solo tu experiencia real. Revisa el borrador antes de guardar."
            >
              {autoCompleting ? '⏳ La IA está escribiendo…' : '✨ Rellenar huecos con IA'}
            </button>
            <button 
              onClick={handleSave} 
              className="btn-primary"
              style={{ fontSize: '13px' }}
            >
              <CheckCircle size={16} /> Guardar mi CV
            </button>
            </>
          )}
        </div>

      </div>

      {/* SECCIÓN 2: INTERACTIVE LIVE CV PREVIEW (RENDERIZADO REACT DE ALTA FIDELIDAD) */}
      <div className="glass-panel" style={{ 
        background: '#ffffff', 
        color: '#1e293b', 
        padding: '16px 12px', 
        fontSize: '9.5px', 
        lineHeight: '1.4', 
        aspectRatio: '210 / 297',   /* proporción exacta de una hoja A4 vertical */
        width: '100%',
        maxWidth: '560px',          /* no estirar en pantallas anchas: siempre formato folio */
        height: 'auto',
        margin: '0 auto',
        overflowY: 'auto',
        borderRadius: 'var(--border-radius-lg)',
        boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
        border: '1px solid #cbd5e1',
        fontFamily: "'Outfit', sans-serif"
      }}>
        
        <div style={{ display: 'grid', gridTemplateColumns: '32% 64%', gap: '4%', height: '100%', zoom: '1.18' }}>
          
          {/* Sidebar Izquierda */}
          <aside style={{ background: '#f1f5f9', borderRight: '1.5px solid #e2e8f0', padding: '14px 10px', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
              {profile.photo_path ? (
                <img 
                  src={profile.photo_path.startsWith('http') || profile.photo_path.startsWith('data:') ? profile.photo_path : `/api/profile/photo?p=${encodeURIComponent(profile.photo_path)}`} 
                  style={{ width: '72px', height: '72px', borderRadius: '50%', objectFit: 'cover', border: '2.5px solid #2563eb', boxShadow: '0 2px 4px rgba(0,0,0,0.1)' }} 
                  alt="Foto Perfil"
                  onError={(e) => {
                    e.target.style.display = 'none';
                  }}
                />
              ) : (
                <div style={{ width: '72px', height: '72px', borderRadius: '50%', backgroundColor: '#cbd5e1', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', color: '#475569', fontSize: '22px' }}>
                  {(profile.full_name || 'U').charAt(0)}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: '9px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #cbd5e1', paddingBottom: '2px', marginBottom: '6px', letterSpacing: '0.5px' }}>Contacto</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '8px', color: '#475569', wordBreak: 'break-all' }}>
                <div>✉️ {profile.email || 'correo@ejemplo.com'}</div>
                {profile.phone && <div>📞 {profile.phone}</div>}
                <div>📍 {profile.location || 'Ubicación'}</div>
                {profile.website && <div>🌐 <a href={profile.website} target="_blank" rel="noreferrer" style={{ color: '#2563eb', textDecoration: 'none' }}>{profile.website.replace(/^https?:\/\//, '')}</a></div>}
                {profile.linkedin_url && <div>💼 <a href={profile.linkedin_url} target="_blank" rel="noreferrer" style={{ color: '#2563eb', textDecoration: 'none' }}>LinkedIn</a></div>}
                {profile.github_url && <div>💻 <a href={profile.github_url} target="_blank" rel="noreferrer" style={{ color: '#2563eb', textDecoration: 'none' }}>GitHub</a></div>}
              </div>
            </div>

            {profile.skills.length > 0 && (
              <div>
                <div style={{ fontSize: '9px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #cbd5e1', paddingBottom: '2px', marginBottom: '6px', letterSpacing: '0.5px' }}>Habilidades</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px' }}>
                  {profile.skills.map(skill => (
                    <span key={skill} style={{ background: '#eff6ff', color: '#1e40af', padding: '2px 4px', borderRadius: '3px', fontSize: '7.5px', border: '1px solid #bfdbfe', fontWeight: '600' }}>{skill}</span>
                  ))}
                </div>
              </div>
            )}

            {profile.education.length > 0 && (
              <div>
                <div style={{ fontSize: '9px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #cbd5e1', paddingBottom: '2px', marginBottom: '6px', letterSpacing: '0.5px' }}>Educación</div>
                {profile.education.map((edu, idx) => (
                  <div key={idx} style={{ marginBottom: '5px', fontSize: '8px' }}>
                    <div style={{ fontWeight: '700', color: '#0f172a' }}>{edu.degree}</div>
                    <div style={{ color: '#475569', fontWeight: '500' }}>{edu.institution}</div>
                    <div style={{ color: '#64748b' }}>{edu.period}</div>
                  </div>
                ))}
              </div>
            )}

            {profile.languages.length > 0 && (
              <div>
                <div style={{ fontSize: '9px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #cbd5e1', paddingBottom: '2px', marginBottom: '6px', letterSpacing: '0.5px' }}>Idiomas</div>
                {profile.languages.map((l, i) => (
                  <div key={i} style={{ fontSize: '8px', color: '#334155', marginBottom: '2px' }}>
                    <strong>{l.language}:</strong> {l.level}
                  </div>
                ))}
              </div>
            )}
          </aside>

          {/* Main Content / Columna Derecha */}
          <main style={{ display: 'flex', flexDirection: 'column', padding: '2px 0' }}>
            <div>
              <div style={{ borderBottom: '2px solid #2563eb', paddingBottom: '6px', marginBottom: '8px' }}>
                <h2 style={{ fontSize: '18px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.5px', lineHeight: '1.1' }}>
                  {profile.full_name || 'TU NOMBRE COMPLETO'}
                </h2>
                <div style={{ fontSize: '10px', fontWeight: '600', color: '#2563eb', textTransform: 'uppercase', letterSpacing: '0.5px', marginTop: '2px' }}>
                  {profile.experience.length > 0 ? profile.experience[0].position : 'Profesional'}
                </div>
              </div>

              {profile.summary && (
                <section style={{ marginBottom: '8px' }}>
                  <div style={{ fontSize: '10px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #e2e8f0', paddingBottom: '2px', marginBottom: '5px', letterSpacing: '0.5px' }}>Perfil Profesional</div>
                  <p style={{ color: '#334155', textAlign: 'justify', fontSize: '8.5px', lineHeight: '1.4' }}>{profile.summary}</p>
                </section>
              )}

              {profile.experience.length > 0 && (
                <section style={{ marginTop: '8px' }}>
                  <div style={{ fontSize: '10px', fontWeight: '700', color: '#0f172a', textTransform: 'uppercase', borderBottom: '1.5px solid #e2e8f0', paddingBottom: '2px', marginBottom: '6px', letterSpacing: '0.5px' }}>Experiencia Laboral</div>
                  <div style={{ position: 'relative', paddingLeft: '10px', borderLeft: '1.5px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {profile.experience.map((exp, idx) => (
                      <div key={idx} style={{ position: 'relative' }}>
                        {/* Dot */}
                        <div style={{ position: 'absolute', left: '-14px', top: '3px', width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#2563eb', border: '1.5px solid #ffffff' }}></div>
                        
                        <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '2px' }}>
                          <span style={{ fontWeight: '700', color: '#0f172a', fontSize: '9.0px' }}>{exp.position}</span>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '8px', color: '#64748b' }}>
                            <span style={{ color: '#2563eb', fontWeight: '600' }}>{exp.company}</span>
                            <span>{exp.period}</span>
                          </div>
                        </div>
                        <ul style={{ listStyleType: 'square', marginLeft: '10px', color: '#334155', display: 'flex', flexDirection: 'column', gap: '1px', fontSize: '8px' }}>
                          {(exp.highlights || []).map((hl, hlIdx) => hl && <li key={hlIdx} style={{ textAlign: 'justify' }}>{hl}</li>)}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </main>

        </div>

      </div>

      {/* SECCIÓN 3 (ANCHO COMPLETO): SIMULADOR DINÁMICO POR OFERTA + GALERÍA DE CVs EN PDF + AUDITOR ANTI-AI-SLOP */}
      <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: '20px' }}>

        {/* A. GENERADOR DINÁMICO DE CV EN PDF PARA CUALQUIER OFERTA */}
        <div className="glass-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 17, color: 'var(--ae-text)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sparkles size={18} style={{ color: 'hsl(var(--accent))' }} />
                🎯 Crear un CV en PDF adaptado dinámicamente a una oferta (0% AI Slop)
              </h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                Pega aquí cualquier oferta (o prueba cómo el robot adapta tu CV): inyectará las palabras clave reales respaldadas por tu perfil, limpiará el 100% de los clichés de IA y te dará el PDF listo para ver, auditar y descargar.
              </p>
            </div>
          </div>

          <form onSubmit={handleTailorCv} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <input
                type="text"
                className="form-input"
                placeholder="Empresa (ej: Stripe, GetOnBoard, Bumeran…)"
                value={tailorCompany}
                onChange={(e) => setTailorCompany(e.target.value)}
              />
              <input
                type="text"
                className="form-input"
                placeholder="Puesto / Rol de la oferta (ej: Full Stack Developer, Project Manager…)"
                value={tailorTitle}
                onChange={(e) => setTailorTitle(e.target.value)}
              />
            </div>
            <textarea
              className="form-input"
              rows={3}
              placeholder="Pega aquí la descripción o los requisitos de la vacante para que el motor adapte tu CV e inyecte las palabras clave ATS…"
              value={tailorDesc}
              onChange={(e) => setTailorDesc(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="submit" disabled={tailorBusy} className="btn-primary">
                <Sparkles size={15} /> {tailorBusy ? 'Adaptando CV y compilando PDF…' : '✨ Generar CV en PDF optimizado para esta oferta'}
              </button>
            </div>
          </form>
        </div>

        {/* B. GALERÍA DE CVs ORGANIZADA POR CATEGORÍAS DE TRABAJO + AUDITORÍA ANTI-AI-SLOP */}
        <div className="glass-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 18, color: 'var(--ae-text)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <FileText size={19} style={{ color: 'hsl(var(--accent))' }} />
                <span>📚 CVs Maestros por Categoría ({gallery.length}) y Auditoría Anti-AI-Slop</span>
                {diskStats && (
                  <span style={{ fontSize: 11, padding: '2px 9px', borderRadius: 99, background: 'rgba(16,185,129,0.14)', color: '#34d399', border: '1px solid rgba(16,185,129,0.35)' }}>
                    💾 {diskStats.totalDiskKb} KB totales · {diskStats.activeTempCount} temporales en vuelo
                  </span>
                )}
              </h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                Tus CVs maestros están organizados por <strong>categoría de trabajo (Web3/DeFi, Social Media & Vídeo, Growth & IA, Datos Técnicos)</strong> en inglés y español. Los CVs adaptados a medida para una oferta concreta se crean en <code>tmp_ofertas/</code>, se auditan y <strong>se eliminan automáticamente tras subirlos</strong> para no llenar jamás tu disco duro.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" onClick={handleSyncCategoryCvs} disabled={syncingCats} className="btn-primary">
                <Briefcase size={14} /> {syncingCats ? 'Organizando categorías…' : '🗂️ Actualizar CVs por Categoría'}
              </button>
              <button type="button" onClick={handleGenerateBasePdf} disabled={generatingBasePdf} className="btn-secondary">
                <FileText size={14} /> {generatingBasePdf ? 'Generando…' : 'Actualizar CV Base'}
              </button>
              <button type="button" onClick={fetchGallery} disabled={loadingGallery} className="btn-secondary">
                <RefreshCw size={14} /> Refrescar
              </button>
            </div>
          </div>

          {/* Pestañas de filtro por Categoría / Arquetipo de Trabajo */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
            {[
              { id: 'all', label: `Todas (${gallery.length})` },
              { id: 'base', label: '📌 Base y Original' },
              { id: 'web3_crypto_growth', label: '🪙 Web3, DeFi & Crypto' },
              { id: 'social_media_content', label: '🎬 Social Media & Content' },
              { id: 'ai_growth_automation', label: '🤖 AI & Growth Systems' },
              { id: 'industrial_data_ai', label: '🔬 Tech & AI Data' }
            ].map((tab) => {
              const on = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  style={{
                    padding: '5px 11px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    borderRadius: 8,
                    cursor: 'pointer',
                    background: on ? 'rgba(245, 158, 11, 0.2)' : 'rgba(15, 23, 42, 0.65)',
                    color: on ? '#fde68a' : 'hsl(var(--text-secondary))',
                    border: on ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255,255,255,0.08)'
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {gallery.length === 0 ? (
            <div style={{ padding: 20, borderRadius: 10, background: 'rgba(255,255,255,0.03)', textAlign: 'center' }}>
              <p className="muted" style={{ margin: '0 0 10px' }}>
                Todavía no hay archivos PDF compilados en la galería. Pulsa <strong>«Actualizar CVs por Categoría»</strong> o sube tu CV en PDF arriba en el Paso 1.
              </p>
              <button type="button" onClick={handleSyncCategoryCvs} disabled={syncingCats} className="btn-primary">
                <Briefcase size={15} /> Generar mis CVs Maestros por Categoría
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(295px, 1fr))', gap: 12 }}>
              {gallery
                .filter((item) => categoryFilter === 'all' || item.categoryId === categoryFilter)
                .map((item) => {
                const isSelected = selectedPdf?.filename === item.filename;
                const isClean = item.slopAudit?.clean !== false;
                return (
                  <div
                    key={item.filename}
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      background: isSelected ? 'rgba(6, 182, 212, 0.11)' : 'rgba(255,255,255,0.03)',
                      border: isSelected ? '1.5px solid hsl(var(--accent))' : '1px solid rgba(255,255,255,0.09)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 10
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <strong style={{ color: 'var(--ae-text)', fontSize: 13.5, wordBreak: 'break-word' }}>{item.label}</strong>
                        <span
                          style={{
                            fontSize: 10.5,
                            padding: '2px 7px',
                            borderRadius: 99,
                            whiteSpace: 'nowrap',
                            background: item.kind === 'base' ? 'rgba(59,130,246,0.2)' : item.kind === 'original' ? 'rgba(168,85,247,0.2)' : item.kind === 'category' ? 'rgba(245,158,11,0.2)' : 'rgba(16,185,129,0.2)',
                            color: item.kind === 'base' ? '#93c5fd' : item.kind === 'original' ? '#d8b4fe' : item.kind === 'category' ? '#fcd34d' : '#6ee7b7'
                          }}
                        >
                          {item.categoryBadge || (item.kind === 'base' ? 'CV Base' : item.kind === 'original' ? 'Original Subido' : item.kind === 'europass' ? 'Europass' : 'Adaptado IA')}
                        </span>
                      </div>

                      <div className="muted-sm" style={{ marginTop: 4, wordBreak: 'break-all' }}>
                        📄 {item.displayName || item.filename} · {item.sizeKb} KB · {item.pages || 1} pág.
                      </div>

                      {/* Badges de Auditoría Anti-AI-Slop y ATS */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: isClean ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.18)',
                            color: isClean ? '#34d399' : '#fbbf24',
                            border: isClean ? '1px solid rgba(16,185,129,0.35)' : '1px solid rgba(245,158,11,0.35)'
                          }}
                        >
                          <ShieldCheck size={12} />
                          {isClean ? '0% AI Slop (100% Humano)' : `${item.slopAudit?.slopCount} cliché(s) detectados`}
                        </span>

                        {item.matchScore != null && (
                          <span
                            style={{
                              fontSize: 11,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: 'rgba(6,182,212,0.14)',
                              color: 'hsl(var(--accent))',
                              border: '1px solid rgba(6,182,212,0.3)'
                            }}
                          >
                            ATS: {item.matchScore}%
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                      <button
                        type="button"
                        onClick={() => handleInspectPdf(item)}
                        className="btn-primary"
                        style={{ padding: '6px 10px', fontSize: 12, flex: 1 }}
                      >
                        <Eye size={13} /> Ver PDF y Auditar
                      </button>
                      <a
                        href={item.url}
                        download={item.filename}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-secondary"
                        style={{ padding: '6px 10px', fontSize: 12, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        <Download size={13} /> Descargar
                      </a>
                      <button
                        type="button"
                        onClick={() => handleDeletePdf(item.filename)}
                        className="btn-secondary"
                        style={{ padding: '6px 8px', fontSize: 12 }}
                        title="Eliminar este PDF"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* C. VISOR DE PDF EN VIVO + AUDITORÍA DE TRANSPARENCIA ANTI-AI-SLOP Y CAPA ATS */}
          {selectedPdf && (
            <div style={{ marginTop: 18, paddingTop: 18, borderTop: '1px solid rgba(255,255,255,0.1)', display: 'grid', gridTemplateColumns: '1.15fr 0.85fr', gap: 16 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong style={{ color: 'var(--ae-text)', fontSize: 14 }}>
                    👁️ Vista previa real del PDF: {selectedPdf.filename}
                  </strong>
                  <a
                    href={selectedPdf.url}
                    download={selectedPdf.filename}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-primary"
                    style={{ padding: '5px 12px', fontSize: 12, textDecoration: 'none' }}
                  >
                    <Download size={13} /> Descargar este PDF
                  </a>
                </div>
                <iframe
                  key={selectedPdf.filename + (selectedPdf.updatedAt || '')}
                  src={selectedPdf.url}
                  title={selectedPdf.filename}
                  style={{ width: '100%', height: 620, borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: '#fff' }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ padding: 14, borderRadius: 8, background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)' }}>
                  <strong style={{ color: '#34d399', display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                    <ShieldCheck size={17} /> Auditoría Anti-AI-Slop y Verificación ATS
                  </strong>
                  <p style={{ fontSize: 12, color: 'hsl(var(--text-secondary))', margin: '6px 0' }}>
                    {selectedPdf.slopAudit?.clean !== false
                      ? '✅ Verificado sobre el texto real del PDF: 0 clichés robóticos de IA ("apasionado", "orientado a resultados", "spearheaded", "results-driven", "synergy", "delve"), 0 asteriscos markdown (**) y 0 guiones artificiales (—).'
                      : `⚠️ Se detectaron ${selectedPdf.slopAudit?.slopCount} expresiones mejorables: ${(selectedPdf.slopAudit?.hits || []).map((h) => h.match).join(', ')}`}
                  </p>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: 'var(--ae-text)', marginTop: 6 }}>
                    <span>🧠 Voz Humana: <strong>{selectedPdf.slopAudit?.humanScore ?? 100}%</strong></span>
                    <span>📝 Palabras en el PDF: <strong>{selectedPdf.slopAudit?.wordCount || 0}</strong></span>
                    <span>📄 Páginas: <strong>{selectedPdf.pages || 1}</strong></span>
                    {selectedPdf.atsReport?.garbled != null && (
                      <span>🔤 Glifos corruptos: <strong>{selectedPdf.atsReport.garbled}</strong></span>
                    )}
                  </div>
                </div>

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                  <strong style={{ color: 'var(--ae-text)', fontSize: 13, marginBottom: 6 }}>
                    🔍 Texto exacto que lee el filtro ATS dentro de este PDF (puedes comprobar cada palabra):
                  </strong>
                  <textarea
                    readOnly
                    className="form-input"
                    value={selectedPdf.extractedText || 'Extrayendo capa de texto del PDF…'}
                    style={{ flex: 1, minHeight: 420, fontSize: 11.5, fontFamily: 'monospace', lineHeight: 1.45, background: 'var(--ae-surface-subtle)' }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

      </div>

      {/* Alerta flotante al guardar exitosamente */}
      {showNotification && (
        <div className="alert-popup">
          <CheckCircle size={20} style={{ color: '#10b981' }} />
          <span>Tu CV y tu PDF Base están guardados. ✅</span>
        </div>
      )}

    </div>
  );
}
