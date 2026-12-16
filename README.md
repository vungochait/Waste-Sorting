# EcoAI – Smart Waste Classification

**Phân loại rác thông minh – Vì một tương lai xanh.**

EcoAI là ứng dụng web nhận diện và phân loại rác từ ảnh hoặc camera trực tiếp:

- **YOLO** (Ultralytics YOLOv8 / YOLO11) phát hiện vật thể, trả về bounding box, nhãn và độ tin cậy.
- **SAM / SAM 2** (Segment Anything) nhận bounding box của YOLO làm prompt và tạo segmentation mask cho từng vật thể.
- Mỗi nhãn được ánh xạ vào **6 nhóm rác**: hữu cơ, tái chế, vô cơ, nguy hại, điện tử, khác. Mỗi nhóm có hướng dẫn xử lý và khuyến nghị tái chế riêng.
- Kết quả được lưu vào lịch sử (SQLite/PostgreSQL) và tổng hợp thành dashboard thống kê.
- Có hai chế độ chạy AI:
  - **Backend** (FastAPI): đủ YOLO và SAM.
  - **Trong trình duyệt** (onnxruntime-web): ba model YOLO chạy ngay trên máy người dùng, phân đoạn bằng MobileSAM, lịch sử lưu trong IndexedDB. Chế độ này không cần máy chủ, nên site Netlify **https://waste-sorting-hgcl.netlify.app** chạy 24/7 miễn phí (mục 6).

> **Không có kết quả giả.** Khi thiếu model weights, API trả về lỗi `MODEL_WEIGHTS_MISSING` (HTTP 503) kèm hướng dẫn. Giao diện hiển thị thông báo này thay vì kết quả.

---

## 1. Công nghệ

| Phần | Công nghệ |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, Lucide React, Recharts, React Router |
| Backend | Python 3.10–3.12, FastAPI, SQLAlchemy 2, OpenCV, Pydantic |
| AI | Ultralytics (YOLO + SAM / SAM 2.1), PyTorch (CUDA hoặc CPU), tùy chọn `facebookresearch/sam2` |
| CSDL | SQLite (mặc định) hoặc PostgreSQL |

## 2. Cấu trúc thư mục

```
ecoai/
├── frontend/
│   ├── src/
│   │   ├── components/   ResultViewer (box + mask + zoom + so sánh), ObjectCard, StageProgress, ErrorPanel…
│   │   ├── pages/        Home, Detect, Camera, Statistics, History, Knowledge, Settings
│   │   ├── layouts/      AppLayout (sidebar + menu di động)
│   │   ├── services/     api.ts (REST + NDJSON stream), types, categories, format
│   │   ├── hooks/        useSystemStatus, useWebcam, useDebounce
│   │   └── assets/
│   └── package.json
├── backend/
│   ├── app/
│   │   ├── main.py       FastAPI app, CORS, xử lý lỗi, /uploads tĩnh
│   │   ├── routes/       detection, history, statistics, categories, system
│   │   ├── models/       User, DetectionHistory, Statistics (SQLAlchemy)
│   │   ├── services/     pipeline YOLO+SAM, model_manager, class_map, history, statistics
│   │   ├── schemas/      Pydantic
│   │   └── utils/        image (OpenCV), masks (mask → polygon), errors
│   ├── ai/
│   │   ├── yolo/         detector.py, class_map.yaml, train.py, dataset.example.yaml
│   │   ├── sam/          segmenter.py (Ultralytics SAM hoặc SAM 2 gốc)
│   │   └── weights/      đặt file .pt tại đây (không kèm theo mã nguồn)
│   ├── scripts/          download_weights.py, check_env.py
│   ├── tests/            pytest
│   ├── uploads/          ảnh đã phân tích
│   ├── Dockerfile        image cho Hugging Face Spaces (cổng 7860)
│   ├── README.md         cấu hình Space + hướng dẫn triển khai
│   └── requirements.txt
├── database/             ecoai.db (SQLite, tự tạo) + schema.sql tham khảo
├── setup.ps1 · start-backend.ps1 · start-frontend.ps1
├── README.md
└── .env.example
```

## 3. Yêu cầu

- **Python 3.10 – 3.12** (Windows: tick “Add python.exe to PATH” khi cài)
- **Node.js 18+** (khuyên dùng 20 LTS)
- Tùy chọn: GPU NVIDIA và driver mới (CUDA 12.x) để chạy nhanh. Không có GPU vẫn chạy được trên CPU.

## 4. Cài đặt

### Cách nhanh (Windows PowerShell)

```powershell
cd ecoai
.\setup.ps1          # tự chọn PyTorch CUDA nếu có nvidia-smi, ngược lại CPU
```

Nếu PowerShell chặn script: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Cài thủ công

**Backend**

```powershell
cd ecoai\backend
python -m venv .venv
.venv\Scripts\activate                     # macOS/Linux: source .venv/bin/activate

# 1) PyTorch – chọn MỘT dòng
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124   # GPU NVIDIA
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu     # chỉ CPU

# 2) Thư viện còn lại
pip install -r requirements.txt

# 3) Cấu hình
copy ..\.env.example ..\.env               # macOS/Linux: cp ../.env.example ../.env
```

**Frontend**

```powershell
cd ecoai\frontend
npm install
```

## 5. Cấu hình AI models

Mặc định backend tìm hai file sau (đường dẫn tính từ `backend/`, đổi trong `.env`):

| Biến | Mặc định | Vai trò |
|---|---|---|
| `YOLO_WEIGHTS` | `ai/weights/yolo/ecoai-waste.pt` | Phát hiện + phân loại rác |
| `SAM_WEIGHTS` | `ai/weights/sam/sam2.1_b.pt` | Phân đoạn |

### 5.1 SAM 2.1 (tải sẵn được)

```powershell
cd backend
python scripts/download_weights.py --sam sam2.1_b     # GPU: base, cân bằng
python scripts/download_weights.py --sam sam2.1_t     # CPU / máy yếu: tiny
```

Nếu dùng bản tiny, sửa `.env`: `SAM_WEIGHTS=ai/weights/sam/sam2.1_t.pt`.

Muốn dùng thư viện SAM 2 gốc của Meta:

```powershell
pip install "git+https://github.com/facebookresearch/sam2.git"
```

Sau đó đặt `SAM_BACKEND=sam2`, `SAM_WEIGHTS=` trỏ tới checkpoint (ví dụ `sam2.1_hiera_base_plus.pt`) và `SAM2_CONFIG=configs/sam2.1/sam2.1_hiera_b+.yaml`.

### 5.2 YOLO cho rác thải

Không có bộ weights “rác thải” chính thức để tải về. Có ba lựa chọn:

1. **Dùng weights bạn đã có.** Chép file `.pt` vào `backend/ai/weights/yolo/ecoai-waste.pt`, hoặc sửa `YOLO_WEIGHTS`.
2. **Tự huấn luyện** trên dataset định dạng YOLO (TACO, TrashNet, Roboflow hoặc ảnh tự gán nhãn). Mẫu `data.yaml` ở `ai/yolo/dataset.example.yaml`:
   ```powershell
   cd backend
   python ai/yolo/train.py --data D:/datasets/my-waste/data.yaml --model yolov8s.pt --epochs 100
   ```
   Khi xong, script chép `best.pt` vào `ai/weights/yolo/ecoai-waste.pt`.
   Tuỳ chọn thêm: `--workers`, `--patience` (dừng sớm, mặc định 15), `--cache ram|disk|none`.

   **Công thức đã dùng cho model hiện tại (v3, 11 lớp).** Huấn luyện ba bước:

   - **Bước 1 (v1, 6 lớp):** dataset [Garbage Classification 3](https://universe.roboflow.com/material-identification/garbage-classification-3) của Roboflow (CC BY 4.0, bản trên Hugging Face `keremberke/garbage-object-detection`), gồm biodegradable, cardboard, glass, metal, paper, plastic.
     ```powershell
     # train.zip, valid.zip, test.zip (định dạng COCO) đặt trong D:/datasets/garbage-cls3/raw
     python ai/yolo/prepare_garbage_dataset.py --raw D:/datasets/garbage-cls3/raw --out D:/datasets/garbage-cls3/yolo_split --val-fraction 0.12
     python ai/yolo/train.py --data D:/datasets/garbage-cls3/yolo_split/data.yaml --model yolov8n.pt --epochs 30 --imgsz 416 --batch 16 --device cpu --workers 6 --cache ram
     ```
   - **Bước 2 (v2, 11 lớp):** gộp thêm dataset [MRS Trash Detection](https://www.modelscope.cn/datasets/YizheDev/trash_detection) (Apache-2.0, 9.285 ảnh). Bước này thêm 5 lớp textile, wood, leather, ceramic, trash, rồi train tiếp từ v1 trong 20 epoch.
     ```powershell
     # images1..8.zip + label.zip của MRS đặt trong D:/datasets/mrs-trash/zips
     python ai/yolo/prepare_combined_dataset.py --garbage D:/datasets/garbage-cls3/yolo_split --mrs D:/datasets/mrs-trash/zips --out D:/datasets/ecoai-combined
     copy ai\weights\yolo\ecoai-waste.pt ai\weights\yolo\ecoai-waste-v1.pt
     python ai/yolo/train.py --data D:/datasets/ecoai-combined/data.yaml --model ai/weights/yolo/ecoai-waste-v1.pt --epochs 20 --imgsz 416 --batch 16 --device cpu --workers 6 --cache ram --name ecoai-waste-v2
     ```
   - **Bước 3 (v3, model lớn hơn):** gộp thêm dataset [TACO](http://tacodataset.org) (CC BY 4.0, 1.500 ảnh rác ngoài đường; pin bị bỏ vì là rác nguy hại do YOLOE đảm nhận) và train **YOLO11s** từ đầu (trọng số COCO) trong 30 epoch.
     ```powershell
     # COCO_format.zip của TACO (bản Hugging Face Zesky665/TACO) giải nén vào D:/datasets/taco/raw
     python ai/yolo/prepare_combined_dataset.py --garbage D:/datasets/garbage-cls3/yolo_split --mrs D:/datasets/mrs-trash/zips --taco D:/datasets/taco/raw --out D:/datasets/ecoai-combined-v3
     python ai/yolo/train.py --data D:/datasets/ecoai-combined-v3/data.yaml --model yolo11s.pt --epochs 30 --imgsz 416 --batch 16 --device cpu --workers 6 --cache disk --name ecoai-waste-v3
     ```

   Thời gian trên CPU Ryzen 7 8745H: bước 1 khoảng 6 giờ, bước 2 khoảng 7,8 giờ (17.100 ảnh train), bước 3 khoảng 43 giờ (18.375 ảnh train). Kết quả, mọi model chạy ở 416 px:

   | Tập kiểm tra | Model | Precision | Recall | mAP50 | mAP50-95 |
   |---|---|---|---|---|---|
   | Garbage val, 6 lớp (1.256 ảnh) | v1 | 0,74 | 0,58 | 0,656 | 0,460 |
   | Garbage val, 6 lớp (1.256 ảnh) | v2 | 0,73 | 0,58 | 0,655 | 0,464 |
   | Garbage val, 6 lớp (1.256 ảnh) | v3 | 0,76 | 0,61 | **0,684** | 0,495 |
   | Gộp, 11 lớp (2.649 ảnh) | v2 | 0,73 | 0,60 | 0,672 | 0,527 |
   | Gộp, 11 lớp (2.649 ảnh) | v3 | 0,76 | 0,67 | **0,732** | 0,600 |
   | Gộp + TACO (2.874 ảnh) | v2 | 0,71 | 0,54 | 0,601 | 0,471 |
   | Gộp + TACO (2.874 ảnh) | v3 | 0,75 | 0,61 | **0,681** | 0,554 |

   - **v3 tốt hơn v2 ở cả ba tập và ở mọi lớp.** Cả pipeline (thêm model phụ, YOLOE và luật gộp, 800 ảnh): precision 0,749 → 0,778, recall 0,354 → 0,357, box YOLOE nhận nhầm 17 → 15.
   - **mAP50 theo lớp (v3, tập Gộp + TACO):** leather 0,88, textile 0,87, wood 0,73, ceramic 0,72, glass 0,72, paper 0,66, plastic 0,64, metal 0,62, cardboard 0,62, biodegradable 0,57, trash 0,47.
   - **Đánh đổi:** v3 nặng 19 MB (v2: 6,5 MB) và chậm khoảng 2,3 lần trên CPU (34 ms so với 15 ms mỗi ảnh khi đo theo lô).
   - Bản cũ giữ ở `ai/weights/yolo/ecoai-waste-v1.pt` và `ecoai-waste-v2.pt` (không commit).
   - **Model tự chạy ở cỡ ảnh lúc huấn luyện** (416 px, đọc từ checkpoint), không theo `YOLO_IMGSZ`. Với v2, chạy ở 640 px thì mAP50 giảm từ 0,672 xuống 0,52.

   Con người, đồ điện tử và các vật dụng khác do **model phụ** đảm nhận (mục 5.3).
3. **Chỉ để thử nhanh:** dùng model COCO. Model này nhận ra chai, cốc, chuối, điện thoại… nhưng **không** được huấn luyện cho rác thải.
   ```powershell
   python scripts/download_weights.py --yolo-coco yolov8s
   # .env: YOLO_WEIGHTS=ai/weights/yolo/yolov8s.pt
   ```

### 5.3 Model YOLO phụ: con người, rác điện tử và vật dụng khác

Model phụ `YOLO_EXTRA_WEIGHTS` (mặc định `ai/weights/yolo/yolov8s.pt`, model COCO 80 lớp) chạy song song với model rác, rồi hai kết quả được gộp lại:

- **Con người** được khoanh và tô mask màu hồng với nhãn “Con người · Không phải rác”, và **không** tính vào thống kê hay lịch sử rác.
- **Rác điện tử:** điện thoại, laptop, bàn phím, chuột, remote, TV, lò vi sóng, lò nướng, máy nướng bánh mì, tủ lạnh, máy sấy tóc.
- **Vật dụng khác:** chai, ly, cốc, dao, nĩa, thìa, bát, sách, kéo, bàn chải, bình gốm, túi xách, ba lô, va li, ô, thú bông, trái cây, rau củ, đồ ăn.
- **Gộp kết quả:** khi hai model khoanh cùng một vật (IoU ≥ 0,5), nhãn người, điện tử hoặc nguy hại của model phụ được ưu tiên, vì model rác chỉ đoán được vật liệu (ví dụ gọi điện thoại là “plastic”). Với các vật còn lại, nhãn vật liệu của model rác được giữ.
- **Chống nhận diện nhầm:** nếu model phụ nhận ra một vật không phải rác (xe buýt, ô tô, ghế…) đúng chỗ model rác khoanh, kết quả của model rác bị bỏ. Model rác chỉ học ảnh rác chụp cận, nên trước đây hay gọi cả chiếc xe buýt là “paper”.

Tùy chỉnh trong `.env`:
- `YOLO_EXTRA_CLASSES` chọn các lớp COCO được giữ.
- `YOLO_EXTRA_WEIGHTS=` (để trống) tắt model phụ.
- Muốn chính xác hơn có thể dùng model lớn hơn, ví dụ `yolov8m.pt` (chậm hơn trên CPU).

**Pin, bóng đèn, dây điện, sạc… (YOLOE).** COCO không có các lớp này, và cũng chưa có dataset miễn phí nào có nhãn cho chúng. Vì vậy EcoAI dùng thêm model **YOLOE**, loại model nhận diện vật thể theo tên mà không cần huấn luyện:
```powershell
cd backend
python scripts/build_openvocab.py   # tải yoloe-11s-seg.pt (28 MB) và mobileclip_blt.ts (600 MB, chỉ cần lúc tạo)
```
Script tạo file `ai/weights/yolo/yoloe-ecoai.pt` với 15 tên: battery, car battery, light bulb, fluorescent tube, power bank, syringe, medicine blister pack, spray can, paint can, lighter, thermometer, electric cable, phone charger, circuit board, headphones.

Muốn đổi danh sách, chạy lại với `--names "a,b,c"` và thêm các tên mới vào `class_map.yaml`.

Khi gộp kết quả:
- Nhãn YOLOE thay cho nhãn vật liệu của model rác (ví dụ “metal” thành “Pin”).
- Nhãn YOLOE không bao giờ thay nhãn COCO (người, điện thoại…), vì COCO chính xác hơn với các vật này.

Cấu hình trong `.env`:
- `YOLO_OPENVOCAB_CONF` (mặc định 0,25) là ngưỡng tin cậy riêng cho YOLOE.
- `YOLO_OPENVOCAB_WEIGHTS=` (để trống) tắt YOLOE.

Độ chính xác của YOLOE ở mức trung bình, vì nó chỉ đoán theo tên.

### 5.4 Ánh xạ nhãn → nhóm rác

Mỗi tên lớp YOLO được xếp vào một trong 6 nhóm theo `backend/ai/yolo/class_map.yaml`. File đã có sẵn các tên lớp phổ biến của TACO, TrashNet và COCO. Lớp không có trong file sẽ thuộc **Rác khác**. Ví dụ:

```yaml
plastic_bottle: plastic_bottle                         # dùng hướng dẫn có sẵn
my_custom_class: {category: recyclable, name: Hộp sữa} # tự định nghĩa
```

### 5.5 Kiểm tra

```powershell
cd backend
python scripts/check_env.py
```

Trang **Cài đặt** trên web cũng hiển thị trạng thái từng model, thiết bị (CUDA/CPU), danh sách lớp và hướng dẫn khi thiếu file. Sau khi thêm weights, bấm **Tải lại model**, không cần khởi động lại.

## 6. Khởi chạy

Mở hai cửa sổ terminal:

```powershell
.\start-backend.ps1      # = cd backend; .venv\Scripts\python.exe run.py   (cổng = PORT, mặc định 7860)
```

```powershell
.\start-frontend.ps1     # = cd frontend; npm run dev
```

- Web: http://localhost:5173
- Tài liệu API (Swagger): http://127.0.0.1:7860/docs

Backend đọc cổng từ biến môi trường `PORT` (mặc định **7860**, trùng với Hugging Face Spaces) và cho phép **mọi origin** gọi API (`CORS_ORIGINS=*`). Frontend lấy địa chỉ backend từ `VITE_API_URL`. Khi chạy cục bộ để trống biến này, Vite sẽ chuyển `/api` tới `http://127.0.0.1:7860`.

Camera chỉ hoạt động trên `localhost` hoặc HTTPS (quy định bảo mật của trình duyệt). Để dùng điện thoại trong cùng mạng LAN, chạy frontend qua HTTPS hoặc build rồi phục vụ sau một reverse proxy có TLS.

### Build production

```powershell
cd frontend
npm run build            # tạo frontend/dist
npm run preview          # thử bản build tại http://localhost:4173 (proxy /api tới backend)
```

### Triển khai: backend trên Hugging Face Spaces, frontend tách riêng

**Backend** đã có sẵn `backend/Dockerfile` (Python 3.12, PyTorch CPU, cổng 7860, user UID 1000) và `backend/README.md` (khai báo `sdk: docker`, `app_port: 7860`). Đẩy **nội dung thư mục `backend/`** vào gốc repo của một Docker Space. Các bước chi tiết, build args (`SAM_MODEL`, `YOLO_COCO`) và biến môi trường nằm trong [backend/README.md](backend/README.md).

Chạy thử Docker trên máy:

```bash
cd backend
docker build -t ecoai-backend .
docker run -p 7860:7860 ecoai-backend
```

**Frontend** build với URL của Space rồi đưa thư mục `frontend/dist` lên dịch vụ tĩnh (Vercel, Netlify, GitHub Pages, Cloudflare Pages…):

```powershell
cd frontend
$env:VITE_API_URL = "https://<user>-<space>.hf.space"
npm run build
```

**Netlify:** `netlify.toml` ở gốc repository đã chỉ định `frontend/` là thư mục build, xuất bản `frontend/dist/` và chuyển mọi đường dẫn về `index.html` cho React Router. Cấu hình này chỉ triển khai giao diện. Vào **Site configuration → Environment variables**, đặt `VITE_API_URL` bằng URL HTTPS của backend (ví dụ Space ở trên), rồi deploy lại. Biến này được nhúng vào lúc build, nên đổi URL thì phải build lại. Backend cho phép mọi origin (`CORS_ORIGINS=*`). Muốn giới hạn, đặt `CORS_ORIGINS` thành domain Netlify của bạn.

Vercel, Cloudflare Pages, GitHub Pages cũng làm tương tự: build trong `frontend/`, xuất bản `dist/`, khai báo `VITE_API_URL` và rewrite mọi đường dẫn về `index.html`.

### Cách đang dùng: AI chạy trong trình duyệt, 24/7 miễn phí

Hugging Face hiện yêu cầu gói PRO cho Docker Space, nên site Netlify **https://waste-sorting-hgcl.netlify.app** không dùng backend. `netlify.toml` đặt `VITE_AI_MODE=browser`, nên mọi việc diễn ra ngay trong trình duyệt của người dùng:

- **Nhận diện:** chạy ba model ONNX trong `frontend/public/models/` bằng onnxruntime-web, dùng cùng logic gộp kết quả với backend (`frontend/src/services/local/engine.ts`).
- **GPU hoặc CPU:** nếu trình duyệt có WebGPU (Chrome/Edge mới) thì chạy trên card đồ họa, không thì chạy WebAssembly đa luồng (nhờ header COOP/COEP). Model nào WebGPU lỗi sẽ tự chuyển về CPU; trang Cài đặt có công tắc ép dùng CPU.
- **Phân đoạn:** MobileSAM (`frontend/src/services/local/sam.ts`) cho mask, polygon và diện tích như backend. Mask kém chi tiết hơn SAM 2.1 của backend một chút. Tắt được trong Cài đặt.
- **Lưu trữ:** lịch sử, thống kê và cài đặt nằm trong IndexedDB / localStorage của từng trình duyệt.
- **Tải lần đầu:** khoảng 86 MB model (fp16, gồm 19 MB model rác và 25 MB MobileSAM) và 15–29 MB WebAssembly, trình duyệt lưu lại cho lần sau.
- **Tốc độ** (Ryzen 7 8745H, ảnh 810×1080, 4 người): ba model YOLO khoảng 0,3 giây trên GPU Radeon 780M (1,1 giây trên CPU 4 luồng), SAM thêm khoảng 0,5 giây. Riêng model rác v3 mất khoảng 50 ms trên GPU và 170 ms trên CPU. Điện thoại chậm hơn.

Sau khi train lại hoặc đổi model, tạo lại file cho web rồi commit thư mục `frontend/public/models/`:

```powershell
cd backend
.venv\Scripts\python.exe scripts/export_web.py       # xuất waste/general/openvocab.onnx + meta.json
.venv\Scripts\python.exe scripts/export_web_sam.py   # xuất MobileSAM (sam_encoder/decoder.onnx), chỉ cần chạy một lần
```

`meta.json` chứa tên lớp, cùng nhóm rác và hướng dẫn xử lý của từng lớp, lấy theo `class_map.yaml`. Vì vậy sửa `class_map.yaml` cũng phải chạy lại script. Chế độ được chọn bằng `VITE_AI_MODE`:
- `browser`: AI chạy trong trình duyệt.
- `server`: gọi backend qua `VITE_API_URL`.
- Mặc định là `server` khi chạy `npm run dev` hoặc khi có `VITE_API_URL`, ngược lại là `browser`.

### Tùy chọn: backend chạy trên laptop, công khai qua Cloudflare Tunnel (miễn phí)

Muốn có SAM và lịch sử dùng chung, chạy backend trên laptop và đặt `VITE_AI_MODE = "server"` trong `netlify.toml`:

```powershell
cd U:\water\ecoai; .\start-public.cmd
```

Có thể nhấp đúp vào `start-public.cmd`. File `.cmd` tự bỏ qua chính sách *"running scripts is disabled on this system"* mà Windows áp cho file `.ps1`. Cách tương đương: `powershell -ExecutionPolicy Bypass -File .\start-public.ps1`.

Script này lần lượt:
1. Khởi động backend tại cổng 7860, nếu backend chưa chạy.
2. Mở một Cloudflare quick tunnel và nhận URL công khai dạng `https://<ngẫu-nhiên>.trycloudflare.com`.
3. Đặt `VITE_API_URL` trên Netlify bằng URL đó và kích hoạt build lại. Sau khoảng 1–2 phút, site dùng backend mới.
4. Cứ 30 giây kiểm tra đường hầm một lần. Đường hầm tạm của Cloudflare bị xóa khi mất mạng hoặc máy ngủ; khi đó script **tự mở đường hầm mới và cập nhật Netlify**. Nhấn **Ctrl+C** để dừng.

Lưu ý:
- **Laptop phải bật và cửa sổ script phải mở** thì các chức năng AI trên site mới hoạt động.
- **URL đường hầm đổi sau mỗi lần chạy.** Vì vậy script cập nhật Netlify mỗi lần; cứ chạy lại `start-public.ps1` là được.
- **Cài đặt một lần:**
  ```powershell
  winget install Cloudflare.cloudflared
  npm install -g netlify-cli
  netlify login
  ```

## 7. API

| Method | Endpoint | Mô tả |
|---|---|---|
| POST | `/api/detect` | `file` → YOLO: bbox, nhãn, confidence, nhóm rác, `image_id` (giữ trong bộ nhớ đệm để gọi segment) |
| POST | `/api/segment` | `boxes` (JSON `[[x1,y1,x2,y2],…]`) + `image_id` hoặc `file` → SAM: polygon mask, diện tích |
| POST | `/api/analyze` | Toàn bộ pipeline YOLO → SAM → phân loại → lưu lịch sử. `?stream=true` trả NDJSON theo từng giai đoạn |
| GET | `/api/statistics?days=14` | Tổng vật thể, tổng ảnh, theo nhóm, theo ngày, top loại rác (`days=0`: toàn bộ) |
| GET | `/api/history` | `search`, `category`, `date_from`, `date_to`, `page`, `page_size` |
| GET | `/api/history/{id}` | Chi tiết một lần nhận diện |
| DELETE | `/api/history/{id}` | Xóa bản ghi và ảnh, trừ số liệu thống kê tương ứng |
| DELETE | `/api/history?confirm=true` | Xóa toàn bộ lịch sử |
| GET | `/api/categories` | 6 nhóm rác + hướng dẫn theo loại vật thể |
| GET | `/api/health` | Trạng thái nhanh |
| GET | `/api/system/status` | Trạng thái model, thiết bị, cấu hình |
| PUT | `/api/system/settings` | Đổi `yolo_conf`, `yolo_iou`, `yolo_imgsz`, `yolo_max_det`, `sam_enabled` |
| POST | `/api/system/reload` | Nạp lại model và class map |

Lỗi luôn có dạng `{"error": {"code", "message", ...}}`. Ví dụ khi thiếu weights:

```json
{"error": {"code": "MODEL_WEIGHTS_MISSING", "model": "yolo",
  "message": "Không tìm thấy model weights YOLO: backend/ai/weights/yolo/ecoai-waste.pt",
  "path": "ai/weights/yolo/ecoai-waste.pt", "guide": ["Đặt file weights …", "…"]}}
```

Mã lỗi khác: `UNSUPPORTED_IMAGE_TYPE` (415), `IMAGE_TOO_LARGE` (413), `INVALID_IMAGE` (400), `MODEL_LOADING` (503), `MODEL_DEPENDENCY_MISSING` (503).

## 8. Hiệu năng

- Model được nạp **một lần** khi khởi động (luồng nền), có warm-up, chạy **FP16 trên GPU** (`HALF_PRECISION`).
- Ảnh được thu nhỏ về `MAX_IMAGE_SIDE` (mặc định 1920 px) trước khi suy luận.
- SAM chạy **một lần cho tất cả box** của ảnh (một lần encode ảnh).
- **Camera:** khung hình được thu nhỏ (480–960 px) và gửi tuần tự. Khung mới chỉ gửi khi khung trước đã có kết quả nên không dồn hàng đợi. Chỉ chạy SAM cho vật thể người dùng chọn, và theo dõi vật thể đó giữa các khung bằng IoU.
- CPU: dùng `sam2.1_t`, `YOLO_IMGSZ=480–640`, hoặc tắt SAM trong Cài đặt cho camera.

## 9. Kiểm thử

```powershell
cd backend
pip install -r requirements-dev.txt
pytest -q
```

Bộ test chạy **không cần weights**. Nó kiểm tra rằng API trả lỗi rõ ràng chứ không bao giờ trả kết quả giả, kiểm tra validate định dạng/dung lượng ảnh, class map, mask → polygon, lịch sử, thống kê và cài đặt.

Frontend: `npm run typecheck` và `npm run build`.

## 10. Xử lý sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| “Không kết nối được backend” | Backend chưa chạy, khác cổng hoặc `VITE_API_URL` sai. Chạy `start-backend.ps1`. Nếu đổi `PORT` thì sửa `BACKEND_URL` trong `frontend/.env`; nếu backend ở xa thì kiểm tra `VITE_API_URL`. |
| “Chưa có model weights YOLO/SAM” | Làm theo mục 5, rồi bấm **Tải lại model** trong Cài đặt. |
| Trang Cài đặt báo CUDA “không” dù có GPU | Bạn đang dùng PyTorch bản CPU. Cài lại bằng dòng `--index-url …/cu124`. |
| Camera không bật | Cho phép quyền camera trên trình duyệt; chỉ chạy trên `localhost`/HTTPS. |
| Nhận diện sai nhóm | Thêm hoặc sửa dòng trong `ai/yolo/class_map.yaml`, rồi **Tải lại model**. |
| Chậm trên CPU | Dùng `sam2.1_t`, giảm `imgsz`, giảm khung/giây trong Camera AI. |
