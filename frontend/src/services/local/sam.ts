/**
 * Phân đoạn (SAM) trong trình duyệt bằng MobileSAM, cùng đầu ra với segment_boxes của backend:
 * polygon theo tọa độ ảnh, tỷ lệ diện tích, số pixel và điểm IoU của SAM cho từng box.
 *
 * Tiền xử lý như SAM gốc: cạnh dài về 1024, chuẩn hóa mean/std, đệm 0 ở góc phải-dưới.
 * Encoder chạy 1 lần cho mỗi ảnh (kết quả được nhớ theo ảnh), decoder chạy cho từng box.
 * Polygon: lần viền ngoài từng vùng liền (giống cv2.findContours RETR_EXTERNAL) rồi rút gọn
 * Douglas-Peucker với epsilon = 0,2% chu vi, bỏ vùng nhỏ hơn 0,05% ảnh (giống app/utils/masks.py).
 */
import type { MaskResult, Polygon } from '../types'
import { type DecodedImage, loadMeta, loadOrt, loadSlot, slots } from './engine'

type Tensor = import('onnxruntime-web/wasm').Tensor

const embeddings = new WeakMap<HTMLCanvasElement, Promise<Tensor>>()

async function embed(img: DecodedImage): Promise<Tensor> {
  let p = embeddings.get(img.canvas)
  if (!p) {
    p = (async () => {
      const [ort, meta] = await Promise.all([loadOrt(), loadMeta()])
      const encoder = await loadSlot('sam')
      const cfg = meta.sam!
      const S = cfg.input_size
      const r = S / Math.max(img.width, img.height)
      const nw = Math.round(img.width * r)
      const nh = Math.round(img.height * r)
      const c = document.createElement('canvas')
      c.width = nw
      c.height = nh
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img.canvas, 0, 0, nw, nh)
      const px = ctx.getImageData(0, 0, nw, nh).data
      const data = new Float32Array(3 * S * S) // phần đệm = 0 sau chuẩn hóa
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const i = (y * nw + x) * 4
          const o = y * S + x
          for (let ch = 0; ch < 3; ch++) data[ch * S * S + o] = (px[i + ch] - cfg.pixel_mean[ch]) / cfg.pixel_std[ch]
        }
      }
      const out = await encoder.run({ image: new ort.Tensor('float32', data, [1, 3, S, S]) })
      return out.embeddings as Tensor
    })()
    p.catch(() => embeddings.delete(img.canvas))
    embeddings.set(img.canvas, p)
  }
  return p
}

// 8 hướng theo chiều kim đồng hồ trên màn hình (y hướng xuống): E, SE, S, SW, W, NW, N, NE.
const DX = [1, 1, 0, -1, -1, -1, 0, 1]
const DY = [0, 1, 1, 1, 0, -1, -1, -1]

/** Lần viền ngoài của vùng `id` bắt đầu từ điểm đầu tiên theo thứ tự quét (Moore + tiêu chí Jacob). */
function traceBoundary(lab: Int32Array, w: number, h: number, id: number, sx: number, sy: number): [number, number][] {
  const pts: [number, number][] = [[sx, sy]]
  let cx = sx
  let cy = sy
  let dir = 0
  let first = -1
  for (let iter = 0; iter < 4 * w * h; iter++) {
    let found = -1
    for (let i = 0; i < 8; i++) {
      const k = (dir + 5 + i) % 8
      const nx = cx + DX[k]
      const ny = cy + DY[k]
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && lab[ny * w + nx] === id) {
        found = k
        break
      }
    }
    if (found < 0) break // vùng chỉ có 1 pixel
    if (cx === sx && cy === sy) {
      if (first === -1) first = found
      else if (found === first) break
    }
    cx += DX[found]
    cy += DY[found]
    dir = found
    pts.push([cx, cy])
  }
  if (pts.length > 1 && pts[pts.length - 1][0] === sx && pts[pts.length - 1][1] === sy) pts.pop()
  return pts
}

/** Douglas-Peucker cho đường khép kín. */
function simplify(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length < 4) return pts
  // Tách đường khép kín tại điểm xa điểm đầu nhất.
  let far = 0
  let best = -1
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2
    if (d > best) {
      best = d
      far = i
    }
  }
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[far] = 1
  const stack: [number, number][] = [[0, far], [far, pts.length]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const pa = pts[a]
    const pb = pts[b % pts.length]
    const dx = pb[0] - pa[0]
    const dy = pb[1] - pa[1]
    const len = Math.hypot(dx, dy) || 1
    let idx = -1
    let dmax = -1
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i][0] - pa[0]) - dx * (pts[i][1] - pa[1])) / len
      if (d > dmax) {
        dmax = d
        idx = i
      }
    }
    if (idx >= 0 && dmax > eps) {
      keep[idx] = 1
      stack.push([a, idx], [idx, b])
    }
  }
  return pts.filter((_, i) => keep[i])
}

function perimeter(pts: [number, number][]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    s += Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  return s
}

/** Mask nhị phân (trong vùng [x0,y0,w,h] của ảnh) -> polygon của từng vùng liền, vùng lớn trước. */
function maskToPolygons(mask: Uint8Array, w: number, h: number, x0: number, y0: number, imageArea: number): Polygon[] {
  const lab = new Int32Array(w * h)
  const comps: { id: number; area: number; sx: number; sy: number }[] = []
  const queue = new Int32Array(w * h)
  let next = 0
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || lab[i]) continue
    const id = ++next
    let head = 0
    let tail = 0
    queue[tail++] = i
    lab[i] = id
    while (head < tail) {
      const p = queue[head++]
      const px = p % w
      const py = (p - px) / w
      for (let k = 0; k < 8; k++) {
        const nx = px + DX[k]
        const ny = py + DY[k]
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue
        const q = ny * w + nx
        if (mask[q] && !lab[q]) {
          lab[q] = id
          queue[tail++] = q
        }
      }
    }
    comps.push({ id, area: tail, sx: i % w, sy: Math.floor(i / w) })
  }
  const polys: Polygon[] = []
  for (const c of comps.sort((a, b) => b.area - a.area)) {
    if (c.area / imageArea < 0.0005) continue
    const contour = traceBoundary(lab, w, h, c.id, c.sx, c.sy)
    const approx = simplify(contour, 0.002 * perimeter(contour))
    if (approx.length < 3) continue
    polys.push(approx.map(([x, y]) => [x + x0, y + y0]))
  }
  return polys
}

/** Phân đoạn các box (tọa độ ảnh đã giải mã). */
export async function segmentBoxes(img: DecodedImage, boxes: number[][]): Promise<MaskResult[]> {
  const [ort, meta] = await Promise.all([loadOrt(), loadMeta()])
  if (!meta.sam) throw new Error('Bản web chưa có model SAM (chạy backend/scripts/export_web_sam.py).')
  const emb = await embed(img)
  const decoder = slots.sam.extra!
  const { width: W, height: H } = img
  const S = meta.sam.input_size
  const M = meta.sam.mask_size
  const r = S / Math.max(W, H)
  const f = (S / M) // 1 ô của mask thấp = 4 pixel ảnh 1024
  const results: MaskResult[] = []
  for (let i = 0; i < boxes.length; i++) {
    const [bx1, by1, bx2, by2] = boxes[i]
    const out = await decoder.run({
      embeddings: emb,
      box: new ort.Tensor('float32', Float32Array.from([bx1 * r, by1 * r, bx2 * r, by2 * r]), [1, 4]),
    })
    const logits = out.masks.data as Float32Array
    const score = (out.iou.data as Float32Array)[0]
    // Chỉ dựng mask trong box nới rộng 15%: SAM hầu như không tô ra ngoài box được gợi ý.
    const mx = 0.15 * (bx2 - bx1)
    const my = 0.15 * (by2 - by1)
    const x0 = Math.max(0, Math.floor(bx1 - mx))
    const y0 = Math.max(0, Math.floor(by1 - my))
    const x1 = Math.min(W, Math.ceil(bx2 + mx))
    const y1 = Math.min(H, Math.ceil(by2 + my))
    const w = x1 - x0
    const h = y1 - y0
    const mask = new Uint8Array(w * h)
    let area = 0
    for (let y = 0; y < h; y++) {
      // Tâm pixel ảnh gốc -> tọa độ trên lưới mask thấp (bilinear, align_corners=False).
      const v = Math.min(M - 1, Math.max(0, ((y0 + y + 0.5) * r) / f - 0.5))
      const vy = Math.floor(v)
      const ty = v - vy
      const vy2 = Math.min(M - 1, vy + 1)
      for (let x = 0; x < w; x++) {
        const u = Math.min(M - 1, Math.max(0, ((x0 + x + 0.5) * r) / f - 0.5))
        const ux = Math.floor(u)
        const tx = u - ux
        const ux2 = Math.min(M - 1, ux + 1)
        const val =
          (logits[vy * M + ux] * (1 - tx) + logits[vy * M + ux2] * tx) * (1 - ty) +
          (logits[vy2 * M + ux] * (1 - tx) + logits[vy2 * M + ux2] * tx) * ty
        if (val > 0) {
          mask[y * w + x] = 1
          area++
        }
      }
    }
    results.push({
      index: i,
      bbox: [bx1, by1, bx2, by2].map((v) => Math.round(v * 10) / 10) as MaskResult['bbox'],
      polygons: maskToPolygons(mask, w, h, x0, y0, W * H).map((p) => p.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as [number, number])),
      area_ratio: Math.round((area / (W * H)) * 1e5) / 1e5,
      mask_area_px: area,
      score: Math.round(score * 1e4) / 1e4,
    })
  }
  return results
}
