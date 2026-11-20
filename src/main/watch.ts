/**
 * Watches the transcripts folder, so files that plugins (the Discord one) or AutoScript write show up in the Library
 * without a refresh. Changes are gathered for a moment and sent as one list of file names.
 */
import { watch, type FSWatcher } from 'fs'
import { promises as fsp } from 'fs'

export class FolderWatch {
  private watcher: FSWatcher | null = null
  private folder: string | null = null
  private names = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly onChange: (names: string[]) => void,
    private readonly delayMs = 800
  ) {}

  async watch(folder: string | null): Promise<void> {
    if (folder === this.folder && this.watcher) return
    this.close()
    this.folder = folder
    if (!folder) return
    try {
      await fsp.mkdir(folder, { recursive: true })
      if (this.folder !== folder) return
      this.watcher = watch(folder, { persistent: false }, (_type, name) => this.changed(name ? String(name) : ''))
      this.watcher.on('error', () => this.close())
    } catch {
      this.watcher = null
    }
  }

  private changed(name: string): void {
    this.names.add(name)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const names = [...this.names]
      this.names.clear()
      this.timer = null
      this.onChange(names)
    }, this.delayMs)
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.names.clear()
  }
}
