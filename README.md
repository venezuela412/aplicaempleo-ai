<div align="center">

# AplicaEmpleo AI

### Tu piloto automático local-first de búsqueda de empleo · Multi-Portal · 0% AI Slop · Meta Astryx UI

[![Node.js >= 22](https://img.shields.io/badge/Node.js-%E2%89%A522-15803d?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![React 19 + Meta Astryx](https://img.shields.io/badge/UI-React%2019%20%C3%97%20Meta%20Astryx-0071e3?style=for-the-badge&logo=react&logoColor=white)](https://github.com/meta/astryx)
[![Playwright Concurrent](https://img.shields.io/badge/Motor-Playwright%20Multi--Portal-2ea44f?style=for-the-badge)](https://playwright.dev/)
[![SQLite WAL](https://img.shields.io/badge/Persistencia-SQLite%20WAL-0f172a?style=for-the-badge&logo=sqlite&logoColor=white)](https://www.sqlite.org/wal.html)
[![Tests 9/9](https://img.shields.io/badge/Tests-9%2F9%20Suites%20Passing-16a34a?style=for-the-badge)](#pruebas-automatizadas)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge)](LICENSE)

**Postula a decenas de empresas reales en paralelo mientras duermes — con tu CV adaptado en 1 página exacta, escritura 100% humana (cero clichés de IA), lectura automática de códigos Gmail y protección anti-bloqueo con ritmo humano.**

[Empieza en 3 minutos (ELI5)](#-empieza-en-3-minutos-modo-eli5) · [Guía para principiantes](docs/ELI5_GUIDE.md) · [Arquitectura técnica](docs/ARCHITECTURE.md) · [Escudo Anti-Bloqueo](#%EF%B8%8F-escudo-anti-bloqueo-y-ética)

</div>

---

## ✨ Interfaz Apple × Meta Astryx (Modo Claro y Oscuro)

Construida sobre **[@astryxdesign/core](https://github.com/meta/astryx)** (`@astryxdesign/theme-neutral`) y **React 19** con simplicidad **ELI5** (*Explain Like I'm 5*): una persona sin conocimientos técnicos entiende exactamente qué hacer en 30 segundos.

| Modo Claro (Apple / Astryx Neutral) | Modo Oscuro (Pro Studio) |
| :---: | :---: |
| ![AplicaEmpleo AI — Modo Claro](docs/screenshots/dashboard-light.png) | ![AplicaEmpleo AI — Modo Oscuro](docs/screenshots/dashboard-dark.png) |

---

## 🚀 Empieza en 3 minutos (Modo ELI5)

> **100% privado en tu ordenador.** Tu currículum, tus cookies de sesión, tus claves de IA y tu historial nunca se suben a servidores de terceros.

### Requisitos
- **[Node.js 22+](https://nodejs.org/)** instalado en tu Windows, macOS o Linux.
- *(Opcional)* **[Ollama](https://ollama.com/download)** si quieres usar IA **100% gratis y offline**, o una API key de **OpenRouter** (incluye modelos gratis `$0`), **Gemini**, **Venice**, **OpenAI**, **Claude**, **DeepSeek** o **Groq**.

### Arrancar en 1 solo comando

```bash
git clone https://github.com/venezuela412/aplicaempleo-ai.git
cd aplicaempleo-ai
node run.js
```

> **¿Qué hace `node run.js` solo?** Instala las dependencias la primera vez, descarga Chromium si falta, compila la interfaz web, arranca el servidor local en `http://localhost:3001` y te abre la app en tu navegador automáticamente.

### Los 3 pasos dentro de la app
1. **Sube tu CV en PDF** en **Mi CV** → el sistema extrae tus logros reales y genera tu CV ejecutivo de 1 página exacta (con auditoría **0% AI Slop**).
2. **Escribe qué trabajo buscas** en **Inicio** (o pega directamente la página `/careers` de tu empresa soñada: `fal.ai/careers`, `linear.app/careers`, `boards.greenhouse.io/stripe`…).
3. **Pulsa «Buscar y postular por mí»** → observa en el mosaico en vivo cómo trabaja en múltiples portales en paralelo con ritmo humano protegido.

📖 ¿Prefieres una explicación paso a paso sin nada de jerga técnica? Lee la **[Guía ELI5 ilustrada](docs/ELI5_GUIDE.md)**.

---

## 🧠 ¿Por qué AplicaEmpleo AI consigue entrevistas donde otros bots fallan?

La mayoría de bots masivos fallan por tres razones: **envían spam a ofertas incompatibles**, **usan CVs genéricos llenos de clichés de IA** (*"passionate, results-driven synergy"*) y **queman la cuenta de LinkedIn** haciendo clics mecánicos cada 2 segundos.

AplicaEmpleo AI resuelve los tres problemas desde la raíz:

| Capacidad | Qué hace exactamente | Resultado real |
| :--- | :--- | :--- |
| **Motor Concurrente Multi-Portal** | 4 pools independientes (`Discovery`, `Prep`, `Apply`, `Reaper`) sobre **SQLite WAL con leases atómicos** y un **único Chromium persistente** (`BrowserManager`). | Varios portales aplican a la vez; si uno se pausa, los demás nunca se detienen. |
| **Escáner Universal `/careers`** | Pega cualquier URL (`/careers`, Ashby, Greenhouse, Lever) y filtra por departamento (ej. *Marketing*, *Engineering*). | Acceso directo a vacantes frescas sin pasar por agregadores saturados. |
| **Scoring 10D + Arquetipos** | Evalúa cada oferta en 10 dimensiones (encaje de rol, seniority, idioma, remoto, evidencia STAR+R, directness ATS) con grados **A+ a F**. | Solo ataca ofertas donde tienes probabilidad real de entrevista. |
| **CV 1 Página + 0% AI Slop (5D)** | Adapta tus hechos reales al idioma de la oferta (EN/ES), autocalibra la tipografía al 90–96% de 1 hoja A4, audita 5 métricas humanas (*Burstiness, Specificity, Slop-Free, Fingerprint, Voice*) y **borra los PDFs temporales tras cada envío**. | Pasa filtros BM25/ATS y el escaneo humano de 6 segundos sin llenar tu disco duro. |
| **Auto-Verificador Gmail (IMAP TLS)** | Cliente IMAP nativo sobre TLS 993 (cero dependencias externas, framing RFC 3501 y MIME RFC 2047) que lee códigos de 8 caracteres de **Greenhouse**, OTPs numéricos y enlaces mágicos. | Confirma automáticamente las solicitudes que piden verificación por email. |
| **Autofill Universal + Self-Healing** | Motor determinista multilingüe (ES/EN/PT/CS) a **0 ms** + caché SQLite + llamadas IA por lotes JSON + auto-reparación ante errores de validación en Greenhouse, Lever, Ashby, Workable y LinkedIn Easy Apply. | Formularios complejos completados en segundos con verificación obligatoria de confirmación antes de marcar `applied`. |
| **Suite Interview Getter** | Para cada vacante genera un mensaje directo de LinkedIn (<200 caracteres, sin AI slop), enlace de búsqueda del Hiring Manager y una **Battle Card STAR+R** con defensas a objeciones. | Convierte postulaciones en conversaciones directas con reclutadores. |
| **Hub de 14 Proveedores IA + Ollama** | Clasifica modelos por benchmarks reales (*Artificial Analysis*, *Arena ELO*), **GRATIS (`$0`)**, velocidad y precio, con detección automática de tu GPU/RAM para Ollama local. | Libertad total para correr gratis en local o con los mejores modelos cloud. |

---

## 🛡️ Escudo Anti-Bloqueo y Ética

AplicaEmpleo AI protege tus cuentas con **cadencia humana real y transparencia total**, sin prácticas destructivas ni ilegales:

- **Cadencia con jitter gaussiano**: en portales con cuenta (LinkedIn, GetOnBoard) nunca dispara acciones a intervalos mecánicos fijos; aplica variación acampanada natural (`linkedin_min_gap_sec`, ≥ 25 s por defecto + rampa de calentamiento).
- **Presupuesto horario protector y micro-enfriamiento**: limita la velocidad por hora en LinkedIn (máx. 18/h por defecto) e introduce pausas humanas automáticas cada 6 postulaciones seguidas, mientras los ATS públicos directos (Ashby, Greenhouse, Lever, Workable) siguen fluyendo en paralelo.
- **Perfil único de navegador**: un solo Chromium persistente comparte tus sesiones reales (sin múltiples procesos peleándose por el perfil ni pestañas zombi gracias al watchdog de 30 s).
- **Cero evasión de CAPTCHAs ni anti-bots**: jamás intenta resolver ni burlar CAPTCHAs, Cloudflare Turnstile, hCaptcha o GeeTest. Si un portal muestra un desafío o exige cuenta, **el Circuit Breaker con backoff exponencial aísla únicamente ese dominio**, te avisa en un banner no bloqueante para que decidas resolverlo a mano u omitirlo, y el resto del motor continúa sin interrupciones.
- **100% veracidad en el CV**: prohibido inventar empresas, fechas, títulos, métricas o permisos legales. Si una oferta exige residencia o visado incompatible, el motor responde con honestidad o la descarta.

---

## 🏗️ Arquitectura General

```mermaid
flowchart LR
  subgraph UI["Interfaz React 19 × Meta Astryx (Claro / Oscuro)"]
    D["Inicio (ELI5 3 Pasos + Escudo + /careers)"]
    K["Kanban 10D + Outreach + Battle Card"]
    C["CV 1-Página + Auditor 5D"]
    S["Cuentas + Gmail IMAP TLS"]
    L["Cerebro IA (14 Cloud + Ollama)"]
  end

  subgraph Core["Servidor Node.js ESM (Express + WebSocket)"]
    DISC["DiscoveryLoop\n28 fuentes + /careers + LinkedIn"]
    DB[("SQLite WAL\nCola con Leases Atómicos\n+ Caché de Respuestas")]
    PREP["PrepPool (IA)\nCV 1-página + Carta 0% Slop"]
    APPLY["ApplyPool (Playwright)\nBrowserManager único +\nPortalGovernor Anti-Bloqueo"]
    IMAP["EmailVerifier\nIMAP TLS 993 (Greenhouse/OTP)"]
  end

  UI <-->|REST + WebSocket + Mosaico en vivo| Core
  DISC --> DB
  DB --> PREP
  PREP --> DB
  DB --> APPLY
  APPLY <--> IMAP
```

Consulta el desglose completo de módulos, esquema SQLite, máquina de estados y contratos WebSocket en **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## 🧪 Pruebas Automatizadas

El proyecto incluye **9 suites automatizadas** que cubren concurrencia SQLite WAL, formularios ATS reales en fixtures HTML, escáner `/careers`, IMAP TLS RFC 3501, inteligencia 10D/5D y el Escudo Anti-Bloqueo:

```bash
# Ejecutar las 9 suites del backend
npm test

# Compilar el cliente React 19 + Meta Astryx
npm run build

# Modo desarrollo (Vite HMR + backend)
npm run dev
```

| Suite | Qué verifica |
| :--- | :--- |
| `queue.test.js` | 8 workers reclamando 100 ofertas en paralelo (`0` colisiones, `0 SQLITE_BUSY`, recuperación de leases caducados). |
| `formfiller.fixtures.test.js` | 9 fixtures HTML (Greenhouse, multipaso Lever/Workable, muro login <3s, sin formulario <5s, `role=combobox`, auto-reparación IA, Ashby). |
| `orchestrator.dryrun.test.js` | 4 pestañas simultáneas reales, circuit breaker aislado, `0` filas colgadas y `0` PDFs temporales huérfanos. |
| `linkedin.parse.test.js` | Parseo limpio de tarjetas y detección de redirecciones `/feed` / `/authwall` / `/checkpoint`. |
| `answers.truth.test.js` | Reglas de veracidad en visados, ubicación, idiomas, elegibilidad y cartas bilingües EN/ES. |
| `intelligence.test.js` | Puerta anti-Prompt-Injection, Arquetipos, Scoring 10D, Linter Anti-Slop 5D, Outreach y Catálogo IA 2026. |
| `emailVerifier.test.js` | Framing binario RFC 3501, MIME RFC 2047 UTF-8, códigos Greenhouse de 8 caracteres, OTP y enlaces mágicos. |
| `careersScanner.test.js` | Autodetección en vivo de `/careers` (Ashby/Greenhouse/Lever) y filtrado por departamento. |
| `safetyGovernor.test.js` | Gap protector LinkedIn (≥25s), jitter gaussiano, tope horario, micro-enfriamiento y backoff exponencial. |

---

## 📂 Estructura del Repositorio

```text
aplicaempleo-ai/
├── run.js                    # Arranque unificado en 1 comando (instala, compila y abre la app)
├── package.json              # Scripts raíz (start, dev, build, test, setup)
├── server/
│   ├── server.js             # API REST Express + WebSocket en tiempo real
│   ├── agent.js              # Orquestador concurrente + PortalGovernor Anti-Bloqueo
│   ├── browser.js            # BrowserManager único (Chromium persistente + watchdog)
│   ├── database.js           # SQLite WAL + leases atómicos + caché de respuestas
│   ├── formfiller.js         # Autofill universal multi-paso + Self-Healing + Ashby/Greenhouse
│   ├── answers.js            # Motor determinista multilingüe (ES/EN/PT/CS) a 0 ms
│   ├── llm.js                # Hub 14 proveedores cloud + Ollama + Prompts Anti-Slop
│   ├── intelligence.js       # Scoring 10D, Arquetipos, Anti-Slop 5D y Battle Cards
│   ├── cvdesign.js           # Compilador PDF 1-página exacta con auto-calibrado tipográfico
│   ├── emailVerifier.js      # Cliente IMAP TLS 993 nativo (códigos Greenhouse / OTP / enlaces)
│   ├── sources.js            # 28 fuentes + Escáner Universal /careers
│   ├── domainRules.js        # Clasificador previo de dominios (ATS directo vs login)
│   └── tests/                # 9 suites de pruebas automatizadas
├── client/
│   └── src/
│       ├── App.jsx           # Shell React 19 × Meta Astryx (Claro / Oscuro)
│       ├── apple-astryx.css  # Sistema visual Apple × Meta Astryx (@layer app)
│       └── components/       # Dashboard ELI5, CareersSniper, JobTracker, CVAlchemist, Sessions, LLMHub
├── desktop/                  # Envoltorio opcional de escritorio Electron
└── docs/
    ├── ELI5_GUIDE.md         # Guía ilustrada paso a paso para cualquier usuario
    ├── ARCHITECTURE.md       # Documentación profunda de ingeniería
    └── screenshots/          # Capturas sanitizadas en Claro y Oscuro
```

---

## 🤝 Contribuir y Licencia

Las mejoras en adaptadores de ATS, pruebas, traducciones y accesibilidad son bienvenidas. Consulta [CONTRIBUTING.md](CONTRIBUTING.md).

Distribuido bajo licencia **[MIT](LICENSE)**.
