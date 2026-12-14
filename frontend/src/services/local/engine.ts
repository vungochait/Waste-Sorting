/**
 * Chạy AI ngay trong trình duyệt bằng onnxruntime-web (WebAssembly), không cần backend.
 *
 * Cùng pipeline với backend (backend/app/services/pipeline.py):
 *   1. Model rác (waste.onnx, 11 lớp vật liệu).
 *   2. Model COCO phụ (general.onnx): con người, đồ điện tử, vật dụng. Lớp COCO không nằm trong danh sách
 *      "keep" (xe buýt, ghế…) thành "blocker": box rác trùng blocker bị bỏ.
 *   3. YOLOE (openvocab.onnx): pin, bóng đèn, dây điện… theo tên.
 * Model và meta.json do backend/scripts/export_web.py tạo trong public/models/.
 * Không có kết quả giả: model chưa tải được thì báo lỗi.
 */
import type { DetectedObject } from '../types'

export interface Guide {
  name: string
  category: DetectedObject['category']
  instructions: string[]
  recommendation: string
  bin: string
}

export interface ModelMeta {
  file: string
  weights: string
  imgsz: number
  hash: string
  size: number
  names: string[]
  guides: Guide[]
  keep?: number[]
}

export interface WebMeta {
  categories: import('../types').Category[]
  models: { waste: ModelMeta; general?: ModelMeta; openvocab?: ModelMeta }
  defaults: { yolo_conf: number; yolo_iou: number; yolo_max_det: number; openvocab_conf: number; openvocab_min_ratio?: number }
  /** MobileSAM (backend/scripts/export_web_sam.py): encoder chạy 1 lần/ảnh, decoder chạy cho từng box. */
  sam?: {
    encoder: { file: string; size: number; hash: string }
    decoder: { file: string; size: number; hash: string }
    weights: string
    input_size: number
    mask_size: number
    pixel_mean: number[]
    pixel_std: number[]
  }
}

export type DetectKey = keyof WebMeta['models']
export type SlotKey = DetectKey | 'sam'
export type SlotState = 'not_loaded' | 'loading' | 'ready' | 'error' | 'disabled'

export interface DetectOptions {
  conf: number
  iou: number
  maxDet: number
}

interface RawDetection {
  cls: number
  conf: number
  bbox: [number, number, number, number]
}

type Ort = typeof import('onnxruntime-web/wasm')
type Session = import('onnxruntime-web/wasm').InferenceSession

const MODELS_BASE = `${import.meta.env.BASE_URL}models/`
/** Cạnh dài tối đa của ảnh xử lý, giống max_image_side của backend. */
export const MAX_IMAGE_SIDE = 1920

let ortPromise: Promise<Ort> | null = null
let metaPromise: Promise<WebMeta> | null = null

/**
 * Tăng tốc: "auto" dùng GPU qua WebGPU nếu trình duyệt có (Chrome/Edge mới), không thì CPU (WebAssembly).
 * "cpu" ép chạy WebAssembly. Đổi lựa chọn cần tải lại trang (mỗi bản onnxruntime-web chỉ nạp một lần).
 */
export type AccelPref = 'auto' | 'cpu'
export type Backend = 'webgpu' | 'wasm'
const ACCEL_KEY = 'ecoai.accel'
export const accelPref = (): AccelPref => (localStorage.getItem(ACCEL_KEY) === 'cpu' ? 'cpu' : 'auto')
export const setAccelPref = (p: AccelPref) => localStorage.setItem(ACCEL_KEY, p)
/** Bản onnxruntime đang dùng; null khi chưa nạp. */
export let ortBackend: Backend | null = null

async function webgpuAvailable(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  if (!gpu) return false
  try {
    return !!(await gpu.requestAdapter())
  } catch {
    return false
  }
}

interface Slot {
  state: SlotState
  error: string | null
  session: Session | null
  /** SAM: decoder (session là encoder). */
  extra: Session | null
  promise: Promise<Session> | null
  ep: Backend | null
}
const emptySlot = (): Slot => ({ state: 'not_loaded', error: null, session: null, extra: null, promise: null, ep: null })
export const slots: Record<SlotKey, Slot> = { waste: emptySlot(), general: emptySlot(), openvocab: emptySlot(), sam: emptySlot() }

const listeners = new Set<() => void>()
export const onSlotChange = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
const emit = () => listeners.forEach((fn) => fn())

export function loadMeta(): Promise<WebMeta> {
  metaPromise ??= fetch(`${MODELS_BASE}meta.json`).then(async (res) => {
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) {
      metaPromise = null
      throw new Error('Không tải được public/models/meta.json. Chạy backend/scripts/export_web.py rồi build lại.')
    }
    return (await res.json()) as WebMeta
  })
  return metaPromise
}

export async function loadOrt(): Promise<Ort> {
  ortPromise ??= (async () => {
    let ort: Ort
    if (accelPref() === 'auto' && (await webgpuAvailable())) {
      // Bản WebGPU (wasm "asyncify") chạy được cả "webgpu" lẫn "wasm", nên vẫn lùi về CPU được nếu GPU lỗi.
      ort = (await import('onnxruntime-web/webgpu')) as unknown as Ort
      ort.env.wasm.wasmPaths = { wasm: (await import('onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url')).default }
      ortBackend = 'webgpu'
    } else {
      ort = await import('onnxruntime-web/wasm')
      ort.env.wasm.wasmPaths = { wasm: (await import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url')).default }
      ortBackend = 'wasm'
    }
    // Đa luồng cần trang được "cross-origin isolated" (header COOP/COEP trong netlify.toml).
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
    return ort
  })()
  return ortPromise
}

/** Nạp một model (một lần). Lỗi được ghi vào slot để trang Cài đặt hiển thị. */
export function loadSlot(key: SlotKey): Promise<Session> {
  const slot = slots[key]
  if (slot.session) return Promise.resolve(slot.session)
  slot.promise ??= (async () => {
    slot.state = 'loading'
    slot.error = null
    emit()
    try {
      const [ort, meta] = await Promise.all([loadOrt(), loadMeta()])
      const files = key === 'sam' ? (meta.sam ? [meta.sam.encoder, meta.sam.decoder] : []) : meta.models[key] ? [meta.models[key]] : []
      if (!files.length) {
        slot.state = 'disabled'
        emit()
        throw new Error(`Bản web không có model ${key}.`)
      }
      const create = async (f: { file: string; hash: string }): Promise<Session> => {
        const url = `${MODELS_BASE}${f.file}?v=${f.hash}`
        if (ortBackend === 'webgpu') {
          try {
            const s = await ort.InferenceSession.create(url, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' })
            slot.ep = slot.ep === 'wasm' ? 'wasm' : 'webgpu'
            return s
          } catch (err) {
            console.warn(`[EcoAI] WebGPU không chạy được ${f.file}, chuyển sang CPU:`, err)
          }
        }
        slot.ep = 'wasm'
        return ort.InferenceSession.create(url, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
      }
      const [session, extra] = await Promise.all(files.map(create))
      slot.extra = extra ?? null
      slot.session = session
      slot.state = 'ready'
      emit()
      return session
    } catch (err) {
      slot.promise = null
      if (slot.state !== 'disabled') {
        slot.state = 'error'
        slot.error = (err as Error).message || String(err)
        emit()
      }
      throw err
    }
  })()
  return slot.promise
}

export function resetSlots() {
  for (const slot of Object.values(slots)) {
    slot.session?.release().catch(() => undefined)
    slot.extra?.release().catch(() => undefined)
    Object.assign(slot, emptySlot())
  }
  metaPromise = null
  emit()
}

/** Ảnh đã giải mã (đúng chiều EXIF) và thu nhỏ về tối đa MAX_IMAGE_SIDE. */
export interface DecodedImage {
  canvas: HTMLCanvasElement
  width: number
  height: number
}

export async function decodeImage(blob: Blob): Promise<DecodedImage> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Không đọc được ảnh. Hãy dùng JPG, PNG hoặc WEBP.')
  }
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  return { canvas, width, height }
}

/** Letterbox như Ultralytics: giữ tỉ lệ, đệm màu xám 114, căn giữa. Trả về tensor RGB CHW 0..1. */
function letterbox(img: DecodedImage, size: number) {
  const r = Math.min(size / img.width, size / img.height)
  const w = Math.round(img.width * r)
  const h = Math.round(img.height * r)
  const padX = (size - w) / 2
  const padY = (size - h) / 2
  const left = Math.round(padX - 0.1)
  const top = Math.round(padY - 0.1)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = 'rgb(114,114,114)'
  ctx.fillRect(0, 0, size, size)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img.canvas, left, top, w, h)
  const { data } = ctx.getImageData(0, 0, size, size)
  const area = size * size
  const chw = new Float32Array(3 * area)
  for (let i = 0; i < area; i++) {
    chw[i] = data[i * 4] / 255
    chw[area + i] = data[i * 4 + 1] / 255
    chw[2 * area + i] = data[i * 4 + 2] / 255
  }
  return { chw, r, left, top }
}

export function iou(a: number[], b: number[]): number {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const inter = ix * iy
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
  return union > 0 ? inter / union : 0
}

/** Giải mã output YOLOv8/11 [1, 4 + nc (+ hệ số mask), N] rồi NMS theo từng lớp (như Ultralytics). */
function decode(out: Float32Array, dims: readonly number[], nc: number, opts: DetectOptions,
  lb: { r: number; left: number; top: number }, img: DecodedImage): RawDetection[] {
  const n = dims[2]
  const cands: RawDetection[] = []
  for (let i = 0; i < n; i++) {
    let best = -1
    let conf = opts.conf
    for (let c = 0; c < nc; c++) {
      const s = out[(4 + c) * n + i]
      if (s > conf) {
        conf = s
        best = c
      }
    }
    if (best < 0) continue
    const cx = out[i], cy = out[n + i], w = out[2 * n + i], h = out[3 * n + i]
    const clip = (v: number, max: number) => Math.max(0, Math.min(max, v))
    cands.push({
      cls: best,
      conf,
      bbox: [
        clip((cx - w / 2 - lb.left) / lb.r, img.width),
        clip((cy - h / 2 - lb.top) / lb.r, img.height),
        clip((cx + w / 2 - lb.left) / lb.r, img.width),
        clip((cy + h / 2 - lb.top) / lb.r, img.height),
      ],
    })
  }
  cands.sort((a, b) => b.conf - a.conf)
  const kept: RawDetection[] = []
  for (const d of cands.slice(0, 30000)) {
    if (kept.some((k) => k.cls === d.cls && iou(k.bbox, d.bbox) > opts.iou)) continue
    kept.push(d)
    if (kept.length >= opts.maxDet) break
  }
  return kept
}

export async function runModel(key: DetectKey, img: DecodedImage, opts: DetectOptions): Promise<{ meta: ModelMeta; dets: RawDetection[] }> {
  const [ort, meta, session] = await Promise.all([loadOrt(), loadMeta(), loadSlot(key)])
  const m = meta.models[key]!
  const lb = letterbox(img, m.imgsz)
  const input = new ort.Tensor('float32', lb.chw, [1, 3, m.imgsz, m.imgsz])
  const result = await session.run({ [session.inputNames[0]]: input })
  const out = result[session.outputNames[0]]
  const dets = decode(out.data as Float32Array, out.dims, m.names.length, opts, lb, img)
  input.dispose()
  out.dispose()
  return { meta: m, dets }
}

export function toObjects(dets: RawDetection[], m: ModelMeta, source: NonNullable<DetectedObject['source']>): DetectedObject[] {
  return dets.map((d, i) => {
    const g = m.guides[d.cls]
    return {
      id: i,
      source,
      label: m.names[d.cls],
      name: g.name,
      category: g.category,
      confidence: Math.round(d.conf * 1e4) / 1e4,
      bbox: d.bbox.map((v) => Math.round(v * 10) / 10) as DetectedObject['bbox'],
      area_ratio: null,
      mask_area_px: null,
      polygons: null,
      mask_score: null,
      instructions: g.instructions,
      recommendation: g.recommendation,
      bin: g.bin,
    }
  })
}

// Kiểm tra độ khớp với bản Python: mở trang với ?ecoai-debug rồi gọi window.__ecoai.runModel(...)
if (typeof window !== 'undefined' && window.location.search.includes('ecoai-debug')) {
  ;(window as unknown as Record<string, unknown>).__ecoai = { runModel, decodeImage, loadMeta, slots, backend: () => ortBackend }
}

/** Nhóm mà model phụ biết rõ hơn model rác. */
const EXTRA_PRIORITY = new Set(['person', 'ewaste', 'hazardous'])

/** Bản TypeScript của merge_detections trong backend/app/services/pipeline.py (giữ đúng thứ tự luật). */
export function mergeDetections(primary: DetectedObject[], extra: DetectedObject[], blockers: number[][] = [],
  iouThr = 0.5, protect: Set<string> = new Set(), minRatio = 0): DetectedObject[] {
  let kept = primary.filter((p) => !blockers.some((b) => iou(p.bbox, b) >= iouThr))
  const added: DetectedObject[] = []
  for (const e of extra) {
    const overlap = kept.filter((p) => iou(p.bbox, e.bbox) >= iouThr)
    if (!overlap.length) added.push(e)
    else if (overlap.some((p) => p.source && protect.has(p.source))) continue
    else if (e.category === 'person' && overlap.some((p) => p.confidence > e.confidence)) continue
    else if (EXTRA_PRIORITY.has(e.category)) {
      // Chỉ thay khi đủ tự tin so với box đang có (min_ratio của backend).
      if (e.confidence < minRatio * Math.max(...overlap.map((p) => p.confidence))) continue
      kept = kept.filter((p) => !overlap.includes(p))
      added.push(e)
    }
  }
  return [...kept, ...added]
    .sort((a, b) => b.confidence - a.confidence)
    .map((o, i) => ({ ...o, id: i }))
}

/** Pipeline đầy đủ: model rác + COCO phụ + YOLOE (model phụ lỗi thì bỏ qua, giống backend). */
export async function detectObjects(img: DecodedImage, opts: DetectOptions, openvocabConf: number): Promise<DetectedObject[]> {
  const meta = await loadMeta()
  const waste = await runModel('waste', img, opts)
  let objects = toObjects(waste.dets, waste.meta, 'waste')

  if (meta.models.general) {
    try {
      const { meta: m, dets } = await runModel('general', img, opts)
      const keep = new Set(m.keep ?? m.names.map((_, i) => i))
      const kept = dets.filter((d) => keep.has(d.cls))
      const blockers = dets.filter((d) => !keep.has(d.cls)).map((d) => d.bbox)
      objects = mergeDetections(objects, toObjects(kept, m, 'general'), blockers)
    } catch (err) {
      console.warn('[EcoAI] Bỏ qua model COCO phụ:', err)
    }
  }
  if (meta.models.openvocab) {
    try {
      const { meta: m, dets } = await runModel('openvocab', img, { ...opts, conf: openvocabConf })
      objects = mergeDetections(objects, toObjects(dets, m, 'openvocab'), [], 0.5, new Set(['general']), meta.defaults.openvocab_min_ratio ?? 0.8)
    } catch (err) {
      console.warn('[EcoAI] Bỏ qua YOLOE:', err)
    }
  }
  return objects
}
