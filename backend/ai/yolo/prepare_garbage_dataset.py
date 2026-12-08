"""Chuyển dataset Roboflow "Garbage Classification 3" (COCO, Hugging Face keremberke/garbage-object-detection)
sang định dạng YOLO để huấn luyện bằng ai/yolo/train.py.

    python ai/yolo/prepare_garbage_dataset.py --raw D:/datasets/garbage-cls3/raw --out D:/datasets/garbage-cls3/yolo --val-fraction 0.12

--val-fraction: gộp train/valid/test rồi chia lại ngẫu nhiên (seed cố định) thành train/val. Nên dùng, vì
chia gốc của Roboflow lệch lớp (tập valid gần như chỉ có paper, tập test không có glass).

Nguồn: https://universe.roboflow.com/material-identification/garbage-classification-3  (CC BY 4.0)
Lớp: biodegradable, cardboard, glass, metal, paper, plastic.
"""
from __future__ import annotations

import argparse
import random
import json
import shutil
import sys
import zipfile
from collections import Counter
from pathlib import Path

SPLITS = {"train": "train", "valid": "val", "test": "test"}


def safe_extract(zip_path: Path, dest: Path) -> None:
    dest = dest.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for m in z.infolist():
            target = (dest / m.filename).resolve()
            if dest not in target.parents and target != dest:
                raise ValueError(f"Đường dẫn không an toàn trong zip: {m.filename}")
        z.extractall(dest)


def convert_split(src: Path, out: Path, split: str, names: list[str]) -> Counter:
    ann_files = list(src.rglob("_annotations.coco.json"))
    if not ann_files:
        raise FileNotFoundError(f"Không thấy _annotations.coco.json trong {src}")
    ann_path = ann_files[0]
    coco = json.loads(ann_path.read_text(encoding="utf-8"))
    cat_name = {c["id"]: c["name"].strip().lower() for c in coco["categories"]}
    images = {im["id"]: im for im in coco["images"]}
    per_image: dict[int, list[str]] = {i: [] for i in images}
    counts: Counter = Counter()
    for a in coco["annotations"]:
        name = cat_name.get(a["category_id"])
        if name not in names:
            continue  # bỏ lớp cha kiểu "garbage-..." của Roboflow
        im = images[a["image_id"]]
        x, y, w, h = a["bbox"]
        W, H = float(im["width"]), float(im["height"])
        if w <= 1 or h <= 1:
            continue
        cx, cy = (x + w / 2) / W, (y + h / 2) / H
        per_image[a["image_id"]].append(
            f"{names.index(name)} {min(max(cx, 0), 1):.6f} {min(max(cy, 0), 1):.6f} {min(w / W, 1):.6f} {min(h / H, 1):.6f}")
        counts[name] += 1
    img_out = out / "images" / split
    lbl_out = out / "labels" / split
    img_out.mkdir(parents=True, exist_ok=True)
    lbl_out.mkdir(parents=True, exist_ok=True)
    for img_id, im in images.items():
        srcf = ann_path.parent / im["file_name"]
        if not srcf.is_file():
            continue
        shutil.copy2(srcf, img_out / srcf.name)
        (lbl_out / (srcf.stem + ".txt")).write_text("\n".join(per_image[img_id]), encoding="utf-8")
    counts["_images"] = len(images)
    return counts


def resplit(out: Path, val_fraction: float, seed: int = 42) -> Counter:
    """Gộp mọi split rồi chia lại train/val để hai tập có phân bố lớp giống nhau."""
    items = sorted((img, out / "labels" / s / (img.stem + ".txt"))
                   for s in SPLITS.values() if (out / "images" / s).is_dir()
                   for img in (out / "images" / s).iterdir())
    random.Random(seed).shuffle(items)
    n_val = round(len(items) * val_fraction)
    tmp = out / "_resplit"
    for i, (img, lbl) in enumerate(items):
        split = "val" if i < n_val else "train"
        (tmp / "images" / split).mkdir(parents=True, exist_ok=True)
        (tmp / "labels" / split).mkdir(parents=True, exist_ok=True)
        shutil.move(str(img), tmp / "images" / split / img.name)
        if lbl.is_file():
            shutil.move(str(lbl), tmp / "labels" / split / lbl.name)
    for d in ("images", "labels"):
        shutil.rmtree(out / d)
        shutil.move(str(tmp / d), out / d)
    tmp.rmdir()
    return Counter(train=len(items) - n_val, val=n_val)


def main() -> int:
    for stream in (sys.stdout, sys.stderr):  # console Windows (cp1252) không in được tiếng Việt
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", required=True, help="Thư mục chứa train.zip, valid.zip, test.zip")
    ap.add_argument("--out", required=True, help="Thư mục xuất dataset YOLO")
    ap.add_argument("--val-fraction", type=float, default=0.0,
                    help="Chia lại train/val theo tỉ lệ này (vd 0.12); 0 = giữ chia gốc của Roboflow")
    args = ap.parse_args()
    raw, out = Path(args.raw), Path(args.out)
    names = ["biodegradable", "cardboard", "glass", "metal", "paper", "plastic"]
    extracted = raw.parent / "extracted"
    for zname, split in SPLITS.items():
        z = raw / f"{zname}.zip"
        dest = extracted / zname
        if not dest.exists():
            safe_extract(z, dest)
        c = convert_split(dest, out, split, names)
        print(f"{split}: {c['_images']} ảnh, nhãn: " + ", ".join(f"{n}={c[n]}" for n in names))
    if args.val_fraction > 0:
        c = resplit(out, args.val_fraction)
        print(f"Đã chia lại: train={c['train']} ảnh, val={c['val']} ảnh")
    test_line = "" if args.val_fraction > 0 else "test: images/test\n"
    yaml = out / "data.yaml"
    yaml.write_text(
        f"path: {out.resolve().as_posix()}\ntrain: images/train\nval: images/val\n{test_line}"
        "names:\n" + "".join(f"  {i}: {n}\n" for i, n in enumerate(names)), encoding="utf-8")
    print("Đã tạo", yaml)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
