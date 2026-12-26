import React, { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Globe, Search, PlusCircle, ArrowRight, ExternalLink, Sparkles, CheckCircle } from 'lucide-react';
import { showToast } from '../toast';

const QUICK_PRESETS = [
  { label: 'fal.ai · Marketing', url: 'https://fal.ai/careers', department: 'Marketing' },
  { label: 'Linear', url: 'https://linear.app/careers', department: '' },
  { label: 'Perplexity', url: 'https://jobs.ashbyhq.com/perplexity', department: 'Marketing' },
  { label: 'Stripe', url: 'https://boards.greenhouse.io/stripe', department: 'Marketing' },
  { label: 'Anthropic', url: 'https://boards.greenhouse.io/anthropic', department: 'Marketing' }
];

export default function CareersSniper({ onEnqueued, onNavigate }) {
  const [url, setUrl] = useState('https://fal.ai/careers');
  const [department, setDepartment] = useState('Marketing');
  const [scanning, setScanning] = useState(false);
  const [enqueuing, setEnqueuing] = useState(false);
  const [result, setResult] = useState(null);

  const runScan = async ({ targetUrl = url, targetDept = department, enqueue = false } = {}) => {
    const cleanUrl = String(targetUrl || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      showToast('Pega un enlace válido que empiece por https:// (por ejemplo https://fal.ai/careers).', 'warning');
      return;
    }
    if (enqueue) setEnqueuing(true);
    else setScanning(true);

    try {
      const res = await fetch('/api/jobs/scan-careers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: cleanUrl,
          department: String(targetDept || '').trim(),
          enqueue,
          priority: 960
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudieron leer las vacantes de esta página.');
      }
      setResult(data);
      if (enqueue) {
        onEnqueued?.();
        if (data.enqueuedCount > 0) {
          showToast(`¡Listo! ${data.enqueuedCount} vacante(s) de ${data.company} añadidas a tu cola prioritaria.`, 'success', 5000);
        } else {
          showToast(`Estas ${data.matchedCount} vacantes de ${data.company} ya estaban en tus Postulaciones.`, 'info', 4500);
        }
      } else {
        showToast(
          `${data.company}: encontramos ${data.matchedCount} vacante(s) que encajan de ${data.totalFound} abiertas.`,
          data.matchedCount > 0 ? 'success' : 'info'
        );
      }
    } catch (err) {
      showToast(`No se pudo escanear: ${err.message}`, 'error', 6000);
    } finally {
      setScanning(false);
      setEnqueuing(false);
    }
  };

  const handlePreset = (p) => {
    setUrl(p.url);
    setDepartment(p.department);
    runScan({ targetUrl: p.url, targetDept: p.department, enqueue: false });
  };

  return (
    <div className="glass-panel careers-sniper-card">
      <div className="careers-sniper-head">
        <div className="careers-sniper-title-wrap">
          <div className="careers-sniper-icon" aria-hidden="true">
            <Globe size={18} />
          </div>
          <div>
            <h3>¿Te gusta una empresa concreta? Pega su página de empleos</h3>
            <p>
              Leemos sus vacantes directas (Ashby, Greenhouse, Lever o /careers) y las ponemos primero en la fila, sin intermediarios.
            </p>
          </div>
        </div>
        <div className="careers-presets" aria-label="Empresas de ejemplo">
          {QUICK_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`careers-preset-chip ${url === p.url && department === p.department ? 'active' : ''}`}
              onClick={() => handlePreset(p)}
              disabled={scanning || enqueuing}
            >
              <Sparkles size={11} /> {p.label}
            </button>
          ))}
        </div>
      </div>

      <form
        className="careers-input-row"
        onSubmit={(e) => {
          e.preventDefault();
          runScan({ enqueue: false });
        }}
      >
        <input
          type="url"
          className="form-input careers-url-input"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://fal.ai/careers o https://boards.greenhouse.io/empresa"
          aria-label="Enlace de la página de empleos de la empresa"
          required
        />
        <input
          type="text"
          className="form-input careers-dept-input"
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          placeholder="Área (ej. Marketing)"
          aria-label="Filtrar por área o equipo"
        />
        <Button
          type="submit"
          variant="secondary"
          label={scanning ? 'Buscando…' : 'Ver vacantes'}
          icon={<Search size={14} />}
          isLoading={scanning}
          isDisabled={enqueuing}
        />
        <Button
          type="button"
          variant="primary"
          label={enqueuing ? 'Añadiendo…' : 'Añadir a mi cola'}
          icon={<PlusCircle size={14} />}
          isLoading={enqueuing}
          isDisabled={scanning}
          onClick={() => runScan({ enqueue: true })}
        />
      </form>

      {result && (
        <div className="careers-results">
          <div className="careers-results-bar">
            <div className="careers-results-meta">
              <Badge variant="info" label={String(result.ats || 'ATS').toUpperCase()} />
              <strong>{result.company}</strong>
              <span className="muted-sm">
                {result.matchedCount} coincidencia(s) de {result.totalFound} vacantes abiertas
              </span>
            </div>
            <div className="careers-results-actions">
              {result.matchedCount > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  label={`Encolar todas (${result.matchedCount})`}
                  icon={<CheckCircle size={13} />}
                  isLoading={enqueuing}
                  onClick={() => runScan({ enqueue: true })}
                />
              )}
              {onNavigate && (
                <Button
                  size="sm"
                  variant="secondary"
                  label="Ir a Postulaciones"
                  endContent={<ArrowRight size={13} />}
                  onClick={() => onNavigate('ofertas')}
                />
              )}
            </div>
          </div>

          {Array.isArray(result.departments) && result.departments.length > 1 && (
            <div className="careers-dept-pills">
              <button
                type="button"
                className={`vendor-chip ${!department ? 'active' : ''}`}
                onClick={() => {
                  setDepartment('');
                  runScan({ targetDept: '', enqueue: false });
                }}
              >
                Todas ({result.totalFound})
              </button>
              {result.departments.slice(0, 10).map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`vendor-chip ${department.toLowerCase() === d.toLowerCase() ? 'active' : ''}`}
                  onClick={() => {
                    setDepartment(d);
                    runScan({ targetDept: d, enqueue: false });
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
          )}

          {result.jobs?.length > 0 ? (
            <div className="careers-job-list">
              {result.jobs.slice(0, 12).map((j, idx) => (
                <div key={j.applyUrl || idx} className="careers-job-row">
                  <div className="careers-job-info">
                    <strong>{j.title}</strong>
                    <span>
                      {j.department || 'General'}
                      {j.location ? ` · ${j.location}` : ''}
                      {j.remote ? ' · Remoto' : ''}
                    </span>
                  </div>
                  <a
                    href={j.applyUrl || j.url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary"
                    style={{ padding: '5px 10px', fontSize: 12, textDecoration: 'none' }}
                  >
                    <ExternalLink size={12} /> Ver
                  </a>
                </div>
              ))}
              {result.jobs.length > 12 && (
                <div className="muted-sm" style={{ padding: '4px 6px' }}>
                  + {result.jobs.length - 12} vacante(s) más se añadirán al pulsar «Añadir a mi cola».
                </div>
              )}
            </div>
          ) : (
            <div className="muted-sm" style={{ padding: '6px 2px' }}>
              No hay vacantes en el área «{department}». Prueba otra etiqueta o pulsa «Todas».
            </div>
          )}
        </div>
      )}
    </div>
  );
}
