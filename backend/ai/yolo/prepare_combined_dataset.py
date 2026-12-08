"""Gộp dataset "Garbage Classification 3" (đã qua prepare_garbage_dataset.py) với "MRS Trash Detection"
thành một dataset YOLO 11 lớp để huấn luyện bằng ai/yolo/train.py.

    python ai/yolo/prepare_combined_dataset.py --garbage D:/datasets/garbage-cls3/yolo \
        --mrs D:/datasets/mrs-trash/zips --out D:/datasets/ecoai-combined

MRS Trash (Apache-2.0): https://www.modelscope.cn/datasets/YizheDev/trash_detection (images1..8.zip +
label.zip; tải nhanh hơn nhiều so với bản chia sẵn trên Hugging Face alexNova/MRS-Trash-Detection, vốn
phải tải ~18.000 file lẻ). --mrs nhận thư mục chứa các zip đó (sẽ giải nén và chia train/val 85/15, seed 42)
hoặc thư mục YOLO có sẵn images/{train,val,test}.
Lớp "Food waste" gộp vào biodegradable, "Not Recyclable" thành trash; lớp mới: textile, wood, leather, ceramic.

Ảnh được tạo hard link (không tốn thêm dung lượng) nếu cùng ổ đĩa, ngược lại sẽ sao chép.
"""
from __future__ import annotations

import argparse
import os
import random
import shutil
import sys
import zipfile
from collections import Counter
from pathlib import Path

NAMES = ["biodegradable", "cardboard", "glass", "metal", "paper", "plastic",
         "textile", "wood", "leather", "ceramic", "trash"]
GARBAGE_NAMES = ["biodegradable", "cardboard", "glass", "metal", "paper", "plastic"]
MRS_TO_NAME = {
    "not recyclable": "trash", "food waste": "biodegradable", "glass": "glass", "textile": "textile",
    "metal": "metal", "wooden": "wood", "leather": "leather", "plastic": "plastic", "ceramic": "ceramic",
    "paper": "paper",
}
MRS_NAMES = ["Not Recyclable", "Food waste", "Glass", "Textile", "Metal", "Wooden", "Leather", "Plastic",
             "Ceramic", "Paper"]
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def link_or_copy(src: Path, dst: Path) -> None:
    if dst.exists():
        return
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def safe_extract(zip_path: Path, dest: Path) -> None:
    dest = dest.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for m in z.infolist():
            target = (dest / m.filename).resolve()
            if dest not in target.parents and target != dest:
                raise ValueError(f"Đường dẫn không an toàn trong zip: {m.filename}")
        z.extractall(dest)


def mrs_from_zips(zips: Path, val_fraction: float = 0.15, seed: int = 42) -> Path:
    """Giải nén bản ModelScope (ảnh và nhãn nằm phẳng) thành images/{train,val} + labels/{train,val}."""
    root = zips / "yolo"
    if (root / "images").is_dir():
        return root
    flat = zips / "extracted"
    for z in sorted(zips.glob("*.zip")):
        print(f"  giải nén {z.name}")
        safe_extract(z, flat)
    images = sorted(p for p in flat.rglob("*") if p.suffix.lower() in IMG_EXT)
    labels = {p.stem: p for p in flat.rglob("*.txt")}
    random.Random(seed).shuffle(images)
    n_val = round(len(images) * val_fraction)
    for i, img in enumerate(images):
        split = "val" if i < n_val else "train"
        (root / "images" / split).mkdir(parents=True, exist_ok=True)
        (root / "labels" / split).mkdir(parents=True, exist_ok=True)
        os.replace(img, root / "images" / split / img.name)
        if img.stem in labels:
            os.replace(labels[img.stem], root / "labels" / split / (img.stem + ".txt"))
    print(f"  MRS: {len(images) - n_val} ảnh train, {n_val} ảnh val, {len(labels)} file nhãn")
    return root


def add_source(src_root: Path, src_names: list[str], name_map: dict[str, str], prefix: str,
               out: Path, split_map: dict[str, str]) -> Counter:
    """Chép (link) ảnh và viết lại nhãn của một dataset YOLO sang danh sách lớp NAMES."""
    idx = {i: NAMES.index(name_map[n.lower()]) for i, n in enumerate(src_names)}
    counts: Counter = Counter()
    for src_split, dst_split in split_map.items():
        img_dir = src_root / "images" / src_split
        if not img_dir.is_dir():
            print(f"  (bỏ qua {img_dir}: không tồn tại)")
            continue
        (out / "images" / dst_split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / dst_split).mkdir(parents=True, exist_ok=True)
        for img in sorted(img_dir.iterdir()):
            if img.suffix.lower() not in IMG_EXT:
                continue
            lbl = src_root / "labels" / src_split / (img.stem + ".txt")
            lines = []
            if lbl.is_file():
                for line in lbl.read_text(encoding="utf-8").splitlines():
                    parts = line.split()
                    if len(parts) < 5:
                        continue
                    k = idx[int(parts[0])]
                    lines.append(" ".join([str(k)] + parts[1:5]))  # chỉ giữ box (bỏ polygon nếu có)
                    counts[f"{dst_split}:{NAMES[k]}"] += 1
            stem = f"{prefix}_{img.stem}"
            link_or_copy(img, out / "images" / dst_split / (stem + img.suffix.lower()))
            (out / "labels" / dst_split / (stem + ".txt")).write_text("\n".join(lines), encoding="utf-8")
            counts[f"{dst_split}:_images"] += 1
    return counts


def main() -> int:
    for stream in (sys.stdout, sys.stderr):  # console Windows (cp1252) không in được tiếng Việt
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--garbage", required=True, help="Dataset YOLO 6 lớp từ prepare_garbage_dataset.py")
    ap.add_argument("--mrs", required=True, help="Thư mục chứa zip MRS (ModelScope) hoặc bản YOLO có images/ labels/")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    if out.exists() and any(out.iterdir()):
        print(f"[EcoAI] {out} đã có dữ liệu, hãy chọn thư mục trống.", file=sys.stderr)
        return 1

    total: Counter = Counter()
    print("Garbage Classification 3 ...")
    total += add_source(Path(args.garbage), GARBAGE_NAMES, {n: n for n in GARBAGE_NAMES}, "gc3", out,
                        {"train": "train", "val": "val", "test": "val"})
    print("MRS Trash Detection ...")
    mrs = Path(args.mrs)
    if any(mrs.glob("*.zip")):
        mrs = mrs_from_zips(mrs)
    total += add_source(mrs, MRS_NAMES, MRS_TO_NAME, "mrs", out,
                        {"train": "train", "val": "val", "test": "train"})
    for split in ("train", "val"):
        print(f"{split}: {total[f'{split}:_images']} ảnh | " +
              ", ".join(f"{n}={total[f'{split}:{n}']}" for n in NAMES))
    yaml = out / "data.yaml"
    yaml.write_text(f"path: {out.resolve().as_posix()}\ntrain: images/train\nval: images/val\nnames:\n" +
                    "".join(f"  {i}: {n}\n" for i, n in enumerate(NAMES)), encoding="utf-8")
    print("Đã tạo", yaml)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
