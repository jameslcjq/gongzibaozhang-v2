"""Offline OCR worker: legacy single-use or bounded serial JSON-lines protocol."""
import base64
import cv2 as cv
import hashlib
import io
import json
import numpy as np
import os
from pathlib import Path
import re
import sys
from PIL import Image, ImageOps

_ROSTER_KEYWORD_RE = re.compile(
    r"(专技|管理|工勤|技术工|普通工|见习|试用|本科|大专|硕士|博士|中专|高中|小计|合计|男|女|\d{1,2}级|\d{1,2}年)"
)
_DOC_KEYWORD_RE = re.compile(
    r"(工资|花名册|事业单位|工作人员|变动前|变动后|岗位|薪级|小计|合计|人员编号|姓名|单位|审批|审核|补发|起薪|调整|表)"
)
_YEAR_MONTH_RE = re.compile(r"(?:19|20)\d{2}[.\-/]\d{1,2}")
_HAN_NAME_RE = re.compile(r"^[\u4e00-\u9fa5]{2,4}$")
_HAN_CHAR_RE = re.compile(r"[\u4e00-\u9fa5]")
_NON_NAME_WORDS = {
    "小计", "合计", "本页小计", "总计", "姓名", "性别", "学历", "岗位", "薪级",
    "本科", "大专", "硕士", "博士", "中专", "高中", "初中", "见习", "试用",
    "专技", "管理", "工勤", "在职", "退休", "备注", "单位", "男", "女",
}


def _evaluate_roster_rows(xs, rows):
    """Evaluate OCR quality; returns (is_good, rank_tuple) for orientation self-check."""
    if not rows:
        return False, (0, 0, 0, 0, 0)
    has_grid = 1 if (xs and len(xs) >= 2) else 0
    score = 0
    named_rows = 0
    han_chars = 0
    for row in rows:
        row_has_name = False
        row_has_kw = False
        row_has_ym = False
        for idx, raw in enumerate(row):
            cell = str(raw or "").strip()
            if not cell:
                continue
            han_chars += len(_HAN_CHAR_RE.findall(cell))
            if (
                has_grid
                and idx <= 3
                and _HAN_NAME_RE.match(cell)
                and cell not in _NON_NAME_WORDS
                and not _ROSTER_KEYWORD_RE.search(cell)
            ):
                row_has_name = True
            if _ROSTER_KEYWORD_RE.search(cell):
                row_has_kw = True
            if _YEAR_MONTH_RE.search(cell):
                row_has_ym = True
            if not has_grid and _DOC_KEYWORD_RE.search(cell):
                score += 2
        if row_has_name:
            named_rows += 1
            score += 4
        if row_has_kw:
            score += 2
        if row_has_ym:
            score += 2
    if not has_grid:
        score += min(han_chars // 4, 20)
    is_good = bool(
        has_grid
        and len(rows) > 0
        and score >= max(4, len(rows) * 2)
        and (named_rows >= 1 or len(rows) <= 2)
    )
    return is_good, (1, has_grid, score, named_rows, len(rows))


def _parse_forced_turn_arg(argv):
    for arg in argv[2:]:
        if arg.startswith("--turn="):
            raw = arg.split("=", 1)[1].strip()
            if raw in ("0", "1", "2", "3"):
                return int(raw)
            raise ValueError("invalid turn")
    return None


def _resolve_thread_count():
    raw = os.environ.get("PAYROLL_ARCHIVE_OCR_THREADS", "").strip()
    if raw.isdigit():
        val = int(raw)
        if 1 <= val <= 8:
            return val
    return min(4, max(2, (os.cpu_count() or 4) // 2))


def _ensure_engine(core_mod):
    if core_mod._engine is not None:
        return core_mod._engine
    threads = _resolve_thread_count()
    cv.setNumThreads(threads)
    from onnxruntime import GraphOptimizationLevel, SessionOptions
    from rapidocr_onnxruntime import RapidOCR
    from rapidocr_onnxruntime.utils.infer_engine import OrtInferSession

    def _tuned_init_sess_opts(config):
        sess_opt = SessionOptions()
        sess_opt.log_severity_level = 4
        sess_opt.enable_cpu_mem_arena = True
        sess_opt.graph_optimization_level = GraphOptimizationLevel.ORT_ENABLE_ALL
        cpu_nums = os.cpu_count() or threads
        intra = config.get("intra_op_num_threads", -1)
        if intra != -1 and 1 <= intra <= cpu_nums:
            sess_opt.intra_op_num_threads = intra
        inter = config.get("inter_op_num_threads", -1)
        if inter != -1 and 1 <= inter <= cpu_nums:
            sess_opt.inter_op_num_threads = inter
        return sess_opt

    orig_init = OrtInferSession._init_sess_opts
    OrtInferSession._init_sess_opts = staticmethod(_tuned_init_sess_opts)
    try:
        core_mod._engine = RapidOCR(intra_op_num_threads=threads, inter_op_num_threads=1)
    finally:
        OrtInferSession._init_sess_opts = orig_init
    return core_mod._engine


def _deskew_image(im, metadata=None):
    angle = grid_adapter.estimate_deskew_angle(im, max_angle=3.0)
    if metadata is not None:
        metadata["deskew"] = angle if abs(angle) > 0.025 else 0.0
    if abs(angle) > 0.025:
        h, w = im.shape[:2]
        im = cv.warpAffine(im, cv.getRotationMatrix2D((w / 2, h / 2), angle, 1), (w, h), borderValue=(255,) * 3)
    return im


def _parse_at_turn(core_mod, data_bytes, target_turn):
    _ensure_engine(core_mod)
    orig_orient = core_mod.orient

    def fixed_orient(im, metadata=None):
        deskewed = _deskew_image(im, metadata)
        pic = np.ascontiguousarray(np.rot90(deskewed, -target_turn))
        candidate = core_mod.roster_grid(pic)
        if candidate:
            return pic, target_turn, candidate[0], candidate[1]
        xs_c, bands_c = core_mod.grid(pic)
        return pic, target_turn, xs_c, bands_c

    meta_c = {}
    core_mod.orient = fixed_orient
    try:
        im_c, turn_c, xs_c, bands_c, rows_c, notes_c = core_mod.parse(io.BytesIO(data_bytes), metadata=meta_c)
    finally:
        core_mod.orient = orig_orient
    return im_c, turn_c, xs_c, bands_c, rows_c, notes_c, meta_c


source = Path(__file__).with_name("core.py").read_bytes()
digest = hashlib.sha256(source).hexdigest()
if digest != "041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083":
    raise ValueError("M5 version mismatch")

sys.path.insert(0, str(Path(__file__).parent))
import core
import grid_adapter

changes = grid_adapter.attach(core)


def recognize(data, job, forced_turn):
    if len(data) > 12 * 1024 * 1024:
        raise ValueError("too large")
    with Image.open(io.BytesIO(data)) as image:
        w, h = image.size
        if (image.format not in ("JPEG", "PNG") or getattr(image, "n_frames", 1) != 1
                or w*h > 24000000 or min(w, h) < 64 or max(w, h) > 5*min(w, h)):
            raise ValueError("unsupported")
        image.verify()

    changes.clear()
    if forced_turn is not None:
        im, turn, xs, bands, rows, notes, meta = _parse_at_turn(core, data, forced_turn)
        if id(xs) in changes and rows:
            notes = ["竖线重检，请复核列位 " + note for note in notes]
    else:
        meta = {}
        im, turn, xs, bands, rows, notes = core.parse(io.BytesIO(data), metadata=meta)
        if id(xs) in changes and rows:
            notes = ["竖线重检，请复核列位 " + note for note in notes]
        best = (im, turn, xs, bands, rows, notes, meta)
        best_good, best_rank = _evaluate_roster_rows(xs, rows)
        if not best_good:
            for delta in (2, 1, 3):
                cand_turn = (int(turn) + delta) % 4
                cand = _parse_at_turn(core, data, cand_turn)
                c_im, c_turn, c_xs, c_bands, c_rows, c_notes, c_meta = cand
                if id(c_xs) in changes and c_rows:
                    c_notes = ["竖线重检，请复核列位 " + note for note in c_notes]
                    cand = (c_im, c_turn, c_xs, c_bands, c_rows, c_notes, c_meta)
                c_good, c_rank = _evaluate_roster_rows(c_xs, c_rows)
                if c_rank > best_rank:
                    best = cand
                    best_rank = c_rank
                if c_good:
                    break
            im, turn, xs, bands, rows, notes, meta = best
    if not rows:
        raise ValueError("no text")
    result = dict(v=1, job=job, sha=hashlib.sha256(data).hexdigest(),
                  engine=digest, turn=int(turn), angle=float(meta.get("deskew", 0)),
                  width=im.shape[1], height=im.shape[0], xs=list(map(int, xs)),
                  bands=[[int(a), int(b)] for a, b in bands],
                  headings=core.headers(len(xs)-1, xs) if xs else ["文本待核"],
                  rows=rows, warnings=[(note + " " + core.validate(row, xs)).strip()
                                       if xs else note for row, note in zip(rows, notes)])
    return result


MAX_IMAGE_BYTES = 12 * 1024 * 1024
MAX_REQUEST_LINE = 16 * 1024 * 1024 + 4096
MAX_RESULT_BYTES = 2 * 1024 * 1024


def write_frame(result):
    message = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(message) > MAX_RESULT_BYTES:
        raise ValueError("result too large")
    sys.stdout.buffer.write(message + b"\n")
    sys.stdout.buffer.flush()


def serve():
    # No paths, database or identity are accepted. The worker is strictly serial;
    # core's lazy OCR engine is shared but per-image grid/rotation state resets.
    write_frame({"v": 1, "mode": "persistent", "engine": digest})
    while True:
        line = sys.stdin.buffer.readline(MAX_REQUEST_LINE + 1)
        if not line:
            return
        if len(line) > MAX_REQUEST_LINE or not line.endswith(b"\n"):
            raise ValueError("request too large or incomplete")
        request = json.loads(line)
        job = request.get("job")
        request_id = request.get("requestId")
        turn = request.get("turn")
        encoded = request.get("image")
        if (not isinstance(job, str) or not 0 < len(job) <= 128
                or not isinstance(request_id, str) or not 0 < len(request_id) <= 128
                or (turn is not None and (type(turn) is not int or turn not in (0, 1, 2, 3)))
                or not isinstance(encoded, str) or len(encoded) > 16 * 1024 * 1024):
            raise ValueError("invalid request")
        data = base64.b64decode(encoded, validate=True)
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise ValueError("invalid image length")
        result = recognize(data, job, turn)
        result["requestId"] = request_id
        write_frame(result)
        del result
        # Do not keep the previous original/encoded request in the worker loop.
        del data, encoded, request, line


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--serve":
        serve()
    else:
        forced_turn = _parse_forced_turn_arg(sys.argv)
        data = sys.stdin.buffer.read(MAX_IMAGE_BYTES + 1)
        result = recognize(data, sys.argv[1], forced_turn)
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
