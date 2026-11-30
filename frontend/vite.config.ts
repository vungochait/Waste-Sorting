import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * URL backend lấy từ biến môi trường VITE_API_URL (vd: https://<user>-<space>.hf.space).
 * - Có VITE_API_URL: frontend gọi thẳng URL đó (cần CORS ở backend – đã bật cho mọi origin).
 * - Không có: khi `npm run dev`/`preview`, Vite chuyển /api và /uploads tới backend cục bộ
 *   (BACKEND_URL, mặc định http://127.0.0.1:7860).
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backend = (env.VITE_API_URL || env.BACKEND_URL || 'http://127.0.0.1:7860').replace(/\/$/, '')
  const proxy = {
    '/api': { target: backend, changeOrigin: true },
    '/uploads': { target: backend, changeOrigin: true },
  }
  return {
    plugins: [react()],
    server: { port: 5173, host: true, proxy },
    preview: { port: 4173, proxy },
  }
})
