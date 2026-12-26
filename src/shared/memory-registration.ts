export const MEMORY_PROJECT_REGISTRATION_POLICIES = ['ask', 'auto', 'disabled'] as const
export type MemoryProjectRegistrationPolicy = typeof MEMORY_PROJECT_REGISTRATION_POLICIES[number]

export const DEFAULT_MEMORY_PROJECT_REGISTRATION_POLICY: MemoryProjectRegistrationPolicy = 'ask'
export const MEMORY_REGISTER_PROJECTS_TOOL_NAME = 'memory_register_projects'
export const MEMORY_PROJECT_REGISTRATION_QUESTION_ID = 'dsh-tools-memory-project-registration'
export const MEMORY_PROJECT_REGISTRATION_TIMEOUT_MS = 5 * 60 * 1000

export type MemoryProjectRegistrationStatus =
  | 'registered'
  | 'rejected'
  | 'cancelled'
  | 'timeout'
  | 'disabled'
  | 'unavailable'
  | 'stale'

export interface MemoryProjectRegistrationResult {
  readonly status: MemoryProjectRegistrationStatus
  readonly message: string
  readonly registeredProjects: readonly string[]
}

export function isMemoryProjectRegistrationQuestionId(value: unknown): boolean {
  return value === MEMORY_PROJECT_REGISTRATION_QUESTION_ID
}

export function resolveMemoryProjectRegistrationPolicy(value: unknown): MemoryProjectRegistrationPolicy {
  return value === 'auto' || value === 'disabled' ? value : DEFAULT_MEMORY_PROJECT_REGISTRATION_POLICY
}
