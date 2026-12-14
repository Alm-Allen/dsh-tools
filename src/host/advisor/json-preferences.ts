import { isDeepStrictEqual } from 'node:util'
import fs from 'node:fs/promises'
import { writeAtomicPrivateFile } from './storage.ts'

export type PreferencesSchema<T> = (input: unknown) => T

export class JsonPreferencesStore<T extends object> {
  private value: T
  private loaded: Promise<void> | undefined
  private writing: Promise<unknown> = Promise.resolve()

  constructor(private readonly schema: PreferencesSchema<T>, private readonly filePath: string) {
    this.value = this.normalize({})
  }

  get(): T { return this.value }

  hydrate(): Promise<void> {
    this.loaded ??= this.read()
    return this.loaded
  }

  async update(patch: Partial<T>): Promise<T> {
    await this.hydrate()
    const operation = this.writing.then(async () => {
      const next = this.normalize({ ...this.value, ...patch })
      await this.write(next)
      this.value = next
      return next
    })
    this.writing = operation.then(() => undefined, () => undefined)
    return operation
  }

  private normalize(input: object): T { return this.schema(input) }

  private async read(): Promise<void> {
    let parsed: unknown
    try { parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as unknown } catch { return }
    try {
      const next = this.normalize(parsed as object)
      if (!isDeepStrictEqual(next, this.value)) this.value = next
    } catch {
      // 损坏的文档不半信半疑地采用
    }
  }

  private write(value: T): Promise<void> {
    return writeAtomicPrivateFile(this.filePath, `${JSON.stringify(value, null, 2)}\n`)
  }
}
