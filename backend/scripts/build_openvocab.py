"""Tạo model YOLOE "từ vựng mở" cho các loại rác không có dataset miễn phí (pin, bóng đèn, dây điện...).

YOLOE nhận diện vật thể theo tên tiếng Anh, không cần huấn luyện. Script tải yoloe-11s-seg.pt từ
Ultralytics, gắn danh sách tên bên dưới, rồi lưu thành ai/weights/yolo/yoloe-ecoai.pt. Bộ mã hóa văn bản
(mobileclip_blt.ts, ~600 MB, cùng gói tokenizer CLIP của Ultralytics) chỉ cần lúc chạy script này;
backend dùng file đã lưu nên không cần chúng.

    cd backend
    python scripts/build_openvocab.py                  # dùng danh sách mặc định
    python scripts/build_openvocab.py --names "battery,light bulb,cable"

Mỗi tên phải có trong ai/yolo/class_map.yaml (dạng chữ thường, khoảng trắng -> "_") để được xếp đúng nhóm.
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
WEIGHTS_DIR = BACKEND_DIR / "ai" / "weights" / "yolo"

DEFAULT_NAMES = [
    # rác nguy hại
    "battery", "car battery", "light bulb", "fluorescent tube", "power bank", "syringe",
    "medicine blister pack", "spray can", "paint can", "lighter", "thermometer",
    # rác điện tử nhỏ mà COCO không có
    "electric cable", "phone charger", "circuit board", "headphones",
]


def main() -> int:
    for stream in (sys.stdout, sys.stderr):  # console Windows (cp1252) không in được tiếng Việt
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", default="yoloe-11s-seg.pt", help="Model YOLOE gốc (yoloe-11s/m/l-seg.pt)")
    ap.add_argument("--names", default=",".join(DEFAULT_NAMES), help="Danh sách tên vật thể, phân cách bằng dấu phẩy")
    ap.add_argument("--out", default=str(WEIGHTS_DIR / "yoloe-ecoai.pt"),
                    help="Tên file nên chứa 'yoloe' để Ultralytics nạp đúng loại model")
    args = ap.parse_args()
    names = [n.strip() for n in args.names.split(",") if n.strip()]
    if not names:
        print("[EcoAI] Danh sách tên rỗng.", file=sys.stderr)
        return 1

    from ultralytics import YOLOE
    from ultralytics.utils.downloads import attempt_download_asset

    WEIGHTS_DIR.mkdir(parents=True, exist_ok=True)
    base = WEIGHTS_DIR / args.base
    if not base.is_file():
        print(f"[EcoAI] Tải {args.base} ...")
        downloaded = Path(attempt_download_asset(args.base))
        if downloaded.resolve() != base.resolve():
            shutil.move(str(downloaded), base)

    model = YOLOE(str(base))
    print(f"[EcoAI] Gắn {len(names)} tên: {', '.join(names)}")
    model.set_classes(names, model.get_text_pe(names))
    out = Path(args.out)
    model.save(str(out))
    print(f"[EcoAI] Đã lưu {out}")
    print("[EcoAI] Đặt YOLO_OPENVOCAB_WEIGHTS trỏ tới file này (mặc định đã đúng) rồi khởi động lại backend.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
