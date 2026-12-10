import type { StorageApi } from 'orca/host'
import type { Review } from './review-types'

type Receipt = {
  fingerprint: string
  chatId: string
  state: string
  at: number
  requestId?: string
}
type RecordV1 = {
  version: 1
  threads: Review[]
  receipts: Record<string, Receipt>
}

export class ReviewStore {
  private readonly writes = new Map<string, Promise<void>>()
  constructor(private readonly storage: StorageApi) {}
  async read(key: string): Promise<RecordV1> {
    const raw = await this.storage.get('review.' + key)
    if (raw == null || Array.isArray(raw))
      return { version: 1, threads: (raw ?? []) as Review[], receipts: {} }
    if (
      typeof raw !== 'object' ||
      raw.version !== 1 ||
      !Array.isArray(raw.threads) ||
      !raw.receipts
    )
      throw Error('UNSUPPORTED_REVIEW_STORAGE')
    return raw as unknown as RecordV1
  }
  async update(key: string, edit: (record: RecordV1) => void) {
    const previous = this.writes.get(key) ?? Promise.resolve()
    const operation = previous
      .catch(() => {})
      .then(async () => {
        const record = await this.read(key)
        for (const [id, receipt] of Object.entries(record.receipts)) {
          if (
            !['submitting', 'accepted'].includes(receipt.state) &&
            Date.now() - receipt.at > 86400000
          )
            delete record.receipts[id]
        }
        edit(record)
        await this.storage.set(
          'review.' + key,
          JSON.parse(JSON.stringify(record))
        )
      })
    this.writes.set(key, operation)
    try {
      await operation
    } finally {
      if (this.writes.get(key) === operation) this.writes.delete(key)
    }
  }
}
