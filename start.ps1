# start.ps1 — Lanzador de AplicaEmpleo AUTOMATICO con "cierre limpio" garantizado.
#
# Usa un Windows Job Object con JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE asignado a ESTE proceso.
# Como todos los hijos (node run.js, server.js, vite, Chromium de Playwright) heredan el job,
# al cerrar la ventana (X) o pulsar Ctrl+C el sistema operativo mata TODO el arbol de procesos.
# Ningun node.exe ni chrome.exe de este proyecto queda en memoria.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
Set-Location $root

Write-Host "======================================================="
Write-Host "  APLICAEMPLEO AUTOMATICO - Lanzador (cierre limpio)"
Write-Host "======================================================="

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "[ERROR] Node.js no esta instalado. Instalalo desde https://nodejs.org" -ForegroundColor Red
  Read-Host "Pulsa Enter para salir"
  exit 1
}

# --- Definicion Win32 del Job Object (compilada una sola vez) ---
if (-not ('JobMgr' -as [type])) {
  $src = @'
using System;
using System.Runtime.InteropServices;

public static class JobMgr {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")]
  public static extern bool SetInformationJobObject(IntPtr h, int t, IntPtr p, uint l);
  [DllImport("kernel32.dll")]
  public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll")]
  public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

  [StructLayout(LayoutKind.Sequential)]
  public struct BasicLimit {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IoCounters {
    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct ExtendedLimit {
    public BasicLimit BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }
}
'@
  Add-Type -TypeDefinition $src -Language CSharp
}

# Crear el Job Object y activar KILL_ON_JOB_CLOSE (0x2000)
$job = [JobMgr]::CreateJobObject([IntPtr]::Zero, $null)
$ext = New-Object 'JobMgr+ExtendedLimit'
$basic = New-Object 'JobMgr+BasicLimit'
$basic.LimitFlags = 0x2000            # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
$ext.BasicLimitInformation = $basic
$size = [System.Runtime.InteropServices.Marshal]::SizeOf([Type]'JobMgr+ExtendedLimit')
$ptr  = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($size)
[System.Runtime.InteropServices.Marshal]::StructureToPtr($ext, $ptr, $false)
[void][JobMgr]::SetInformationJobObject($job, 9, $ptr, $size)   # 9 = JobObjectExtendedLimitInformation
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)

# Asignar ESTE proceso (PowerShell) al job => todos sus hijos heredan el job automaticamente.
$me = [JobMgr]::OpenProcess(0x1F0FFF, $false, $PID)   # PROCESS_ALL_ACCESS
$assigned = $false
try { $assigned = [JobMgr]::AssignProcessToJobObject($job, $me) } catch { Write-Host "[AVISO] No se pudo anclar el job al proceso (uso respaldo)." -ForegroundColor Yellow }

Write-Host "[INFO] Iniciando AplicaEmpleo AUTOMATICO... (cierra esta ventana cuando quieras; se cerrara todo sin dejar procesos)"
Write-Host ""

# Marca temporal del arranque: el barrido final SOLO tocara procesos creados
# despues de este momento (nunca una instancia previa sana del proyecto).
$scriptStart = Get-Date

# Lanzar node run.js (hereda la consola y el job)
$psi = New-Object System.Diagnostics.ProcessStartInfo("node", "run.js")
$psi.UseShellExecute = $false
$psi.WorkingDirectory = $root
$proc = [System.Diagnostics.Process]::Start($psi)

if (-not $assigned) {
  # Respaldo: anclar el proceso node directamente al job
  try { [void][JobMgr]::AssignProcessToJobObject($job, [JobMgr]::OpenProcess(0x1F0FFF, $false, $proc.Id)) } catch {}
}

# Esperar a que node termine (Ctrl+C o cierre natural)
$proc.WaitForExit() | Out-Null

# Respaldo final: barrer posibles huerfanos node/chromium SOLO de ESTE lanzamiento.
# Tres candados para no matar jamas nada ajeno:
#  1. Solo ejecutables node/chrome (nunca cmd, powershell, editores...; asi tampoco
#     se mata la consola padre que muestra el codigo de salida).
#  2. La linea de comandos debe referenciar la ruta de este proyecto (o su
#     APLICAEMPLEO_DATA_DIR).
#  3. El proceso debe haberse creado DESPUES de arrancar este script: una
#     instancia previa sana del proyecto (doble clic accidental) nunca se toca.
$dataDir = $env:APLICAEMPLEO_DATA_DIR
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^(node|chrome|chrome-headless-shell|msedge-headless|headless_shell)(\.exe)?$' } |
  Where-Object { $_.CommandLine -and (($_.CommandLine -like "*$root*") -or ($dataDir -and ($_.CommandLine -like "*$dataDir*"))) } |
  Where-Object { $_.CreationDate -and ($_.CreationDate -gt $scriptStart) } |
  Where-Object { $_.ProcessId -ne $PID } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }

Write-Host ""
Write-Host "[OK] Sistema detenido por completo. Ningun proceso queda activo." -ForegroundColor Green
Start-Sleep -Seconds 2
