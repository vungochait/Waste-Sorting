import type { ApiErrorBody } from './types'

export class ApiError extends Error {
  status: number
  body: ApiErrorBody
  constructor(status: number, body: ApiErrorBody) {
    super(body.message)
    this.status = status
    this.body = body
  }
  get code() {
    return this.body.code
  }
  get isModelError() {
    return this.body.code?.startsWith('MODEL_')
  }
}

export const abortError = () => new DOMException('Đã hủy', 'AbortError')

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}
