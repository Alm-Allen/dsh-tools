import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import {
  formatMemoryOverview,
  formatMemoryProjectOverview,
  installMemoryOverview,
  MEMORY_OVERVIEW_SOURCE_KIND,
  MEMORY_OVERVIEW_SUMMARY,
} from '../src/host/memory/memory-overview.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME

afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-memory-overview-${label}-`))
  tempDirs.push(dir)
  return dir
}

type AgentCreatedHandler = (payload: { agent: unknown }) => unknown | Promise<unknown>

function createHarness() {
  let created: AgentCreatedHandler | undefined
  const warnings: unknown[][] = []
  const ctx = {
    get: () => undefined,
    on: (name: string, callback: unknown) => {
      if (name === 'agent/created') created = callback as AgentCreatedHandler
      return () => { if (name === 'agent/created') created = undefined }
    },
    logger: { warn: (...args: unknown[]) => warnings.push(args) },
  } as never
  return { ctx, get created() { return created }, warnings }
}

function agentFor(project: string, injected: unknown[], header: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    session: { id: 'session-1', header: { cwd: project, ...header }, snapshotEvents: () => [] },
    options: {},
    inject: (message: unknown) => { injected.push(message) },
  }
}

describe('session-start memory overview', () => {
  it('formats an empty overview without tag lines', () => {
    expect(formatMemoryOverview({ total: 0, tagCounts: [], untaggedCount: 0 })).toBe('当前项目暂无记忆。')
  })

  it('formats a non-empty overview as a bare bullet list of tag counts', () => {
    expect(formatMemoryOverview({
      total: 5,
      tagCounts: [{ tag: '前端', count: 2 }, { tag: 'work-history', count: 1 }],
      untaggedCount: 2,
    })).toBe('- "前端"：2 条\n- "work-history"：1 条\n- 无标签：2 条')
  })

  it('injects per-tag counts at session creation, including work history', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const project = await tempDir('project')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const injected: unknown[] = []
    const agent = agentFor(project, injected)
    await service.write(agent, { kind: 'fact', title: '前端约定', content: '使用 React。', tags: ['前端', '共享'] })
    await service.write(agent, { kind: 'fact', title: '前端规范', content: '组件用函数式。', tags: ['前端'] })
    await service.write(agent, { kind: 'note', title: '无标签记录', content: '一条无标签记录。' })
    await service.write(agent, { kind: 'note', title: '工作历史', content: '完成改动。', tags: [WORK_HISTORY_TAG] })

    const stop = installMemoryOverview(h.ctx, service)
    await h.created!({ agent })

    expect(injected).toHaveLength(1)
    const message = injected[0] as { content: Array<{ text: string }>; source: Record<string, unknown> }
    expect(message.content[0].text.split('\n')[0]).toBe('当前项目（.）：4 条')
    expect(message.content[0].text).toContain('- "前端"：2 条')
    expect(message.content[0].text).toContain('- "共享"：1 条')
    expect(message.content[0].text).toContain('- "work-history"：1 条')
    expect(message.content[0].text).toContain('- 无标签：1 条')
    expect(message.content[0].text).not.toContain('当前项目共有')
    expect(message.content[0].text).not.toContain('含工作历史')
    expect(message.content[0].text).not.toContain('同一条记忆')
    expect(message.source).toMatchObject({ kind: MEMORY_OVERVIEW_SOURCE_KIND, form: 'notice', summary: MEMORY_OVERVIEW_SUMMARY })
    stop()
    service.close()
  })

  it('injects a zero-memory overview and skips subagents, advisors, and missing roots without failing creation', async () => {
    process.env.DSH_HOME = await tempDir('home-empty')
    const project = await tempDir('project-empty')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service)
    const injected: unknown[] = []

    await h.created!({ agent: agentFor(project, injected) })
    expect(injected).toHaveLength(1)
    expect((injected[0] as { content: Array<{ text: string }> }).content[0].text).toBe('当前项目（.）：0 条')

    await h.created!({ agent: agentFor(project, injected, { origin: 'subagent' }) })
    await h.created!({ agent: agentFor(project, injected, { agentPreset: 'dsh-tools-advisor' }) })
    await expect(h.created!({ agent: agentFor(path.join(project, 'missing'), injected) })).resolves.toBeUndefined()
    expect(injected).toHaveLength(1)
    expect(h.warnings).toHaveLength(1)
    stop()
    service.close()
  })

  it('shows accessible subproject relative names and counts without content or creating an identity', async () => {
    process.env.DSH_HOME = await tempDir('home-subprojects')
    const project = await tempDir('project-subprojects')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service)
    const injected: unknown[] = []
    const agent = agentFor(project, injected)
    await h.created!({ agent })
    expect((injected[0] as { content: Array<{ text: string }> }).content[0].text).toBe('当前项目（.）：0 条')
    await expect(fs.stat(path.join(project, '.dsh', 'memory-id'))).rejects.toMatchObject({ code: 'ENOENT' })

    await service.write(agent, { kind: 'fact', title: '根记录', content: '根正文秘密' })
    await fs.mkdir(path.join(project, 'docs'))
    await service.registerProjects(agent, ['docs'])
    await service.write(agent, { kind: 'fact', title: '子记录', content: '子正文秘密' }, 'docs')
    await h.created!({ agent })
    const text = (injected[1] as { content: Array<{ text: string }> }).content[0].text
    expect(text).toContain('当前项目（.）：1 条')
    expect(text).toContain('可访问的子项目：')
    expect(text).toContain('- "docs"：1 条')
    expect(text).not.toContain('子正文秘密')
    expect(text).not.toContain(project)
    expect(formatMemoryProjectOverview({ current: { total: 0, tagCounts: [], untaggedCount: 0 }, projects: [{ project: '.', count: 0 }, { project: 'docs', count: 2 }] })).toContain('- "docs"：2 条')
    stop()
    service.close()
  })

  it('lists registered descendant scopes when the current directory has no identity without creating a marker', async () => {
    process.env.DSH_HOME = await tempDir('home-orphan-subprojects')
    const project = await tempDir('project-orphan-subprojects')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service)
    const injected: unknown[] = []
    const agent = agentFor(project, injected)
    const child = path.join(project, 'docs')
    await fs.mkdir(child)
    await service.write(agentFor(child, []), { kind: 'fact', title: '子', content: '子正文' })
    await h.created!({ agent })
    const text = (injected[0] as { content: Array<{ text: string }> }).content[0].text
    expect(text).toContain('当前项目（.）：0 条')
    expect(text).toContain('- "docs"：1 条')
    expect(text).not.toContain('子正文')
    await expect(fs.stat(path.join(project, '.dsh', 'memory-id'))).rejects.toMatchObject({ code: 'ENOENT' })
    stop()
    service.close()
  })

  it('counts a memory in every tag and excludes deleted records from the overview', async () => {
    process.env.DSH_HOME = await tempDir('home-count')
    const project = await tempDir('project-count')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(project, [])
    const first = await service.write(agent, { kind: 'fact', title: '一', content: '内容。', tags: ['alpha', 'beta'] })
    await service.write(agent, { kind: 'fact', title: '二', content: '内容。', tags: ['alpha'] })
    await service.write(agent, { kind: 'fact', title: '三', content: '内容。' })
    await service.delete(agent, first.id)
    const overview = await service.getOverview(agent)
    expect(overview.total).toBe(2)
    expect(overview.tagCounts).toEqual([{ tag: 'alpha', count: 1 }])
    expect(overview.untaggedCount).toBe(1)
    service.close()
  })
})
