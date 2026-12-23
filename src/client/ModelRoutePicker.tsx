import { useEffect, useState } from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { selectableEfforts } from './reasoning.ts'
import type { OptimizerEfforts, OptimizerModel } from '../shared/prompt-optimizer.ts'
import { SelectorTrigger } from './settings-components.tsx'
import type { SeedLocaleKey } from './seed/locales.ts'
import { ModelLogo, modelBrandMark } from './ModelLogo.tsx'

export type Translate = (key: SeedLocaleKey, params?: Record<string, string>) => string

export interface ModelGroupLike {
  readonly id: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

export function matchingModelGroups(groups: readonly ModelGroupLike[], query: string): readonly ModelGroupLike[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return groups
  const matched: ModelGroupLike[] = []
  for (const group of groups) {
    const providerHay = `${group.name} ${group.id}`.toLowerCase()
    const models = group.models.filter((model) => {
      const hay = `${providerHay} ${model.name} ${model.id}`.toLowerCase()
      return words.every(word => hay.includes(word))
    })
    if (models.length > 0) matched.push({ ...group, models })
  }
  return matched
}

export function ModelRouteMenu({ t, label, groups, selected, disabled, saving, onSelect }: {
  readonly t: Translate
  readonly label: string
  readonly groups: readonly ModelGroupLike[]
  readonly selected?: OptimizerModel
  readonly disabled: boolean
  readonly saving: boolean
  readonly onSelect: (route: OptimizerModel) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const items: MenuEntry[] = []
  const routes = new Map<string, OptimizerModel>()
  const selectedGroup = selected === undefined ? undefined : groups.find(group => group.id === selected.provider)
  const selectedModel = selectedGroup?.models.find(model => model.id === selected?.model)
  const selectedMark = selected === undefined ? null
    : modelBrandMark(selected.model, selectedModel?.name)
  if (open) {
    for (const group of matchingModelGroups(groups, query)) {
      items.push({ type: 'label', id: `provider:${group.id}`, text: group.name })
      for (const model of group.models) {
        const id = JSON.stringify([group.id, model.id])
        routes.set(id, { provider: group.id, model: model.id })
        const mark = modelBrandMark(model.id, model.name)
        items.push({
          id,
          icon: mark === null ? undefined : <ModelLogo mark={mark} size={18} />,
          label: (
            <span style={{ display: 'flex', flexDirection: 'column', gap: 1, maxWidth: 260, minWidth: 0 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{model.name}</span>
              {model.name !== model.id && (
                <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '14px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{model.id}</span>
              )}
            </span>
          ),
        })
      }
    }
  }
  const close = (): void => { setOpen(false); setQuery('') }
  return (
    <Menu open={open && !disabled} portal align="end"
      minWidthFromAnchor maxVisibleRows={10}
      anchor={
        <SelectorTrigger label={label} leading={<ModelLogo mark={selectedMark} size={18} />}
          open={open && !disabled} ariaLabel={label} disabled={disabled}
          onClick={() => { if (open) close(); else { setOpen(true); setQuery('') } }} />
      }
      items={items} selectedId={selected ? JSON.stringify([selected.provider, selected.model]) : undefined}
      search={{ value: query, onChange: setQuery, label: t('filterSearch'), clearLabel: t('filterClearSearch'), emptyMessage: t('filterNoMatch') }}
      onSelect={(id) => {
        const route = routes.get(id)
        close()
        if (route !== undefined && !disabled && !saving) onSelect(route)
      }}
      onClose={close} />
  )
}

/** 思考强度菜单：保存成功后或改选模型时由父组件更新 selected，不在选中同档时重复写 */
export function EffortRouteMenu({ t, label, selected, levels, disabled, saving, onSave }: {
  readonly t: Translate
  readonly label: string
  readonly selected: OptimizerModel
  readonly levels: OptimizerEfforts | null | undefined
  readonly disabled: boolean
  readonly saving: boolean
  readonly onSave: (route: OptimizerModel) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const current = levels?.provider === selected.provider && levels.model === selected.model ? levels : undefined
  const efforts = current ? selectableEfforts(selected.provider, current) : []
  // 官方线路隐藏的 off 仍可能是已保存且可用的档位
  const selectedName = current?.efforts.find(e => e.id === selected.reasoningEffort)?.name
  const defaultName = current?.efforts.find(e => e.id === current.defaultEffort)?.name
  const defaultLabel = defaultName ? t('optimizerEffortDefaultName', { name: defaultName }) : t('optimizerEffortDefault')
  const items = [{ id: '', label: defaultLabel }, ...efforts.map(({ id, name }) => ({ id, label: name }))]
  const selectedId = selected.reasoningEffort ?? ''
  const unsupported = current !== undefined && efforts.length === 0 && !selected.reasoningEffort
  const locked = disabled || saving || !current || unsupported
  let text = selectedName ?? selected.reasoningEffort ?? defaultLabel
  if (unsupported) text = t('optimizerEffortUnsupported')
  if (!current) text = t('seedLoading')
  if (saving) text = t('filterSaving')

  return (
    <Menu open={open && !locked} portal align="end" autoFocus maxVisibleRows={9}
      anchor={
        <SelectorTrigger label={text} open={open && !locked} ariaLabel={`${label}: ${text}`} disabled={locked}
          onClick={() => setOpen(!open)} />
      }
      items={items} selectedId={selectedId} onClose={() => setOpen(false)} onSelect={(id) => {
        setOpen(false)
        if (locked || id === selectedId) return
        onSave(id === '' ? { provider: selected.provider, model: selected.model } : { provider: selected.provider, model: selected.model, reasoningEffort: id })
      }} />
  )
}

export function useModelEfforts(endpoint: string, route: OptimizerModel | undefined, enabled: boolean, retry = 0) {
  const [levels, setLevels] = useState<OptimizerEfforts | null>()
  const provider = route?.provider
  const model = route?.model
  useEffect(() => {
    setLevels(undefined)
    if (provider === undefined || model === undefined || !enabled) return
    const controller = new AbortController()
    const url = `${endpoint}?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`
    void fetch(url, { credentials: 'same-origin', signal: controller.signal }).then(async (response) => {
      const body = await response.json().catch(() => null) as { ok?: boolean; value?: OptimizerEfforts } | null
      if (controller.signal.aborted) return
      setLevels(response.ok && body?.ok && body.value?.provider === provider && body.value.model === model ? body.value : null)
    }).catch(() => {
      if (!controller.signal.aborted) setLevels(null)
    })
    return () => controller.abort()
  }, [provider, model, enabled, retry, endpoint])
  return levels
}
