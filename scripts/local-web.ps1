param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("start", "stop")]
  [string]$Action,

  [Parameter(Mandatory = $true)]
  [string]$AppDir
)
# เริ่มหรือหยุดเว็บพัฒนาในเครื่องและจัดการ process ที่สคริปต์เปิดไว้.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$AppDir = $AppDir.TrimEnd('\', '/')
$WebUrl = "http://localhost:3000"
$LogDir = Join-Path $AppDir "logs"
$PidFile = Join-Path $LogDir "open-web-server.pid.json"
$OutLog = Join-Path $LogDir "open-web-server.out.log"
$ErrLog = Join-Path $LogDir "open-web-server.err.log"
$NoBrowser = ($env:OPEN_WEB_NO_BROWSER -eq "1")

function Test-WebReady {
  param([string]$Url)
  try {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = "GET"
    $req.Timeout = 1500
    $req.AllowAutoRedirect = $false
    $res = $req.GetResponse()
    $res.Close()
    return $true
  } catch [System.Net.WebException] {
    if ($_.Exception.Response) {
      $_.Exception.Response.Close()
      return $true
    }
    return $false
  } catch {
    return $false
  }
}

function Open-WebBrowser {
  param([string]$Url)
  if (-not $NoBrowser) {
    Start-Process $Url | Out-Null
  }
}

function Get-TrackedProcessState {
  if (-not (Test-Path -LiteralPath $PidFile)) {
    return [pscustomobject]@{ Exists = $false; Status = "NONE"; Pid = $null }
  }
  $meta = $null
  try {
    $meta = Get-Content -LiteralPath $PidFile -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return [pscustomobject]@{ Exists = $true; Status = "CORRUPT"; Pid = $null }
  }
  if (-not $meta -or -not $meta.pid -or -not $meta.startedAtUtcTicks) {
    return [pscustomobject]@{ Exists = $true; Status = "CORRUPT"; Pid = $null }
  }
  $trackedPid = [int]$meta.pid
  $expectedTicks = [int64]$meta.startedAtUtcTicks
  $proc = Get-Process -Id $trackedPid -ErrorAction SilentlyContinue
  if (-not $proc -or $proc.HasExited) {
    return [pscustomobject]@{ Exists = $true; Status = "EXITED"; Pid = $trackedPid }
  }
  $actualTicks = $null
  try {
    $actualTicks = $proc.StartTime.ToUniversalTime().Ticks
  } catch {
    return [pscustomobject]@{ Exists = $true; Status = "MISMATCH"; Pid = $trackedPid }
  }
  if ($actualTicks -ne $expectedTicks) {
    return [pscustomobject]@{ Exists = $true; Status = "MISMATCH"; Pid = $trackedPid }
  }
  return [pscustomobject]@{ Exists = $true; Status = "RUNNING"; Pid = $trackedPid }
}

if ($Action -eq "stop") {
  Write-Host "========================================================"
  Write-Host "  Automated Timetable System - Stop Web (localhost)"
  Write-Host "========================================================"
  Write-Host "โฟลเดอร์โปรเจกต์: $AppDir"
  Write-Host ""

  $state = Get-TrackedProcessState
  switch ($state.Status) {
    "NONE" {
      Write-Host "[INFO] ไม่พบเซิร์ฟเวอร์ที่เปิดจาก Open-Web.cmd (เว็บอาจหยุดทำงานไปแล้ว)"
      exit 0
    }
    "CORRUPT" {
      Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
      Write-Host "[INFO] ไฟล์ PID ไม่สมบูรณ์ ล้างไฟล์ PID เก่าเรียบร้อยแล้ว"
      exit 0
    }
    "EXITED" {
      Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
      Write-Host "[INFO] เว็บหยุดทำงานไปแล้ว (PID เดิม: $($state.Pid)) ล้างไฟล์ PID เก่าเรียบร้อยแล้ว"
      exit 0
    }
    "MISMATCH" {
      Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
      Write-Host "[INFO] PID $($state.Pid) ถูกใช้งานโดยโปรแกรมอื่นแล้ว (ไม่ใช่เซิร์ฟเวอร์ของ Open-Web.cmd) จึงไม่ปิดโปรเซสดังกล่าว และล้างไฟล์ PID เก่าเรียบร้อยแล้ว"
      exit 0
    }
    "RUNNING" {
      Write-Host "[INFO] กำลังหยุดเซิร์ฟเวอร์ที่เปิดจาก Open-Web.cmd (PID: $($state.Pid))..."
      & taskkill.exe /PID $state.Pid /T /F | Out-Null
      $stopped = $false
      for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Milliseconds 250
        $chk = Get-Process -Id $state.Pid -ErrorAction SilentlyContinue
        if (-not $chk -or $chk.HasExited) {
          $stopped = $true
          break
        }
      }
      Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
      if ($stopped) {
        Write-Host "[OK] หยุดเซิร์ฟเวอร์เรียบร้อยแล้ว"
        exit 0
      } else {
        Write-Host "[WARN] ส่งคำสั่งหยุด PID $($state.Pid) แล้ว แต่โปรเซสอาจกำลังปิดตัวอยู่"
        exit 1
      }
    }
  }
}

# Action = start
Write-Host "========================================================"
Write-Host "  Automated Timetable System - Open Web (localhost)"
Write-Host "========================================================"
Write-Host "โฟลเดอร์โปรเจกต์: $AppDir"
Write-Host ""

if (-not (Test-Path -LiteralPath (Join-Path $AppDir "package.json"))) {
  Write-Host "[ERROR] ไม่พบไฟล์ package.json ใน $AppDir"
  exit 1
}

# ตรวจสอบ .env (ห้ามเขียนทับ .env ที่มีอยู่แล้ว)
$envPath = Join-Path $AppDir ".env"
$envExamplePath = Join-Path $AppDir ".env.example"
if (-not (Test-Path -LiteralPath $envPath)) {
  if (Test-Path -LiteralPath $envExamplePath) {
    Copy-Item -LiteralPath $envExamplePath -Destination $envPath
    Write-Host "[INFO] ยังไม่มีไฟล์ .env จึงสร้างไฟล์ .env จาก .env.example ให้แล้ว"
    Write-Host "[WARN] กรุณาตรวจสอบและแก้ไขค่าในไฟล์ .env (เช่น JWT_SECRET และ DATABASE_URL) ให้เหมาะสมก่อนใช้งานจริง"
  } else {
    Write-Host "[WARN] ไม่พบทั้งไฟล์ .env และ .env.example กรุณาสร้างไฟล์ .env ก่อนใช้งาน"
  }
  Write-Host ""
}

if (-not (Test-Path -LiteralPath (Join-Path $AppDir "node_modules"))) {
  Write-Host "[ERROR] ยังไม่ได้ติดตั้ง dependencies (ไม่พบโฟลเดอร์ node_modules)"
  Write-Host "กรุณาเปิด Command Prompt / PowerShell ในโฟลเดอร์นี้แล้วรันคำสั่งตั้งค่าครั้งแรก:"
  Write-Host "  npm install"
  Write-Host "  npx prisma migrate deploy"
  Write-Host "  npx prisma generate"
  Write-Host "แล้วจึงดับเบิลคลิก Open-Web.cmd อีกครั้ง"
  exit 1
}

if (-not (Test-Path -LiteralPath $LogDir)) {
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
}

$state = Get-TrackedProcessState
if ($state.Status -eq "RUNNING") {
  Write-Host "[INFO] เว็บกำลังทำงานอยู่แล้วที่ $WebUrl (PID: $($state.Pid)) จะไม่เปิดเซิร์ฟเวอร์ซ้ำ"
  Open-WebBrowser $WebUrl
  exit 0
} elseif ($state.Exists) {
  Write-Host "[INFO] พบไฟล์ PID เก่าที่ไม่ได้ทำงานแล้ว กำลังล้างไฟล์ PID เก่าและเริ่มเซิร์ฟเวอร์ใหม่..."
  Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
}

if (Test-WebReady $WebUrl) {
  Write-Host "[INFO] พอร์ต 3000 มีเว็บกำลังทำงานอยู่แล้วที่ $WebUrl จะเปิดหน้าเดิมโดยไม่เปิดเซิร์ฟเวอร์ซ้ำ"
  Open-WebBrowser $WebUrl
  exit 0
}

Write-Host "[INFO] กำลังเริ่มเซิร์ฟเวอร์ด้วย npm run dev (localhost บนเครื่องนี้เท่านั้น)..."
$proc = Start-Process -FilePath "cmd.exe" `
  -ArgumentList @("/d", "/c", "npm run dev") `
  -WorkingDirectory $AppDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog `
  -PassThru

$metaObj = [ordered]@{
  pid               = $proc.Id
  startedAtUtcTicks = $proc.StartTime.ToUniversalTime().Ticks
  appDir            = $AppDir
  url               = $WebUrl
  startedAt         = (Get-Date).ToString("o")
}
$metaObj | ConvertTo-Json | Set-Content -LiteralPath $PidFile -Encoding UTF8

$ready = $false
for ($i = 0; $i -lt 120; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-WebReady $WebUrl) {
    $ready = $true
    break
  }
  $check = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
  if (-not $check -or $check.HasExited) {
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    Write-Host "[ERROR] เซิร์ฟเวอร์หยุดทำงานก่อนพร้อมใช้งาน กรุณาตรวจสอบ log ใน logs\open-web-server.err.log"
    if (Test-Path -LiteralPath $ErrLog) {
      Get-Content -LiteralPath $ErrLog -Tail 20 | ForEach-Object { Write-Host "  $_" }
    }
    exit 2
  }
}

if ($ready) {
  Write-Host "[OK] เว็บพร้อมใช้งานแล้วที่ $WebUrl (PID: $($proc.Id))"
  Write-Host "[INFO] หากต้องการหยุดเว็บ ให้ดับเบิลคลิก Stop-Web.cmd"
  Open-WebBrowser $WebUrl
  exit 0
} else {
  Write-Host "[WARN] เซิร์ฟเวอร์กำลังเริ่มทำงานอยู่ (PID: $($proc.Id)) แต่ยังตอบกลับไม่ทันใน 60 วินาที ลองเปิด $WebUrl หรือดู logs\open-web-server.out.log"
  Open-WebBrowser $WebUrl
  exit 0
}
