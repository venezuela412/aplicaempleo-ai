import React, { useState, useEffect, useMemo, useId, useRef, useCallback } from 'react';
import {
  Search,
  RefreshCw,
  Sparkles,
  Trophy,
  Gift,
  Clock,
  Coins,
  ListFilter,
  CheckCircle2
} from 'lucide-react';
import { showToast } from '../toast';

const CATEGORY_TABS = [
  { id: 'recommended', label: 'Recomendados', Icon: Sparkles, defaultSort: 'optimal', defaultDir: 'descending' },
  { id: 'top', label: 'TOP Inteligencia', Icon: Trophy, defaultSort: 'intelligence', defaultDir: 'descending' },
  { id: 'free', label: 'GRATIS ($0)', Icon: Gift, defaultSort: 'intelligence', defaultDir: 'descending' },
  { id: 'new', label: 'Nuevos (2026)', Icon: Clock, defaultSort: 'date', defaultDir: 'descending' },
  { id: 'fast', label: 'Económicos', Icon: Coins, defaultSort: 'intelligence', defaultDir: 'descending' },
  { id: 'all', label: 'Todos', Icon: ListFilter, defaultSort: 'optimal', defaultDir: 'descending' }
];

const textCollator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

export default function ModelExplorer({
  apiConfig,
  onSelectModel,
  providerMeta,
  compact = false
}) {
  const provider = (apiConfig?.provider || 'ollama').toLowerCase();
  const keyField = providerMeta?.keyField || '';
  const customUrlField = providerMeta?.customUrlField || '';
  const currentKey = keyField ? String(apiConfig?.[keyField] || '') : '';
  const currentCustomUrl = customUrlField ? String(apiConfig?.[customUrlField] || '') : '';

  const [models, setModels] = useState([]);
  const [catalogSource, setCatalogSource] = useState('live');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('recommended');
  const [vendorFilter, setVendorFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState('optimal');
  const [sortDir, setSortDir] = useState('descending');
  const [sortAnnouncement, setSortAnnouncement] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(compact ? 30 : 60);

  const rawTableId = useId();
  const tableId = `model-tbl-${rawTableId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const captionId = `${tableId}-caption`;
  const searchInputId = useId();
  const manualInputId = useId();
  const datalistId = useId();

  const tableRef = useRef(null);
  const tablistRef = useRef(null);

  const fetchCatalog = async (cfgToUse = apiConfig, notify = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/llm/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfgToUse)
      });
      const data = await res.json();
      if (data.ok && Array.isArray(data.models)) {
        setModels(data.models);
        setCatalogSource(data.catalogSource || 'live');
        setVendorFilter('all');
        const hasRec = data.models.some((m) => m.categories?.includes('recommended'));
        setCategory((prev) => {
          const countInPrev =
            prev === 'all'
              ? data.models.length
              : prev === 'free'
                ? data.models.filter((m) => m.isFree || m.categories?.includes('free')).length
                : data.models.filter((m) => m.categories?.includes(prev)).length;
          return countInPrev > 0 ? prev : hasRec ? 'recommended' : 'all';
        });
        if (notify) {
          const freeN = data.models.filter((m) => m.isFree || m.categories?.includes('free')).length;
          showToast(
            `Catálogo actualizado: ${data.models.length} modelos (${freeN} gratis).`,
            'success'
          );
        }
      } else {
        setModels([]);
        setError(data.error || 'No se pudieron obtener modelos para este proveedor.');
      }
    } catch (err) {
      setError(err.message || 'Error de red consultando el catálogo de modelos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setVisibleLimit(compact ? 30 : 60);
    const timer = setTimeout(() => {
      fetchCatalog(apiConfig, false);
    }, currentKey ? 320 : 60);
    return () => clearTimeout(timer);
  }, [provider, currentKey, currentCustomUrl]);

  const counts = useMemo(() => ({
    recommended: models.filter((m) => m.categories?.includes('recommended')).length,
    top: models.filter((m) => m.categories?.includes('top')).length,
    free: models.filter((m) => m.isFree || m.categories?.includes('free')).length,
    new: models.filter((m) => m.categories?.includes('new')).length,
    fast: models.filter((m) => m.categories?.includes('fast')).length,
    all: models.length
  }), [models]);

  // Laboratorios disponibles (se muestra barra rápida si hay 2+ laboratorios, p. ej. OpenRouter / OrcaRouter / Together / Groq)
  const topVendors = useMemo(() => {
    const map = new Map();
    for (const m of models) {
      const v = m.vendor || 'Otros';
      map.set(v, (map.get(v) || 0) + 1);
    }
    if (map.size <= 1) return [];
    const priorityOrder = ['Anthropic', 'OpenAI', 'Google', 'Qwen', 'DeepSeek', 'Moonshot', 'xAI', 'NVIDIA', 'Mistral', 'Z.ai', 'Meta'];
    return [...map.entries()]
      .sort((a, b) => {
        const ia = priorityOrder.indexOf(a[0]);
        const ib = priorityOrder.indexOf(b[0]);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return b[1] - a[1];
      })
      .slice(0, 11)
      .map(([name, count]) => ({ name, count }));
  }, [models]);

  const bestRecommended = useMemo(() => {
    const rec = models.filter((m) => m.categories?.includes('recommended'));
    return rec[0] || models[0] || null;
  }, [models]);

  const bestFree = useMemo(() => {
    const freeList = models.filter((m) => m.isFree || m.categories?.includes('free'));
    if (!freeList.length) return null;
    return [...freeList].sort(
      (a, b) => (b.aaIndex ?? -1) - (a.aaIndex ?? -1) || (b.createdTs || 0) - (a.createdTs || 0) || (b.optimalScore || 0) - (a.optimalScore || 0)
    )[0];
  }, [models]);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = models.filter((m) => {
      const catOk =
        category === 'all'
          ? true
          : category === 'free'
            ? m.isFree || m.categories?.includes('free')
            : m.categories?.includes(category);
      if (!catOk) return false;
      if (vendorFilter !== 'all' && m.vendor !== vendorFilter) return false;
      if (!q) return true;
      return `${m.id} ${m.name || ''} ${m.vendor || ''} ${m.releaseDateLabel || ''} ${m.priceLabel || ''}`
        .toLowerCase()
        .includes(q);
    });

    const dirFactor = sortDir === 'ascending' ? 1 : -1;

    list.sort((a, b) => {
      if (sortCol === 'name') {
        return dirFactor * textCollator.compare(a.name || a.id, b.name || b.id);
      }
      if (sortCol === 'intelligence') {
        const valA = a.aaIndex != null ? a.aaIndex * 100 : a.arenaElo != null ? (a.arenaElo - 900) * 5 : a.qualityScore;
        const valB = b.aaIndex != null ? b.aaIndex * 100 : b.arenaElo != null ? (b.arenaElo - 900) * 5 : b.qualityScore;
        if (valA !== valB) return dirFactor * (valA - valB);
        return (b.createdTs || 0) - (a.createdTs || 0);
      }
      if (sortCol === 'context') {
        const diff = (a.contextLength || 0) - (b.contextLength || 0);
        if (diff !== 0) return dirFactor * diff;
        return (b.aaIndex || 0) - (a.aaIndex || 0);
      }
      if (sortCol === 'date') {
        const diff = (a.createdTs || 0) - (b.createdTs || 0);
        if (diff !== 0) return dirFactor * diff;
        return (b.aaIndex || 0) - (a.aaIndex || 0);
      }
      if (sortCol === 'price') {
        const costA = a.isFree ? 0 : (a.priceCompletionPerM ?? 9999);
        const costB = b.isFree ? 0 : (b.priceCompletionPerM ?? 9999);
        if (costA !== costB) return dirFactor * (costA - costB);
        return (b.aaIndex ?? b.optimalScore ?? 0) - (a.aaIndex ?? a.optimalScore ?? 0);
      }
      // 'optimal' (por defecto en Recomendados y Todos)
      const diff = (a.optimalScore || 0) - (b.optimalScore || 0);
      if (diff !== 0) return dirFactor * diff;
      return (b.aaIndex || 0) - (a.aaIndex || 0);
    });

    return list;
  }, [models, category, vendorFilter, query, sortCol, sortDir]);

  const handleSortHeaderActivate = useCallback((colKey, colLabel) => {
    setSortCol((prevCol) => {
      let nextDir = 'descending';
      if (prevCol === colKey) {
        nextDir = sortDir === 'descending' ? 'ascending' : 'descending';
      } else {
        // Precio y Nombre empiezan ascendente (más barato / A-Z); Inteligencia, Contexto y Fecha empiezan descendente (mayor / más nuevo primero)
        nextDir = colKey === 'price' || colKey === 'name' ? 'ascending' : 'descending';
      }
      setSortDir(nextDir);
      setSortAnnouncement(
        `Ordenado por ${colLabel}, ${nextDir === 'ascending' ? 'ascendente' : 'descendente'}, ${filteredModels.length} modelos`
      );
      return colKey;
    });
  }, [sortDir, filteredModels.length]);

  // Soporte Invoker Commands (`command="--sort"`) + fallback para navegadores sin commandForElement (cumple modern-web-guidance: sortable-table)
  useEffect(() => {
    const tbl = tableRef.current;
    if (!tbl) return undefined;

    const onCommand = (ev) => {
      if (ev.command === '--sort' && ev.source) {
        const col = ev.source.dataset.col;
        const label = ev.source.textContent?.trim() || col;
        if (col) handleSortHeaderActivate(col, label);
      }
    };
    tbl.addEventListener('command', onCommand);

    const cleanups = [];
    if (typeof HTMLButtonElement !== 'undefined' && !('commandForElement' in HTMLButtonElement.prototype)) {
      const btns = tbl.querySelectorAll('thead button[data-col]');
      btns.forEach((btn) => {
        const fn = () => handleSortHeaderActivate(btn.dataset.col, btn.textContent?.trim() || btn.dataset.col);
        btn.addEventListener('click', fn);
        cleanups.push(() => btn.removeEventListener('click', fn));
      });
    }

    return () => {
      tbl.removeEventListener('command', onCommand);
      cleanups.forEach((fn) => fn());
    };
  }, [handleSortHeaderActivate]);

  const handleCategoryChange = (tab, btnEl) => {
    setCategory(tab.id);
    setSortCol(tab.defaultSort);
    setSortDir(tab.defaultDir);
    setVisibleLimit(compact ? 30 : 60);
    // Desplazar suavemente la pestaña dentro del tablist sin mover la página (modern-web-guidance: tabs)
    try {
      btnEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    } catch {
      btnEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  };

  const pickModel = (modelId, reasonLabel = '') => {
    if (!modelId) return;
    onSelectModel(modelId);
    showToast(
      reasonLabel ? `${reasonLabel}: ${modelId}` : `Modelo activo: ${modelId}`,
      'success'
    );
  };

  const activeModelObj = useMemo(
    () => models.find((m) => m.id === apiConfig?.model) || null,
    [models, apiConfig?.model]
  );

  const visibleModels = filteredModels.slice(0, visibleLimit);

  return (
    <div className="model-explorer">
      {/* Región viva oculta para lectores de pantalla al reordenar columnas */}
      <div role="status" className="visually-hidden">
        {sortAnnouncement}
      </div>

      {/* 1. Barra superior limpia: Modelo seleccionado actualmente + Acciones 1-Clic */}
      <div className="model-explorer-head">
        <div className="model-explorer-meta">
          <span className="overline-label">MODELO ACTIVO:</span>
          <code className="model-active-pill">
            {apiConfig?.model || providerMeta?.defaultModel || 'Sin seleccionar'}
          </code>
          {activeModelObj?.aaIndex != null && (
            <span className="model-aa-badge" title="Artificial Analysis Intelligence Index">
              AA {activeModelObj.aaIndex}
            </span>
          )}
          {activeModelObj?.isFree && (
            <span className="badge badge-applied">GRATIS</span>
          )}
          <span className={`model-source-dot ${catalogSource === 'live' ? 'live' : 'curated'}`}>
            {catalogSource === 'live' ? `● API en vivo (${counts.all})` : `○ Vista previa (${counts.all} — pega tu API Key para ver tu cuenta)`}
          </span>
        </div>

        <div className="model-explorer-quick">
          {bestRecommended && bestRecommended.id !== apiConfig?.model && (
            <button
              type="button"
              onClick={() => pickModel(bestRecommended.id, 'Recomendado activado')}
              className="btn-primary"
              style={{ padding: '6px 11px', fontSize: 11.5 }}
              title={`Seleccionar ${bestRecommended.name} (${bestRecommended.id})`}
            >
              <Sparkles size={13} /> Elegir Recomendado ({bestRecommended.name})
            </button>
          )}
          {bestFree && bestFree.id !== apiConfig?.model && (
            <button
              type="button"
              onClick={() => pickModel(bestFree.id, 'Mejor GRATIS activado')}
              className="btn-secondary"
              style={{ padding: '6px 11px', fontSize: 11.5, borderColor: 'rgba(16, 185, 129, 0.45)', color: '#34d399' }}
              title={`Seleccionar ${bestFree.name} (${bestFree.id})`}
            >
              <Gift size={13} /> Mejor GRATIS ($0)
            </button>
          )}
          <button
            type="button"
            onClick={() => fetchCatalog(apiConfig, true)}
            disabled={loading}
            className="btn-secondary"
            style={{ padding: '6px 10px', fontSize: 11.5 }}
            title="Recargar catálogo en vivo desde el proveedor"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} /> {loading ? 'Cargando…' : 'Actualizar'}
          </button>
        </div>
      </div>

      {/* 2. Pestañas intuitivas en una sola fila deslizable (cumple modern-web-guidance: tabs) */}
      <div
        ref={tablistRef}
        className="inspector-tablist model-cat-tabs"
        role="tablist"
        aria-label="Filtrar modelos por categoría"
      >
        {CATEGORY_TABS.map((tab) => {
          const TabIcon = tab.Icon;
          const cnt = counts[tab.id] || 0;
          const selected = category === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected ? 'true' : 'false'}
              onClick={(e) => handleCategoryChange(tab, e.currentTarget)}
              style={{ opacity: cnt === 0 && tab.id !== 'all' ? 0.45 : 1 }}
            >
              <TabIcon size={13} aria-hidden="true" />
              <span>{tab.label}</span>
              <span className="model-tab-count">{cnt}</span>
            </button>
          );
        })}
      </div>

      {/* 3. Buscador semántico (<search>) + Filtro rápido por laboratorio */}
      <search className="model-filter-zone" aria-label="Buscar y filtrar modelos">
        <div className="model-search-inline">
          <label htmlFor={searchInputId} className="visually-hidden">
            Buscar modelo por nombre, laboratorio o fecha
          </label>
          <Search size={14} className="model-search-icon" aria-hidden="true" />
          <input
            id={searchInputId}
            name="model_filter"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar modelo… (ej. claude 5.5, gpt-6.2, gemini 4, qwen4, nemotron, free)"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="form-input model-search-input"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="model-clear-btn"
              aria-label="Limpiar búsqueda"
            >
              Limpiar
            </button>
          )}
        </div>

        {topVendors.length > 0 && (
          <div className="model-vendor-strip" role="group" aria-label="Filtrar por laboratorio">
            <button
              type="button"
              onClick={() => setVendorFilter('all')}
              aria-pressed={vendorFilter === 'all'}
              className={`vendor-chip ${vendorFilter === 'all' ? 'active' : ''}`}
            >
              Todos
            </button>
            {topVendors.map((v) => (
              <button
                key={v.name}
                type="button"
                onClick={() => setVendorFilter(vendorFilter === v.name ? 'all' : v.name)}
                aria-pressed={vendorFilter === v.name}
                className={`vendor-chip ${vendorFilter === v.name ? 'active' : ''}`}
              >
                {v.name} <small>{v.count}</small>
              </button>
            ))}
          </div>
        )}
      </search>

      {error && (
        <div className="warn-box" style={{ padding: '10px 12px', fontSize: 12.5 }}>
          {error}
        </div>
      )}

      {/* 4. Tabla ordenable limpia e intuitiva (cumple modern-web-guidance: sortable-table) */}
      <div
        className="model-table-region"
        role="region"
        aria-labelledby={captionId}
        tabIndex={0}
        style={{ maxHeight: compact ? 270 : 390 }}
      >
        <table id={tableId} ref={tableRef} className="model-data-table">
          <caption id={captionId} className="visually-hidden">
            Modelos de IA disponibles con índice de inteligencia Artificial Analysis, ventana de contexto, fecha de lanzamiento y precio por millón de tokens
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                data-type="text"
                aria-sort={sortCol === 'name' ? sortDir : undefined}
              >
                <button
                  type="button"
                  data-col="name"
                  {...{ commandfor: tableId, command: '--sort' }}
                >
                  <span>Modelo</span>
                  <span className="sort-glyph" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                data-type="number"
                aria-sort={sortCol === 'intelligence' ? sortDir : undefined}
              >
                <button
                  type="button"
                  data-col="intelligence"
                  title="Índice real de inteligencia Artificial Analysis (AA) / Design Arena ELO"
                  {...{ commandfor: tableId, command: '--sort' }}
                >
                  <span>Inteligencia</span>
                  <span className="sort-glyph" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                data-type="number"
                aria-sort={sortCol === 'context' ? sortDir : undefined}
              >
                <button
                  type="button"
                  data-col="context"
                  {...{ commandfor: tableId, command: '--sort' }}
                >
                  <span>Contexto</span>
                  <span className="sort-glyph" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                data-type="number"
                aria-sort={sortCol === 'date' ? sortDir : undefined}
              >
                <button
                  type="button"
                  data-col="date"
                  {...{ commandfor: tableId, command: '--sort' }}
                >
                  <span>Lanzamiento</span>
                  <span className="sort-glyph" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                data-type="number"
                aria-sort={sortCol === 'price' ? sortDir : undefined}
              >
                <button
                  type="button"
                  data-col="price"
                  title="Precio Entrada / Salida por cada 1M de tokens"
                  {...{ commandfor: tableId, command: '--sort' }}
                >
                  <span>Precio (1M)</span>
                  <span className="sort-glyph" aria-hidden="true" />
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && models.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'hsl(var(--text-secondary))' }}>
                  Cargando catálogo actualizado de modelos…
                </td>
              </tr>
            ) : visibleModels.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 22, color: 'hsl(var(--text-muted))' }}>
                  Ningún modelo coincide con este filtro. Pulsa «Todos» o limpia la búsqueda.
                </td>
              </tr>
            ) : (
              visibleModels.map((m) => {
                const isSelected = apiConfig?.model === m.id;
                const isRec = m.categories?.includes('recommended');
                const barPct = m.aaIndex != null ? Math.max(8, Math.min(100, Math.round((m.aaIndex / 66) * 100))) : 0;
                return (
                  <tr
                    key={m.id}
                    onClick={() => pickModel(m.id)}
                    className={`model-tr ${isSelected ? 'selected' : ''}`}
                  >
                    <td data-value={m.name || m.id}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          pickModel(m.id);
                        }}
                        className="model-cell-select-btn"
                        aria-pressed={isSelected}
                      >
                        <CheckCircle2
                          size={15}
                          aria-hidden="true"
                          style={{
                            flexShrink: 0,
                            color: isSelected ? '#10b981' : 'hsl(var(--text-muted))',
                            opacity: isSelected ? 1 : 0.35
                          }}
                        />
                        <span className="model-cell-texts">
                          <span className="model-cell-top">
                            <strong className="model-cell-name">{m.name || m.id}</strong>
                            <span className="model-vendor-tag">{m.vendor}</span>
                            {isRec && category !== 'recommended' && (
                              <span className="model-rec-dot" title="Recomendado">★</span>
                            )}
                          </span>
                          <code className="model-cell-id">{m.id}</code>
                        </span>
                      </button>
                    </td>

                    <td data-value={m.aaIndex ?? (m.arenaElo ? m.arenaElo / 30 : 0)}>
                      {m.aaIndex != null ? (
                        <div className="model-intel-wrap" title={`Artificial Analysis Intelligence Index: ${m.aaIndex}`}>
                          <span className="model-intel-num">AA {m.aaIndex}</span>
                          <span className="model-intel-track" aria-hidden="true">
                            <span className="model-intel-fill" style={{ width: `${barPct}%` }} />
                          </span>
                        </div>
                      ) : m.arenaElo != null ? (
                        <span className="model-elo-text" title={`Design Arena ELO: ${m.arenaElo}`}>
                          ELO {m.arenaElo}
                        </span>
                      ) : (
                        <span className="muted-sm">—</span>
                      )}
                    </td>

                    <td data-value={m.contextLength || 0} className="model-mono-cell">
                      {m.contextLabel || '—'}
                    </td>

                    <td data-value={m.createdTs || 0} className="model-date-cell">
                      {m.releaseDateLabel ? (
                        <time dateTime={new Date(m.createdTs * 1000).toISOString().slice(0, 10)}>
                          {m.releaseDateLabel}
                        </time>
                      ) : (
                        <span className="muted-sm">—</span>
                      )}
                    </td>

                    <td data-value={m.isFree ? 0 : (m.priceCompletionPerM ?? 9999)} className="model-price-cell">
                      <span className={`model-price-pill ${m.isFree ? 'free' : ''}`}>
                        {m.priceLabel}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {filteredModels.length > visibleLimit && (
          <div style={{ padding: 8 }}>
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 60)}
              className="btn-secondary"
              style={{ width: '100%', justifyContent: 'center', fontSize: 12 }}
            >
              Mostrar más modelos ({filteredModels.length - visibleLimit} adicionales)
            </button>
          </div>
        )}
      </div>

      {/* 5. Campo directo con autocompletado (<datalist>) para cualquier ID personalizado */}
      <div className="model-manual-row">
        <label htmlFor={manualInputId} className="overline-label">
          ID exacto del modelo activo (haz clic en la tabla o escribe cualquier ID nuevo)
        </label>
        <input
          id={manualInputId}
          name="active_model_id"
          list={datalistId}
          type="text"
          value={apiConfig?.model || ''}
          onChange={(e) => onSelectModel(e.target.value)}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={`Ej: ${providerMeta?.defaultModel || 'google/gemini-4-carbon'}`}
          className="form-input"
          style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, paddingBlock: 7 }}
        />
        <datalist id={datalistId}>
          {models.slice(0, 160).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </datalist>
      </div>
    </div>
  );
}
