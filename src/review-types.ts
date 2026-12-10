export type Scope = { workspaceId: string; root: string }
export type Attachment = {
  path: string
  text: string
  start: number
  bufferHash: string
  prefix: string
  suffix: string
}
export type Review = {
  id: string
  question: string
  anchor?: Attachment
  code: Attachment | null
  logs: string
  target: string
  answer: string
  state: string
  resolved: boolean
  replacement?: string
  parentId?: string
  receipt?: string
  rev?: number
  pinned?: boolean
}
