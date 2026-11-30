---
title: EcoAI Backend
emoji: ♻️
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: FastAPI + YOLO + SAM waste classification API
---

# EcoAI – Backend API

FastAPI phát hiện rác bằng YOLO, phân đoạn bằng SAM 2.1 và xếp vào 6 nhóm rác. Tài liệu đầy đủ ở [README của dự án](../README.md).

Phần YAML ở đầu file là cấu hình của **Hugging Face Spaces** (Docker SDK, cổng 7860), dùng khi thư mục này được đẩy lên một Space.

## Chạy bằng Docker

```bash
cd backend
docker build -t ecoai-backend .
docker run -p 7860:7860 ecoai-backend
# API: http://localhost:7860/docs
```

## Triển khai lên Hugging Face Spaces

1. Tạo Space mới tại https://huggingface.co/new-space, chọn **SDK: Docker** (Blank), phần cứng **CPU basic** là đủ chạy.
2. Đẩy **nội dung thư mục `backend/`** vào gốc repo của Space:
   ```bash
   git clone https://huggingface.co/spaces/<user>/<space>
   cp -r backend/. <space>/          # Dockerfile và README.md này phải nằm ở gốc repo Space
   cd <space> && git add . && git commit -m "EcoAI backend" && git push
   ```
3. Weights YOLO cho rác thải: thêm file `ai/weights/yolo/ecoai-waste.pt` vào repo Space (dùng Git LFS: `git lfs track "*.pt"`).
   Muốn chạy thử với model COCO, vào **Settings → Variables** đặt `YOLO_COCO=yolov8s` và `YOLO_WEIGHTS=ai/weights/yolo/yolov8s.pt`, rồi build lại Space.
   Thiếu weights, API trả lỗi `MODEL_WEIGHTS_MISSING` kèm hướng dẫn, không bao giờ trả kết quả giả.
4. SAM 2.1 tiny được tải tự động lúc build (đổi bằng biến `SAM_MODEL`).
5. URL API của Space có dạng `https://<user>-<space>.hf.space`. Đặt URL này vào biến `VITE_API_URL` khi build frontend.

### Biến môi trường

| Biến | Mặc định trong Docker | Ý nghĩa |
|---|---|---|
| `PORT` | `7860` | Cổng lắng nghe |
| `CORS_ORIGINS` | `*` | Origin được phép gọi API (`*` = mọi origin) |
| `DEVICE` | `cpu` | `auto` / `cuda` / `cpu` |
| `YOLO_WEIGHTS` | `ai/weights/yolo/ecoai-waste.pt` | Weights YOLO |
| `SAM_WEIGHTS` | `ai/weights/sam/sam2.1_t.pt` | Weights SAM |
| `DATABASE_URL` | SQLite trong container | Đặt PostgreSQL để dữ liệu không mất khi Space khởi động lại |

Lưu ý: ổ đĩa của Space mặc định **không bền vững**. Lịch sử (SQLite) và ảnh trong `uploads/` sẽ mất khi Space khởi động lại, trừ khi bạn bật Persistent Storage hoặc dùng PostgreSQL bên ngoài.
