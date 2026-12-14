"""Gộp dataset "Garbage Classification 3" (đã qua prepare_garbage_dataset.py) với "MRS Trash Detection"
thành một dataset YOLO 11 lớp để huấn luyện bằng ai/yolo/train.py.

    python ai/yolo/prepare_combined_dataset.py --garbage D:/datasets/garbage-cls3/yolo \
        --mrs D:/datasets/mrs-trash/zips --taco D:/datasets/taco/raw --out D:/datasets/ecoai-combined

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

# TACO (rác ngoài đường, CC BY 4.0, http://tacodataset.org): 60 loại chi tiết -> 11 lớp vật liệu của EcoAI.
# Vật khó tái chế dù làm từ nhựa/giấy (đầu lọc thuốc, xốp, bao snack, khăn giấy, vỉ thuốc) -> trash.
# Pin chỉ có 2 mẫu nên bỏ qua (None): vùng đó không được gán nhãn thay vì gán sai.
TACO_TO_NAME = {
    "Aluminium foil": "metal", "Battery": None, "Aluminium blister pack": "trash", "Carded blister pack": "trash",
    "Other plastic bottle": "plastic", "Clear plastic bottle": "plastic", "Glass bottle": "glass",
    "Plastic bottle cap": "plastic", "Metal bottle cap": "metal", "Broken glass": "glass", "Food Can": "metal",
    "Aerosol": "metal", "Drink can": "metal", "Toilet tube": "cardboard", "Other carton": "cardboard",
    "Egg carton": "cardboard", "Drink carton": "cardboard", "Corrugated carton": "cardboard",
    "Meal carton": "cardboard", "Pizza box": "cardboard", "Paper cup": "paper", "Disposable plastic cup": "plastic",
    "Foam cup": "trash", "Glass cup": "glass", "Other plastic cup": "plastic", "Food waste": "biodegradable",
    "Glass jar": "glass", "Plastic lid": "plastic", "Metal lid": "metal", "Other plastic": "plastic",
    "Magazine paper": "paper", "Tissues": "trash", "Wrapping paper": "paper", "Normal paper": "paper",
    "Paper bag": "paper", "Plastified paper bag": "paper", "Plastic film": "plastic", "Six pack rings": "plastic",
    "Garbage bag": "plastic", "Other plastic wrapper": "plastic", "Single-use carrier bag": "plastic",
    "Polypropylene bag": "plastic", "Crisp packet": "trash", "Spread tub": "plastic", "Tupperware": "plastic",
    "Disposable food container": "plastic", "Foam food container": "trash", "Other plastic container": "plastic",
    "Plastic glooves": "plastic", "Plastic utensils": "plastic", "Pop tab": "metal", "Rope & strings": "textile",
    "Scrap metal": "metal", "Shoe": "trash", "Squeezable tube": "plastic", "Plastic straw": "plastic",
    "Paper straw": "paper", "Styrofoam piece": "trash", "Unlabeled litter": "trash", "Cigarette": "trash",
}


def taco_to_yolo(taco: Path, out: Path, val_fraction: float = 0.15, seed: int = 42, max_side: int = 1280) -> Counter:
    """TACO (annotations.json kiểu COCO) -> images/labels {train,val} trong out. Ảnh gốc rất lớn (tới 6000 px)
    nên được thu nhỏ về max_side để train nhanh hơn; box tính theo tỉ lệ nên không đổi."""
    import json

    from PIL import Image, ImageOps

    ann_path = next(taco.rglob("annotations.json"))
    data = json.loads(ann_path.read_text(encoding="utf-8"))
    cats = {c["id"]: c["name"] for c in data["categories"]}
    unknown = sorted({n for n in cats.values() if n not in TACO_TO_NAME})
    if unknown:
        raise ValueError(f"Lớp TACO chưa có trong TACO_TO_NAME: {unknown}")
    by_image: dict[int, list] = {}
    for a in data["annotations"]:
        by_image.setdefault(a["image_id"], []).append(a)
    images = sorted(data["images"], key=lambda i: i["id"])
    random.Random(seed).shuffle(images)
    n_val = round(len(images) * val_fraction)
    counts: Counter = Counter()
    for i, im in enumerate(images):
        split = "val" if i < n_val else "train"
        (out / "images" / split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / split).mkdir(parents=True, exist_ok=True)
        stem = "taco_" + Path(im["file_name"]).with_suffix("").as_posix().replace("/", "_")
        src = ann_path.parent / im["file_name"]
        with Image.open(src) as pil:
            # Box của TACO theo kích thước ghi trong JSON (ảnh chưa xoay EXIF). Nếu xoay EXIF làm đảo chiều
            # so với JSON thì giữ nguyên ảnh gốc để box khớp.
            rotated = ImageOps.exif_transpose(pil)
            img = rotated if rotated.size == (im["width"], im["height"]) else pil
            img = img.convert("RGB")
            scale = min(1.0, max_side / max(img.size))
            if scale < 1:
                img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
            img.save(out / "images" / split / f"{stem}.jpg", quality=92)
        lines = []
        for a in by_image.get(im["id"], []):
            name = TACO_TO_NAME[cats[a["category_id"]]]
            if name is None:
                continue
            x, y, w, h = a["bbox"]
            W, H = im["width"], im["height"]
            if w <= 1 or h <= 1:
                continue
            lines.append(f"{NAMES.index(name)} {(x + w / 2) / W:.6f} {(y + h / 2) / H:.6f} {w / W:.6f} {h / H:.6f}")
            counts[f"{split}:{name}"] += 1
        (out / "labels" / split / f"{stem}.txt").write_text("\n".join(lines), encoding="utf-8")
        counts[f"{split}:_images"] += 1
    return counts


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
    ap.add_argument("--taco", help="Thư mục TACO có annotations.json + ảnh (bản COCO_format, tùy chọn)")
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
    if args.taco:
        print("TACO ...")
        total += taco_to_yolo(Path(args.taco), out)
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
