<#
.SYNOPSIS
  Creates an isolated Python virtual environment (.venv-clean-audio) for hum's local AI
  instrumental-stem clean audio generator (Ticket 050).

.DESCRIPTION
  Sets up .venv-clean-audio in the repository root (gitignored, completely outside node_modules).
  Auto-detects NVIDIA CUDA GPUs via nvidia-smi and installs CUDA-enabled PyTorch + torchaudio
  when available, falling back cleanly to CPU PyTorch otherwise.

.PARAMETER Force
  Recreate .venv-clean-audio from scratch if it already exists.

.PARAMETER CpuOnly
  Force CPU-only PyTorch installation even if an NVIDIA GPU is detected.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/clean-audio/setup-cleaner.ps1
#>
[CmdletBinding()]
param(
  [switch]$Force,
  [switch]$CpuOnly
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$VenvDir = Join-Path $RepoRoot ".venv-clean-audio"
$RequirementsFile = Join-Path $PSScriptRoot "requirements.txt"
$PythonVersion = "3.12"

Write-Host "==> hum Local AI Clean-Audio Stem Splicer Setup" -ForegroundColor Cyan
Write-Host "    Repo root : $RepoRoot"
Write-Host "    Venv path : $VenvDir"

# Verify FFmpeg is available on PATH (required for read-only audio decoding & Opus encoding)
$ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpegCmd) {
  Write-Warning "FFmpeg was not found on PATH. clean_audio.py requires ffmpeg on PATH to decode audio read-only and encode .opus clean variants."
} else {
  Write-Host "    FFmpeg    : $($ffmpegCmd.Source)"
}

# Detect NVIDIA CUDA GPU
$hasNvidiaCuda = $false
if (-not $CpuOnly) {
  $nvidiaSmi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if ($nvidiaSmi) {
    try {
      $gpuName = (& nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1)
      if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gpuName)) {
        $hasNvidiaCuda = $true
        Write-Host "    GPU       : NVIDIA ($($gpuName.Trim())) -> will install CUDA PyTorch" -ForegroundColor Green
      }
    } catch {
      $hasNvidiaCuda = $false
    }
  }
}

if (-not $hasNvidiaCuda) {
  Write-Host "    Compute   : CPU PyTorch (no NVIDIA CUDA GPU detected or -CpuOnly set)" -ForegroundColor Yellow
}

if ($Force -and (Test-Path $VenvDir)) {
  Write-Host "==> Removing existing .venv-clean-audio (-Force)..."
  Remove-Item -Recurse -Force $VenvDir
}

$uvCmd = Get-Command uv -ErrorAction SilentlyContinue

if ($uvCmd) {
  Write-Host "==> Creating isolated Python $PythonVersion venv via uv..."
  if (-not (Test-Path $VenvDir)) {
    & uv venv --python $PythonVersion $VenvDir
    if ($LASTEXITCODE -ne 0) { throw "uv venv failed with exit code $LASTEXITCODE" }
  }

  $VenvPython = Join-Path $VenvDir "Scripts\python.exe"
  if (-not (Test-Path $VenvPython)) {
    throw "Expected venv python at $VenvPython"
  }

  Write-Host "==> Installing PyTorch + torchaudio..."
  if ($hasNvidiaCuda) {
    & uv pip install --python $VenvPython torch torchaudio --index-url https://download.pytorch.org/whl/cu124
  } else {
    & uv pip install --python $VenvPython torch torchaudio --index-url https://download.pytorch.org/whl/cpu
  }
  if ($LASTEXITCODE -ne 0) { throw "PyTorch installation failed with exit code $LASTEXITCODE" }

  Write-Host "==> Installing Demucs & stem-splicing dependencies from requirements.txt..."
  & uv pip install --python $VenvPython -r $RequirementsFile
  if ($LASTEXITCODE -ne 0) { throw "requirements.txt installation failed with exit code $LASTEXITCODE" }
} else {
  Write-Host "==> uv not found; falling back to system Python..."
  $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
  if (-not (Test-Path $VenvDir)) {
    if ($pyLauncher) {
      & py -$PythonVersion -m venv $VenvDir
      if ($LASTEXITCODE -ne 0) {
        Write-Warning "Python $PythonVersion not found via py launcher; trying default Python..."
        & py -3 -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw "Failed to create Python venv." }
      }
    } else {
      & python -m venv $VenvDir
      if ($LASTEXITCODE -ne 0) { throw "Failed to create Python venv." }
    }
  }

  $VenvPython = Join-Path $VenvDir "Scripts\python.exe"
  if (-not (Test-Path $VenvPython)) {
    throw "Expected venv python at $VenvPython"
  }

  & $VenvPython -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed" }

  Write-Host "==> Installing PyTorch + torchaudio..."
  if ($hasNvidiaCuda) {
    & $VenvPython -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
  } else {
    & $VenvPython -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
  }
  if ($LASTEXITCODE -ne 0) { throw "PyTorch installation failed" }

  Write-Host "==> Installing Demucs & stem-splicing dependencies from requirements.txt..."
  & $VenvPython -m pip install -r $RequirementsFile
  if ($LASTEXITCODE -ne 0) { throw "requirements.txt installation failed" }
}

Write-Host "==> Verifying environment..."
& $VenvPython -c "import torch, torchaudio, demucs.pretrained, demucs.apply, numpy; print(f'PyTorch {torch.__version__} | CUDA available: {torch.cuda.is_available()} | Demucs + numpy ready')"
if ($LASTEXITCODE -ne 0) { throw "Verification failed" }

Write-Host ""
Write-Host "Setup complete! Run the clean-audio generator with:" -ForegroundColor Green
Write-Host "  .venv-clean-audio\Scripts\python.exe scripts\clean-audio\clean_audio.py --limit 3 --dry-run" -ForegroundColor White
