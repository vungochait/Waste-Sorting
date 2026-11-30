# EcoAI backend cho Hugging Face Spaces (Docker SDK) – chạy trên CPU, cổng 7860.
#
# Build cục bộ:  docker build -t ecoai-backend .        (trong thư mục backend/)
# Chạy:          docker run -p 7860:7860 ecoai-backend
#
# Build args (trên Spaces: đặt trong Settings > Variables, được truyền vào lúc build):
#   SAM_MODEL  weights SAM tải lúc build: sam2.1_t (mặc định, nhẹ) | sam2.1_s | sam2.1_b | "" để bỏ qua
#   YOLO_COCO  tải YOLO COCO để chạy thử (vd: yolov8s). Mặc định rỗng: không tải.
#              Model COCO KHÔNG được huấn luyện cho rác thải. Weights của bạn đặt tại
#              ai/weights/yolo/ecoai-waste.pt (Git LFS) sẽ được chép vào image.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Thư viện hệ thống cho OpenCV (ultralytics kéo theo opencv-python cần libGL)
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Spaces chạy container bằng user UID 1000
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    YOLO_CONFIG_DIR=/home/user/.config/Ultralytics
WORKDIR /home/user/app

COPY --chown=user requirements.txt .
RUN pip install --user --upgrade pip \
    && pip install --user -r requirements.txt

COPY --chown=user . .

ARG SAM_MODEL=sam2.1_t
ARG YOLO_COCO=
RUN if [ -n "$SAM_MODEL" ]; then python scripts/download_weights.py --sam "$SAM_MODEL"; fi \
    && if [ -n "$YOLO_COCO" ]; then python scripts/download_weights.py --yolo-coco "$YOLO_COCO"; fi \
    && mkdir -p uploads

# Cấu hình mặc định khi chạy (ghi đè bằng Variables/Secrets của Space)
ENV API_HOST=0.0.0.0 \
    PORT=7860 \
    CORS_ORIGINS=* \
    DEVICE=cpu \
    SAM_WEIGHTS=ai/weights/sam/${SAM_MODEL}.pt \
    YOLO_WEIGHTS=ai/weights/yolo/ecoai-waste.pt

EXPOSE 7860
CMD ["python", "run.py"]
