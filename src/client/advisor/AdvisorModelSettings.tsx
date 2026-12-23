import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { OPTIMIZER_PATH, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { ADVISOR_MODEL_FIELD, ADVISOR_MODEL_ROUTE_FIELD, advisorModelSelectionOf } from '../../shared/advisor-settings.ts'
import type { ConfigFormLike, ConfigFormSnapshotLike } from '../plugin-settings.ts'
import { EffortRouteMenu, ModelRouteMenu, useModelEfforts, type ModelGroupLike, type Translate } from '../ModelRoutePicker.tsx'
import { SettingsRow, isFieldOverridden } from '../settings-components.tsx'

const errorStyle: React.CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px' }
const hintStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' }

export interface AdvisorModelSettingsProps {
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>>
  readonly groups: readonly ModelGroupLike[]
  readonly loading: boolean
  readonly loadFailed: boolean
}

export function advisorModelWriteOps(route: OptimizerModel): readonly { op: 'set' | 'unset'; path: readonly string[]; value?: OptimizerModel }[] {
  return [
    { op: 'unset', path: [ADVISOR_MODEL_FIELD] },
    { op: 'unset', path: ['advisorProvider'] },
    { op: 'unset', path: ['advisorReasoningEffort'] },
    { op: 'set', path: [ADVISOR_MODEL_ROUTE_FIELD], value: route },
  ]
}

export function advisorModelClearOps(): readonly { op: 'unset'; path: readonly string[] }[] {
  return [
    { op: 'unset', path: [ADVISOR_MODEL_ROUTE_FIELD] },
    { op: 'unset', path: [ADVISOR_MODEL_FIELD] },
    { op: 'unset', path: ['advisorProvider'] },
    { op: 'unset', path: ['advisorReasoningEffort'] },
  ]
}

export async function writeAdvisorRoute(configForm: ConfigFormLike<Record<string, unknown>>, route: OptimizerModel): Promise<boolean> {
  if (configForm.mutate) return configForm.mutate(advisorModelWriteOps(route))
  for (const op of advisorModelWriteOps(route)) {
    const ok = op.op === 'set' ? await configForm.set(op.path[0]!, op.value) : await configForm.unset(op.path[0]!)
    if (!ok) return false
  }
  return true
}

export async function clearAdvisorRoute(configForm: ConfigFormLike<Record<string, unknown>>): Promise<boolean> {
  if (configForm.mutate) return configForm.mutate(advisorModelClearOps())
  for (const op of advisorModelClearOps()) {
    if (!await configForm.unset(op.path[0]!)) return false
  }
  return true
}

function legacySelection(value: Record<string, unknown> | undefined): OptimizerModel | undefined {
  if (typeof value?.advisorModel !== 'string' || !value.advisorModel.trim()) return undefined
  const provider = typeof value.advisorProvider === 'string' ? value.advisorProvider.trim() : ''
  if (!provider) return undefined
  const effort = typeof value.advisorReasoningEffort === 'string' && value.advisorReasoningEffort !== 'auto'
    ? value.advisorReasoningEffort : undefined
  return { provider, model: value.advisorModel.trim(), ...(effort === undefined ? {} : { reasoningEffort: effort }) }
}

/** 顾问分组的两行：模型和思考强度，所有会话共用，说明收进标签旁的原生 Tooltip */
export function AdvisorModelSettings({ t, configForm, groups, loading, loadFailed }: AdvisorModelSettingsProps): React.JSX.Element {
  const subscribe = useCallback((notify: () => void) => configForm?.subscribe(notify) ?? (() => {}), [configForm])
  const snapshot: ConfigFormSnapshotLike<Record<string, unknown>> | undefined = useSyncExternalStore(
    subscribe,
    () => configForm?.getSnapshot(),
    () => configForm?.getSnapshot(),
  )
  const user = snapshot?.user
  const selected = advisorModelSelectionOf(snapshot?.value?.[ADVISOR_MODEL_ROUTE_FIELD])
    ?? advisorModelSelectionOf(snapshot?.value?.[ADVISOR_MODEL_FIELD])
    ?? legacySelection(snapshot?.value)
  const provider = groups.find(group => group.id === selected?.provider)
  const model = provider?.models.find(row => row.id === selected?.model)
  const label = selected
    ? `${provider?.name ?? selected.provider} / ${model?.name ?? selected.model}`
    : t('advisorModelChoose')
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
    <SettingsRow label={t('advisorModelLabel')} info={t('advisorModelHint')}
      overridden={isFieldOverridden(user, [ADVISOR_MODEL_ROUTE_FIELD, ADVISOR_MODEL_FIELD, 'advisorProvider', 'advisorReasoningEffort'])}
      overriddenLabel={t('configOverridden')}
      resetLabel={t('configReset')}
      resetAriaLabel={t('configResetLabel', { label: t('advisorModelLabel') })}
      onReset={() => { void save('model', clearAdvisorRoute) }}
      resetDisabled={saving !== undefined}
      disabled={locked}
      meta={!loading && !loadFailed && groups.length === 0 ? t('filterNoModels')
        : !loading && !loadFailed && selected && !model ? t('advisorModelUnavailable') : undefined}
      status={failed === 'model' ? <span style={errorStyle} role="alert">{t('advisorModelSaveFailed')}</span> : undefined}>
      <ModelRouteMenu t={t} label={saving === 'model' ? t('filterSaving') : loading ? t('seedLoading') : label}
        groups={groups} selected={selected} disabled={disabled || groups.length === 0} saving={saving !== undefined}
        onSelect={(route) => { void save('model', form => writeAdvisorRoute(form, route)) }} />
    </SettingsRow>
    {selected !== undefined && <SettingsRow label={t('advisorEffortLabel')} info={t('advisorEffortHint')}
      status={<>{levels === null ? <span style={errorStyle} role="alert">{t('advisorEffortLoadFailed')}</span> : null}
        {levels !== undefined && levels !== null && selected.reasoningEffort && !levels.efforts.some(e => e.id === selected.reasoningEffort) &&
          <span style={hintStyle} role="status">{t('optimizerEffortStale')}</span>}
        {failed === 'effort' && <span style={errorStyle} role="alert">{t('advisorModelSaveFailed')}</span>}
      </>}>
      {levels === null
        ? <Button variant="outline" size="sm" disabled={disabled} onClick={() => setRetry(n => n + 1)}>{t('filterRetry')}</Button>
        : <EffortRouteMenu t={t} label={t('advisorEffortLabel')} selected={selected} levels={levels}
            disabled={disabled} saving={saving === 'effort'}
            onSave={(route) => { void save('effort', form => writeAdvisorRoute(form, route)) }} />}
    </SettingsRow>}
  </>
}
