import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import ts from 'typescript'

// 可指定 Web 版 CLI 安装目录，默认使用当前 DSH，不加载用户的 profile 和已链接的插件产物
const installDir = process.argv[2] ?? process.env.DSH_INSTALL_DIR
const parentURL = pathToFileURL(join(installDir, 'package.json')).href
const sourceRoot = new URL('../src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('@deepseek-ai/')) return nextResolve(specifier, context)
    return nextResolve(specifier, { ...context, parentURL })
  },
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context)
    if (!url.startsWith(sourceRoot) || !url.endsWith('.ts')) return loaded
    // Node 26 不能直接运行带构造器参数属性的 TypeScript，只转译项目源码
    const { outputText } = ts.transpileModule(Buffer.from(loaded.source).toString(), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    })
    return { format: 'module', source: outputText }
  },
})
const { Context } = await import('@deepseek-ai/cordis')
const { createScope } = await import('@deepseek-ai/dsh-scope')
const { ToolsService, defineTool } = await import('@deepseek-ai/dsh-tools')
const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
const { LocalJobRegistry } = await import('@deepseek-ai/dsh-jobs-local')
const { LocalSubprocessRuntime } = await import('@deepseek-ai/dsh-subprocess-local')
const controller = await import('@deepseek-ai/dsh-tool-jobs')
const { runGitBashForeground } = await import('../src/host/git-bash-process.ts')
const { installGitBashTakeover } = await import('../src/host/git-bash-takeover.ts')
const { installAdvisor } = await import('../src/host/advisor/index.ts')
const { advisorSubagentAllowedToolNames } = await import('../src/host/advisor/subagent.ts')

test('Git Bash on Windows with the native job registry and PTC bindings', { timeout: 45000 }, async t => {
  const ctx = new Context()
  const notices = []
  const events = []
  const agent = {
    id: 'git-bash-test', status: 'idle', session: { header: {}, append: (type, data) => events.push({ type, data }) },
    inject: message => notices.push(message), inbox: { nextStep: [], remove() {} },
  }
  const owner = createScope(ctx, agent)
  t.after(async () => {
    await owner.dispose()
    await ctx.fiber.dispose()
  })
  ctx.provide('agents', { get: id => id === agent.id ? agent : undefined, list: () => [agent] })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder: () => 0 })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  ctx.provide('shellEnv', { collect: () => ({
    DSH_SESSION_ID: agent.id, DSH_INSTALL_DIR: installDir, DSH_NODE_EXECUTABLE: process.execPath,
  }) })
  await ctx.plugin(ToolsService)
  await owner.ctx.inject(['tools'], scope => { agent.ctx = scope })
  // 用原生 PTC 注册表分派嵌套调用，只缩短运行时预算，不需要真的等待两分钟
  let nestedResult
  ctx.provide('ptcRuntime', {
    language: 'typescript',
    timeout: { defaultMs: 1800, maxMs: 2500 },
    resolve(request) { return { ...request, timeoutMs: Math.min(request.timeoutMs ?? this.timeout.defaultMs, this.timeout.maxMs) } },
    async run(spec) {
      const inspected = await spec.bindings[0].functions.bash({
        description: 'Exercise nested timeout', command: 'printf before; sleep 3; printf after',
      }, AbortSignal.timeout(spec.timeoutMs))
      nestedResult = inspected.value
      return { output: [] }
    },
  })
  const ptc = new PtcToolRegistry(ctx, { name: 'run_code' })
  ctx.tools.setRoot(ptc)
  await ctx.plugin(LocalSubprocessRuntime)
  const jobs = ctx.plugin(LocalJobRegistry, { pumpPollMs: 10 })
  await jobs
  const controls = owner.ctx.plugin(controller, { completionDelivery: 'quiet', inlineOutputBytes: 0 })
  await controls
  const tool = name => ptc.bindings(agent).find(binding => binding.name === name)
  const install = async () => {
    const ready = Promise.withResolvers()
    const unsubscribe = ctx.on('tools/change', () => {
      if (tool('bash')) ready.resolve()
    })
    const takeover = ctx.inject(['tools', 'subprocess', 'sandboxPolicy', 'shellEnv', 'workingDirectory'], scope => {
      return installGitBashTakeover(scope)
    })
    await takeover
    t.after(() => takeover.dispose())
    await ready.promise
    unsubscribe()
    await setImmediate()
    return { takeover }
  }
  const { takeover } = await install()
  const bash = () => tool('bash')
  assert.ok(bash()?.parameters.properties.run_in_background)
  const other = { id: 'without-controller', session: { header: {} }, status: 'idle' }
  const sibling = createScope(ctx, other)
  await sibling.ctx.inject(['tools'], scope => { other.ctx = scope })
  ctx.emit('agent/created', { agent: other })
  assert.equal(ptc.bindings(other).find(binding => binding.name === 'bash').parameters.properties.run_in_background, undefined)
  ctx.emit('agent/disposed', { agent: other })
  await sibling.dispose()
  const call = (name, args, signal = new AbortController().signal) => tool(name).execute(args, {
    agent, name, signal, callId: 'nested', rootCallId: 'root',
  })
  const run = (command, args = {}, signal) => call('bash', { description: 'Exercise Git Bash job lifecycle', command, ...args }, signal)
  const result = await run('printf %s "$DSH_SESSION_ID$ELECTRON_RUN_AS_NODE"; exit 7')
  assert.equal(result.kind, 'foreground')
  assert.equal(result.stdout.text, agent.id)
  assert.equal(result.exitCode, 7)
  assert.deepEqual(ctx.jobs.list(agent.id), [])
  assert.equal(notices.length, 0)
  assert.deepEqual(events[0].data.toolCall, { callId: 'nested', rootCallId: 'root' })
  const stop = (id, reason) => call('job_kill', { job_id: id, reason })
  const output = (id, wait = false) => call('job_output', { job_id: id, wait, timeout_ms: 12000 })
  const waitForText = async text => {
    const ready = Promise.withResolvers()
    const off = ctx.jobs.events.subscribe({ owners: 'all' }, event => {
      if (event.type !== 'output') return
      const read = ctx.jobs.readAt(event.id, 0, agent.id)
      const body = read.chunks.map(chunk => chunk.text).join('')
      if (body.includes(text)) ready.resolve({ id: event.id, body })
    })
    try {
      return await ready.promise
    } finally {
      off()
    }
  }

  const background = { run_in_background: true, timeoutMs: 1 }
  const caller = new AbortController()
  const started = await run('printf hello; sleep 0.4; printf world; exit 13', background, caller.signal)
  assert.equal(started.kind, 'background')
  caller.abort()
  assert.equal((await call('job_list', {}))[0].id, started.jobId)
  const completed = await output(started.jobId, true)
  assert.equal(completed.text, 'helloworld')
  assert.equal(completed.job.status, 'completed')
  assert.equal(completed.job.detail, 'exit code: 13')
  assert.equal((await output(started.jobId)).text, '')
  assert.equal(notices.length, 0)

  const promoted = await run('printf first; printf err >&2; sleep 2; printf last', { timeoutMs: 1000 })
  assert.equal(promoted.kind, 'promoted')
  assert.equal(promoted.output, 'first\n[stderr]\nerr')
  assert.equal((await output(promoted.jobId, true)).text, 'last')
  assert.equal((await output(promoted.jobId)).text, '')
  assert.equal(notices.length, 0)

  for (const budget of [undefined, 1400, 6000]) {
    nestedResult = undefined
    const args = { description: 'Test outer budget', code: 'await tools.bash(...)', timeoutMs: budget }
    const batch = await ctx.tools.execute({
      agent, signal: new AbortController().signal,
      calls: [{ id: 'outer', name: 'run_code', arguments: JSON.stringify(args) }],
    })
    const { result } = batch.results[0]
    assert.equal(result.isError, false, JSON.stringify(result.content))
    assert.equal(nestedResult.kind, 'promoted')
    assert.ok(nestedResult.timeoutMs < Math.min(budget ?? 1800, 2500))
    assert.equal(nestedResult.output, 'before')
    assert.equal((await output(nestedResult.jobId, true)).text, 'after')
  }

  const settled = Promise.withResolvers()
  const off = ctx.jobs.events.subscribe({ owners: 'all' }, event => {
    if (event.type === 'settled') settled.resolve(event)
  })
  const notify = await run('printf notify', background)
  const notice = await settled.promise
  off()
  assert.equal(notice.job.id, notify.jobId)
  assert.equal(notice.awaited, false)
  assert.equal(notices.length, 1)
  assert.equal((await output(notify.jobId)).text, 'notify')
  assert.equal(notices.length, 1)

  const descendants = waitForText('tree-ready')
  const tree = await run(`(sleep 30 & child=$!; ps -p "$BASHPID"; ps -p "$child"; echo tree-ready; wait) | cat`, background)
  const { body } = await descendants
  const pids = [...body.matchAll(/^\s*\d+\s+\d+\s+\d+\s+(\d+)\s+.*\/(?:bash|sleep)\s*$/gm)].map(match => Number(match[1]))
  assert.equal(pids.length, 2, body)
  const livePid = pid => execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'utf8' }).includes(`","${pid}",`)
  for (const pid of pids) assert.ok(livePid(pid), `not live before job_kill: ${pid} (${body})`)
  assert.equal((await stop(tree.jobId, 'stop pipeline')).outcome, 'cancellation-requested')
  const killed = await output(tree.jobId, true)
  assert.equal(killed.job.status, 'killed')
  assert.match(killed.job.detail, /stop pipeline/)
  for (const pid of pids) assert.ok(!livePid(pid), `still running after job_kill: ${pid} (${body})`)
  assert.equal(notices.length, 1)

  const withDaemon = await run('sleep 6 </dev/null >/dev/null 2>&1 & ps -p "$!"', background)
  const exited = await output(withDaemon.jobId, true)
  assert.equal(exited.job.status, 'completed')
  assert.equal(exited.job.detail, 'exit code: 0')
  const daemonPid = /^\s*\d+\s+\d+\s+\d+\s+(\d+)\s+.*\/sleep\s*$/m.exec(exited.text)?.[1]
  assert.ok(daemonPid, exited.text)
  assert.ok(livePid(daemonPid), `job did not finish before its child exited: ${daemonPid}`)

  const visible = waitForText('foreground-ready')
  const pending = run('echo foreground-ready; sleep 30')
  const live = await visible
  ctx.jobs.kill(live.id, agent.id, 'stopped by user')
  const stopped = await pending
  assert.equal(stopped.stopped, 'stopped by user')
  assert.ok(!ctx.jobs.list(agent.id).some(job => job.id === live.id))
  assert.equal(notices.length, 1)

  const abortReady = waitForText('abort-ready')
  const abort = new AbortController()
  const aborting = run('echo abort-ready; sleep 30', {}, abort.signal)
  const abortJob = await abortReady
  abort.abort()
  await assert.rejects(aborting, { code: 'ABORTED' })
  assert.ok(!ctx.jobs.list(agent.id).some(job => job.id === abortJob.id))
  assert.equal(notices.length, 1)

  const archived = await run('sleep 30', background)
  await ctx.parallel('workspace/session-stop', { sessionIds: [agent.id] })
  const archivedOutput = await output(archived.jobId, true)
  assert.equal(archivedOutput.job.status, 'killed')
  assert.equal(archivedOutput.job.detail, 'session stopped')

  await controls.dispose()
  assert.equal(bash().parameters.properties.run_in_background, undefined)
  const fallback = await run('printf direct; exit 4')
  assert.equal(fallback.kind, 'foreground')
  assert.equal(fallback.stdout.text, 'direct')
  assert.equal(fallback.exitCode, 4)
  const expired = await run('sleep 9 & child=$!; ps -p "$child"; wait', { timeoutMs: 1200 })
  assert.equal(expired.timedOut, true)
  const childPid = /^\s*\d+\s+\d+\s+\d+\s+(\d+)\s+.*\/sleep\s*$/m.exec(expired.stdout.text)?.[1]
  assert.ok(childPid, expired.stdout.text)
  assert.ok(!livePid(childPid), `still running after fallback timeout: ${childPid}`)
  await assert.rejects(runGitBashForeground(ctx.subprocess, {
    bashPath: join(process.cwd(), 'missing-git-directory', 'bash.exe'), command: 'exit 1', workdir: process.cwd(),
    timeoutMs: 5000, signal: new AbortController().signal, dshEnv: ctx.shellEnv.collect(),
  }), /Git Bash launcher: .*ENOENT/)
  const reloaded = owner.ctx.plugin(controller, { completionDelivery: 'quiet' })
  await reloaded
  assert.ok(bash().parameters.properties.run_in_background)
  const retained = await run('printf retained; sleep 0.5', background)
  await takeover.dispose()
  assert.equal(bash(), undefined)
  const { takeover: replacement } = await install()
  assert.equal(ptc.bindings(agent).filter(binding => binding.name === 'bash').length, 1)
  assert.equal((await output(retained.jobId, true)).text, 'retained')
  const disposing = waitForText('teardown-ready')
  const waiting = run('echo teardown-ready; sleep 30')
  const waitingId = (await disposing).id
  const teardown = await run('sleep 30', background)
  const [, waitingResult] = await Promise.all([jobs.dispose(), waiting])
  assert.equal(waitingResult.kind, 'foreground')
  assert.ok(waitingResult.stopped)
  assert.ok(events.some(e => e.data.jobId === waitingId && e.data.cause === 'teardown'))
  assert.ok(events.some(e => e.data.jobId === teardown.jobId && e.data.cause === 'teardown'))
  assert.equal(bash().parameters.properties.run_in_background, undefined)
  await ctx.plugin(LocalJobRegistry)
  await reloaded
  assert.ok(bash().parameters.properties.run_in_background)
  const ownerReady = waitForText('owner-ready')
  const ownerCall = run('echo owner-ready; sleep 30')
  const owned = await ownerReady
  const [, ownerResult] = await Promise.all([owner.dispose(), ownerCall])
  assert.ok(ownerResult.stopped)
  assert.ok(events.some(e => e.data.jobId === owned.id && e.data.cause === 'teardown'))
  assert.deepEqual(ctx.jobs.list(agent.id), [])
  await replacement.dispose()
})

test('advisor PTC bindings track Git Bash without exposing other tools or background jobs', { timeout: 15000 }, async t => {
  const ctx = new Context()
  const agent = { id: 'advisor-test', status: 'idle', session: { header: { origin: 'subagent', agentPreset: 'dsh-tools-advisor' } } }
  const owner = createScope(ctx, agent)
  t.after(async () => {
    await owner.dispose()
    await ctx.fiber.dispose()
  })
  let mode = 'danger-full-access'
  ctx.provide('agents', { list: () => [agent] })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder: () => 0 })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode }) })
  ctx.provide('shellEnv', { collect: () => ({ DSH_INSTALL_DIR: installDir, DSH_NODE_EXECUTABLE: process.execPath }) })
  ctx.provide('webServer', { register: () => () => {} })
  ctx.provide('llm', {})
  await ctx.plugin(ToolsService)
  await ctx.plugin(LocalSubprocessRuntime)
  await owner.ctx.inject(['tools'], scope => { agent.ctx = scope })
  const ptc = new PtcToolRegistry(ctx, { name: 'run_code', runtime: { language: 'typescript' } })
  ctx.tools.setRoot(ptc)
  for (const name of [...advisorSubagentAllowedToolNames(), 'write']) {
    ctx.tools.register(defineTool({
      name, description: name, parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '',
    }))
  }
  const release = installAdvisor(ctx, {}, join(process.cwd(), `advisor-ptc-test-${process.pid}.json`))
  const bindings = () => ptc.bindings(agent).map(tool => tool.name).sort()
  assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), ['run_code'])
  assert.deepEqual(bindings(), advisorSubagentAllowedToolNames().toSorted())
  const ready = Promise.withResolvers()
  const off = ctx.on('tools/change', () => { if (bindings().includes('bash')) ready.resolve() })
  const takeover = ctx.inject(['tools', 'subprocess', 'sandboxPolicy', 'shellEnv', 'workingDirectory'], scope => {
    return installGitBashTakeover(scope)
  })
  await takeover
  await ready.promise
  off()
  assert.deepEqual(bindings(), advisorSubagentAllowedToolNames('win32', true).toSorted())
  const step = { agent, declarations: ctx.tools.getAll(agent) }
  const sdk = ptc.renderSdk(step)
  assert.match(sdk, /^(?:  bash: |tools\.bash: \(args: )/m)
  assert.doesNotMatch(sdk, /pwsh:|run_in_background|consult_advisor:|write:/)
  const ownTool = agent.ctx.tools.register(defineTool({
    name: 'custom-tool', description: 'hidden helper', parameters: { payload: { type: 'string' } },
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '',
  }))
  const leaked = ptc.renderSdk({ agent, declarations: step.declarations })
  assert.match(leaked, /custom-tool/)
  const presentation = { sections: [{ name: 'tools:sdk', text: leaked }] }
  const filtered = await ctx.waterfall('system-prompt/assemble', presentation, { agent }, async () => presentation)
  assert.equal(filtered.sections[0].text, sdk)
  assert.ok(ctx.tools.checkGuards({ agent, name: 'custom-tool', parent: {} }))
  assert.equal(ctx.tools.checkGuards({ agent, name: 'bash', parent: {} }), undefined)
  ownTool()
  const bash = ptc.bindings(agent).find(binding => binding.name === 'bash')
  const result = await bash.execute({ command: 'printf advisor' }, { agent, signal: new AbortController().signal })
  assert.equal(result.stdout.text, 'advisor')
  mode = 'workspace-write'
  ctx.emit('session/event', agent.session, { type: 'sandbox/mode' })
  assert.deepEqual(bindings(), advisorSubagentAllowedToolNames().toSorted())
  assert.match(ptc.renderSdk({ agent, declarations: step.declarations }), /^(?:  pwsh: |tools\.pwsh: \(args: )/m)
  assert.ok(ctx.tools.checkGuards({ agent, name: 'bash', parent: {} }))
  assert.equal(ctx.tools.checkGuards({ agent, name: 'pwsh', parent: {} }), undefined)
  assert.equal(ptc.renderSdk(step), sdk)
  mode = 'danger-full-access'
  ctx.emit('session/event', agent.session, { type: 'sandbox/mode' })
  assert.ok(bindings().includes('bash'))
  await takeover.dispose()
  assert.deepEqual(bindings(), advisorSubagentAllowedToolNames().toSorted())
  release()
})
