/**
 * "Backend" chạy ngay trong trình duyệt: cùng các hàm với services/api.ts (bản gọi FastAPI) nhưng
 * nhận diện bằng onnxruntime-web và lưu lịch sử vào IndexedDB. Dùng khi web được host tĩnh (Netlify)
 * mà không có máy chủ AI, nên trang chạy 24/7 miễn phí. Phân đoạn dùng MobileSAM (./sam.ts).
 */
import { ApiError, throwIfAborted } from '../errors'
import type {
  AnalyzeEvent,
  AnalyzeResult,
  Category,
  DetectResponse,
  DetectedObject,
  HistoryItem,
  HistoryList,
  ModelInfo,
  ModelSlotStatus,
  RuntimeSettings,
  SegmentResponse,
  Statistics,
  SystemStatus,
} from '../types'
import { isWaste } from '../categories'
import { type AccelPref, type DecodedImage, MAX_IMAGE_SIDE, type SlotKey, accelPref, decodeImage, detectObjects, loadMeta, loadSlot, onSlotChange, ortBackend, resetSlots, setAccelPref, slots } from './engine'
import { segmentBoxes } from './sam'
import * as store from './store'

const SETTINGS_KEY = 'ecoai.settings'
const MAX_UPLOAD_MB = 10
const NO_SAM = 'Bản web này chưa có model SAM (phân đoạn); vẫn có khung, nhãn và nhóm rác.'

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10

async function defaults(): Promise<RuntimeSettings> {
  const meta = await loadMeta()
  const d = meta.defaults
  return { yolo_conf: d.yolo_conf, yolo_iou: d.yolo_iou, yolo_imgsz: 640, yolo_max_det: d.yolo_max_det, sam_enabled: !!meta.sam }
}

async function settings(): Promise<RuntimeSettings> {
  const base = await defaults()
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<RuntimeSettings>
    return { ...base, ...stored, sam_enabled: base.sam_enabled && (stored.sam_enabled ?? true) }
  } catch {
    return base
  }
}

function modelError(err: unknown): ApiError {
  if (err instanceof ApiError) return err
  const message = (err as Error)?.message || String(err)
  return new ApiError(503, {
    code: 'MODEL_NOT_READY',
    model: 'yolo',
    message: `Không nạp được model AI trong trình duyệt: ${message}`,
    guide: [
      'Kiểm tra kết nối mạng: lần đầu trình duyệt phải tải khoảng 75 MB model.',
      'Dùng trình duyệt mới (Chrome, Edge, Firefox, Safari 16+).',
      'Tải lại trang rồi thử lại.',
    ],
  })
}

async function modelInfo(): Promise<ModelInfo> {
  const meta = await loadMeta()
  return {
    yolo: meta.models.waste.weights,
    yolo_extra: meta.models.general && slots.general.state !== 'error' ? meta.models.general.weights : null,
    yolo_openvocab: meta.models.openvocab && slots.openvocab.state !== 'error' ? meta.models.openvocab.weights : null,
    sam: meta.sam && (await settings()).sam_enabled && slots.sam.state !== 'error' ? meta.sam.weights : null,
    sam_backend: meta.sam ? 'mobilesam-web' : 'none',
    device: 'browser',
  }
}

/** Nhóm chiếm ưu thế: nhiều vật nhất, hòa thì tổng confidence cao hơn (như dominant_category của backend). */
function dominantCategory(objects: DetectedObject[]) {
  const score = new Map<string, [number, number]>()
  for (const o of objects) {
    if (!isWaste(o.category)) continue
    const [n, s] = score.get(o.category) ?? [0, 0]
    score.set(o.category, [n + 1, s + o.confidence])
  }
  let best: string | null = null
  let bestScore: [number, number] = [-1, -1]
  for (const [cat, sc] of score) {
    if (sc[0] > bestScore[0] || (sc[0] === bestScore[0] && sc[1] > bestScore[1])) {
      best = cat
      bestScore = sc
    }
  }
  return best as DetectedObject['category'] | null
}

function summarize(objects: DetectedObject[]) {
  const counts = new Map<DetectedObject['category'], number>()
  for (const o of objects) if (isWaste(o.category)) counts.set(o.category, (counts.get(o.category) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count }))
}

function message(objects: DetectedObject[]): string | null {
  if (objects.some((o) => isWaste(o.category))) return null
  if (objects.length) return 'Chỉ thấy con người trong ảnh, không phát hiện vật thể rác nào.'
  return 'Không phát hiện vật thể rác nào ở ngưỡng tin cậy hiện tại. Thử chụp gần hơn, đủ sáng, hoặc giảm ngưỡng confidence trong Cài đặt.'
}

async function decode(image: Blob): Promise<DecodedImage> {
  if (image.size > MAX_UPLOAD_MB * 1024 * 1024) {
    throw new ApiError(413, { code: 'IMAGE_TOO_LARGE', message: `Ảnh vượt giới hạn ${MAX_UPLOAD_MB} MB.` })
  }
  try {
    return await decodeImage(image)
  } catch (err) {
    throw new ApiError(415, { code: 'INVALID_IMAGE', message: (err as Error).message })
  }
}

async function detect(img: DecodedImage) {
  const rt = await settings()
  const meta = await loadMeta()
  try {
    return await detectObjects(img, { conf: rt.yolo_conf, iou: rt.yolo_iou, maxDet: rt.yolo_max_det }, meta.defaults.openvocab_conf)
  } catch (err) {
    throw modelError(err)
  }
}

const toJpeg = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không mã hóa được ảnh.'))), 'image/jpeg', 0.9))

let imageSeq = 0
/** Ảnh gần đây theo image_id, để segment() phân đoạn lại ảnh vừa nhận diện (như image_cache của backend). */
const recent = new Map<string, DecodedImage>()
function remember(img: DecodedImage): string {
  const id = `web-${Date.now().toString(36)}-${(imageSeq++).toString(36)}`
  recent.set(id, img)
  while (recent.size > 4) recent.delete(recent.keys().next().value!)
  return id
}

function samError(err: unknown): ApiError {
  if (err instanceof ApiError) return err
  return new ApiError(503, { code: 'MODEL_NOT_READY', model: 'sam', message: `SAM không chạy được trong trình duyệt: ${(err as Error)?.message || err}` })
}

async function segment(img: DecodedImage, boxes: number[][]) {
  if (!(await loadMeta()).sam) throw new ApiError(503, { code: 'MODEL_NOT_AVAILABLE', model: 'sam', message: NO_SAM })
  try {
    return await segmentBoxes(img, boxes)
  } catch (err) {
    throw samError(err)
  }
}

async function analyzeStream(image: Blob, onEvent: (e: AnalyzeEvent) => void,
  opts: { save?: boolean; source?: 'upload' | 'camera'; signal?: AbortSignal } = {}): Promise<AnalyzeResult> {
  const timings: Record<string, number> = {}
  const img = await decode(image)
  throwIfAborted(opts.signal)
  const imageId = remember(img)
  onEvent({ type: 'stage', stage: 'upload', status: 'done', width: img.width, height: img.height, image_id: imageId })

  onEvent({ type: 'stage', stage: 'detect', status: 'running' })
  let t0 = performance.now()
  const objects = await detect(img)
  timings.detect_ms = ms(t0)
  throwIfAborted(opts.signal)
  onEvent({ type: 'stage', stage: 'detect', status: 'done', count: objects.length, ms: timings.detect_ms })
  onEvent({ type: 'detections', objects })
  let segmented = false
  const rt = await settings()
  if (!objects.length) {
    onEvent({ type: 'stage', stage: 'segment', status: 'skipped', reason: 'Không có vật thể để phân đoạn.' })
  } else if (!rt.sam_enabled) {
    onEvent({ type: 'stage', stage: 'segment', status: 'skipped', reason: (await loadMeta()).sam ? 'SAM đang tắt trong Cài đặt.' : NO_SAM })
  } else {
    onEvent({ type: 'stage', stage: 'segment', status: 'running' })
    t0 = performance.now()
    try {
      const masks = await segment(img, objects.map((o) => o.bbox))
      objects.forEach((o, i) => {
        o.polygons = masks[i].polygons
        o.area_ratio = masks[i].area_ratio
        o.mask_area_px = masks[i].mask_area_px
        o.mask_score = masks[i].score
      })
      timings.segment_ms = ms(t0)
      segmented = true
      onEvent({ type: 'stage', stage: 'segment', status: 'done', ms: timings.segment_ms })
    } catch (err) {
      // SAM lỗi không làm mất kết quả nhận diện: báo rõ là bỏ qua bước phân đoạn.
      onEvent({ type: 'stage', stage: 'segment', status: 'skipped', reason: samError(err).message })
    }
    throwIfAborted(opts.signal)
  }
  onEvent({ type: 'stage', stage: 'classify', status: 'done' })

  let historyId: number | null = null
  let imageUrl: string | null = null
  const info = await modelInfo()
  if (opts.save ?? true) {
    onEvent({ type: 'stage', stage: 'save', status: 'running' })
    t0 = performance.now()
    try {
      const rec = await store.saveAnalysis({
        image: await toJpeg(img.canvas),
        filename: image instanceof File ? image.name : null,
        width: img.width,
        height: img.height,
        objects,
        source: opts.source ?? 'upload',
        category: dominantCategory(objects),
        timings,
        modelInfo: info,
      })
      timings.save_ms = ms(t0)
      historyId = rec.id
      imageUrl = rec.image_url
      onEvent({ type: 'stage', stage: 'save', status: 'done', history_id: rec.id })
    } catch (err) {
      // Không lưu được (chế độ ẩn danh, hết dung lượng…) vẫn trả kết quả nhận diện.
      onEvent({ type: 'stage', stage: 'save', status: 'skipped', reason: `Không lưu được lịch sử: ${(err as Error).message}` })
    }
  }

  const result: AnalyzeResult = {
    history_id: historyId,
    image_id: imageId,
    image_url: imageUrl,
    width: img.width,
    height: img.height,
    objects,
    summary: summarize(objects),
    segmented,
    timings,
    model: info,
    message: message(objects),
  }
  onEvent({ type: 'result', data: result })
  return result
}

async function slotStatus(key: SlotKey): Promise<ModelSlotStatus> {
  const meta = await loadMeta().catch(() => null)
  const slot = slots[key]
  if (key === 'sam') {
    const on = !!meta?.sam && (await settings()).sam_enabled
    return {
      state: on ? slot.state : 'disabled',
      ready: slot.state === 'ready',
      weights: meta?.sam ? `models/${meta.sam.encoder.file} + ${meta.sam.decoder.file}` : '',
      weights_exists: !!meta?.sam,
      error: slot.error ? { code: 'MODEL_NOT_READY', model: 'sam', message: slot.error } : null,
    }
  }
  const m = meta?.models[key]
  return {
    state: m ? slot.state : 'disabled',
    ready: slot.state === 'ready',
    weights: m ? `models/${m.file}` : '',
    weights_exists: !!m,
    error: slot.error ? { code: 'MODEL_NOT_READY', model: 'yolo', message: slot.error } : null,
    classes: m ? Object.fromEntries(m.names.map((n, i) => [String(i), n])) : null,
    task: m ? 'detect' : null,
    imgsz: m?.imgsz ?? null,
  }
}

export const localApi = {
  mode: 'browser' as const,

  /** Bắt đầu tải model ở nền (gọi khi mở trang Nhận diện / Camera). */
  warmup() {
    void (async () => {
      for (const key of ['waste', 'general', 'openvocab'] as SlotKey[]) {
        await loadSlot(key).catch(() => undefined) // lỗi được ghi vào slot, Cài đặt sẽ hiển thị
      }
      if ((await settings().catch(() => null))?.sam_enabled) await loadSlot('sam').catch(() => undefined)
    })()
  },

  subscribe: onSlotChange,

  health: async () => ({ status: 'ok', yolo_ready: slots.waste.state === 'ready', sam_ready: slots.sam.state === 'ready', device: 'browser' }),

  async detect(image: Blob, signal?: AbortSignal): Promise<DetectResponse> {
    const img = await decode(image)
    throwIfAborted(signal)
    const t0 = performance.now()
    const objects = await detect(img)
    throwIfAborted(signal)
    return { image_id: remember(img), width: img.width, height: img.height, objects, timings: { detect_ms: ms(t0) }, model: await modelInfo() }
  },

  async segment(imageId: string, boxes: number[][], signal?: AbortSignal): Promise<SegmentResponse> {
    const img = recent.get(imageId)
    if (!img) throw new ApiError(404, { code: 'IMAGE_NOT_FOUND', message: 'Ảnh đã hết hạn trong bộ nhớ, hãy nhận diện lại.' })
    const t0 = performance.now()
    const masks = await segment(img, boxes)
    throwIfAborted(signal)
    return { image_id: imageId, width: img.width, height: img.height, masks, timings: { segment_ms: ms(t0) }, model: await modelInfo() }
  },

  analyze: (image: Blob, opts: { save?: boolean; source?: 'upload' | 'camera'; signal?: AbortSignal } = {}) =>
    analyzeStream(image, () => undefined, opts),

  analyzeStream,

  categories: async () => ({ categories: (await loadMeta()).categories as Category[] }),

  statistics: async (days: number): Promise<Statistics> => store.getStatistics(days, (await loadMeta()).categories),

  history: (params: { search?: string; category?: string; date_from?: string; date_to?: string; page?: number; page_size?: number }): Promise<HistoryList> =>
    store.listHistory(params),

  async historyItem(id: number): Promise<HistoryItem> {
    const item = await store.getHistory(id)
    if (!item) throw new ApiError(404, { code: 'NOT_FOUND', message: `Không tìm thấy bản ghi lịch sử #${id}.` })
    return item
  },

  async deleteHistory(id: number) {
    if (!(await store.deleteHistory(id))) throw new ApiError(404, { code: 'NOT_FOUND', message: `Không tìm thấy bản ghi lịch sử #${id}.` })
    return { deleted: id }
  },

  clearHistory: async () => ({ deleted: await store.clearHistory() }),

  async systemStatus(): Promise<SystemStatus> {
    const meta = await loadMeta().catch((err) => {
      throw new ApiError(503, { code: 'MODEL_WEIGHTS_MISSING', model: 'yolo', message: (err as Error).message })
    })
    const threads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
    const gpuSlots = Object.values(slots).filter((s) => s.ep === 'webgpu').length
    const device = ortBackend === 'webgpu'
      ? gpuSlots ? 'GPU · WebGPU' : `WebGPU sẵn sàng · CPU ${threads} luồng dự phòng`
      : ortBackend === 'wasm' ? `CPU · WebAssembly ${threads} luồng` : accelPref() === 'auto' ? 'Tự chọn GPU/CPU khi nạp model' : `CPU · WebAssembly ${threads} luồng`
    const sizeMb = (Object.values(meta.models).reduce((a, m) => a + (m?.size ?? 0), 0) + (meta.sam ? meta.sam.encoder.size + meta.sam.decoder.size : 0)) / 1e6
    return {
      mode: 'browser',
      browser: { threads, isolated: !!globalThis.crossOriginIsolated, download_mb: Math.round(sizeMb * 10) / 10, accel: accelPref(), backend: ortBackend },
      app: { name: 'EcoAI – Smart Waste Classification', version: '1.0.0' },
      models: {
        device: {
          preference: 'browser',
          device,
          torch_installed: false,
          torch_version: null,
          cuda_available: false,
          cuda_version: null,
          gpu_name: null,
        },
        yolo: await slotStatus('waste'),
        yolo_extra: await slotStatus('general'),
        yolo_openvocab: await slotStatus('openvocab'),
        sam: await slotStatus('sam'),
      },
      runtime: await settings(),
      config: {
        max_upload_mb: MAX_UPLOAD_MB,
        allowed_extensions: ['jpg', 'jpeg', 'png', 'webp'],
        max_image_side: MAX_IMAGE_SIDE,
        sam_backend: meta.sam ? 'mobilesam-web' : 'none',
        half_precision: false,
        device_preference: 'browser',
        save_history: true,
        class_map: 'models/meta.json',
      },
    }
  },

  async updateSettings(patch: Partial<RuntimeSettings>): Promise<RuntimeSettings> {
    const next = { ...(await settings()), ...patch }
    next.sam_enabled = !!(await loadMeta()).sam && next.sam_enabled
    next.yolo_conf = Math.min(0.95, Math.max(0.05, next.yolo_conf))
    next.yolo_iou = Math.min(0.9, Math.max(0.1, next.yolo_iou))
    next.yolo_max_det = Math.min(300, Math.max(1, Math.round(next.yolo_max_det)))
    const { yolo_conf, yolo_iou, yolo_max_det, sam_enabled } = next
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ yolo_conf, yolo_iou, yolo_max_det, sam_enabled }))
    return next
  },

  async resetSettings(): Promise<RuntimeSettings> {
    localStorage.removeItem(SETTINGS_KEY)
    return settings()
  },

  /** Đổi chế độ tăng tốc (GPU tự động / chỉ CPU); cần tải lại trang để nạp đúng bản onnxruntime. */
  setAccel(pref: AccelPref) {
    setAccelPref(pref)
    window.location.reload()
  },

  async reloadModels() {
    resetSlots()
    localApi.warmup()
    return { status: 'reloading' }
  },
}
