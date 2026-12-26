import React, { useRef, useState, useEffect } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  MonitorPlay,
  MonitorOff,
  MousePointerClick,
  Keyboard,
  Layers,
  ShieldAlert,
  ExternalLink,
  SkipForward,
  LayoutGrid,
  Maximize2,
  Activity
} from 'lucide-react';
import { showToast } from '../toast';

export default function LiveBrowser({
  socket,
  browserOpen,
  frame,
  gridFrames = [],
  focusNonce = 0,
  tabs = [],
  activeTabId = null,
  onSelectTab
}) {
  const [watching, setWatching] = useState(false);
  const [viewMode, setViewMode] = useState('auto'); // 'auto' | 'grid' | 'single'
  const imgRef = useRef(null);

  const send = (obj) => {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(obj));
  };

  useEffect(() => {
    if (browserOpen && !watching) {
      setWatching(true);
      send({ type: 'browser_watch', data: { on: true } });
    }
    if (!browserOpen && watching) {
      setWatching(false);
      send({ type: 'browser_watch', data: { on: false } });
    }
  }, [browserOpen]);

  useEffect(() => {
    if (focusNonce > 0) setViewMode('single');
  }, [focusNonce]);

  const toggleWatch = () => {
    const next = !watching;
    setWatching(next);
    send({ type: 'browser_watch', data: { on: next } });
  };

  const handleSelectTab = (tabId, forceSingle = false) => {
    if (onSelectTab) onSelectTab(tabId);
    if (forceSingle) setViewMode('single');
    send({ type: 'set_live_tab', data: { tabId } });
    if (!watching) {
      setWatching(true);
      send({ type: 'browser_watch', data: { on: true, tabId } });
    }
  };

  const toViewport = (e) => {
    const rect = imgRef.current.getBoundingClientRect();
    const w = frame?.vw || imgRef.current.naturalWidth;
    const h = frame?.vh || imgRef.current.naturalHeight;
    return {
      x: (e.clientX - rect.left) * (w / rect.width),
      y: (e.clientY - rect.top) * (h / rect.height)
    };
  };

  const handleClick = (e) => {
    if (!watching || !imgRef.current) return;
    const { x, y } = toViewport(e);
    send({ type: 'browser_input', data: { kind: 'click', x, y } });
  };

  const handleWheel = (e) => {
    if (!watching || !imgRef.current) return;
    const { x, y } = toViewport(e);
    send({ type: 'browser_input', data: { kind: 'scroll', x, y, deltaY: e.deltaY } });
  };

  const handleKeyDown = (e) => {
    if (!watching) return;
    if (e.key.length === 1) {
      send({ type: 'browser_input', data: { kind: 'type', text: e.key } });
    } else if (['Enter', 'Tab', 'Backspace', 'Escape'].includes(e.key)) {
      send({ type: 'browser_input', data: { kind: 'key', key: e.key } });
    } else {
      return;
    }
    e.preventDefault();
  };

  if (!browserOpen) {
    return (
      <div className="glass-panel live-browser-panel">
        <div className="side-title">
          <MonitorPlay size={18} style={{ color: 'var(--ae-accent)' }} />
          <span>Mira el navegador del robot en vivo</span>
        </div>
        <p className="muted" style={{ margin: '2px 0 0', fontSize: '13px' }}>
          En cuanto enciendas el piloto automático, verás aquí en directo cómo rellena cada solicitud en varios portales al mismo tiempo.
        </p>
      </div>
    );
  }

  const currentTabId = frame?.tabId || activeTabId || (tabs[0]?.tabId ?? null);
  const tabMetaMap = new Map(tabs.map((t) => [String(t.tabId), t]));
  const simultaneousCount = Math.max(gridFrames.length, tabs.length);
  const canShowMosaic = gridFrames.length >= 2;
  const isMosaicActive = watching && canShowMosaic && viewMode !== 'single';

  return (
    <div className="glass-panel live-browser-panel">
      <div
        className="side-title"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <MonitorPlay size={18} style={{ color: 'var(--ae-accent)' }} />
          <span>Navegador en vivo</span>
          {simultaneousCount > 0 && (
            <Badge
              variant="success"
              label={`${simultaneousCount} ${simultaneousCount === 1 ? 'portal activo' : 'portales a la vez'}`}
            />
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {watching && (canShowMosaic || viewMode === 'single') && simultaneousCount >= 2 && (
            <SegmentedControl
              size="sm"
              value={isMosaicActive ? 'grid' : 'single'}
              onChange={(v) => setViewMode(v)}
              label="Modo de pantalla"
            >
              <SegmentedControlItem value="grid" label={`Todas (${gridFrames.length || tabs.length})`} icon={<LayoutGrid size={12} />} />
              <SegmentedControlItem value="single" label="Grande" icon={<Maximize2 size={12} />} />
            </SegmentedControl>
          )}

          <Button
            size="sm"
            variant={watching ? 'secondary' : 'primary'}
            label={watching ? 'Pausar vista' : 'Ver en vivo'}
            icon={watching ? <MonitorOff size={14} /> : <MonitorPlay size={14} />}
            onClick={toggleWatch}
          />
        </div>
      </div>

      {tabs.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
          {tabs.map((t, idx) => {
            const isSelected = !isMosaicActive && String(currentTabId) === String(t.tabId);
            const tabTitle = t.title || t.jobTitle || t.label || '';
            return (
              <button
                key={t.tabId || idx}
                type="button"
                onClick={() => handleSelectTab(t.tabId, true)}
                className={`careers-preset-chip ${isSelected ? 'active' : ''}`}
                title={`Ver #${idx + 1}: ${t.portal || t.domain || 'Web'} — ${tabTitle}`}
              >
                <Layers size={12} />
                <strong>#{idx + 1} {t.portal || t.domain || 'Portal'}</strong>
                {tabTitle && (
                  <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.8 }}>
                    · {tabTitle}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <p className="muted" style={{ margin: '2px 0 12px', fontSize: '12.5px' }}>
        {!watching
          ? 'Pulsa «Ver en vivo» para observar o tomar el control de cualquier pestaña.'
          : isMosaicActive
            ? 'Cada cuadro es un portal distinto avanzando al mismo tiempo. Haz clic en cualquiera para verlo en grande.'
            : 'Vista interactiva: puedes hacer clic, bajar con la rueda o escribir directamente en la ventana.'}
      </p>

      {isMosaicActive && (
        <div className="live-mosaic-grid">
          {gridFrames.map((tile, idx) => {
            const meta = tabMetaMap.get(String(tile.tabId)) || {};
            const portalName = tile.portal || meta.portal || tile.domain || meta.domain || 'Portal';
            const jobTitle = tile.title || meta.title || meta.jobTitle || meta.label || 'Procesando oferta…';
            const stepText = tile.step || meta.step || 'Rellenando formulario…';

            return (
              <div key={tile.tabId || idx} className={`live-mosaic-tile ${tile.isChallenge ? 'is-challenge' : ''}`}>
                <div className="live-mosaic-head">
                  <div className="live-mosaic-portal">
                    <span className="live-mosaic-dot" aria-hidden="true" />
                    <strong>#{idx + 1} · {portalName}</strong>
                  </div>
                  <button
                    type="button"
                    className="live-mosaic-zoom-btn"
                    onClick={() => handleSelectTab(tile.tabId, true)}
                  >
                    <Maximize2 size={11} /> Ampliar
                  </button>
                </div>

                <div
                  className="live-mosaic-viewport"
                  onClick={() => handleSelectTab(tile.tabId, true)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectTab(tile.tabId, true);
                    }
                  }}
                >
                  <img src={tile.img} alt={`Vista en directo de ${portalName}`} draggable={false} />
                  {tile.isChallenge && (
                    <div className="live-mosaic-challenge-badge" onClick={(e) => e.stopPropagation()}>
                      <span><ShieldAlert size={12} /> Comprobación humana (aislado)</span>
                      <button
                        type="button"
                        className="live-mosaic-skip-btn"
                        onClick={() => {
                          const dom = tile.domain || portalName;
                          send({ type: 'pause_portal', data: { domain: dom, disableSource: true } });
                          showToast(`Portal ${dom} omitido. Los demás siguen funcionando.`, 'success');
                        }}
                      >
                        <SkipForward size={11} /> Omitir
                      </button>
                    </div>
                  )}
                </div>

                <div className="live-mosaic-foot">
                  <div className="live-mosaic-job" title={jobTitle}>{jobTitle}</div>
                  <div className="live-mosaic-step">
                    <Activity size={11} />
                    <span>{stepText}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {watching && !isMosaicActive && (
        <>
          {frame?.isChallenge && (
            <div role="alert" className="challenge-inline-notice">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
                <ShieldAlert size={15} />
                <span>Este sitio pide una verificación humana ({frame.domain || 'portal protegido'})</span>
              </div>
              <p style={{ margin: '0 0 10px', fontSize: 12.5 }}>
                Respetamos la seguridad de cada sitio: no saltamos CAPTCHAs automáticamente. Este portal queda aislado para que el resto siga funcionando, o puedes abrir la oferta directamente en tu navegador:
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  size="sm"
                  variant="primary"
                  label={`Omitir ${frame.domain || 'este portal'}`}
                  icon={<SkipForward size={13} />}
                  onClick={() => {
                    const dom = frame.domain || '';
                    send({ type: 'pause_portal', data: { domain: dom, disableSource: true } });
                    showToast(`Portal ${dom || 'actual'} omitido. El resto sigue aplicando.`, 'success');
                  }}
                />
                {canShowMosaic && (
                  <Button size="sm" variant="secondary" label="Ver los otros portales" icon={<LayoutGrid size={13} />} onClick={() => setViewMode('grid')} />
                )}
                {frame.url && (
                  <Button size="sm" variant="secondary" label="Abrir en mi navegador" icon={<ExternalLink size={13} />} href={frame.url} target="_blank" rel="noreferrer" />
                )}
              </div>
            </div>
          )}

          <div className="live-browser-stage" tabIndex={0} onKeyDown={handleKeyDown}>
            {frame?.img ? (
              <img
                ref={imgRef}
                src={frame.img}
                alt="Navegador del piloto en directo"
                onClick={handleClick}
                onWheel={handleWheel}
                draggable={false}
              />
            ) : (
              <div className="live-browser-waiting">Conectando con la pestaña activa…</div>
            )}
            <div className="live-browser-hints">
              <span><MousePointerClick size={12} /> clic = clic real</span>
              <span><Keyboard size={12} /> escribe cuando quieras</span>
              {frame?.url && (
                <span style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.75 }}>
                  {frame.url}
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
