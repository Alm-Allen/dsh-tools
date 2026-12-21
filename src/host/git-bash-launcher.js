import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// DSH 的外层 Job 允许脱离，MSYS 创建子进程时会主动脱离它。只给启动器自身嵌套一个不允许脱离的 Job
try {
  const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : import.meta.url
  const win = createRequire(anchor)('@deepseek-ai/dsh-win32-process')
  const api = win.loadWin32ProcessBindings()
  const job = api.createJobObjectW(null, null)
  if (win.isNullPtr(job)) win.throwLastError(api, 'CreateJobObjectW')
  const currentProcess = 0xffffffffffffffffn // Win32 GetCurrentProcess() 伪句柄
  if (!api.assignProcessToJobObject(job, currentProcess)) win.throwLastError(api, 'AssignProcessToJobObject')

  delete process.env.ELECTRON_RUN_AS_NODE
  const [bashPath, ...args] = process.argv.slice(2)
  const child = spawnSync(bashPath, args, { stdio: 'inherit', windowsHide: true })
  if (child.error) throw child.error
  process.exitCode = child.status ?? 1
} catch (error) {
  process.stderr.write(`Git Bash launcher: ${error.message}\n`)
  // 使用 Bash 退出码 0–255 之外的值，避免把启动失败当成普通命令失败
  process.exitCode = 256
}
