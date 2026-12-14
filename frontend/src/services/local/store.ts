/**
 * Lịch sử và thống kê của bản web, lưu trong IndexedDB của trình duyệt (mỗi máy một kho riêng).
 * Cùng định dạng dữ liệu và cách tính với backend (history_service.py, statistics_service.py).
 */
import { CATEGORY_ORDER, isWaste } from '../categories'
import type { CategoryId, DetectedObject, HistoryItem, HistoryList, ModelInfo, Statistics, WasteCategoryId } from '../types'

const DB_NAME = 'ecoai'
const STORE = 'history'

interface StoredRecord {
  id?: number
  image: Blob
  original_filename: string | null
  width: number
  height: number
  detected_objects: DetectedObject[]
  object_count: number
  category: CategoryId | null
  confidence: number | null
  source: 'upload' | 'camera'
  timings: Record<string, number>
  model_info: Partial<ModelInfo>
  created_at: string
  detection_date: string
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB nên không lưu được lịch sử.'))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error ?? new Error('Không mở được IndexedDB.'))
    }
  })
  return dbPromise
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const req = fn(t.objectStore(STORE))
    t.oncomplete = () => resolve(req.result)
    t.onerror = () => reject(t.error ?? req.error)
    t.onabort = () => reject(t.error ?? new Error('Giao dịch IndexedDB bị hủy.'))
  }))
}

const allRecords = () => tx<StoredRecord[]>('readonly', (s) => s.getAll() as IDBRequest<StoredRecord[]>)

/** Ngày theo giờ máy người dùng (YYYY-MM-DD), giống date.today() của backend. */
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const urlCache = new Map<number, string>()
function imageUrl(r: StoredRecord): string | null {
  if (r.id === undefined) return null
  let url = urlCache.get(r.id)
  if (!url) {
    url = URL.createObjectURL(r.image)
    urlCache.set(r.id, url)
  }
  return url
}
function dropUrl(id: number) {
  const url = urlCache.get(id)
  if (url) URL.revokeObjectURL(url)
  urlCache.delete(id)
}

function toItem(r: StoredRecord): HistoryItem {
  return {
    id: r.id!,
    image_url: imageUrl(r),
    original_filename: r.original_filename,
    width: r.width,
    height: r.height,
    detected_objects: r.detected_objects,
    object_count: r.object_count,
    category: r.category,
    confidence: r.confidence,
    source: r.source,
    timings: r.timings,
    model_info: r.model_info,
    created_at: r.created_at,
  }
}

export async function saveAnalysis(args: {
  image: Blob
  filename: string | null
  width: number
  height: number
  objects: DetectedObject[]
  source: 'upload' | 'camera'
  category: CategoryId | null
  timings: Record<string, number>
  modelInfo: Partial<ModelInfo>
}): Promise<{ id: number; image_url: string | null }> {
  const waste = args.objects.filter((o) => isWaste(o.category))
  const confs = waste.map((o) => o.confidence)
  const now = new Date()
  const record: StoredRecord = {
    image: args.image,
    original_filename: args.filename || null,
    width: args.width,
    height: args.height,
    detected_objects: args.objects,
    object_count: waste.length,
    category: args.category,
    confidence: confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 1e4) / 1e4 : null,
    source: args.source,
    timings: args.timings,
    model_info: args.modelInfo,
    created_at: now.toISOString(),
    detection_date: localDate(now),
  }
  const id = (await tx<IDBValidKey>('readwrite', (s) => s.add(record))) as number
  record.id = id
  return { id, image_url: imageUrl(record) }
}

export async function listHistory(params: { search?: string; category?: string; date_from?: string; date_to?: string; page?: number; page_size?: number }): Promise<HistoryList> {
  const page = Math.max(1, params.page ?? 1)
  const pageSize = Math.max(1, params.page_size ?? 20)
  const search = params.search?.trim().toLowerCase()
  const rows = (await allRecords())
    .filter((r) => (!params.date_from || r.detection_date >= params.date_from) && (!params.date_to || r.detection_date <= params.date_to))
    .filter((r) => !params.category || r.detected_objects.some((o) => o.category === params.category))
    .filter((r) => {
      if (!search) return true
      const hay = [r.original_filename ?? '', ...r.detected_objects.map((o) => o.name ?? ''), ...r.detected_objects.map((o) => o.label ?? '')]
      return hay.some((h) => h.toLowerCase().includes(search))
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || (b.id ?? 0) - (a.id ?? 0))
  const start = (page - 1) * pageSize
  return { items: rows.slice(start, start + pageSize).map(toItem), total: rows.length, page, page_size: pageSize }
}

export async function getHistory(id: number): Promise<HistoryItem | null> {
  const r = await tx<StoredRecord | undefined>('readonly', (s) => s.get(id) as IDBRequest<StoredRecord | undefined>)
  return r ? toItem(r) : null
}

export async function deleteHistory(id: number): Promise<boolean> {
  const exists = await getHistory(id)
  if (!exists) return false
  await tx('readwrite', (s) => s.delete(id))
  dropUrl(id)
  return true
}

export async function clearHistory(): Promise<number> {
  const n = (await allRecords()).length
  await tx('readwrite', (s) => s.clear())
  ;[...urlCache.keys()].forEach(dropUrl)
  return n
}

/** days = 0: toàn bộ thời gian (biểu đồ theo ngày vẫn tối đa 90 ngày gần nhất), như backend. */
export async function getStatistics(days: number, categories: { id: string; name: string; color: string }[]): Promise<Statistics> {
  const today = new Date()
  const dayStr = (offset: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() - offset)
    return localDate(d)
  }
  const start = days > 0 ? dayStr(days - 1) : null
  const rows = (await allRecords()).filter((r) => !start || r.detection_date >= start)

  const byCat = new Map<string, number>()
  const byDay = new Map<string, Map<string, number>>()
  const labels = new Map<string, { count: number; label: string; category: CategoryId }>()
  const confidences: number[] = []
  for (const r of rows) {
    for (const o of r.detected_objects) {
      if (!isWaste(o.category)) continue
      byCat.set(o.category, (byCat.get(o.category) ?? 0) + 1)
      const day = byDay.get(r.detection_date) ?? new Map<string, number>()
      day.set(o.category, (day.get(o.category) ?? 0) + 1)
      byDay.set(r.detection_date, day)
      const key = String(o.name || o.label)
      const l = labels.get(key) ?? { count: 0, label: String(o.label ?? key), category: o.category }
      l.count += 1
      labels.set(key, l)
      if (o.confidence != null) confidences.push(o.confidence)
    }
  }
  const total = [...byCat.values()].reduce((a, b) => a + b, 0)
  const cats = categories
    .filter((c) => (CATEGORY_ORDER as string[]).includes(c.id))
    .map((c) => {
      const n = byCat.get(c.id) ?? 0
      return { id: c.id as CategoryId, name: c.name, color: c.color, count: n, percentage: total ? Math.round((n * 1000) / total) / 10 : 0 }
    })

  let span = days
  if (days <= 0) {
    const first = rows.reduce<string | null>((min, r) => (!min || r.detection_date < min ? r.detection_date : min), null)
    const age = first ? Math.round((new Date(localDate(today)).getTime() - new Date(first).getTime()) / 86400000) + 1 : 1
    span = Math.min(90, Math.max(7, age))
  }
  const daily: Statistics['daily'] = []
  for (let i = span - 1; i >= 0; i--) {
    const d = dayStr(i)
    const counts = byDay.get(d) ?? new Map<string, number>()
    const row = { date: d, total: [...counts.values()].reduce((a, b) => a + b, 0) } as Statistics['daily'][number]
    for (const id of CATEGORY_ORDER) (row as Record<WasteCategoryId, number>)[id] = counts.get(id) ?? 0
    daily.push(row)
  }

  const top = [...labels.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 10)
  return {
    range_days: days,
    total_objects: total,
    total_images: rows.length,
    images_with_objects: rows.filter((r) => r.object_count > 0).length,
    avg_confidence: confidences.length ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 1e4) / 1e4 : null,
    avg_objects_per_image: rows.length ? Math.round((total / rows.length) * 100) / 100 : null,
    top_category: total ? cats.reduce((a, b) => (b.count > a.count ? b : a)).id : null,
    categories: cats,
    daily,
    top_labels: top.map(([name, v]) => ({ name, label: v.label, category: v.category, count: v.count })),
  }
}
