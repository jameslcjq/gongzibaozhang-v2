"""Conservative adapters for M5 fallback grids and noisy cell crops."""
import cv2 as cv
import numpy as np


def refine_grid(image, xs, bands, lines):
    # Keep supported layouts, ambiguous scans and non-tabular output untouched.
    if len(xs) <= 28 or len(bands) < 4:
        return xs, bands
    mask = image[bands[0][0]:bands[-1][1], :, 2] < 155
    coverage = mask.mean(axis=0)
    strong = lines(coverage > .90)
    if len(strong) not in (25, 26, 27, 28):
        return xs, bands
    if abs(strong[0]-xs[0]) > 2 or abs(strong[-1]-xs[-1]) > 2:
        return xs, bands
    if any(min(abs(x-s) for x in xs) > 2 for s in strong):
        return xs, bands
    if min(np.diff(strong)) < .01*image.shape[1]:
        return xs, bands
    # A broken ruling may be a real column. Never discard a near-continuous line.
    for x in xs:
        if min(abs(x-s) for s in strong) > 2 and coverage[max(0,x-2):x+3].max() > .60:
            return xs, bands
    return strong, bands


def _binarize_thin_lines(gray, thresh=9):
    h, w = gray.shape
    k = max(31, (min(h, w) // 35) | 1)
    bg = cv.blur(gray, (k, k))
    diff = bg.astype(np.int16) - gray.astype(np.int16)
    return ((diff > thresh) & (bg >= 45)).astype(np.uint8) * 255


def _find_profile_peaks(prof, thr, min_gap):
    ids = np.flatnonzero(prof > thr)
    if not len(ids):
        return []
    groups = np.split(ids, np.flatnonzero(np.diff(ids) > min_gap) + 1)
    return [int(round(np.average(g, weights=prof[g]))) for g in groups if len(g)]


def estimate_deskew_angle(image, max_angle=3.0):
    """Fast projection-variance deskew resistant to dark paper and black desk margins."""
    if image is None or getattr(image, 'ndim', 0) < 2:
        return 0.0
    gray = image[:, :, 2] if image.ndim == 3 else image
    h, w = gray.shape
    if min(h, w) < 64:
        return 0.0
    # Work on landscape orientation for horizontal ruling variance
    rotated_for_est = False
    if h > w:
        gray = np.ascontiguousarray(np.rot90(gray, -1))
        h, w = gray.shape
        rotated_for_est = True
    scale = min(1.0, 900.0 / max(w, h))
    m = cv.resize(gray, (round(w * scale), round(h * scale))) if scale < 1.0 else gray
    mh, mw = m.shape
    thin = _binarize_thin_lines(m, 11)
    my, mx = max(2, int(mh * 0.04)), max(2, int(mw * 0.04))
    thin[:my, :] = 0
    thin[mh - my:, :] = 0
    thin[:, :mx] = 0
    thin[:, mw - mx:] = 0
    h_hint = cv.morphologyEx(thin, cv.MORPH_OPEN, np.ones((1, 11), np.uint8))
    src = h_hint if int(h_hint.sum()) > 255 * 200 else thin
    if int(src.sum()) < 255 * 40:
        return 0.0
    c_scale = min(1.0, 500.0 / max(mw, mh))
    c_src = cv.resize(src, (round(mw * c_scale), round(mh * c_scale)), interpolation=cv.INTER_AREA) if c_scale < 1.0 else src

    def score_angle(img, ang):
        ih, iw = img.shape
        rot = cv.warpAffine(img, cv.getRotationMatrix2D((iw / 2, ih / 2), ang, 1.0), (iw, ih), flags=cv.INTER_LINEAR)
        return float(np.var(rot.mean(axis=1)))

    coarse = np.linspace(-max_angle, max_angle, max(13, int(round(max_angle * 6)) + 1))
    best_a = float(max(coarse, key=lambda a: score_angle(c_src, float(a))))
    lo = max(-max_angle, best_a - 0.5)
    hi = min(max_angle, best_a + 0.5)
    fine = np.linspace(lo, hi, 13)
    best_a = float(max(fine, key=lambda a: score_angle(src, float(a))))
    # A 90-degree rotation preserves signed image rotation direction in cv.warpAffine.
    _ = rotated_for_est
    return best_a if abs(best_a) > 0.025 else 0.0


def is_healthy_grid(xs, bands, image):
    if not xs or not bands or image is None:
        return False
    w = image.shape[1]
    cols = len(xs) - 1
    return 10 <= cols <= 28 and len(bands) >= 4 and (xs[-1] - xs[0]) >= w * 0.40


def _bands_contiguous(bands):
    if len(bands) < 2:
        return True
    med_h = float(np.median([b - a for a, b in bands]))
    max_gap = max(b2[0] - b1[1] for b1, b2 in zip(bands, bands[1:]))
    return max_gap <= max(6.0, med_h * 0.45)


def is_suspicious_grid(xs, bands, image):
    """Detect partial/edge-bleed grids that pass basic bounds yet lose real rows or columns."""
    if not is_healthy_grid(xs, bands, image):
        return True
    w = image.shape[1]
    edge_tol = max(2, int(w * 0.002))
    if xs[0] <= edge_tol or xs[-1] >= w - 1 - edge_tol:
        return True
    if not _bands_contiguous(bands):
        return True
    if len(bands) < 8:
        return True
    return False


def prune_phantom_verticals(image, xs, bands):
    """Remove interior vertical splits caused by stacked character strokes (e.g. '级'/'4')
    while preserving every continuous table ruling (lighting-gradient immune)."""
    if image is None or getattr(image, 'ndim', 0) < 2 or len(xs) < 16 or len(bands) < 2:
        return xs
    gray = image[:, :, 2] if image.ndim == 3 else image
    H, W = gray.shape
    top = max(0, int(bands[0][0]))
    bot = min(H, int(bands[-1][1]))
    if bot - top < 40:
        return xs
    x0 = max(0, int(xs[0]))
    x1 = min(W, int(xs[-1]))
    if x1 - x0 < 80:
        return xs

    def _local_thr(xi):
        loc = gray[top:bot, max(0, xi - 24):min(W, xi + 25)]
        if not loc.size:
            return 140
        lbg = float(np.percentile(loc, 85))
        return int(min(185, max(55, round(lbg - 30.0))))

    full_cov = []
    thrs = []
    for x in xs:
        xi = int(x)
        t = _local_thr(xi)
        thrs.append(t)
        strip = gray[top:bot, max(0, xi - 4):min(W, xi + 5)] < t
        full_cov.append(float(strip.any(axis=1).mean()) if strip.size else 0.0)
    if len(full_cov) <= 2:
        return xs
    med_cov = float(np.median(full_cov[1:-1]))
    # Only prune on crisp tables whose real rulings are highly continuous (>= 85%).
    if med_cov < 0.85:
        return xs

    seam_ys = []
    top4_seam_ys = []
    for idx, (a, b) in enumerate(bands):
        ai, bi = max(0, int(a)), min(H, int(b))
        rh = bi - ai
        if rh < 16:
            continue
        m = max(5, int(round(rh * 0.18)))
        ys_band = list(range(ai + 3, min(bi, ai + m + 1))) + list(range(max(ai, bi - m), max(ai, bi - 2)))
        seam_ys.extend(ys_band)
        if idx < 4:
            top4_seam_ys.extend(ys_band)
    if not seam_ys:
        return xs
    seam_arr = np.asarray(sorted(set(seam_ys)), dtype=np.intp)
    top4_arr = np.asarray(sorted(set(top4_seam_ys)), dtype=np.intp) if top4_seam_ys else seam_arr

    kept = [xs[0]]
    for i in range(1, len(xs) - 1):
        if full_cov[i] < 0.45:
            xi = int(xs[i])
            t = thrs[i]
            lo, hi = max(0, xi - 4), min(W, xi + 5)
            s_cov = float((gray[seam_arr, lo:hi] < t).any(axis=1).mean())
            t4_cov = float((gray[top4_arr, lo:hi] < t).any(axis=1).mean())
            if s_cov < 0.20 and t4_cov < 0.25:
                continue
        kept.append(xs[i])
    kept.append(xs[-1])
    return kept if len(kept) >= 5 else xs


def trim_outer_edge_bleed(image, xs, bands):
    """Drop bogus outer edge columns stuck at x<=3 or x>=W-4 when the inner neighbor is
    already a solid vertical table border and no horizontal row rulings span the margin."""
    if image is None or getattr(image, 'ndim', 0) < 2 or len(xs) < 12 or len(bands) < 2:
        return xs
    gray = image[:, :, 2] if image.ndim == 3 else image
    H, W = gray.shape
    top = max(0, int(bands[0][0]))
    bot = min(H, int(bands[-1][1]))
    if bot - top < 40:
        return xs
    row_ys = sorted({max(0, min(H - 1, int(y))) for a, b in bands for y in (a, b)})
    if len(row_ys) < 3:
        return xs

    def _has_solid_v(xi):
        loc = gray[top:bot, max(0, xi - 20):min(W, xi + 21)]
        if not loc.size:
            return False
        t = int(min(180, max(55, round(float(np.percentile(loc, 85)) - 35.0))))
        strip = gray[top:bot, max(0, xi - 4):min(W, xi + 5)] < t
        return bool(strip.size and float(strip.any(axis=1).mean()) >= 0.60)

    def _is_bogus_margin(x_lo, x_hi):
        a = max(0, int(x_lo) + 8)
        b = min(W, int(x_hi) - 8)
        if b - a < 10:
            return False
        roi = gray[top:bot, a:b]
        if not roi.size:
            return False
        # Only trim solid dark/black desk/scanner margin (never white/gray paper columns).
        return float(np.percentile(roi, 85)) < 85.0

    out = list(xs)
    if len(out) >= 12 and out[-1] >= W - 4 and _has_solid_v(out[-2]):
        if _is_bogus_margin(out[-2], out[-1]):
            out = out[:-1]
    if len(out) >= 12 and out[0] <= 3 and _has_solid_v(out[1]):
        if _is_bogus_margin(out[0], out[1]):
            out = out[1:]
    return out if len(out) >= 5 else xs


def refine_outer_right_border(image, xs, bands):
    """Expand xs[-1] only when no solid right vertical border sits at xs[-1] and
    row-interior digit strokes touch or extend past xs[-1]."""
    if image is None or getattr(image, 'ndim', 0) < 2 or len(xs) < 6 or len(bands) < 1:
        return xs
    gray = image[:, :, 2] if image.ndim == 3 else image
    H, W = gray.shape
    xr = int(xs[-1])
    xl = int(xs[-2])
    if xr >= W - 2 or xr <= xl:
        return xs
    top = max(0, int(bands[0][0]))
    bot = min(H, int(bands[-1][1]))
    if bot - top < 20:
        return xs
    col_roi = gray[top:bot, max(0, xl):min(W, xr)]
    if not col_roi.size:
        return xs
    bg = float(np.percentile(col_roi, 85))
    thr = int(min(175, max(55, round(bg - 48.0))))
    # Gate 1: If a solid vertical ruling already exists at xs[-1], keep it strictly untouched.
    right_strip = gray[top:bot, max(0, xr - 3):min(W, xr + 4)] < thr
    if right_strip.size and float(right_strip.any(axis=1).mean()) >= 0.55:
        return xs

    col_w = xr - xl
    tw = xr - int(xs[0])
    max_expand = min(W - xr, max(36, int(round(col_w * 0.45)), int(round(tw * 0.025))))
    if max_expand <= 4:
        return xs

    search_end = min(W, xr + max_expand)
    outer_ruling = None
    for dx in range(4, max_expand):
        x = xr + dx
        if x >= W:
            break
        r_strip = gray[top:bot, max(0, x - 2):min(W, x + 3)] < thr
        if r_strip.size and float(r_strip.any(axis=1).mean()) >= 0.55:
            outer_ruling = x
            search_end = x
            break
        if float(np.percentile(gray[top:bot, x], 60)) < max(40.0, bg - 80.0):
            search_end = max(xr, x - 2)
            break
    if search_end <= xr + 2:
        return xs

    gap_limit = max(8, int(round(col_w * 0.14)))
    best_x = xr
    for a, b in bands:
        ai, bi = max(0, int(a)), min(H, int(b))
        rh = bi - ai
        if rh < 14:
            continue
        pad_y = max(3, int(round(rh * 0.16)))
        ya, yb = ai + pad_y, bi - pad_y
        if yb - ya < 6:
            continue
        min_h = max(4, int(round(rh * 0.16)))
        max_h = max(min_h + 2, int(round(rh * 0.85)))
        probe_lo = max(xl + 2, xr - 8)
        probe_hi = min(search_end, xr + 8)
        if probe_hi <= probe_lo:
            continue
        if not (gray[ya:yb, probe_lo:probe_hi] < thr).any():
            continue
        gap = 0
        row_max_x = xr
        for x in range(xr, search_end):
            ys_dark = np.flatnonzero(gray[ya:yb, x] < thr)
            if len(ys_dark):
                span_y = int(ys_dark[-1] - ys_dark[0] + 1)
                if min_h <= span_y <= max_h:
                    row_max_x = x
                    gap = 0
                    continue
            gap += 1
            if gap > gap_limit:
                break
        if row_max_x > best_x:
            best_x = row_max_x

    if best_x <= xr:
        return xs
    if outer_ruling is not None and outer_ruling >= best_x + 2:
        new_right = outer_ruling
    else:
        pad = max(8, min(14, int(round(col_w * 0.10))))
        new_right = min(search_end, best_x + pad)
    if new_right <= xr:
        return xs
    return list(xs[:-1]) + [int(new_right)]


def adaptive_grid(image):
    """Background-invariant morphological table grid fallback for dark or phone-photographed rosters."""
    if image is None or getattr(image, 'ndim', 0) < 2:
        return [], []
    gray = image[:, :, 2] if image.ndim == 3 else image
    H, W = gray.shape
    if W < H or min(H, W) < 120:
        return [], []
    scale = min(1.0, 1800.0 / max(W, H))
    m = cv.resize(gray, (round(W * scale), round(H * scale))) if scale < 1.0 else gray
    h, w = m.shape
    thin = _binarize_thin_lines(m, 9)
    # Suppress dark desk/scanner borders without ever clipping tight bright-paper scans.
    paper_bg = float(np.percentile(m, 85))
    dark_edge_thr = min(155.0, paper_bg - 35.0)
    by, bx = max(2, int(h * 0.015)), max(2, int(w * 0.015))
    thin[:2, :] = 0
    thin[h - 2:, :] = 0
    thin[:, :2] = 0
    thin[:, w - 2:] = 0
    if float(np.percentile(m[:by, :], 15)) < dark_edge_thr:
        thin[:by, :] = 0
    if float(np.percentile(m[h - by:, :], 15)) < dark_edge_thr:
        thin[h - by:, :] = 0
    if float(np.percentile(m[:, :bx], 15)) < dark_edge_thr:
        thin[:, :bx] = 0
    if float(np.percentile(m[:, w - bx:], 15)) < dark_edge_thr:
        thin[:, w - bx:] = 0

    h_pre = cv.dilate(thin, np.ones((3, 1), np.uint8))
    v_pre = cv.dilate(thin, np.ones((1, 3), np.uint8))
    hk = cv.getStructuringElement(cv.MORPH_RECT, (max(35, w // 28), 1))
    vk = cv.getStructuringElement(cv.MORPH_RECT, (1, max(16, h // 38)))
    hlines = cv.morphologyEx(h_pre, cv.MORPH_OPEN, hk)
    vlines = cv.morphologyEx(v_pre, cv.MORPH_OPEN, vk)

    hx_cov = (hlines > 0).mean(axis=0)
    active_x = np.flatnonzero(hx_cov > 0.025)
    if len(active_x) < w * 0.35:
        return [], []
    splits = np.split(active_x, np.flatnonzero(np.diff(active_x) > max(20, w // 40)) + 1)
    main_x = max(splits, key=len)
    tx0, tx1 = int(main_x[0]), int(main_x[-1])
    tw = tx1 - tx0
    if tw < w * 0.35:
        return [], []

    min_gap = max(4, round(tw * 0.004))
    h_prof = (hlines[:, tx0:tx1] > 0).mean(axis=1)
    ys = _find_profile_peaks(h_prof, 0.28, min_gap)
    if len(ys) < 6:
        ys = _find_profile_peaks(h_prof, 0.16, min_gap)
    if len(ys) < 4:
        return [], []

    raw_bands = [(a, b) for a, b in zip(ys, ys[1:]) if 0.011 * tw < b - a < 0.048 * tw]
    if len(raw_bands) < 3:
        return [], []
    med_h = float(np.median([b - a for a, b in raw_bands]))
    good_bands = [(a, b) for a, b in raw_bands if 0.68 * med_h <= (b - a) <= 1.38 * med_h]
    if len(good_bands) < 3:
        return [], []

    # Keep the longest contiguous data-row cluster (excludes header banner above leaf headings).
    clusters = [[good_bands[0]]]
    for band in good_bands[1:]:
        prev_b = clusters[-1][-1][1]
        gap = band[0] - prev_b
        if gap <= 3:
            clusters[-1].append(band)
        elif 0.70 * med_h <= gap <= 1.35 * med_h:
            clusters[-1].append((prev_b, band[0]))
            clusters[-1].append(band)
        else:
            clusters.append([band])
    bands = max(clusters, key=lambda c: (len(c), c[0][0]))
    if len(bands) < 3:
        return [], []

    # Refine outer left/right table borders from the actual data-row horizontal rulings.
    row_ys = sorted({y for a, b in bands for y in (a, b)})
    row_strip_hits = np.zeros(w, dtype=np.float32)
    for ry in row_ys:
        y0, y1 = max(0, ry - 2), min(h, ry + 3)
        row_strip_hits += (hlines[y0:y1, :] > 0).any(axis=0).astype(np.float32)
    row_strip_cov = row_strip_hits / max(1, len(row_ys))
    table_hits = np.flatnonzero(row_strip_cov[tx0:tx1 + 1] > 0.40) + tx0
    if len(table_hits) < tw * 0.60:
        table_hits = np.flatnonzero(row_strip_cov[tx0:tx1 + 1] > 0.25) + tx0
    if len(table_hits) >= w * 0.35:
        tx0, tx1 = int(table_hits[0]), int(table_hits[-1])
        tw = tx1 - tx0

    top, bot = bands[0][0], bands[-1][1]
    v_band = cv.dilate(vlines[top:bot, :], np.ones((1, 5), np.uint8))
    v_prof = (v_band > 0).mean(axis=0)
    xs = _find_profile_peaks(v_prof, 0.26, min_gap)
    if len(xs) < 12:
        xs = _find_profile_peaks(v_prof, 0.18, min_gap)
    # Keep interior verticals strictly inside [tx0, tx1]; outer borders come from data rulings.
    xs = [x for x in xs if tx0 <= x <= tx1]
    merged_xs = []
    for x in xs:
        if merged_xs and x - merged_xs[-1] < tw * 0.009:
            if v_prof[x] > v_prof[merged_xs[-1]]:
                merged_xs[-1] = x
        else:
            merged_xs.append(x)
    xs = merged_xs
    if len(xs) < 4:
        return [], []
    if xs[0] - tx0 > tw * 0.012:
        xs.insert(0, tx0)
    if tx1 - xs[-1] > tw * 0.012:
        xs.append(tx1)

    xs_orig = sorted({min(W, max(0, int(round(x / scale)))) for x in xs})
    bands_orig = []
    for a, b in bands:
        oa = min(H - 1, max(0, int(round(a / scale))))
        ob = min(H, max(oa + 1, int(round(b / scale))))
        bands_orig.append((oa, ob))
    if len(xs_orig) < 5 or len(bands_orig) < 3:
        return [], []
    return xs_orig, bands_orig


def _normalize_cell_bg(c, bg, ink=0.0):
    if bg < 215.0 and bg > 20.0:
        # Stretch low-contrast gray phone-photo cells to crisp dark-on-white so 255 border never forms a gray box.
        span = bg - ink
        if span < 110.0 and span >= 20.0:
            lo = max(0.0, ink - 10.0)
            hi = max(lo + 20.0, bg - 2.0)
            return np.clip((c.astype(np.float32) - lo) * (255.0 / (hi - lo)), 0, 255).astype(np.uint8)
        gain = min(2.2, 248.0 / bg)
        return np.clip(c.astype(np.float32) * gain, 0, 255).astype(np.uint8)
    return c


def _cell_threshold(cut, high_floor, high_cap):
    bg = float(np.percentile(cut, 85))
    ink = float(np.percentile(cut, 2))
    if bg >= 215.0:
        thr = int(min(high_cap, max(high_floor, round(bg - 65.0))))
        return bg, ink, thr
    # Smooth contrast-adaptive threshold for gray/dark phone photos:
    # scales with observed ink-to-paper contrast so faint gray strokes survive while darker noise is rejected.
    delta = max(26.0, min(65.0, (bg - ink) * 0.46))
    thr = int(min(bg - 24.0, max(45.0, round(bg - delta))))
    return bg, ink, thr


def clean_cell(roi):
    if roi is None or getattr(roi, 'ndim', 0) != 2:
        return None
    h, w = roi.shape
    if h <= 12 or w <= 10:
        return None
    if h >= 56 and w >= 42:
        pad_y, pad_l, pad_r = 6, 8, 2
    else:
        pad_y = min(6, max(2, int(round(h * 0.08))))
        pad_l = min(8, max(2, min(int(round(h * 0.08)), w // 7)))
        pad_r = min(2, max(1, w // 16))
    cut = roi[pad_y:h - pad_y, pad_l:w - pad_r].copy()
    if not cut.size:
        return None
    ch, cw = cut.shape

    # Adaptive threshold relative to local cell background to handle faded or dark scans.
    bg, ink, thr = _cell_threshold(cut, 95, 148)

    # Strip residual table ruling lines along cell edges or spanning almost the entire cell.
    dark = cut < thr
    col_cov = dark.mean(0)
    row_cov = dark.mean(1)
    cut[:, col_cov > 0.85] = 255
    cut[row_cov > 0.86, :] = 255
    edge_x = min(4, cw // 4)
    edge_y = min(3, ch // 4)
    if edge_x > 0:
        for col_idx in list(range(edge_x)) + list(range(cw - edge_x, cw)):
            if col_cov[col_idx] > 0.72:
                cut[:, col_idx] = 255
    if edge_y > 0:
        for row_idx in list(range(edge_y)) + list(range(ch - edge_y, ch)):
            if row_cov[row_idx] > 0.72:
                cut[row_idx, :] = 255

    mask = (cut < thr).astype('uint8')
    _, labels, s, _ = cv.connectedComponentsWithStats(mask)
    if len(s) <= 1:
        return None
    x, y, a, b, area = s.T

    area_scale = 1.0 if h >= 56 else max(0.35, (h / 56.0) ** 2)
    min_area = max(5, int(round(14 * area_scale)))
    # Reject thin vertical ruling fragments near cell borders or full-height slivers,
    # while keeping narrow interior digits such as "1".
    edge_sliver = (a <= 3) & ((x <= 2) | (x + a >= cw - 2) | (b >= ch * 0.82))
    in_band = (b < 0.82 * h) & (a < 0.91 * w) & (y + b > h * 0.18) & (y < h * 0.72)
    ok = (area >= min_area) & (~edge_sliver) & in_band
    ok[0] = False

    if not ok.any():
        dash = (area >= max(4, int(round(7 * area_scale)))) & (a >= 5) & (b < 7) & in_band
        dash[0] = False
        return '--' if dash.any() else None

    tall = ok & (b > h * 0.17)
    if not tall.any():
        return '--' if max(a[ok]) >= 5 and max(b[ok]) < 7 else None

    left, right = int(x[tall].min()), int((x + a)[tall].max())
    top, bot = int(y[tall].min()), int((y + b)[tall].max())
    box_h = max(1, bot - top)

    valid = ok & (x + a >= left - 6) & (x <= right + 6) & (y + b >= top - 4) & (y <= bot + 4)

    # Preserve decimal points "." near baseline and leading minus signs "-" next to digits.
    dot = (
        (area >= 3) & (area <= 24) & (a <= 7) & (b <= 7)
        & (x >= left) & (x + a <= right + 2)
        & (y >= top + int(box_h * 0.55)) & (y + b <= bot + 4)
    )
    minus = (
        (area >= 4) & (a >= 4) & (a <= 20) & (b <= 6)
        & (x + a >= left - 12) & (x + a <= left + 2)
        & (y >= top + int(box_h * 0.25)) & (y + b <= bot - int(box_h * 0.15))
    )
    dot[0] = False
    minus[0] = False
    valid = valid | dot | minus

    cut[(mask > 0) & ~valid[labels]] = 255
    c = cut[int(y[valid].min()):int((y + b)[valid].max()), int(x[valid].min()):int((x + a)[valid].max())]
    if not c.size:
        return None
    c = _normalize_cell_bg(c, bg, ink)
    return cv.cvtColor(cv.copyMakeBorder(c, 3, 3, 5, 5, cv.BORDER_CONSTANT, value=255), cv.COLOR_GRAY2BGR)


def crop_cell(roi):
    if roi is None or getattr(roi, 'ndim', 0) != 2:
        return None
    h, w = roi.shape
    if h <= 12 or w <= 10:
        return None
    if h >= 56 and w >= 42:
        pad_y, pad_l, pad_r = 6, 8, 7
    else:
        # Low-resolution phone photos (~1700-1920px wide, h=34-48px) have tight right margins
        # on right-aligned amounts; keep right trim conservative so trailing digits are never clipped.
        pad_y = min(6, max(2, int(round(h * 0.08))))
        pad_l = min(8, max(2, min(int(round(h * 0.08)), w // 7)))
        pad_r = min(4, max(1, min(int(round(h * 0.05)), w // 12)))
    cut = roi[pad_y:h - pad_y, pad_l:w - pad_r].copy()
    if not cut.size:
        return None
    ch, cw = cut.shape

    bg, ink, thr = _cell_threshold(cut, 100, 155)

    dark = cut < thr
    col_cov = dark.mean(0)
    row_cov = dark.mean(1)
    cut[:, col_cov > 0.84] = 255
    cut[row_cov > 0.86, :] = 255
    edge_x = min(3, cw // 4)
    edge_y = min(2, ch // 4)
    if edge_x > 0:
        for col_idx in list(range(edge_x)) + list(range(cw - edge_x, cw)):
            if col_cov[col_idx] > 0.78:
                cut[:, col_idx] = 255
    if edge_y > 0:
        for row_idx in list(range(edge_y)) + list(range(ch - edge_y, ch)):
            if row_cov[row_idx] > 0.78:
                cut[row_idx, :] = 255

    mask = (cut < thr).astype('uint8')
    _, labels, stats, _ = cv.connectedComponentsWithStats(mask)
    if len(stats) <= 1:
        return None
    area_scale = 1.0 if h >= 56 else max(0.35, (h / 56.0) ** 2)
    min_comp = max(5, int(round(13 * area_scale)))
    min_px = max(6, int(round(14 * area_scale)))
    valid = (stats[:, 4] >= min_comp) & (stats[:, 3] < ch * 0.96)
    valid[0] = False
    yy, xx = np.where(valid[labels])
    if len(xx) < min_px:
        return None
    c = cut[max(0, int(min(yy)) - 3):int(max(yy)) + 4, max(0, int(min(xx)) - 3):int(max(xx)) + 4]
    min_h = 9 if h >= 56 else max(5, h // 7)
    if c.shape[0] < min_h:
        return '--'
    c = _normalize_cell_bg(c, bg, ink)
    return cv.cvtColor(cv.copyMakeBorder(c, 5, 5, 10, 10, cv.BORDER_CONSTANT, value=255), cv.COLOR_GRAY2BGR)


def _grid_quality_rank(xs, bands, image):
    if not xs or not bands or image is None:
        return (0, 0, 0, 0, 0, 0)
    w = image.shape[1]
    cols = len(xs) - 1
    edge_tol = max(2, int(w * 0.002))
    healthy = 1 if is_healthy_grid(xs, bands, image) else 0
    no_edge_bleed = 1 if (xs[0] > edge_tol and xs[-1] < w - 1 - edge_tol) else 0
    contiguous = 1 if _bands_contiguous(bands) else 0
    roster_cols = 1 if 18 <= cols <= 27 else 0
    return (healthy, no_edge_bleed, contiguous, roster_cols, min(len(bands), 14), cols)


def attach(core):
    original = core.grid
    original_roster_grid = getattr(core, 'roster_grid', None)
    changes = {}

    def roster_grid(pic):
        cand = original_roster_grid(pic)
        if not cand:
            return cand
        rxs, rbands = cand
        rxs = trim_outer_edge_bleed(pic, rxs, rbands)
        rxs = prune_phantom_verticals(pic, rxs, rbands)
        rxs = refine_outer_right_border(pic, rxs, rbands)
        return rxs, rbands

    def grid(image):
        xs, bands = original(image)
        candidates = bands
        if len(xs) > 28 and not bands:
            # A false second boundary can cause M5 to discard every row.
            width = image.shape[1]
            ys = core.lines((image[:, :, 2] < 155).mean(1) > .33)
            candidates = [(a, b) for a, b in zip(ys, ys[1:])
                          if .014*width < b-a < .031*width]
        corrected, candidates = refine_grid(image, xs, candidates, core.lines)
        if corrected is not xs:
            bands = candidates
            changes[id(corrected)] = (corrected, len(xs)-1)
        if corrected and bands:
            trimmed = trim_outer_edge_bleed(image, corrected, bands)
            pruned = prune_phantom_verticals(image, trimmed, bands)
            refined = refine_outer_right_border(image, pruned, bands)
            if refined is not corrected and id(corrected) in changes:
                changes[id(refined)] = changes.pop(id(corrected))
            corrected = refined
        if is_suspicious_grid(corrected, bands, image) and image.shape[1] >= image.shape[0]:
            adapt_xs, adapt_bands = adaptive_grid(image)
            if adapt_xs and adapt_bands:
                adapt_xs = trim_outer_edge_bleed(image, adapt_xs, adapt_bands)
                adapt_xs = prune_phantom_verticals(image, adapt_xs, adapt_bands)
                adapt_xs = refine_outer_right_border(image, adapt_xs, adapt_bands)
            if adapt_xs and adapt_bands and _grid_quality_rank(adapt_xs, adapt_bands, image) > _grid_quality_rank(corrected, bands, image):
                return adapt_xs, adapt_bands
        return corrected, bands

    if callable(original_roster_grid):
        core.roster_grid = roster_grid
    core.grid = grid
    core.clean_cell = clean_cell
    core.crop_cell = crop_cell
    return changes
