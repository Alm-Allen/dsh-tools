export type ToolEnvironmentModeCompat = 'bound' | 'explicit' | 'independent'

export function withToolEnvironment<T extends object>(definition: T, mode: ToolEnvironmentModeCompat): T {
  try {
    return Object.assign(definition, { environment: mode, host: mode })
  } catch {
    const fallback = Object.create(Object.getPrototypeOf(definition)) as T
    Object.defineProperties(fallback, {
      environment: { value: mode, enumerable: true, configurable: true },
      host: { value: mode, enumerable: true, configurable: true },
    })
    return fallback
  }
}
