# Arquitectura Técnica — AplicaEmpleo AI

Este documento describe el diseño interno de **AplicaEmpleo AI** para ingenieros y colaboradores que quieran entender, extender o auditar el sistema.

---

## 1. Principios de Diseño

1. **Local-First & Zero Telemetry:** SQLite local en modo WAL, cookies persistentes en disco local y cero envío de credenciales a terceros.
2. **Productores y Consumidores Desacoplados:** ningún portal puede bloquear a otro. El descubrimiento de ofertas, la adaptación IA/PDF y el envío en navegador corren en pools concurrentes independientes.
3. **Veracidad Criptográfica en CV y Formularios:** capa determinista Anti-Prompt-Injection, linter cuantitativo Anti-AI-Slop 5D y verificación obligatoria de confirmación en DOM antes de marcar `applied`.
4. **Seguridad Ética de Cuentas:** cadencia humana con jitter gaussiano, presupuesto horario en portales autenticados, navegador único persistente y aislamiento inmediato ante CAPTCHAs/Cloudflare (cero evasión de anti-bots).

---

## 2. Flujo de Datos y Máquina de Estados (SQLite WAL)

Todas las ofertas residen en `applications_history` dentro de SQLite configurado con:
- `PRAGMA journal_mode = WAL`
- `PRAGMA synchronous = NORMAL`
- `PRAGMA busy_timeout = 8000`
- Cola interna de serialización de escrituras (`withWriteLock`) + transacciones atómicas `BEGIN IMMEDIATE ... RETURNING *` en `claimJobs()`.

```mermaid
stateDiagram-v2
  [*] --> queued: Discovery / Escáner /careers
  queued --> preparing: PrepPool claimJobs(lease)
  preparing --> ready: CV PDF + Carta listos
  preparing --> queued: Lease expirado (Reaper)
  ready --> applying: ApplyPool claimJobs(lease)
  queued --> applying: Envío directo / rápido
  applying --> applied: Confirmación DOM verificada
  applying --> needs_account: Muro de login sin sesión
  applying --> needs_manual: Validación o CAPTCHA aislado
  applying --> failed: Reintentos agotados (>= 2)
  needs_account --> queued: Usuario inicia sesión 1 vez
  needs_manual --> queued: Reencolado manual
```

Deduplicación estricta:
- Índice único parcial `idx_apps_url` sobre `job_url_norm` (URL normalizada sin `utm_*`, hash ni slash final).
- Deduplicación secundaria sobre `(company_name, job_title)` normalizados (sin acentos ni sufijos como `(Remote)`).

---

## 3. Subsistemas del Backend (`server/`)

### 3.1 `agent.js` — Orquestador Concurrente y `PortalGovernor`
`JobApplierAgent.start()` arranca cuatro bucles resilientes en paralelo con `Promise.allSettled`:
- **`discoveryLoop()`**: ejecuta 28 fuentes HTTP/ATS en lotes paralelos, el escáner `/careers` y la cosecha de LinkedIn en dos etapas (`linkedInHarvest`), solo encolando.
- **`prepPool(llmConcurrency)`**: reclama filas `queued`, genera CV adaptado + carta en paralelo con caché LRU de 200 entradas y semáforo de compilación PDF.
- **`applyPool(maxTabs)`**: reclama filas `ready`/`queued` excluyendo dominios saturados, en enfriamiento o pausados; cada envío corre bajo un `withDeadline(job_deadline_sec)` estricto y borra el PDF efímero en `finally`.
- **`reaperLoop()`**: cada 30 s ejecuta `reapExpiredLeases()` y emite telemetría (`queue_stats`, `worker_state`, `portal_state`, `throughput`).

**Escudo Anti-Bloqueo (`PortalGovernor`):**
- Respeta `linkedin_min_gap_sec` (12–180 s en modo live; 25 s por defecto; 0 s en `dry_run`).
- Aplica multiplicador de jitter gaussiano (`1.0×` a `1.45×`) + rampa de calentamiento (`+35%` en las 2 primeras acciones).
- Presupuesto horario en portales con cuenta (`linkedin.com`: 18/h, `getonboard.com`: 25/h) y micro-enfriamiento automático (95–145 s) cada 6 envíos consecutivos.
- Circuit Breaker con backoff exponencial (`15m → 30m → 60m → 120m`) que aísla únicamente el dominio afectado y expone `getSafetyStatus()` por REST y WebSocket.

### 3.2 `browser.js` — `BrowserManager` Singleton
- Mantiene **un único contexto Chromium persistente** sobre `CHROME_SESSION_DIR`, compartido por `applyPool`, `sessions.js` y `quickApplyToJob`.
- Pool de pestañas con cola FIFO, `maxTabs` autocalculado según RAM/CPU (`computeAutoMaxTabs`) y watchdog de 30 s contra pestañas huérfanas.
- `lightweight: true` aborta medios, fuentes y trackers en pestañas en segundo plano (desactivado en pestañas observadas en el visor en vivo).
- Navegador secundario efímero compartido (`withScraperPage`) con auto-apagado tras 3 min de inactividad para fuentes scrapeadas.

### 3.3 `formfiller.js` + `answers.js` — Autofill Universal y Self-Healing
1. **Detección temprana:** muro de login (`needs_account` < 3 s), Cloudflare/CAPTCHA (`anti_bot_challenge`), página sin formulario (`no_form` < 5 s).
2. **Capa determinista (`answers.js`):** 0 ms, multilingüe (ES/EN/PT/CS) cubriendo contacto, prefijos telefónicos, permisos de trabajo/visados con veracidad estricta, EEO, consentimientos, expectativas y experiencia.
3. **Caché persistente (`form_answers`)** + **IA por lotes (`answerFormQuestionsBatch`)**: máximo 1 llamada JSON por paso para preguntas inéditas.
4. **Adaptadores ATS avanzados:** Greenhouse (`react-select`, Google Places `.pac-item`, códigos de seguridad de 8 caracteres), Ashby (`#_systemfield_resume`, botones Yes/No, autocomplete), Lever, Workable, GetOnBoard y LinkedIn Easy Apply.
5. **Auto-reparación (`repairFormErrorsBatch`):** ante errores de validación tras pulsar Submit, recoge los mensajes exactos del DOM, repara solo los campos rechazados y reintenta.

### 3.4 `emailVerifier.js` — Cliente IMAP TLS 993 Nativo
- Implementación pura sobre `tls` de Node.js (cero dependencias externas).
- Framing binario **RFC 3501** para literales `{N}\r\n` fragmentados en múltiples paquetes TCP.
- Decodificación **RFC 2047** (`=?UTF-8?B?...?=` y `=?UTF-8?Q?...?=`).
- Extracción precisa de códigos alfanuméricos de 8 caracteres de Greenhouse, códigos OTP numéricos (4–8 dígitos) y enlaces mágicos de verificación.

### 3.5 `intelligence.js` + `llm.js` + `cvdesign.js`
- **Puerta Anti-Prompt-Injection (`sanitizeJobInput`)**: elimina Unicode invisible e instrucciones maliciosas ocultas en descripciones de empleo.
- **Scoring 10D (`evaluateJob10D`)**: puntuación ponderada 0–100 y grado `A+`–`F`.
- **Linter Anti-AI-Slop 5D (`evaluateAntiSlop5D`)**: mide `Burstiness`, `Specificity`, `SlopFree`, `Fingerprint` y `Voice` con fórmula ponderada `0.6 × media + 0.4 × mínimo`.
- **Compilador PDF 1-Página (`cvdesign.js`)**: renderiza HTML limpio ATS-safe en Chromium headless con auto-calibrado de variables CSS (`--fs`, `--lh`, `--pad-y`, `--sec-gap`) para ocupar exactamente el 90–96% de 1 página A4.

---

## 4. Arquitectura del Frontend (`client/`)

- **Stack:** React 19, Vite 5, **Meta Astryx (`@astryxdesign/core` v0.7.36 + `@astryxdesign/theme-neutral`)** y `lucide-react`.
- **Capas CSS explícitas (`src/layers.css`):** `@layer reset, astryx-base, app;` para preservar la integridad de los componentes Astryx (`Theme`, `Button`, `SegmentedControl`, `Stepper`, `Switch`, `Badge`, `StatusDot`) mientras `src/apple-astryx.css` provee tematización completa Claro/Oscuro.
- **Resiliencia:** `UIErrorBoundary` por vista, reconexión automática de WebSocket con puerto dinámico y telemetría en vivo sin polling agresivo.

---

## 5. Contratos REST y WebSocket Principales

| Canal / Endpoint | Propósito |
| :--- | :--- |
| `GET / POST /api/profile` | Leer/guardar perfil maestro y regenerar CV Base + categorías. |
| `GET / POST /api/config` | Leer/actualizar preferencias y aplicar cambios en caliente al agente activo. |
| `GET /api/queue/stats` | Métricas de cola, tabs activas, `safetyStatus` y throughput/hora. |
| `POST /api/jobs/scan-careers` | Escáner universal `/careers` (Ashby, Greenhouse, Lever, genérico) con encolado prioritario. |
| `GET / POST /api/email-verifier` & `/test` | Configuración y prueba IMAP TLS de Gmail para códigos automáticos. |
| `POST /api/llm/models` & `/test` | Catálogo enriquecido con benchmarks reales y prueba en vivo de los 14 proveedores + Ollama. |
| WS `start_agent` / `stop_agent` | Encender/detener los 4 pools concurrentes. |
| WS `browser_watch` / `set_live_tab` / `browser_input` | Mosaico multi-portal en directo e interacción ratón/teclado. |
| WS `resume_portal` / `pause_portal` / `skip_intervention` | Control granular por dominio sin detener el resto del motor. |
