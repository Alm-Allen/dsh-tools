import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { OPTIMIZER_PATH, optimizerModelOf, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { MEMORY_MAINTENANCE_MODEL_FIELD, MEMORY_MODEL_FIELD, MEMORY_RESEARCH_MODEL_FIELD } from '../../shared/memory-contracts.ts'
import type { ConfigFormLike, ConfigFormSnapshotLike } from '../plugin-settings.ts'
import { EffortRouteMenu, ModelRouteMenu, useModelEfforts, type ModelGroupLike, type Translate } from '../ModelRoutePicker.tsx'
import { SettingsRow, isFieldOverridden } from '../settings-components.tsx'

const errorStyle: React.CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px' }
const hintStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' }

export interface MemoryModelSettingsProps {
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>>
  readonly groups: readonly ModelGroupLike[]
  readonly loading: boolean
  readonly loadFailed: boolean
}

export function memoryModelWriteOps(route: OptimizerModel): readonly { op: 'set' | 'unset'; path: readonly string[]; value?: OptimizerModel }[] {
  return [
    { op: 'unset', path: [MEMORY_RESEARCH_MODEL_FIELD] },
    { op: 'unset', path: [MEMORY_MAINTENANCE_MODEL_FIELD] },
    { op: 'set', path: [MEMORY_MODEL_FIELD], value: route },
  ]
}

export function memoryModelClearOps(): readonly { op: 'unset'; path: readonly string[] }[] {
  return [
    { op: 'unset', path: [MEMORY_MODEL_FIELD] },
    { op: 'unset', path: [MEMORY_RESEARCH_MODEL_FIELD] },
    { op: 'unset', path: [MEMORY_MAINTENANCE_MODEL_FIELD] },
  ]
}

export async function writeMemoryModel(configForm: ConfigFormLike<Record<string, unknown>>, route: OptimizerModel): Promise<boolean> {
  if (configForm.mutate) return configForm.mutate(memoryModelWriteOps(route))
  for (const op of memoryModelWriteOps(route)) {
    const ok = op.op === 'set' ? await configForm.set(op.path[0]!, op.value) : await configForm.unset(op.path[0]!)
    if (!ok) return false
  }
  return true
}

export async function clearMemoryModel(configForm: ConfigFormLike<Record<string, unknown>>): Promise<boolean> {
  if (configForm.mutate) return configForm.mutate(memoryModelClearOps())
  for (const op of memoryModelClearOps()) {
    if (!await configForm.unset(op.path[0]!)) return false
  }
  return true
}

/** 记忆相关调用共用的一行模型和思考强度，未选择时回退会话或默认模型。 */
export function MemoryModelSettings({ t, configForm, groups, loading, loadFailed }: MemoryModelSettingsProps): React.JSX.Element {
  const subscribe = useCallback((notify: () => void) => configForm?.subscribe(notify) ?? (() => {}), [configForm])
  const snapshot: ConfigFormSnapshotLike<Record<string, unknown>> | undefined = useSyncExternalStore(
    subscribe,
    () => configForm?.getSnapshot(),
    () => configForm?.getSnapshot(),
  )
  const user = snapshot?.user
  const selected = optimizerModelOf(snapshot?.value?.[MEMORY_MODEL_FIELD])
    ?? optimizerModelOf(snapshot?.value?.[MEMORY_RESEARCH_MODEL_FIELD])
    ?? optimizerModelOf(snapshot?.value?.[MEMORY_MAINTENANCE_MODEL_FIELD])
  const provider = groups.find(group => group.id === selected?.provider)
  const model = provider?.models.find(row => row.id === selected?.model)
  const label = selected ? `${provider?.name ?? selected.provider} / ${model?.name ?? selected.model}` : t('memoryModelChoose')
  const locked = snapshot?.status !== 'ready' || !snapshot.writable
  const disabled = loading || loadFailed || locked
  const [saving, setSaving] = useState<'model' | 'effort'>()
  const [failed, setFailed] = useState<'model' | 'effort'>()
  const [retry, setRetry] = useState(0)
  const levels = useModelEfforts(OPTIMIZER_PATH, selected, !disabled && selected !== undefined, retry)

  const save = async (kind: 'model' | 'effort', run: (form: ConfigFormLike<Record<string, unknown>>) => Promise<boolean>): Promise<void> => {
    if (configForm === undefined || locked || saving !== undefined) return
    setSaving(kind)
    setFailed(undefined)
    try {
      if (!await run(configForm)) setFailed(kind)
    } catch {
      setFailed(kind)
    } finally {
      setSaving(undefined)
    }
  }

  return <>
    <SettingsRow label={t('memoryModelLabel')} info={t('memoryModelHint')}
      overridden={isFieldOverridden(user, [MEMORY_MODEL_FIELD, MEMORY_RESEARCH_MODEL_FIELD, MEMORY_MAINTENANCE_MODEL_FIELD])}
      overriddenLabel={t('configOverridden')}
      resetLabel={t('configReset')}
      resetAriaLabel={t('configResetLabel', { label: t('memoryModelLabel') })}
      onReset={() => { void save('model', clearMemoryModel) }}
      resetDisabled={saving !== undefined}
      disabled={locked}
      meta={!loading && !loadFailed && groups.length === 0 ? t('filterNoModels')
        : !loading && !loadFailed && selected && !model ? t('memoryModelUnavailable') : undefined}
      status={failed === 'model' ? <span style={errorStyle} role="alert">{t('memoryModelSaveFailed')}</span> : undefined}>
      <ModelRouteMenu t={t} label={saving === 'model' ? t('filterSaving') : loading ? t('seedLoading') : label}
        groups={groups} selected={selected} disabled={disabled || groups.length === 0} saving={saving !== undefined}
        onSelect={(route) => { void save('model', form => writeMemoryModel(form, route)) }} />
    </SettingsRow>
    {selected !== undefined && <SettingsRow label={t('memoryEffortLabel')} info={t('memoryEffortHint')}
      status={<>{levels === null ? <span style={errorStyle} role="alert">{t('optimizerEffortLoadFailed')}</span> : null}
        {levels !== undefined && levels !== null && selected.reasoningEffort && !levels.efforts.some(e => e.id === selected.reasoningEffort) &&
          <span style={hintStyle} role="status">{t('optimizerEffortStale')}</span>}
        {failed === 'effort' && <span style={errorStyle} role="alert">{t('memoryModelSaveFailed')}</span>}
      </>}>
      {levels === null
        ? <Button variant="outline" size="sm" disabled={disabled} onClick={() => setRetry(n => n + 1)}>{t('filterRetry')}</Button>
        : <EffortRouteMenu t={t} label={t('memoryEffortLabel')} selected={selected} levels={levels}
            disabled={disabled} saving={saving === 'effort'}
            onSave={(route) => { void save('effort', form => writeMemoryModel(form, route)) }} />}
    </SettingsRow>}
  </>
}
