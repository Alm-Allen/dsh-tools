import { ROUTE_PREFIX } from '../compat.ts'

export const REASONING_SEED_MODELS_PATH = `${ROUTE_PREFIX}/reasoning-seed/models`

export function isExcludedSeedModel(modelId: string | undefined): boolean {
  return typeof modelId === 'string' && /gpt/i.test(modelId)
}

export function isSeedModelFiltered(
  modelId: string | undefined,
  disabledModelIds?: ReadonlySet<string> | null,
): boolean {
  if (typeof modelId !== 'string' || modelId === '') return false
  return isExcludedSeedModel(modelId) || disabledModelIds?.has(modelId.trim()) === true
}

export interface ReasoningSeedModelDto {
  readonly id: string
  readonly name: string
}

export interface ReasoningSeedProviderGroupDto {
  readonly id: string
  readonly name: string
  readonly models: readonly ReasoningSeedModelDto[]
}

export interface ReasoningSeedCatalogFailureDto {
  readonly id: string
  readonly name: string
  readonly message: string
}

export interface ReasoningSeedModelFilterDto {
  readonly groups: readonly ReasoningSeedProviderGroupDto[]
  readonly failures: readonly ReasoningSeedCatalogFailureDto[]
  readonly disabledModelIds: readonly string[]
}
