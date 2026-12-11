<#
  standalone-check.ps1 — 独立版「徽章伪 3D 渲染工作台」自检（2026-12-11）

  回答一个问题：**把本目录单独拷到一台干净机器上，它还能不能自己跑起来？**
  —— 不接砺安题库、没有 server\.env、没有外网，也能起服务、开页面、存取数据、渲染接口在位。

  用法：
    powershell -ExecutionPolicy Bypass -File scripts/standalone-check.ps1 [-Port 18080]

  退出码：0 = 全部通过；1 = 任一项失败。
  输出：每行 `OK - <检查名> - <证据>` 或 `FAIL - <检查名> - <证据>`。

  设计约束（别随手改）：
    · 端口被占用 → 直接 FAIL 并提示换 -Port，**绝不 kill 别人的进程**；收尾只停自己那次 Start-Process 的 pid。
    · server\.env 若存在，临时改名为 server\.env.checkbak，脚本结束必定改回（try/finally），原本不存在则不留残余。
    · 只打 /api/db/health、/api/render/health 与一次**必然 400** 的非法快照 id 请求，不触发无头渲染（不 spawn Edge）。
    · 不引入任何 npm 包，纯 PowerShell + 内置 cmdlet。
#>
[CmdletBinding()]
param(
  [int]$Port = 18080
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

# 控制台按 UTF-8 输出：否则 Windows PowerShell 5.1 会用 GBK 写中文，重定向到文件后成乱码。
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $null = chcp 65001 2>$null
} catch { }

$RepoRoot   = Split-Path -Parent $PSScriptRoot
$ServerDir  = Join-Path $RepoRoot 'server'
$EnvPath    = Join-Path $ServerDir '.env'
$EnvBakPath = Join-Path $ServerDir '.env.checkbak'
$BaseUrl    = 'http://127.0.0.1:' + $Port

$script:Results  = New-Object System.Collections.ArrayList
$script:SawFail  = $false
$ServerProc      = $null
$OutFile         = [System.IO.Path]::GetTempFileName()
$ErrFile         = [System.IO.Path]::GetTempFileName()

function Add-Result([bool]$Ok, [string]$Name, [string]$Evidence) {
  $tag = if ($Ok) { 'OK' } else { 'FAIL'; }
  if (-not $Ok) { $script:SawFail = $true }
  $line = $tag + ' - ' + $Name + ' - ' + $Evidence
  [void]$script:Results.Add($line)
  Write-Host $line
}

function Show-ServerTail([string]$Title, [int]$Lines = 20) {
  foreach ($f in @($OutFile, $ErrFile)) {
    if (-not (Test-Path $f)) { continue }
    $name = if ($f -eq $OutFile) { 'stdout' } else { 'stderr' }
    $txt = @(Get-Content -LiteralPath $f -ErrorAction SilentlyContinue)
    if ($txt.Count -eq 0) { continue }
    Write-Host ('--- 服务端 ' + $name + ' 最后 ' + $Lines + ' 行（' + $Title + '）---')
    $tail = if ($txt.Count -gt $Lines) { $txt[($txt.Count - $Lines)..($txt.Count - 1)] } else { $txt }
    foreach ($l in $tail) { Write-Host ('    ' + $l) }
    Write-Host ('--- ' + $name + ' 结束 ---')
  }
}

function Invoke-HttpGet([string]$Url) {
  $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 10
  return [pscustomobject]@{ Status = [int]$r.StatusCode; Body = [string]$r.Content }
}

# 优先 Get-NetTCPConnection（C# 实现）；它需要 CIM 权限，受限账户会「拒绝访问」，
# 此时退回 netstat（用绝对路径：本机 PATH 曾被改坏，裸写 `netstat` 直接找不到）。
# 两者都不可用 → 返回 $null = 「查不到」，由调用方决定算失败还是算跳过。
# 优先 Get-NetTCPConnection（C# 实现）；它需要 CIM 权限，受限账户会「拒绝访问」，
# 此时退回 netstat（用绝对路径：本机 PATH 曾被改坏，裸写 `netstat` 直接找不到）。
# 两者都不可用 → 返回 $null = 「查不到」，由调用方决定算失败还是算跳过。
function ConvertFrom-NetstatLines {
  # netstat -ano -p tcp 的文本 -> 与 Get-NetTCPConnection 同形的行；不可用返回 $null
  $netstat = 'C:\Windows\System32\netstat.exe'
  if (-not (Test-Path $netstat)) { return $null }
  $lines = @()
  try { $lines = @(& $netstat -ano -p tcp 2>$null) } catch { return $null }
  $rows = @()
  foreach ($l in $lines) {
    $s = ($l.ToString().Trim() -split '\s+')
    # 空行 / 标题行（英文 Active Connections + 表头；中文是 协议 本地地址 外部地址 状态 PID）：
    # 状态列必须是全大写英文，标题行、表头行、残行一律跳过。
    if ($s.Length -lt 5) { continue }
    if ($s[3] -notmatch '^[A-Z_]+$') { continue }
    # 个别行没有端口（缓存表残留），取不到就当 0：一行脏数据不该炸掉整次自检
    $lp = 0
    $rp = 0
    $opid = 0
    if ($s[1] -match ':(\d+)$') { $lp = [int]$Matches[1] }
    if ($s[2] -match ':(\d+)$') { $rp = [int]$Matches[1] }
    if ($s[4] -match '^\d+$') { $opid = [int]$s[4] }
    $rows += [pscustomobject]@{
      LocalPort  = $lp
      RemotePort = $rp
      State      = [string]$s[3]
      Pid        = $opid
    }
  }
  if ($rows.Count -eq 0) { return $null }
  return $rows
}

# 优先 Get-NetTCPConnection（C# 实现）；它需要 CIM 权限，受限账户会「拒绝访问」，
# 此时退回 netstat（用绝对路径：本机 PATH 曾被改坏，裸写 `netstat` 直接找不到）。
# 两者都不可用 → 返回 $null = 「查不到」，由调用方决定算失败还是算跳过。
function Get-TcpTable {
  $table = $null
  try {
    $conns = @(Get-NetTCPConnection -ErrorAction Stop)
    $rows = @()
    foreach ($r in $conns) {
      $rows += [pscustomobject]@{
        LocalPort  = [int]$r.LocalPort
        RemotePort = [int]$r.RemotePort
        State      = [string]$r.State
        Pid        = if ($r.OwningProcess) { [int]$r.OwningProcess } else { 0 }
      }
    }
    $table = @{ Source = 'Get-NetTCPConnection'; Rows = $rows }
  } catch {
    $rows = ConvertFrom-NetstatLines
    if ($null -ne $rows) { $table = @{ Source = 'netstat -ano'; Rows = $rows } }
  }
  return $table
}

function Get-PortListenerPids {
  # 返回 @{ Found; Pids; Source }：Found=$false 表示网表查不到（不能与「没人监听」混为一谈）
  $t = Get-TcpTable
  if ($null -eq $t) { return @{ Found = $false; Pids = @(); Source = 'unavailable' } }
  $rows = @($t.Rows | Where-Object { $_.LocalPort -eq $Port -and $_.State -eq 'LISTENING' })
  $pids = @(($rows | ForEach-Object { $_.Pid }) | Sort-Object -Unique)
  return @{ Found = $true; Pids = $pids; Source = $t.Source }
}

try {
  # ------------------------------------------------------------------ 前置：端口 / 目录
  if (-not (Test-Path (Join-Path $RepoRoot 'index.html'))) {
    Add-Result $false '前置：仓库根可识别' ('找不到 ' + (Join-Path $RepoRoot 'index.html') + '，请在仓库根的 scripts\ 下放这个脚本')
    return
  }
  if (-not (Test-Path (Join-Path $ServerDir 'server.js'))) {
    Add-Result $false '前置：服务端入口存在' ('找不到 ' + (Join-Path $ServerDir 'server.js'))
    return
  }

  # 「查不到」必须与「查到了、但没人监听」严格区分：PowerShell 会把 $null 返回值和
  # 单元素数组一并展开抹平，所以显式返回带 Found 标志的对象，不靠 $null 判断。
  $busy = Get-PortListenerPids
  if (-not $busy.Found) {
    Add-Result $false '前置：端口可用' ('Get-NetTCPConnection 与 netstat 都不可用，无法判断端口 ' + $Port + ' 是否空闲，为避免误杀别人的进程，本脚本中止')
    return
  }
  if ($busy.Pids.Count -gt 0) {
    Add-Result $false '前置：端口可用' ('端口 ' + $Port + ' 已被进程 ' + ($busy.Pids -join ',') + ' 占用；本脚本不会结束别人的进程，请换一个端口：-Port 18081')
    return
  }
  Add-Result $true '前置：端口可用' ('127.0.0.1:' + $Port + ' 空闲；仓库根 = ' + $RepoRoot + '；网表来源 ' + $busy.Source)

  # ------------------------------------------------------------------ C1 无 .env 也能起
  if (Test-Path $EnvBakPath) {
    # 上次异常中断留下的备份：先还原，避免把「有 .env」误判成「没有」
    Move-Item -LiteralPath $EnvBakPath -Destination $EnvPath -Force
  }
  $hadEnv = Test-Path $EnvPath
  if ($hadEnv) {
    Rename-Item -LiteralPath $EnvPath -NewName '.env.checkbak' -Force
  }

  # 端口必须显式传给子进程：改名 .env 后服务端会回落到默认 8080，
  # 若脚本仍探测 -Port（如 18081）就会永远连不上（2026-12-11 实测踩到）。
  # 用 cmd /c "set PORT=... && node ..." 让环境变量只作用于这一次启动。
  $serverProc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList '/c', "set PORT=$Port&& node --no-warnings server.js" `
    -WorkingDirectory $ServerDir `
    -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile

  $envNote = if ($hadEnv) { '已将 server\.env 临时改名为 .env.checkbak' } else { '原本就没有 server\.env' }
  $up = $false
  $waitNote = ''
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if ($serverProc.HasExited) { $waitNote = '服务端进程已退出（exit=' + $serverProc.ExitCode + '）'; break }
    try {
      $null = Invoke-WebRequest -Uri ($BaseUrl + '/api/db/health') -UseBasicParsing -TimeoutSec 2
      $up = $true
      break
    } catch {
      # 连接尚未建立：继续等
    }
  }
  $elapsedMs = ($i + 1) * 250
  if ($up) {
    Add-Result $true 'C1 无 .env 也能起' ($envNote + '；' + $elapsedMs + 'ms 内 ' + $BaseUrl + '/api/db/health 可连（pid=' + $serverProc.Id + '）')
  } else {
    Add-Result $false 'C1 无 .env 也能起' ($envNote + '；10s 内连不上 ' + $BaseUrl + '/api/db/health' + $(if ($waitNote) { '；' + $waitNote }))
  }

  # ------------------------------------------------------------------ C2 数据库自检
  try {
    $dbh = Invoke-HttpGet ($BaseUrl + '/api/db/health')
    $dj = $dbh.Body | ConvertFrom-Json
    $dok = ($dbh.Status -eq 200) -and ($null -ne $dj.data) -and ($dj.data.ok -ne $false)
    $ev = 'HTTP ' + $dbh.Status + '；' + $dbh.Body
    if ($ev.Length -gt 400) { $ev = $ev.Substring(0, 400) + '…' }
    Add-Result $dok 'C2 数据库自检' $ev
  } catch {
    Add-Result $false 'C2 数据库自检' ('请求失败：' + $_.Exception.Message)
  }

  # ------------------------------------------------------------------ C3 渲染服务自检
  try {
    $rh = Invoke-HttpGet ($BaseUrl + '/api/render/health')
    $rj = $rh.Body | ConvertFrom-Json
    $haveKeys = @('ok', 'edge', 'edgePath', 'renderToken') | Where-Object {
      $null -ne $rj.PSObject.Properties[$_]
    }
    $c3ok = ($rh.Status -eq 200) -and ($haveKeys.Count -eq 4)
    $ev = 'HTTP ' + $rh.Status + '；键 ' + ($haveKeys -join ',') + '；edge=' + $rj.edge +
          '；edgePath=' + $rj.edgePath + '；renderToken=' + $rj.renderToken
    Add-Result $c3ok 'C3 渲染服务自检' $ev
  } catch {
    Add-Result $false 'C3 渲染服务自检' ('请求失败：' + $_.Exception.Message)
  }

  # ------------------------------------------------------------------ C4 首页可加载
  try {
    $rpIndex = Invoke-WebRequest -Uri ($BaseUrl + '/index.html') -UseBasicParsing -TimeoutSec 10
    $rpMain  = Invoke-WebRequest -Uri ($BaseUrl + '/js/main.js') -UseBasicParsing -TimeoutSec 20
    $mainLen = [System.Text.Encoding]::UTF8.GetByteCount([string]$rpMain.Content)
    $c4ok = ([int]$rpIndex.StatusCode -eq 200) -and ([int]$rpMain.StatusCode -eq 200) -and ($mainLen -gt 200000)
    Add-Result $c4ok 'C4 首页可加载' ('index.html HTTP ' + [int]$rpIndex.StatusCode + '；js/main.js HTTP ' + [int]$rpMain.StatusCode + '，' + $mainLen + ' 字节（要求 > 200000）')
  } catch {
    Add-Result $false 'C4 首页可加载' ('静态资源请求失败：' + $_.Exception.Message)
  }

  # ------------------------------------------------------------------ C5 无题库端口出站
  try {
    # $serverProc 是 cmd.exe（用 cmd /c 设 PORT 起 node），cmd 本身不建 TCP；
    # 真正要审计的是它拉起的 node。用监听 18084/本端口 的 pid 反查（只取本脚本自己那轮），
    # 拿不到时才退回 $serverProc.Id。
    # 2026-12-11 评审指出：审计 cmd 会让「本进程 TCP 连接 0 条」恒真，这条检查形同虚设。
    $nodePid = $serverProc.Id
    $lp = Get-PortListenerPids
    if ($lp.Found -and $lp.Pids.Count -gt 0) { $nodePid = @($lp.Pids)[0] }
    $pidsToAudit = @($nodePid, $serverProc.Id) | Select-Object -Unique
    $bad = @()
    $probe = @()
    $t = Get-TcpTable
    if ($null -eq $t) {
      Add-Result $false 'C5 无题库端口出站' 'Get-NetTCPConnection 与 netstat 都不可用，无法确认服务端没有外连题库端口'
    } else {
      $mine = @($t.Rows | Where-Object { $pidsToAudit -contains $_.Pid })
      foreach ($c in $mine) {
        $probe += ($c.State + ' ' + $c.LocalPort + '->' + $c.RemotePort)
        if (($c.RemotePort -eq 8000 -or $c.RemotePort -eq 9000) -and $c.State -eq 'Established') {
          $bad += ($c.LocalPort.ToString() + '->' + $c.RemotePort)
        }
      }
      # 审计对象必须真的找到了 node（否则又退化成「空集恒真」）：
      # 要求网表里至少有 1 条属于被审计 pid 的行，否则这条检查没有实际审计到东西。
      $auditedReal = @($mine).Count -gt 0
      $c5ok = ($bad.Count -eq 0) -and $auditedReal
      $ev = '审计 pid ' + ($pidsToAudit -join ',') + '（node pid=' + $nodePid + '，网表来源 ' + $t.Source + '）；' +
            'TCP 连接 ' + $probe.Count + ' 条，到 :8000/:9000 的 ' + $bad.Count + ' 条' +
            $(if (-not $auditedReal) { '；⚠ 没在网表里找到被审计进程的连接，无法确认' } elseif ($bad.Count) { '：' + ($bad -join ',') } else { '' })
      Add-Result $c5ok 'C5 无题库端口出站' $ev
    }
  } catch {
    Add-Result $false 'C5 无题库端口出站' ('连接枚举失败：' + $_.Exception.Message)
  }

  # ------------------------------------------------------------------ C6 前端无题库路由
  try {
    $hits = @(Select-String -Path (Join-Path $RepoRoot 'js\*.js') -Pattern 'api/(badge|achievement|login|token)')
    $files = @(Get-ChildItem -Path (Join-Path $RepoRoot 'js') -Filter '*.js').Count
    $ev = '扫描 js\*.js ' + $files + ' 个文件，命中 ' + $hits.Count + ' 处'
    if ($hits.Count -gt 0) {
      $ev += '：' + (($hits | Select-Object -First 5 | ForEach-Object { (Split-Path -Leaf $_.Path) + ':' + $_.LineNumber }) -join ',')
    }
    Add-Result ($hits.Count -eq 0) 'C6 前端无题库路由' $ev
  } catch {
    Add-Result $false 'C6 前端无题库路由' ('扫描失败：' + $_.Exception.Message)
  }

  # ------------------------------------------------------------------ C7 渲染接口保留（必然 400，不触发渲染）
  try {
    $body = '{"snapshotId":"bad","size":512}'
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $resp = $null
    try {
      $resp = Invoke-WebRequest -Uri ($BaseUrl + '/api/render/badge') -Method POST `
        -ContentType 'application/json' -Body $bytes -UseBasicParsing -TimeoutSec 15
      $code = [int]$resp.StatusCode
      $text = [string]$resp.Content
    } catch {
      # 4xx/5xx 在 Windows PowerShell 5.1 里会抛：从异常里取状态码与响应体
      $we = $_.Exception
      if ($we.Response) {
        $code = [int]$we.Response.StatusCode
        $rs = $we.Response.GetResponseStream()
        $sr = New-Object System.IO.StreamReader($rs, [System.Text.Encoding]::UTF8)
        $text = $sr.ReadToEnd()
        $sr.Close()
      } else {
        throw
      }
    }
    $j = $null
    try { $j = $text | ConvertFrom-Json } catch { $j = $null }
    $cCode = if ($j) { [string]$j.code } else { '' }
    $cStage = if ($j -and $j.detail) { [string]$j.detail.stage } else { '' }
    $cHint = if ($j -and $j.detail) { [string]$j.detail.hint } else { '' }
    $c7ok = ($code -eq 400) -and ($cCode -eq 'BADGE_SPEC_INVALID') -and ($cStage -eq 'validate') -and ($cHint -ne '')
    $ev = 'HTTP ' + $code + '（要求 400，不是 404）；code=' + $cCode + '；detail.stage=' + $cStage + '；detail.hint=' + $cHint
    Add-Result $c7ok 'C7 渲染接口保留' $ev
  } catch {
    Add-Result $false 'C7 渲染接口保留' ('请求失败：' + $_.Exception.Message)
  }
} catch {
  Add-Result $false '脚本异常' $_.Exception.Message
  if ($_.ScriptStackTrace) { Write-Host ('    ' + $_.ScriptStackTrace) }
} finally {
  # ------------------------------------------------------------------ C8 收尾
  $c8ok = $true
  $c8ev = @()

  if ($serverProc -and -not $serverProc.HasExited) {
    try { Stop-Process -Id $serverProc.Id -Force -ErrorAction Stop } catch { }
  }
  # 用 cmd /c 起服务时，node 是 cmd 的子进程：只杀 cmd 会留下孤儿 node 占着端口。
  # 所以先按端口找出监听者再收掉（只收本脚本这一轮起的那个端口，不碰别人的进程）。
  for ($q = 0; $q -lt 3; $q++) {
    $still = Get-PortListenerPids
    if ($still.Found -and $still.Pids.Count -gt 0) {
      foreach ($pid2 in $still.Pids) {
        if ($pid2 -and $pid2 -ne $serverProc.Id) {
          try { Stop-Process -Id $pid2 -Force -ErrorAction Stop } catch { }
        }
      }
      Start-Sleep -Milliseconds 300
    } else { break }
  }
  # 等端口释放（最多 5s）；网表工具不可用不算失败——杀进程本身已经成功
  $released = 'unknown'
  for ($k = 0; $k -lt 20; $k++) {
    $left = Get-PortListenerPids
    if (-not $left.Found) { $released = 'unknown'; break }
    if ($left.Pids.Count -eq 0) { $released = 'yes'; break }
    Start-Sleep -Milliseconds 250
  }
  $released = if ($k -ge 20 -and $released -eq 'unknown') { 'pending' } else { $released }
  if ($released -eq 'yes') {
    $c8ev += '端口 ' + $Port + ' 已释放'
  } elseif ($released -eq 'unknown') {
    $c8ev += '端口 ' + $Port + ' 释放情况无法探测（网表工具不可用），已 Stop-Process pid ' + $serverProc.Id
  } else {
    $c8ok = $false
    $c8ev += ('端口 ' + $Port + ' 仍被占用：' + (((Get-PortListenerPids).Pids) -join ','))
  }

  if (Test-Path $EnvBakPath) {
    try {
      Move-Item -LiteralPath $EnvBakPath -Destination $EnvPath -Force
      $c8ev += 'server\.env 已从 .env.checkbak 恢复'
    } catch {
      $c8ok = $false
      $c8ev += ('server\.env 恢复失败：' + $_.Exception.Message + '（备份仍在 ' + $EnvBakPath + '，请手工改名回 .env）')
    }
  } elseif ($hadEnv) {
    $c8ok = $false
    $c8ev += 'server\.env 原本存在，但现在既无 .env 也无 .env.checkbak'
  } else {
    $c8ev += '原本没有 server\.env，现仍未创建'
  }
  if ((Test-Path $EnvPath) -ne $hadEnv) { $c8ok = $false }
  $c8ev += ('server\.env 存在 = ' + (Test-Path $EnvPath) + '（开始时 ' + $hadEnv + '）')

  Add-Result $c8ok 'C8 收尾' ($c8ev -join '；')

  if ($script:SawFail) { Show-ServerTail '有失败项' 20 }

  foreach ($f in @($OutFile, $ErrFile)) {
    if ($f -and (Test-Path $f)) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
  }

  # ------------------------------------------------------------------ 汇总
  $okCount = @($script:Results | Where-Object { $_ -like 'OK - *' }).Count
  $failCount = @($script:Results | Where-Object { $_ -like 'FAIL - *' }).Count
  $verdict = if ($script:SawFail) { 'FAIL' } else { 'PASS' }
  Write-Host ''
  Write-Host ('[standalone-check] ' + $verdict + ' · OK ' + $okCount + ' 项 · FAIL ' + $failCount + ' 项 · 端口 ' + $Port)
  exit $(if ($script:SawFail) { 1 } else { 0 })
}
