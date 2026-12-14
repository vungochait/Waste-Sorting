"""Xuất MobileSAM sang ONNX để bản web phân đoạn (tô vùng vật thể) ngay trong trình duyệt.

Tạo trong frontend/public/models/:
    sam_encoder.onnx  ảnh [1,3,1024,1024] (đã chuẩn hóa) -> image embedding [1,256,64,64]; chạy 1 lần mỗi ảnh
    sam_decoder.onnx  embedding + 1 box [1,4] (tọa độ trong ảnh 1024) -> mask logits [1,1,256,256] + điểm IoU
và thêm mục "sam" vào meta.json (chạy sau scripts/export_web.py).

Trình duyệt tự làm phần tiền xử lý giống Ultralytics: thu cạnh dài về 1024, chuẩn hóa theo mean/std của SAM,
đệm phần còn lại ở góc phải-dưới; mask được phóng về ảnh gốc rồi lấy ngưỡng > 0.

    cd backend
    python scripts/export_web_sam.py            # tự tải mobile_sam.pt (~40 MB) nếu chưa có
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_web import OUT_DIR, fp16_weights  # noqa: E402

PIXEL_MEAN = [123.675, 116.28, 103.53]
PIXEL_STD = [58.395, 57.12, 57.375]


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    import onnx
    import torch
    from ultralytics import SAM

    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--weights", default=str(BACKEND_DIR / "ai" / "weights" / "sam" / "mobile_sam.pt"))
    ap.add_argument("--out", default=str(OUT_DIR))
    args = ap.parse_args()
    out = Path(args.out)
    weights = Path(args.weights)
    weights.parent.mkdir(parents=True, exist_ok=True)
    # Ultralytics tự tải về đúng tên file nếu chưa có (từ github.com/ultralytics/assets).
    sam = SAM(str(weights) if weights.is_file() else "mobile_sam.pt").model.eval()
    if not weights.is_file() and Path("mobile_sam.pt").is_file():
        Path("mobile_sam.pt").replace(weights)

    class Encoder(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.enc = sam.image_encoder

        def forward(self, image):
            return self.enc(image)

    class Decoder(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.pe, self.dec = sam.prompt_encoder, sam.mask_decoder

        def forward(self, embeddings, box):
            sparse, dense = self.pe(points=None, boxes=box, masks=None)
            masks, iou = self.dec(image_embeddings=embeddings, image_pe=self.pe.get_dense_pe(),
                                  sparse_prompt_embeddings=sparse, dense_prompt_embeddings=dense,
                                  multimask_output=False)
            return masks, iou

    files = {}
    with torch.no_grad():
        for name, module, inputs, in_names, out_names in (
            ("sam_encoder.onnx", Encoder(), (torch.randn(1, 3, 1024, 1024),), ["image"], ["embeddings"]),
            ("sam_decoder.onnx", Decoder(), (torch.randn(1, 256, 64, 64), torch.tensor([[100.0, 100.0, 500.0, 600.0]])),
             ["embeddings", "box"], ["masks", "iou"]),
        ):
            dst = out / name
            torch.onnx.export(module, inputs, str(dst), opset_version=17, input_names=in_names,
                              output_names=out_names, dynamo=False)
            m = fp16_weights(onnx.load(str(dst)))
            onnx.checker.check_model(m)
            onnx.save(m, str(dst))
            files[name.split("_")[1].split(".")[0]] = {
                "file": name, "size": dst.stat().st_size, "hash": hashlib.sha256(dst.read_bytes()).hexdigest()[:12]}
            print(f"[EcoAI] {name}: {dst.stat().st_size / 1e6:.1f} MB")

    meta_path = out / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["sam"] = {**files, "weights": weights.name, "input_size": 1024, "mask_size": 256,
                   "pixel_mean": PIXEL_MEAN, "pixel_std": PIXEL_STD}
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[EcoAI] Đã thêm SAM vào {meta_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
