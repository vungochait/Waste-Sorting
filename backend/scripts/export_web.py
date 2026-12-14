"""Xuất model YOLO sang ONNX để frontend chạy AI ngay trong trình duyệt (onnxruntime-web).

Bản web không cần backend: Netlify (hoặc host tĩnh bất kỳ) phục vụ luôn các file model, nên trang chạy
24/7 miễn phí. Script tạo trong frontend/public/models/:
    waste.onnx      model rác (ecoai-waste.pt)
    general.onnx    model COCO phụ: con người, đồ điện tử, vật dụng (yolov8s.pt)
    openvocab.onnx  YOLOE đã gắn tên: pin, bóng đèn, dây điện... (yoloe-ecoai.pt)
    meta.json       tên lớp, nhóm rác + hướng dẫn của từng lớp (theo class_map.yaml), ngưỡng mặc định

Trọng số được lưu fp16 rồi Cast về fp32 khi chạy: file nhỏ một nửa, phép tính vẫn fp32 nên chạy được trên
WebAssembly; điểm số lệch < 0,01 so với bản gốc. Nhánh mask của YOLOE (không dùng) bị cắt bỏ.

    cd backend
    python scripts/export_web.py
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
OUT_DIR = BACKEND_DIR.parent / "frontend" / "public" / "models"


def prune_outputs(model, keep: set[str]):
    """Chỉ giữ các output trong keep và bỏ mọi node/trọng số chỉ phục vụ output khác."""
    g = model.graph
    outs = [o for o in g.output if o.name in keep]
    del g.output[:]
    g.output.extend(outs)
    needed = set(keep)
    nodes = []
    for n in reversed(list(g.node)):
        if any(o in needed for o in n.output):
            nodes.append(n)
            needed.update(i for i in n.input if i)
    nodes.reverse()
    del g.node[:]
    g.node.extend(nodes)
    inits = [i for i in g.initializer if i.name in needed]
    del g.initializer[:]
    g.initializer.extend(inits)
    return model


def fp16_weights(model, min_size: int = 1024):
    import numpy as np
    from onnx import TensorProto, helper, numpy_helper

    g = model.graph
    new_inits, casts = [], []
    for init in g.initializer:
        arr = numpy_helper.to_array(init)
        if init.data_type == TensorProto.FLOAT and arr.size >= min_size:
            half = numpy_helper.from_array(arr.astype(np.float16), init.name + "_fp16")
            new_inits.append(half)
            casts.append(helper.make_node("Cast", [half.name], [init.name], to=TensorProto.FLOAT,
                                          name=init.name + "_cast"))
        else:
            new_inits.append(init)
    del g.initializer[:]
    g.initializer.extend(new_inits)
    nodes = list(g.node)
    del g.node[:]
    g.node.extend(casts + nodes)
    return model


def export(weights: Path, imgsz: int, dst: Path) -> list[str]:
    import onnx
    from ultralytics import YOLO

    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / weights.name
        shutil.copy2(weights, src)
        model = YOLO(str(src))
        names = [str(model.names[i]) for i in range(len(model.names))]
        onnx_path = Path(model.export(format="onnx", imgsz=imgsz, opset=17, simplify=True, dynamic=False))
        m = onnx.load(str(onnx_path))
    if len(m.graph.output) > 1:  # YOLOE-seg: bỏ output mask prototypes
        m = prune_outputs(m, {m.graph.output[0].name})
    m = fp16_weights(m)
    onnx.checker.check_model(m)
    onnx.save(m, str(dst))
    return names


def main() -> int:
    for stream in (sys.stdout, sys.stderr):  # console Windows (cp1252) không in được tiếng Việt
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    from app.config import get_settings
    from app.services import class_map
    from app.services.categories import CATEGORIES, NON_WASTE_CATEGORIES
    from app.services.runtime_settings import _defaults

    s = get_settings()
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--waste", default=s.yolo_weights)
    ap.add_argument("--general", default=s.yolo_extra_weights, help="Model COCO phụ; rỗng để bỏ qua")
    ap.add_argument("--openvocab", default=s.yolo_openvocab_weights, help="Model YOLOE; rỗng để bỏ qua")
    ap.add_argument("--out", default=str(OUT_DIR))
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    keep = {n.lower() for n in s.yolo_extra_class_list}
    models: dict[str, dict] = {}
    for key, weights, default_size in (("waste", args.waste, None), ("general", args.general, 640),
                                       ("openvocab", args.openvocab, 640)):
        if not weights:
            continue
        path = s.resolve(weights)
        if not path.is_file():
            print(f"[EcoAI] Bỏ qua {key}: không thấy {path}", file=sys.stderr)
            if key == "waste":
                return 1
            continue
        imgsz = default_size
        if imgsz is None:  # model rác chạy đúng cỡ ảnh lúc huấn luyện
            from ai.yolo.detector import _train_imgsz
            from ultralytics import YOLO
            imgsz = _train_imgsz(YOLO(str(path))) or s.yolo_imgsz
        dst = out / f"{key}.onnx"
        print(f"[EcoAI] {key}: {path.name} -> {dst.name} ({imgsz}px)")
        names = export(path, imgsz, dst)
        entry = {
            "file": dst.name,
            "weights": path.name,
            "imgsz": imgsz,
            "hash": hashlib.sha256(dst.read_bytes()).hexdigest()[:12],
            "size": dst.stat().st_size,
            "names": names,
            "guides": [class_map.classify(n) for n in names],
        }
        if key == "general" and keep:
            entry["keep"] = [i for i, n in enumerate(names) if n.lower() in keep]
        models[key] = entry

    rt = _defaults()  # không lấy runtime_settings.json: đó là tùy chỉnh riêng của máy chạy backend
    meta = {
        "categories": CATEGORIES + NON_WASTE_CATEGORIES,
        "models": models,
        "defaults": {"yolo_conf": rt.yolo_conf, "yolo_iou": rt.yolo_iou, "yolo_max_det": rt.yolo_max_det,
                     "openvocab_conf": s.yolo_openvocab_conf, "openvocab_min_ratio": s.yolo_openvocab_min_ratio},
    }
    old = out / "meta.json"
    if old.is_file():  # giữ mục SAM do scripts/export_web_sam.py ghi
        sam = json.loads(old.read_text(encoding="utf-8")).get("sam")
        if sam:
            meta["sam"] = sam
    old.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    total = sum(m["size"] for m in models.values()) / 1e6
    print(f"[EcoAI] Đã ghi {out / 'meta.json'} ({len(models)} model, {total:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
