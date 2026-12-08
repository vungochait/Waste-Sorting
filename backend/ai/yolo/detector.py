"""YOLO object detection (Ultralytics YOLOv8 / YOLO11)."""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import numpy as np

log = logging.getLogger("ecoai.yolo")


@dataclass
class Detection:
    label: str
    class_id: int
    confidence: float
    bbox: list[float]  # x1, y1, x2, y2 (pixel)


def _train_imgsz(model: Any) -> Optional[int]:
    """Cỡ ảnh lúc huấn luyện, lưu trong checkpoint (train_args.imgsz). None nếu không đọc được."""
    try:
        size = (getattr(model, "ckpt", None) or {}).get("train_args", {}).get("imgsz")
        if isinstance(size, (list, tuple)):
            size = max(size)
        return int(size) if size else None
    except (AttributeError, TypeError, ValueError):
        return None


class YoloDetector:
    def __init__(self, weights: Path, device: str = "cpu", half: bool = False) -> None:
        self.weights = Path(weights)
        self.device = device
        self.half = half and device.startswith("cuda")
        self.model: Any = None
        self.names: dict[int, str] = {}
        self.task: Optional[str] = None
        self.train_imgsz: Optional[int] = None
        self._lock = threading.Lock()

    def _half_kw(self) -> dict[str, Any]:
        # Chỉ truyền half khi dùng GPU: bản Ultralytics mới cảnh báo "half is deprecated" ở mỗi lần gọi.
        return {"half": True} if self.half else {}

    @property
    def loaded(self) -> bool:
        return self.model is not None

    def load(self) -> None:
        """Nạp weights. Không bao giờ tự tải model từ Internet: file phải tồn tại."""
        if not self.weights.is_file():
            raise FileNotFoundError(str(self.weights))
        from ultralytics import YOLO

        model = YOLO(str(self.weights))
        self.task = getattr(model, "task", None)
        if self.task not in (None, "detect", "segment", "obb"):
            raise ValueError(f"Weights YOLO có task='{self.task}', cần model detect.")
        self.names = {int(k): str(v) for k, v in dict(model.names).items()}
        self.train_imgsz = _train_imgsz(model)
        self.model = model
        # Warm-up để lần gọi đầu tiên không bị chậm.
        try:
            dummy = np.zeros((320, 320, 3), dtype=np.uint8)
            model.predict(dummy, device=self.device, imgsz=320, verbose=False, **self._half_kw())
        except Exception as exc:  # pragma: no cover
            log.warning("YOLO warm-up lỗi (bỏ qua): %s", exc)
        log.info("YOLO đã nạp: %s (%d lớp) trên %s", self.weights.name, len(self.names), self.device)

    def detect(self, image_bgr: np.ndarray, conf: float, iou: float, imgsz: int, max_det: int,
               classes: Optional[list[int]] = None) -> list[Detection]:
        if self.model is None:
            raise RuntimeError("YOLO chưa được nạp")
        with self._lock:
            results = self.model.predict(
                image_bgr,
                conf=conf,
                iou=iou,
                imgsz=imgsz,
                max_det=max_det,
                device=self.device,
                classes=classes,
                verbose=False,
                **self._half_kw(),
            )
        if not results:
            return []
        res = results[0]
        boxes = getattr(res, "boxes", None)
        if boxes is None or len(boxes) == 0:
            return []
        xyxy = boxes.xyxy.cpu().numpy()
        confs = boxes.conf.cpu().numpy()
        classes = boxes.cls.cpu().numpy().astype(int)
        h, w = image_bgr.shape[:2]
        detections: list[Detection] = []
        for (x1, y1, x2, y2), c, k in zip(xyxy, confs, classes):
            detections.append(Detection(
                label=self.names.get(int(k), str(k)),
                class_id=int(k),
                confidence=float(c),
                bbox=[
                    float(max(0, min(w, x1))), float(max(0, min(h, y1))),
                    float(max(0, min(w, x2))), float(max(0, min(h, y2))),
                ],
            ))
        detections.sort(key=lambda d: d.confidence, reverse=True)
        return detections
