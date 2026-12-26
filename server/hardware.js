// hardware.js — Detección de hardware (RAM, GPU/VRAM) y catálogo de modelos
// locales de Ollama con recomendación ajustada al equipo del usuario.
//
// La detección es "best-effort" y nunca rompe el flujo: si no se puede leer la
// GPU, se informa solo de la RAM y las recomendaciones asumen CPU.
//
// El catálogo se mantiene al día con la biblioteca pública de Ollama
// (ollama.com/library) — generación 2026: qwen3/qwen3.6, gemma4, llama4,
// phi4, deepseek-r1, mistral-small. Última revisión: julio 2026.

import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';

const runFile = promisify(execFile);

// -------------------------------------------------------------
// CATÁLOGO DE MODELOS LOCALES (tags de ollama.com/library) — generación 2026
// minRamGb: RAM total del sistema recomendada para ir cómodo (con ~4-6 GB de margen)
// vramFitGb: si la VRAM >= este valor, el modelo cabe íntegro en GPU (acelera mucho)
// quality: 1-5 (para elegir el "mejor que cabe" como recomendado)
// -------------------------------------------------------------
export const LOCAL_MODEL_CATALOG = [
  { tag: 'gemma4:e2b', name: 'Gemma 4 (E2B)', author: 'Google', sizeGb: 2, minRamGb: 4, vramFitGb: 3, quality: 2, note: 'Diminuto (2.3B efectivos). Solo para equipos mínimos.' },
  { tag: 'phi4-mini:3.8b', name: 'Phi-4 Mini (3.8B)', author: 'Microsoft', sizeGb: 2.5, minRamGb: 6, vramFitGb: 4, quality: 3, note: 'El mejor razonamiento por GB en CPU pura (30-50 tok/s).' },
  { tag: 'llama3.2:3b', name: 'Llama 3.2 (3B)', author: 'Meta', sizeGb: 2.0, minRamGb: 6, vramFitGb: 4, quality: 3, note: 'El clásico ligero. Funciona en cualquier equipo.' },
  { tag: 'qwen3:4b', name: 'Qwen 3 (4B)', author: 'Alibaba', sizeGb: 2.6, minRamGb: 6, vramFitGb: 4, quality: 4, note: 'Generación 2026: multilingüe y rápido en CPU. Gran salto por su peso.' },
  { tag: 'gemma4:9b', name: 'Gemma 4 (9B)', author: 'Google', sizeGb: 5.5, minRamGb: 10, vramFitGb: 7, quality: 4, note: 'Multimodal (visión) y muy buen español.' },
  { tag: 'qwen3:8b', name: 'Qwen 3 (8B)', author: 'Alibaba', sizeGb: 5, minRamGb: 10, vramFitGb: 7, quality: 4, note: 'El compromiso calidad/velocidad para automatización en casa.' },
  { tag: 'mistral:7b', name: 'Mistral (7B)', author: 'Mistral AI', sizeGb: 4.1, minRamGb: 10, vramFitGb: 6, quality: 4, note: 'Redacción persuasiva europea: buen redactor de cartas.' },
  { tag: 'deepseek-r1:7b', name: 'DeepSeek R1 (7B)', author: 'DeepSeek', sizeGb: 4.7, minRamGb: 10, vramFitGb: 6, quality: 4, note: 'Destilado de razonamiento. Bueno en preguntas lógicas.' },
  { tag: 'gemma4:12b', name: 'Gemma 4 (12B)', author: 'Google', sizeGb: 7.5, minRamGb: 12, vramFitGb: 10, quality: 5, note: 'Calidad casi-cloud en español. Nuestro favorito ligero (tu modelo actual).' },
  { tag: 'qwen3:14b', name: 'Qwen 3 (14B)', author: 'Alibaba', sizeGb: 9, minRamGb: 14, vramFitGb: 12, quality: 5, note: 'Precisión alta en extracción y cuestionarios.' },
  { tag: 'deepseek-r1:14b', name: 'DeepSeek R1 (14B)', author: 'DeepSeek', sizeGb: 9, minRamGb: 14, vramFitGb: 12, quality: 5, note: 'Razonamiento profundo local (MATH 82-88%).' },
  { tag: 'phi4:14b', name: 'Phi-4 (14B)', author: 'Microsoft', sizeGb: 9.1, minRamGb: 14, vramFitGb: 12, quality: 5, note: 'El mejor razonamiento-por-GB de Microsoft.' },
  { tag: 'mistral-small:22b', name: 'Mistral Small (22B)', author: 'Mistral AI', sizeGb: 13, minRamGb: 20, vramFitGb: 16, quality: 5, note: 'Salto de calidad europeo. Redacción top.' },
  { tag: 'qwen3.6:27b', name: 'Qwen 3.6 (27B)', author: 'Alibaba', sizeGb: 17, minRamGb: 26, vramFitGb: 22, quality: 5, note: '⭐ EL MEJOR LOCAL DE 2026: MMLU 84%, 201 idiomas, 262K contexto.' },
  { tag: 'qwen3:32b', name: 'Qwen 3 (32B)', author: 'Alibaba', sizeGb: 20, minRamGb: 28, vramFitGb: 26, quality: 4, note: 'Generación anterior: el 27B de Qwen 3.6 lo supera pesando menos.' },
  { tag: 'llama3.3:70b', name: 'Llama 3.3 (70B)', author: 'Meta', sizeGb: 40, minRamGb: 52, vramFitGb: 48, quality: 4, note: 'Potente pero lento en CPU (solo estaciones con mucha RAM).' }
];

// -------------------------------------------------------------
// DETECCIÓN DE HARDWARE
// -------------------------------------------------------------

// VRAM estimada por GPU (GB). Devuelve [{ name, vramGb }]
async function detectGpus() {
  const gpus = [];
  if (process.platform === 'win32') {
    // 1) NVIDIA: nvidia-smi da la VRAM exacta
    try {
      const { stdout } = await runFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeout: 5000 });
      for (const line of stdout.split('\n')) {
        const m = line.trim().match(/^(.+),\s*(\d+)$/);
        if (m) gpus.push({ name: m[1].trim(), vramGb: Math.round((parseInt(m[2], 10) / 1024) * 10) / 10 });
      }
      if (gpus.length) return gpus;
    } catch { /* sin nvidia-smi: seguir */ }
    // 2) Cualquier GPU vía CIM (AdapterRAM es un DWORD de 32 bits: se satura en ~4 GB)
    try {
      const ps = 'Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name)|$($_.AdapterRAM)" }';
      const { stdout } = await runFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 8000 });
      for (const line of stdout.split('\n')) {
        const m = line.trim().match(/^(.+)\|(\d+)$/);
        if (m) {
          const bytes = parseInt(m[2], 10);
          let gb = Math.round((bytes / (1024 ** 3)) * 10) / 10;
          if (gb >= 3.9 && gb <= 4.1) gb = 4; // techo conocido de AdapterRAM
          gpus.push({ name: m[1].trim(), vramGb: gb, estimated: true });
        }
      }
      // Si algún valor parece topado (>= 4 GB), preferir la VRAM real del registro
      // (HardwareInformation.qwMemorySize, un QWORD sin techo). Best-effort: si no se
      // puede leer, se etiqueta el valor como mínimo aproximado en vez de afirmarlo.
      if (gpus.some((g) => g.vramGb >= 4)) {
        const reg = await readRegistryVram();
        for (const g of gpus) {
          if (g.vramGb < 4) continue;
          const match = reg.find((r) => r.name && (r.name === g.name || r.name.includes(g.name) || g.name.includes(r.name)));
          if (match && match.vramGb > 0) {
            g.vramGb = match.vramGb;
            g.estimated = false;
            g.source = 'registry';
          } else {
            g.vramNote = 'aprox./mín.'; // AdapterRAM saturado y sin dato de registro
          }
        }
      }
    } catch { /* sin datos de GPU */ }
  }
  return gpus;
}

// Lee la VRAM real por adaptador desde el registro (clase de adaptadores de pantalla).
// qwMemorySize es un QWORD: no sufre el techo de 4 GB de AdapterRAM.
// Best-effort: cualquier fallo (permisos, clave ausente) devuelve [].
async function readRegistryVram() {
  const ps = "Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d{4}$' } | ForEach-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if ($p -and $p.'HardwareInformation.qwMemorySize') { \"$($p.DriverDesc)|$($p.'HardwareInformation.qwMemorySize')\" } }";
  let stdout = '';
  try {
    ({ stdout } = await runFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 8000 }));
  } catch (e) {
    // Algunas subclaves protegidas provocan errores no terminantes y PowerShell sale
    // con código 1 aunque el stdout traiga datos válidos: salvarlo si existe.
    stdout = (e && typeof e.stdout === 'string') ? e.stdout : '';
  }
  const out = [];
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(.+)\|(\d+)$/);
    if (m) {
      const bytes = parseInt(m[2], 10);
      if (bytes > 0) out.push({ name: m[1].trim(), vramGb: Math.round((bytes / (1024 ** 3)) * 10) / 10 });
    }
  }
  return out;
}

export async function getHardwareInfo() {
  const ramGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const gpus = await detectGpus();
  const maxVramGb = gpus.length ? Math.max(...gpus.map((g) => g.vramGb || 0)) : 0;
  return {
    ramGb,
    cpuCores: os.cpus()?.length || 0,
    cpuModel: os.cpus()?.[0]?.model || '',
    gpus,
    maxVramGb,
    platform: process.platform
  };
}

// -------------------------------------------------------------
// RECOMENDACIÓN: qué modelos caben y cuál es el mejor para este equipo
// -------------------------------------------------------------
export function recommendLocalModels(hw) {
  const ram = hw?.ramGb || 8;
  const vram = hw?.maxVramGb || 0;

  const evaluated = LOCAL_MODEL_CATALOG.map((m) => {
    const fitsRam = ram >= m.minRamGb;
    // "Cómodo": margen de 2 GB sobre el mínimo; "Justo": cumple el mínimo raspado
    const comfort = !fitsRam ? 'no' : (ram >= m.minRamGb + 2 ? 'comfortable' : 'tight');
    const gpuBoost = vram > 0 && vram >= m.vramFitGb;
    return { ...m, fitsRam, comfort, gpuBoost };
  });

  // Recomendado: el de mayor calidad que quepa CÓMODO; dentro de la misma calidad,
  // el MÁS CAPAZ que aún quepa (minRamGb más alto — un equipo con RAM de sobra
  // merece el modelo grande, no el pequeño). Desempate final: menor descarga.
  const pickBest = (list) => list.sort((a, b) => (b.quality - a.quality) || (b.minRamGb - a.minRamGb) || (a.sizeGb - b.sizeGb))[0];
  const comfortable = evaluated.filter((m) => m.comfort === 'comfortable');
  const tight = evaluated.filter((m) => m.comfort === 'tight');
  const recommended = pickBest(comfortable) || pickBest(tight) || null;

  return evaluated.map((m) => ({
    tag: m.tag, name: m.name, author: m.author, sizeGb: m.sizeGb,
    minRamGb: m.minRamGb, quality: m.quality, note: m.note,
    fitsRam: m.fitsRam, comfort: m.comfort, gpuBoost: m.gpuBoost,
    recommended: recommended ? m.tag === recommended.tag : false
  }));
}
