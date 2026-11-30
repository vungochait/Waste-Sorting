/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * URL gốc của backend, vd: https://<user>-<space>.hf.space (không có dấu / ở cuối).
   * Để trống khi chạy cục bộ: Vite proxy chuyển /api tới BACKEND_URL (mặc định http://127.0.0.1:7860).
   */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
