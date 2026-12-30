"""Conservative OpenCV long-line perspective fallback for skewed salary tables.

Only runs when standard OCR has already failed to verify a page layout.
Never modifies core.py, never invents column names, and maps verified warped
layout coordinates back to the original oriented image coordinate system.
"""
import cv2 as cv
import numpy as np


def _detect_long_lines(im):
    H, W = im.shape[:2]
    scale = min(1.0, 1800.0 / max(H, W))
    small = (
        cv.resize(im, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
        if scale < 1.0
        else im
    )
    h, w = small.shape[:2]
    gray = cv.cvtColor(small, cv.COLOR_BGR2GRAY)
    edges = cv.Canny(gray, 55, 150)
    lines = cv.HoughLinesP(
        edges,
        1,
        np.pi / 720.0,
        threshold=80,
        minLineLength=max(20, int(min(h, w) * 0.20)),
        maxLineGap=max(5, int(min(h, w) * 0.05)),
    )
    if lines is None:
        return [], []

    verts = []
    horiz = []
    for a, b, c, d in lines.reshape(-1, 4):
        dx = float(c - a)
        dy = float(d - b)
        if abs(dy) >= 0.25 * h and abs(dx / dy) < 0.22:
            slope = dx / dy
            pos = (a + slope * (0.55 * h - b)) / scale
            verts.append((pos, slope, abs(dy) / scale))
        if abs(dx) >= 0.50 * w and abs(dy / dx) < 0.22:
            slope = dy / dx
            pos = (b + slope * (0.50 * w - a)) / scale
            horiz.append((pos, slope, abs(dx) / scale))

    def _cluster(items, dist):
        groups = []
        for item in sorted(items, key=lambda x: x[0]):
            if groups and abs(item[0] - float(np.median([g[0] for g in groups[-1]]))) <= dist:
                groups[-1].append(item)
            else:
                groups.append([item])
        return [
            (
                float(np.median([x[0] for x in g])),
                float(np.median([x[1] for x in g])),
                float(max(x[2] for x in g)),
            )
            for g in groups
        ]

    return _cluster(verts, max(7.0, W * 0.004)), _cluster(horiz, max(6.0, H * 0.008))


def _fit_slope_trend(positions, slopes):
    a, b = np.polyfit(positions, slopes, 1)
    err = np.abs(slopes - (a * positions + b))
    ok = err <= max(0.01, float(np.median(err)) * 2.5)
    if int(np.sum(ok)) >= 3:
        a, b = np.polyfit(positions[ok], slopes[ok], 1)
    a_f, b_f = float(a), float(b)
    return lambda val: a_f * float(val) + b_f


def warp_longline_perspective(im):
    """Estimate and apply a global perspective warp from observed long table lines.

    Returns (warped_im, homography_3x3, orig_w, orig_h) or None if the image
    does not contain a valid dense table line family or produces an unsafe warp.
    """
    if im is None or getattr(im, "ndim", 0) < 2:
        return None
    H, W = im.shape[:2]
    if W < H or min(H, W) < 200:
        return None

    v_lines, h_lines = _detect_long_lines(im)
    if len(v_lines) < 10 or len(h_lines) < 5:
        return None

    v_lines = [x for x in v_lines if W * 0.025 <= x[0] <= W * 0.985]
    h_lines = [x for x in h_lines if H * 0.10 <= x[0] <= H * 0.92]
    if len(v_lines) < 10 or len(h_lines) < 4:
        return None

    vx = np.array([x[0] for x in v_lines], dtype=np.float64)
    vs = np.array([x[1] for x in v_lines], dtype=np.float64)
    hy = np.array([x[0] for x in h_lines], dtype=np.float64)
    hs = np.array([x[1] for x in h_lines], dtype=np.float64)

    vs = np.array(
        [float(np.median(vs[max(0, i - 1):min(i + 2, len(vs))])) for i in range(len(vs))],
        dtype=np.float64,
    )
    hs = np.array(
        [float(np.median(hs[max(0, i - 1):min(i + 2, len(hs))])) for i in range(len(hs))],
        dtype=np.float64,
    )

    fv = _fit_slope_trend(vx, vs)
    fh = _fit_slope_trend(hy, hs)
    left, right = float(vx[0]), float(vx[-1])
    top, bottom = float(hy[0]), float(hy[-1])
    if (right - left) < 0.55 * W or (bottom - top) < 0.20 * H:
        return None

    def _intersect(x, y):
        sx = fv(x)
        sy = fh(y)
        denom = 1.0 - sx * sy
        if abs(denom) < 0.25:
            return None
        xx = (x + sx * (y - 0.55 * H) - sx * sy * 0.5 * W) / denom
        yy = y + sy * (xx - 0.5 * W)
        if not (np.isfinite(xx) and np.isfinite(yy)):
            return None
        return (xx, yy)

    corners = [
        _intersect(left, top),
        _intersect(right, top),
        _intersect(right, bottom),
        _intersect(left, bottom),
    ]
    if any(pt is None for pt in corners):
        return None

    src_pts = np.float32(corners)
    dst_pts = np.float32([[left, top], [right, top], [right, bottom], [left, bottom]])
    if not cv.isContourConvex(src_pts):
        return None
    src_area = float(cv.contourArea(src_pts))
    dst_area = float(cv.contourArea(dst_pts))
    if src_area <= 1.0 or dst_area <= 1.0:
        return None
    area_ratio = src_area / dst_area
    if not (0.40 <= area_ratio <= 2.50):
        return None

    mat = cv.getPerspectiveTransform(src_pts, dst_pts)
    if not np.isfinite(mat).all():
        return None
    det = float(np.linalg.det(mat))
    if abs(det) < 1e-6:
        return None
    cond = float(np.linalg.cond(mat))
    if not np.isfinite(cond) or cond > 1e8:
        return None

    full_corners = np.float32([[[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]]])
    warped_corners = cv.perspectiveTransform(full_corners, mat)[0]
    if not np.isfinite(warped_corners).all():
        return None
    x0, y0 = np.floor(warped_corners.min(axis=0))
    x1, y1 = np.ceil(warped_corners.max(axis=0))
    out_w = int(x1 - x0 + 1)
    out_h = int(y1 - y0 + 1)
    if min(out_w, out_h) < 64 or max(out_w, out_h) > int(1.6 * max(H, W)):
        return None
    if out_w * out_h > 30_000_000:
        return None

    translate = np.array([[1.0, 0.0, -float(x0)], [0.0, 1.0, -float(y0)], [0.0, 0.0, 1.0]], dtype=np.float64)
    m_warp = translate @ mat
    pic = cv.warpPerspective(
        im,
        m_warp,
        (out_w, out_h),
        flags=cv.INTER_CUBIC,
        borderMode=cv.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )

    scale = min(1.7, 3700.0 / max(pic.shape[:2]))
    m_total = m_warp
    if scale > 1.02:
        new_w = min(3700, max(1, int(round(pic.shape[1] * scale))))
        new_h = min(3700, max(1, int(round(pic.shape[0] * scale))))
        sx_real = new_w / float(pic.shape[1])
        sy_real = new_h / float(pic.shape[0])
        pic = cv.resize(pic, (new_w, new_h), interpolation=cv.INTER_CUBIC)
        m_total = np.diag([sx_real, sy_real, 1.0]) @ m_warp
    elif max(pic.shape[:2]) > 3700:
        shrink = 3700.0 / max(pic.shape[:2])
        new_w = min(3700, max(1, int(round(pic.shape[1] * shrink))))
        new_h = min(3700, max(1, int(round(pic.shape[0] * shrink))))
        sx_real = new_w / float(pic.shape[1])
        sy_real = new_h / float(pic.shape[0])
        pic = cv.resize(pic, (new_w, new_h), interpolation=cv.INTER_AREA)
        m_total = np.diag([sx_real, sy_real, 1.0]) @ m_warp

    if not np.isfinite(m_total).all() or abs(float(np.linalg.det(m_total))) < 1e-9:
        return None
    return pic, m_total, int(W), int(H)


def compose_deskew_homography(m_total, warped_w, warped_h, deskew_angle):
    """Compose optional cv.warpAffine deskew rotation on top of m_total."""
    if abs(float(deskew_angle)) <= 0.025:
        return m_total
    rot_2x3 = cv.getRotationMatrix2D((warped_w / 2.0, warped_h / 2.0), float(deskew_angle), 1.0)
    rot_3x3 = np.vstack([rot_2x3, [0.0, 0.0, 1.0]]).astype(np.float64)
    return rot_3x3 @ m_total


def _enforce_strictly_increasing(values, lo, hi):
    n = len(values)
    if n == 0 or hi - lo + 1 < n:
        return None
    out = [max(lo, min(hi, int(round(v)))) for v in values]
    for i in range(1, n):
        if out[i] <= out[i - 1]:
            out[i] = out[i - 1] + 1
    if out[-1] > hi:
        out[-1] = hi
        for i in range(n - 2, -1, -1):
            if out[i] >= out[i + 1]:
                out[i] = out[i + 1] - 1
    if out[0] < lo:
        return None
    return out


def map_layout_to_original(xs, bands, orig_w, orig_h, m_final, warped_w, warped_h):
    """Map warped-image xs, bands, and exact per-row quads back to original image coordinates.

    Rejects degenerate, inverted, overlapping, or severely out-of-bounds mappings
    instead of masking them via silent clamping.
    Returns (mapped_xs, mapped_bands, row_quads, inv_matrix_3x3) or None.
    """
    if orig_w <= 0 or orig_h <= 0:
        return None
    try:
        m_inv = np.linalg.inv(m_final)
    except np.linalg.LinAlgError:
        return None
    if not np.isfinite(m_inv).all():
        return None

    tol_x = max(8.0, float(orig_w) * 0.025)
    tol_y = max(8.0, float(orig_h) * 0.025)

    def _project(points):
        pts = np.asarray(points, dtype=np.float32).reshape(-1, 1, 2)
        mapped = cv.perspectiveTransform(pts, m_inv).reshape(-1, 2)
        if not np.isfinite(mapped).all():
            return None
        return mapped

    def _in_bounds(x, y):
        return (-tol_x <= x <= orig_w + tol_x) and (-tol_y <= y <= orig_h + tol_y)

    y_mid = (
        0.5 * (float(bands[0][0]) + float(bands[-1][1]))
        if bands
        else 0.5 * float(warped_h)
    )
    x_mid = (
        0.5 * (float(xs[0]) + float(xs[-1]))
        if xs
        else 0.5 * float(warped_w)
    )

    mapped_xs = []
    if xs:
        proj_x = _project([(float(x), y_mid) for x in xs])
        if proj_x is None:
            return None
        raw_xs = [float(p[0]) for p in proj_x]
        # Reject out-of-bounds or non-monotonic column projections instead of silent clamping.
        if any(not _in_bounds(float(p[0]), float(p[1])) for p in proj_x):
            return None
        if any(raw_xs[i] >= raw_xs[i + 1] for i in range(len(raw_xs) - 1)):
            return None
        mapped_xs = _enforce_strictly_increasing(raw_xs, 0, int(orig_w))
        if mapped_xs is None:
            return None

    mapped_bands = []
    row_quads = []
    if bands:
        left_x = float(xs[0]) if xs else 0.0
        right_x = float(xs[-1]) if xs else float(warped_w)
        pts_y = []
        quad_pts = []
        for a, b in bands:
            pts_y.append((x_mid, float(a)))
            pts_y.append((x_mid, float(b)))
            quad_pts.extend([
                (left_x, float(a)),
                (right_x, float(a)),
                (right_x, float(b)),
                (left_x, float(b)),
            ])
        proj_y = _project(pts_y)
        proj_q = _project(quad_pts)
        if proj_y is None or proj_q is None:
            return None

        prev_center_y = -1e9
        for idx in range(len(bands)):
            p_top = proj_y[2 * idx]
            p_bot = proj_y[2 * idx + 1]
            if not (_in_bounds(float(p_top[0]), float(p_top[1])) and _in_bounds(float(p_bot[0]), float(p_bot[1]))):
                return None
            raw_y0 = float(p_top[1])
            raw_y1 = float(p_bot[1])
            if raw_y1 <= raw_y0 + 1.0:
                return None
            center_y = 0.5 * (raw_y0 + raw_y1)
            if center_y <= prev_center_y:
                return None
            prev_center_y = center_y

            y0 = max(0, min(int(orig_h) - 1, int(round(raw_y0))))
            y1 = max(y0 + 1, min(int(orig_h), int(round(raw_y1))))
            if y1 <= y0:
                return None
            mapped_bands.append([y0, y1])

            q_slice = proj_q[4 * idx : 4 * idx + 4]
            if any(not _in_bounds(float(pt[0]), float(pt[1])) for pt in q_slice):
                return None
            tl, tr, br, bl = q_slice
            if not (tr[0] > tl[0] + 2.0 and br[0] > bl[0] + 2.0 and bl[1] > tl[1] + 1.0 and br[1] > tr[1] + 1.0):
                return None
            q_arr = np.asarray(q_slice, dtype=np.float32)
            if not cv.isContourConvex(q_arr) or float(cv.contourArea(q_arr)) <= 10.0:
                return None
            clamped_quad = [
                [
                    round(max(0.0, min(float(orig_w), float(pt[0]))), 1),
                    round(max(0.0, min(float(orig_h), float(pt[1]))), 1),
                ]
                for pt in q_slice
            ]
            row_quads.append(clamped_quad)

    inv_list = [[float(v) for v in row] for row in m_inv.tolist()]
    return mapped_xs, mapped_bands, row_quads, inv_list
