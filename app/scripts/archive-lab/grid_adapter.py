"""Conservative second pass for over-segmented M5 fallback grids."""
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


def attach(core):
    original = core.grid
    changes = {}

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
        return corrected, bands

    core.grid = grid
    return changes

