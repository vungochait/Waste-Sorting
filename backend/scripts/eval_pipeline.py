"""Đo chất lượng của cả pipeline (model rác + COCO phụ + YOLOE + luật gộp) ở mức NHÓM RÁC.

So kết quả cuối cùng với nhãn thật của tập val (dataset YOLO) sau khi quy về nhóm rác bằng class_map.yaml:
một vật thể đúng khi box trùng >= 0.5 IoU và cùng nhóm. Dùng để so các phương án luật gộp, ví dụ
ngưỡng tự tin mà YOLOE cần để thay nhãn của model rác (--ov-ratio).

    cd backend
    python scripts/eval_pipeline.py --data D:/datasets/ecoai-combined/data.yaml --limit 800 --ov-ratio 0 1
"""
from __future__ import annotations

import argparse
import random
import sys
from collections import Counter
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    import cv2
    import yaml

    from ai.yolo.detector import YoloDetector
    from app.config import get_settings
    from app.services import class_map
    from app.services.categories import is_waste
    from app.services.pipeline import _iou, _to_objects, merge_detections

    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--data", required=True, help="data.yaml của tập cần đo (dùng split val)")
    ap.add_argument("--limit", type=int, default=800, help="Số ảnh ngẫu nhiên (seed 0); 0 = tất cả")
    ap.add_argument("--ov-ratio", type=float, nargs="+", default=[0.0, 1.0],
                    help="Các giá trị ov_min_ratio cần so (0 = luật cũ: YOLOE luôn được thay)")
    args = ap.parse_args()

    s = get_settings()
    data = yaml.safe_load(Path(args.data).read_text(encoding="utf-8"))
    root = Path(data.get("path", Path(args.data).parent))
    names = data["names"]
    names = [names[i] for i in sorted(names)] if isinstance(names, dict) else list(names)
    gt_cat = [class_map.classify(n)["category"] for n in names]
    images = sorted((root / data["val"]).glob("*.*"))
    if args.limit:
        random.Random(0).shuffle(images)
        images = images[:args.limit]

    det = YoloDetector(s.resolve(s.yolo_weights)); det.load()
    extra = YoloDetector(s.resolve(s.yolo_extra_weights)); extra.load()
    ov = YoloDetector(s.resolve(s.yolo_openvocab_weights)); ov.load()
    wanted = {n.lower() for n in s.yolo_extra_class_list}
    kw = dict(conf=s.yolo_conf, iou=s.yolo_iou, imgsz=s.yolo_imgsz, max_det=s.yolo_max_det)

    stats = {r: Counter() for r in args.ov_ratio}
    for n, img_path in enumerate(images, 1):
        img = cv2.imread(str(img_path))
        if img is None:
            continue
        h, w = img.shape[:2]
        lbl = img_path.parent.parent.parent / "labels" / img_path.parent.name / (img_path.stem + ".txt")
        gts = []
        if lbl.is_file():
            for line in lbl.read_text().splitlines():
                p = line.split()
                if len(p) >= 5:
                    c, x, y, bw, bh = int(p[0]), *map(float, p[1:5])
                    gts.append((gt_cat[c], [(x - bw / 2) * w, (y - bh / 2) * h, (x + bw / 2) * w, (y + bh / 2) * h]))

        waste = _to_objects(det.detect(img, **{**kw, "imgsz": det.train_imgsz or s.yolo_imgsz}), "waste")
        found = extra.detect(img, **kw)
        keep = [d for d in found if d.label.lower() in wanted]
        blockers = [d.bbox for d in found if d.label.lower() not in wanted]
        base = merge_detections(waste, _to_objects(keep, "general"), blockers)
        ov_objs = _to_objects(ov.detect(img, **{**kw, "conf": s.yolo_openvocab_conf}), "openvocab")

        for ratio in args.ov_ratio:
            objs = merge_detections([dict(o) for o in base], [dict(o) for o in ov_objs],
                                    protect=frozenset({"general"}), min_ratio=ratio)
            preds = [o for o in objs if is_waste(o["category"])]
            st = stats[ratio]
            used = set()
            for cat, box in gts:
                st["gt"] += 1
                best = max((j for j, o in enumerate(preds) if j not in used and o["category"] == cat
                            and _iou(o["bbox"], box) >= 0.5), key=lambda j: preds[j]["confidence"], default=None)
                if best is not None:
                    used.add(best)
                    st["tp"] += 1
            st["pred"] += len(preds)
            st["openvocab"] += sum(o.get("source") == "openvocab" for o in objs)
        if n % 100 == 0:
            print(f"  {n}/{len(images)} ảnh")

    print(f"\n{len(images)} ảnh val. Đúng = cùng nhóm rác và IoU >= 0.5. Tập val không có pin, bóng đèn…,")
    print("nên mọi box YOLOE ở đây đều là nhận nhầm.")
    print("ov_min_ratio | precision | recall | F1    | box YOLOE")
    for ratio, st in stats.items():
        p = st["tp"] / st["pred"] if st["pred"] else 0
        r = st["tp"] / st["gt"] if st["gt"] else 0
        f1 = 2 * p * r / (p + r) if p + r else 0
        print(f"{ratio:12.2f} | {p:9.3f} | {r:6.3f} | {f1:.3f} | {st['openvocab']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
