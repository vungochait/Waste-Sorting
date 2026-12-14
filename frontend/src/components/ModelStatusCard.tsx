import { Zap } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useSystemStatus } from '../hooks/useSystemStatus'
import { API_TARGET, api } from '../services/api'
import type { ModelState } from '../services/types'

const STATE_LABEL: Record<ModelState, { text: string; dot: string }> = {
  ready: { text: 'sẵn sàng', dot: 'bg-eco-600' },
  loading: { text: 'đang nạp', dot: 'bg-sky-500 animate-pulse' },
  not_loaded: { text: 'đang nạp', dot: 'bg-sky-500 animate-pulse' },
  error: { text: 'chưa cấu hình', dot: 'bg-amber-500' },
  disabled: { text: 'đang tắt', dot: 'bg-slate-400' },
}

export function ModelStatusCard() {
  const { status, error } = useSystemStatus()
  const browser = api.mode === 'browser'

  if (error && !status) {
    return (
      <Link to="/settings" className="block rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800 hover:bg-red-100">
        <span className="font-semibold">{browser ? 'Không tải được model AI' : 'Mất kết nối backend'}</span>
        <span className="mt-0.5 block break-all text-xs text-red-700">{API_TARGET}</span>
      </Link>
    )
  }

  const rows = status
    ? [
        { name: 'YOLO', file: status.models.yolo.weights.split('/').pop(), state: status.models.yolo.state },
        ...(status.models.yolo_extra && status.models.yolo_extra.state !== 'disabled'
          ? [{ name: 'YOLO phụ', file: status.models.yolo_extra.weights.split('/').pop(), state: status.models.yolo_extra.state }]
          : []),
        ...(status.models.yolo_openvocab && status.models.yolo_openvocab.state !== 'disabled'
          ? [{ name: 'YOLOE', file: status.models.yolo_openvocab.weights.split('/').pop(), state: status.models.yolo_openvocab.state }]
          : []),
        ...(browser && !status.models.sam.weights_exists
          ? []
          : [{ name: 'SAM', file: browser ? 'MobileSAM' : status.models.sam.weights.split('/').pop(), state: status.models.sam.state }]),
      ]
    : []

  return (
    <Link to="/settings" className="block rounded-xl border border-slate-200 bg-surface p-3.5 hover:border-slate-300">
      <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">Trạng thái model</span>
      <span className="mt-2.5 flex flex-col gap-2">
        {!status && <span className="text-sm text-slate-500">Đang kiểm tra…</span>}
        {rows.map((r) => (
          <span key={r.name} className="flex items-center justify-between gap-2 text-sm">
            <span className="flex min-w-0 items-center gap-2 text-slate-800">
              <span className={`h-2 w-2 shrink-0 rounded-full ${STATE_LABEL[r.state].dot}`} aria-hidden="true" />
              <span className="font-medium">{r.name}</span>
              <span className="truncate font-mono text-[11px] text-slate-500">{r.file}</span>
            </span>
            <span className="shrink-0 text-xs text-slate-600">{browser && r.state === 'not_loaded' ? 'tải khi dùng' : STATE_LABEL[r.state].text}</span>
          </span>
        ))}
        {status && (
          <span className="flex items-center gap-2 text-xs text-slate-600">
            <Zap size={14} aria-hidden="true" />
            {browser ? `Trong trình duyệt · ${status.models.device.device}` : status.models.device.cuda_available ? `CUDA · ${status.models.device.gpu_name ?? 'GPU'}` : 'CPU'}
          </span>
        )}
      </span>
    </Link>
  )
}
