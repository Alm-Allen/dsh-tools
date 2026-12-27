import { ROUTE_PREFIX } from '../compat.ts'

export const MEMORY_MAINTENANCE_PATH = `${ROUTE_PREFIX}/memory/maintenance`

export interface MemoryMaintenanceQuestionOptionDto {
  readonly label: string
  readonly value: string
}

export interface MemoryMaintenanceQuestionDto {
  readonly id: string
  readonly taskId: string
  readonly projectKey: string
  readonly projectName: string
  readonly directoryName?: string
  readonly prompt: string
  readonly detail: string | null
  readonly revision: number
  readonly options: readonly MemoryMaintenanceQuestionOptionDto[]
}

export interface MemoryMaintenanceQuestionsDto {
  readonly questions: MemoryMaintenanceQuestionDto[]
  readonly maintaining?: boolean
  readonly subprojectMaintaining?: boolean
}

export interface MemoryMaintenanceAnswerDto {
  readonly id: string
  readonly revision: number
  readonly choice: string
}

export interface MemoryMaintenanceAnswerAcceptedDto {
  readonly ok: true
}

export interface MemoryMaintenanceErrorDto {
  readonly error: string
}
