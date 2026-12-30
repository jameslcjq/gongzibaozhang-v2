"""Frozen-compatible offline OCR worker; legacy and serial JSON-lines modes."""
import base64
import cv2 as cv
import gc
import hashlib
import io
import json
import math
import numpy as np
import os
from pathlib import Path
import re
import sys
from PIL import Image, ImageOps

EXPECTED_CORE_SHA256 = "041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083"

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


def _parse_cli_flags(argv):
    forced_turn = None
    skip_no_grid = False
    fast_probe = False
    perspective_fallback = False
    for arg in argv[2:]:
        if arg.startswith("--turn="):
            raw = arg.split("=", 1)[1].strip()
            if raw in ("0", "1", "2", "3"):
                forced_turn = int(raw)
            else:
                raise ValueError("invalid turn")
        elif arg == "--skip-no-grid":
            skip_no_grid = True
        elif arg == "--fast-probe":
            fast_probe = True
        elif arg == "--perspective-fallback":
            perspective_fallback = True
    return forced_turn, skip_no_grid, fast_probe, perspective_fallback


_IMAGE_CACHE = {"sha": None, "im": None, "deskewed": None, "angle": 0.0}
_SERVED_REQUESTS = 0


def _resolve_thread_count():
    raw = os.environ.get("PAYROLL_ARCHIVE_OCR_THREADS", "").strip()
    if raw.isdigit():
        val = int(raw)
        if 1 <= val <= 8:
            return val
    return min(4, max(2, (os.cpu_count() or 4) // 2))


def _create_tuned_engine():
    threads = _resolve_thread_count()
    cv.setNumThreads(threads)
    from rapidocr_onnxruntime import RapidOCR
    return RapidOCR(intra_op_num_threads=threads, inter_op_num_threads=1)


def _ensure_engine(core_mod):
    if core_mod._engine is None:
        core_mod._engine = _create_tuned_engine()
    return core_mod._engine


def _hough_deskew_angle(im):
    h, w = im.shape[:2]
    m = cv.resize(im[:, :, 2], (1800, round(h * 1800 / w)))
    seg = cv.HoughLinesP(cv.Canny(m, 60, 160), 1, np.pi / 1800, 90, minLineLength=850, maxLineGap=15)
    angle = 0.0
    if seg is not None and seg.size:
        x, y, u, v = seg.reshape(-1, 4).T
        angle = float(np.median((np.degrees(np.arctan2(v - y, u - x)) + 45) % 90 - 45))
    if abs(angle) > 3:
        angle = 0.0
    return angle if abs(angle) > 0.025 else 0.0


def _deskew_image(im, metadata=None):
    angle = _hough_deskew_angle(im)
    if metadata is not None:
        metadata["deskew"] = angle
    if abs(angle) > 0.025:
        h, w = im.shape[:2]
        im = cv.warpAffine(im, cv.getRotationMatrix2D((w / 2, h / 2), angle, 1), (w, h), borderValue=(255,) * 3)
    return im


def _decode_and_cache_image(data, sha):
    if _IMAGE_CACHE["sha"] == sha and _IMAGE_CACHE["im"] is not None and _IMAGE_CACHE["deskewed"] is not None:
        return _IMAGE_CACHE["im"], _IMAGE_CACHE["deskewed"], _IMAGE_CACHE["angle"]
    with Image.open(io.BytesIO(data)) as image:
        w, h = image.size
        if (
            image.format not in ("JPEG", "PNG")
            or getattr(image, "n_frames", 1) != 1
            or w * h > 24000000
            or min(w, h) < 64
            or max(w, h) > 5 * min(w, h)
        ):
            raise ValueError("unsupported")
        oriented = ImageOps.exif_transpose(image).convert("RGB")
        oriented.thumbnail((3700, 3700))
        im = cv.cvtColor(np.asarray(oriented), cv.COLOR_RGB2BGR)
    angle = _hough_deskew_angle(im)
    deskewed = _warp_deskew(im, angle)
    _IMAGE_CACHE["sha"] = sha
    _IMAGE_CACHE["im"] = im
    _IMAGE_CACHE["deskewed"] = deskewed
    _IMAGE_CACHE["angle"] = angle
    return im, deskewed, _IMAGE_CACHE["angle"]


def _warp_deskew(im, angle):
    if abs(angle) <= 0.025:
        return im
    h, w = im.shape[:2]
    return cv.warpAffine(im, cv.getRotationMatrix2D((w / 2, h / 2), angle, 1), (w, h), borderValue=(255,) * 3)


class _ProbeRejectedError(Exception):
    def __init__(self, reason, width=0, height=0):
        super().__init__(reason)
        self.reason = reason
        self.width = width
        self.height = height


class _ProbeNoGridError(Exception):
    def __init__(self, width=0, height=0):
        super().__init__("no_grid")
        self.width = width
        self.height = height


class _FastNoGridEngine:
    """Downscale full-page text fallback on no-grid/wrong-orientation turns without affecting cell text_rec."""

    def __init__(self, inner, skip_no_grid=False, fast_orientation_probe=False):
        self._inner = inner
        self._skip_no_grid = skip_no_grid
        self._fast_orientation_probe = fast_orientation_probe

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def __call__(self, img, *args, **kwargs):
        if self._skip_no_grid:
            h, w = img.shape[:2] if isinstance(img, np.ndarray) and img.ndim >= 2 else (0, 0)
            raise _ProbeNoGridError(width=int(w), height=int(h))
        if isinstance(img, np.ndarray) and img.ndim >= 2:
            h, w = img.shape[:2]
            m = max(h, w)
            if m > 1400:
                s = 1400.0 / m
                img = cv.resize(img, (max(1, round(w * s)), max(1, round(h * s))))
        return self._inner(img, *args, **kwargs)

    def text_rec(self, cells, *args, **kwargs):
        if self._fast_orientation_probe and isinstance(cells, list) and len(cells) > 24:
            # Sample up to 12 wider non-blank cells from the top rows to quickly reject upside-down tables.
            head = cells[:min(len(cells), 60)]
            ranked = sorted(
                head,
                key=lambda c: (c.shape[1] * c.shape[0]) if isinstance(c, np.ndarray) and c.ndim >= 2 else 0,
                reverse=True,
            )
            samples = [c for c in ranked[:12] if isinstance(c, np.ndarray) and c.size]
            if len(samples) >= 6 and hasattr(self._inner, "text_cls"):
                _, cls_res, _ = self._inner.text_cls(samples)
                upside_down = sum(
                    1 for label, score in (cls_res or [])
                    if "180" in str(label) and float(score) > 0.90
                )
                if upside_down >= math.ceil(len(samples) * 0.75):
                    raise _ProbeRejectedError("cls_180")
        return self._inner.text_rec(cells, *args, **kwargs)


def _parse_at_turn(core_mod, raw_im, deskewed_im, deskew_angle, target_turn, skip_no_grid=False, fast_orientation_probe=False):
    orig_orient = core_mod.orient
    orig_read = core_mod.read
    orig_engine = _ensure_engine(core_mod)

    def fixed_orient(_im, metadata=None):
        if metadata is not None:
            metadata["deskew"] = deskew_angle
        pic = np.ascontiguousarray(np.rot90(deskewed_im, -target_turn))
        candidate = core_mod.roster_grid(pic)
        if candidate:
            xs_c, bands_c = candidate[0], candidate[1]
        else:
            xs_c, bands_c = core_mod.grid(pic)
        # If standard deskew + grid failed or looks suboptimal on a landscape image,
        # retry with border-immune projection-variance deskew + adaptive grid.
        if pic.shape[1] >= pic.shape[0] and (
            grid_adapter.is_suspicious_grid(xs_c, bands_c, pic) or len(xs_c) - 1 < 20
        ):
            alt_angle = grid_adapter.estimate_deskew_angle(raw_im, max_angle=3.0)
            if abs(alt_angle - deskew_angle) > 0.20:
                alt_im = _warp_deskew(raw_im, alt_angle)
                alt_pic = np.ascontiguousarray(np.rot90(alt_im, -target_turn))
                alt_cand = core_mod.roster_grid(alt_pic)
                if alt_cand:
                    alt_xs, alt_bands = alt_cand[0], alt_cand[1]
                else:
                    alt_xs, alt_bands = core_mod.grid(alt_pic)
                if grid_adapter._grid_quality_rank(alt_xs, alt_bands, alt_pic) > grid_adapter._grid_quality_rank(xs_c, bands_c, pic):
                    if metadata is not None:
                        metadata["deskew"] = alt_angle if abs(alt_angle) > 0.025 else 0.0
                    return alt_pic, target_turn, alt_xs, alt_bands
        return pic, target_turn, xs_c, bands_c

    meta_c = {}
    core_mod.read = lambda _src: raw_im
    core_mod.orient = fixed_orient
    core_mod._engine = _FastNoGridEngine(
        orig_engine,
        skip_no_grid=skip_no_grid,
        fast_orientation_probe=fast_orientation_probe,
    )
    try:
        im_c, turn_c, xs_c, bands_c, rows_c, notes_c = core_mod.parse(None, metadata=meta_c)
    finally:
        core_mod.read = orig_read
        core_mod.orient = orig_orient
        core_mod._engine = orig_engine
    return im_c, turn_c, xs_c, bands_c, rows_c, notes_c, meta_c


if getattr(sys, "frozen", False):
    base_dir = Path(sys.executable).resolve().parent
else:
    base_dir = Path(__file__).resolve().parent

core_path = base_dir / "core.py"
source = core_path.read_bytes()
digest = hashlib.sha256(source).hexdigest()
if digest != EXPECTED_CORE_SHA256:
    raise ValueError("M5 core.py SHA-256 mismatch")

sys.path.insert(0, str(base_dir))
import core
import grid_adapter
import document_meta
import perspective_fallback as perspective_fallback_mod


changes = grid_adapter.attach(core)
# Worker never returns metadata["footer"]; skip unused second OCR pass inside core.parse.
core.read_totals = lambda *args, **kwargs: []


def _recognize_perspective_fallback(raw_im, job, sha, forced_turn):
    target_turn = int(forced_turn) if forced_turn is not None else (0 if raw_im.shape[1] >= raw_im.shape[0] else 1)
    oriented = np.ascontiguousarray(np.rot90(raw_im, -target_turn))
    orig_h, orig_w = oriented.shape[:2]

    def _skipped_result(applied=False):
        label = "(透视矫正未通过版式校验)" if applied else "(透视矫正未命中)"
        return dict(
            v=1,
            job=job,
            sha=sha,
            engine=digest,
            turn=int(target_turn),
            angle=0.0,
            width=int(orig_w),
            height=int(orig_h),
            xs=[],
            bands=[],
            headings=["文本待核"],
            document={},
            templateVerified=False,
            suspectedVoidIndices=[],
            mergedNameLinks=[],
            rows=[[label]],
            warnings=[label],
            perspectiveFallbackSkipped=not applied,
            perspectiveCorrected=False,
        )

    warped = perspective_fallback_mod.warp_longline_perspective(oriented)
    if warped is None:
        return _skipped_result(applied=False)

    warped_im, m_total, map_orig_w, map_orig_h = warped
    w_angle = _hough_deskew_angle(warped_im)
    w_deskewed = _warp_deskew(warped_im, w_angle)
    im, _turn, xs, bands, rows, notes, meta = _parse_at_turn(
        core, warped_im, w_deskewed, w_angle, 0,
        skip_no_grid=False,
        fast_orientation_probe=False,
    )
    if not rows or not bands or not xs:
        return _skipped_result(applied=True)
    if id(xs) in changes and rows:
        notes = ["竖线重检，请复核列位 " + note for note in notes]

    headings = core.headers(len(xs) - 1, xs) if xs else ["文本待核"]
    warnings = [(note + " " + core.validate(row, xs)).strip() if xs else note for row, note in zip(rows, notes)]
    is_plausible, rank = _evaluate_roster_rows(xs, rows)
    if rank[3] == 0 and rank[2] < 4:
        return _skipped_result(applied=True)

    document, headings, verified, strike, merged_links = document_meta.analyze_document(
        core._engine, im, xs, bands, rows, warnings, headings, allow_heavy_retry=bool(is_plausible)
    )
    if not verified or any(re.fullmatch(r"列\d+", str(h)) for h in headings):
        return _skipped_result(applied=True)

    final_angle = float(meta.get("deskew", w_angle))
    m_final = perspective_fallback_mod.compose_deskew_homography(
        m_total, warped_im.shape[1], warped_im.shape[0], final_angle
    )
    mapped = perspective_fallback_mod.map_layout_to_original(
        xs, bands, map_orig_w, map_orig_h, m_final, im.shape[1], im.shape[0]
    )
    if mapped is None:
        return _skipped_result(applied=True)
    orig_xs, orig_bands, row_quads, inv_matrix = mapped
    warnings = [("透视矫正重识，请复核 " + w).strip() for w in warnings]
    return dict(
        v=1,
        job=job,
        sha=sha,
        engine=digest,
        turn=int(target_turn),
        angle=0.0,
        width=int(map_orig_w),
        height=int(map_orig_h),
        xs=list(map(int, orig_xs)),
        bands=[[int(a), int(b)] for a, b in orig_bands],
        rowQuads=row_quads,
        perspectiveInvMatrix=inv_matrix,
        headings=headings,
        document=document,
        templateVerified=True,
        suspectedVoidIndices=strike,
        mergedNameLinks=merged_links,
        rows=rows,
        warnings=warnings,
        perspectiveFallbackSkipped=False,
        perspectiveCorrected=True,
    )


def recognize(data, job, forced_turn, skip_no_grid=False, fast_orientation_probe=False, perspective_fallback=False):
    changes.clear()
    if len(data) > 12 * 1024 * 1024:
        raise ValueError("too large")
    sha = hashlib.sha256(data).hexdigest()
    raw_im, deskewed_im, deskew_angle = _decode_and_cache_image(data, sha)
    if perspective_fallback:
        return _recognize_perspective_fallback(raw_im, job, sha, forced_turn)

    if forced_turn is not None:
        try:
            im, turn, xs, bands, rows, notes, meta = _parse_at_turn(
                core, raw_im, deskewed_im, deskew_angle, forced_turn,
                skip_no_grid=skip_no_grid,
                fast_orientation_probe=fast_orientation_probe,
            )
        except _ProbeNoGridError as exc:
            h_cur, w_cur = (exc.height, exc.width) if exc.width > 0 and exc.height > 0 else deskewed_im.shape[:2]
            return dict(
                v=1, job=job, sha=sha, engine=digest, turn=int(forced_turn), angle=float(deskew_angle),
                width=int(w_cur), height=int(h_cur), xs=[], bands=[], headings=["文本待核"],
                document={}, templateVerified=False, suspectedVoidIndices=[], mergedNameLinks=[],
                rows=[["(无网格快筛跳过)"]], warnings=["无网格快筛跳过"], skippedNoGrid=True,
            )
        except _ProbeRejectedError:
            rot_h, rot_w = (deskewed_im.shape[1], deskewed_im.shape[0]) if forced_turn in (1, 3) else deskewed_im.shape[:2]
            return dict(
                v=1, job=job, sha=sha, engine=digest, turn=int(forced_turn), angle=float(deskew_angle),
                width=int(rot_w), height=int(rot_h), xs=[], bands=[], headings=["文本待核"],
                document={}, templateVerified=False, suspectedVoidIndices=[], mergedNameLinks=[],
                rows=[["(方向快筛跳过)"]], warnings=["方向快筛跳过"], fastRejectedOrientation=True,
            )
        if id(xs) in changes and rows:
            notes = ["竖线重检，请复核列位 " + note for note in notes]
    else:
        meta = {}
        _ensure_engine(core)
        orig_read = core.read
        orig_orient = core.orient

        def _cached_orient(_im, metadata=None):
            if metadata is not None:
                metadata["deskew"] = deskew_angle
            h, w = deskewed_im.shape[:2]
            for k in ([0, 2] if w > h else [1, 3]):
                pic = np.ascontiguousarray(np.rot90(deskewed_im, -k))
                candidate = core.roster_grid(pic)
                if candidate:
                    return pic, k, candidate[0], candidate[1]
            opts = []
            for k in range(4):
                pic = np.ascontiguousarray(np.rot90(deskewed_im, -k))
                xs_o, rows_o = core.grid(pic)
                score = min(8, len(rows_o))
                if rows_o:
                    a, b = rows_o[0]
                    score += 5 * (a > pic.shape[0] * .33) + 6 * (xs_o[1] - xs_o[0] < xs_o[3] - xs_o[2])
                opts.append((score, k, xs_o, rows_o))
            _, k, xs_o, rows_o = max(opts, key=lambda t: t[0])
            return np.ascontiguousarray(np.rot90(deskewed_im, -k)), k, xs_o, rows_o

        core.read = lambda _src: raw_im
        core.orient = _cached_orient
        try:
            im, turn, xs, bands, rows, notes = core.parse(None, metadata=meta)
        finally:
            core.read = orig_read
            core.orient = orig_orient
        if id(xs) in changes and rows:
            notes = ["竖线重检，请复核列位 " + note for note in notes]
        best = (im, turn, xs, bands, rows, notes, meta)
        best_good, best_rank = _evaluate_roster_rows(xs, rows)
        if not best_good:
            for delta in (2, 1, 3):
                cand_turn = (int(turn) + delta) % 4
                cand = _parse_at_turn(core, raw_im, deskewed_im, deskew_angle, cand_turn)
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

    headings = core.headers(len(xs) - 1, xs) if xs else ["文本待核"]
    warnings = [(note + " " + core.validate(row, xs)).strip() if xs else note for row,note in zip(rows,notes)]
    if forced_turn is not None and not bands:
        document, verified, strike, merged_links = {}, False, [], []
    else:
        allow_heavy_retry = True
        skip_meta = False
        if forced_turn is not None:
            is_plausible_turn, rank = _evaluate_roster_rows(xs, rows)
            allow_heavy_retry = bool(is_plausible_turn)
            # rank = (1, has_grid, score, named_rows, len(rows))
            if rank[3] == 0 and rank[2] < 4:
                skip_meta = True
        if skip_meta:
            document, verified, strike, merged_links = {}, False, [], []
        else:
            document, headings, verified, strike, merged_links = document_meta.analyze_document(
                core._engine, im, xs, bands, rows, warnings, headings, allow_heavy_retry=allow_heavy_retry
            )
    result = dict(
        v=1,
        job=job,
        sha=sha,
        engine=digest,
        turn=int(turn),
        angle=float(meta.get("deskew", 0)),
        width=im.shape[1],
        height=im.shape[0],
        xs=list(map(int, xs)),
        bands=[[int(a), int(b)] for a, b in bands],
        headings=headings,
        document=document,
        templateVerified=verified,
        suspectedVoidIndices=strike,
        mergedNameLinks=merged_links,
        rows=rows,
        warnings=warnings,
    )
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
        skip_no_grid = bool(request.get("skipNoGridFallback", False))
        fast_probe = bool(request.get("fastOrientationProbe", False))
        perspective_fallback = bool(request.get("perspectiveFallback", False))
        if (not isinstance(job, str) or not 0 < len(job) <= 128
                or not isinstance(request_id, str) or not 0 < len(request_id) <= 128
                or (turn is not None and (type(turn) is not int or turn not in (0, 1, 2, 3)))
                or not isinstance(encoded, str) or len(encoded) > 16 * 1024 * 1024):
            raise ValueError("invalid request")
        data = base64.b64decode(encoded, validate=True)
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise ValueError("invalid image length")
        result = recognize(
            data, job, turn,
            skip_no_grid=skip_no_grid,
            fast_orientation_probe=fast_probe,
            perspective_fallback=perspective_fallback,
        )
        result["requestId"] = request_id
        write_frame(result)
        del result
        # Do not keep the previous original/encoded request in the worker loop.
        del data, encoded, request, line
        global _SERVED_REQUESTS
        _SERVED_REQUESTS += 1
        if _SERVED_REQUESTS % 50 == 0:
            gc.collect()


def serve_legacy_stream():
    # Keep compatibility with the prior packaged stream client. New host
    # negotiates jsonl-v1 and validates the executable marker before use.
    while True:
        header = sys.stdin.buffer.readline(128)
        if not header:
            return
        if not header.endswith(b"\n"):
            raise ValueError("invalid stream frame")
        job, turn, length = header.decode("ascii").split()
        size = int(length)
        if not 0 < size <= MAX_IMAGE_BYTES or turn not in ("0", "1", "2", "3"):
            raise ValueError("invalid stream frame")
        data = sys.stdin.buffer.read(size)
        if len(data) != size:
            return
        try:
            write_frame(recognize(data, job, int(turn)))
        except Exception:
            write_frame({"error": "recognition failed"})


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--serve":
        serve()
    elif len(sys.argv) == 2 and sys.argv[1] == "--stream":
        serve_legacy_stream()
    else:
        forced_turn, skip_no_grid, fast_probe, perspective_fallback = _parse_cli_flags(sys.argv)
        data = sys.stdin.buffer.read(MAX_IMAGE_BYTES + 1)
        result = recognize(
            data, sys.argv[1], forced_turn,
            skip_no_grid=skip_no_grid,
            fast_orientation_probe=fast_probe,
            perspective_fallback=perspective_fallback,
        )
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
