import type {
  ReasoningSeedCatalogFailureDto,
  ReasoningSeedProviderGroupDto,
} from '../../shared/seed-contracts.ts'

/** The read-only LLM registry members the filter page needs. */
export interface ReasoningSeedCatalogReader {
  listProviders(): readonly { readonly id?: unknown; readonly name?: unknown }[]
  listModels(provider: string): Promise<readonly { readonly id?: unknown; readonly name?: unknown }[]>
}

export interface ReasoningSeedCatalogSnapshot {
  readonly groups: readonly ReasoningSeedProviderGroupDto[]
  readonly failures: readonly ReasoningSeedCatalogFailureDto[]
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Project the live LLM registry into provider groups for the filter page.
 * Providers that cannot list their models stay listed as failures, so one broken
 * route cannot hide every working group.
 */
export async function readReasoningSeedModels(catalog: ReasoningSeedCatalogReader): Promise<ReasoningSeedCatalogSnapshot> {
  const providers = catalog.listProviders()
  const results = await Promise.all(providers.map(async (provider) => {
    const id = textOf(provider.id)
    if (id === '') return undefined
    const providerName = textOf(provider.name) || id
    try {
      const rows = await catalog.listModels(id)
      const seen = new Set<string>()
      const models: { id: string; name: string }[] = []
      for (const row of rows) {
        const modelId = textOf(row.id)
        if (modelId === '' || seen.has(modelId)) continue
        seen.add(modelId)
        models.push({ id: modelId, name: textOf(row.name) || modelId })
      }
      return models.length === 0 ? undefined : { group: { id, name: providerName, models } }
    } catch (error) {
      return { failure: { id, name: providerName, message: messageOf(error) } }
    }
  }))
  const groups: ReasoningSeedProviderGroupDto[] = []
  const failures: ReasoningSeedCatalogFailureDto[] = []
  for (const result of results) {
    if (result === undefined) continue
    if ('group' in result) {
      if (result.group !== undefined) groups.push(result.group)
    } else failures.push(result.failure)
  }
  return { groups, failures }
}
