import unittest
import cv2 as cv
import numpy as np
import core
from grid_adapter import adaptive_grid, attach, clean_cell, crop_cell, estimate_deskew_angle, is_healthy_grid, is_suspicious_grid, prune_phantom_verticals, refine_grid, refine_outer_right_border


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.image = np.full((400, 2600, 3), 255, np.uint8)
        self.edges = list(range(100, 2501, 100))
        self.image[:, self.edges] = 0
        self.bands = [(n, n+60) for n in range(0, 240, 60)]
        self.noisy = sorted(self.edges+[120, 140, 160, 180])
        self.image[:95, [120, 140, 160, 180]] = 0

    def check(self, xs, expected):
        found, bands = refine_grid(self.image, xs, self.bands, core.lines)
        self.assertEqual(found, expected)
        self.assertEqual(bands, self.bands)

    def test_supported_unchanged(self):
        self.check(self.edges, self.edges)

    def test_extra_strokes(self):
        self.check(self.noisy, self.edges)

    def test_broken_ruling(self):
        self.image[:200, 120] = 0
        self.check(self.noisy, self.noisy)

    def test_real_extra_columns(self):
        self.image[:, self.noisy] = 0
        self.check(self.noisy, self.noisy)

    def test_missing_outer_border(self):
        self.image[:, 100] = 255
        self.check(self.noisy, self.noisy)


class CleanCellTests(unittest.TestCase):
    def test_preserves_thin_digit_one_and_strips_right_border_ruling(self):
        roi = np.full((48, 90), 255, np.uint8)
        # Thin "1" stroke (2px wide, 20px tall) in cell interior
        roi[14:34, 30:32] = 20
        # Residual vertical ruling bar on the right edge inside cut
        roi[6:42, 86:88] = 15
        out = clean_cell(roi)
        self.assertIsNotNone(out)
        self.assertIsInstance(out, np.ndarray)
        # Cropped width should reflect the thin digit + padding, not span to the right border
        self.assertLess(out.shape[1], 25)

    def test_preserves_decimal_point_and_leading_minus(self):
        roi = np.full((48, 100), 255, np.uint8)
        # Leading minus sign "-"
        roi[23:25, 22:30] = 20
        # Digits "12" and "5"
        roi[14:34, 34:42] = 20
        roi[14:34, 54:62] = 20
        # Small decimal point "." (3x3 = 9px) near baseline
        roi[30:33, 46:49] = 20
        out = clean_cell(roi)
        self.assertIsNotNone(out)
        self.assertIsInstance(out, np.ndarray)
        # Output width should cover from minus (x=22) through last digit (x=62) + 10px border
        self.assertGreaterEqual(out.shape[1], 48)
        # Decimal point pixels inside cropped region must remain dark
        gray = out[:, :, 0]
        self.assertLess(int(gray[21:27, 26:34].min()), 100)

    def test_adaptive_threshold_handles_faded_and_dark_scans(self):
        # Faded scan: bright paper 245, faint printed digit 138 (old fixed <125 dropped it)
        faded = np.full((48, 90), 245, np.uint8)
        faded[14:34, 30:40] = 138
        out_faded = clean_cell(faded)
        self.assertIsInstance(out_faded, np.ndarray)

        # Dark scan: background 170, background noise 118, real ink 45
        dark = np.full((48, 90), 170, np.uint8)
        dark[14:34, 30:40] = 45
        dark[14:30, 68:76] = 118
        out_dark = clean_cell(dark)
        self.assertIsInstance(out_dark, np.ndarray)
        # Background noise at x=68..76 should be excluded so crop width stays around digit width + padding
        self.assertLess(out_dark.shape[1], 28)

    def test_dash_placeholder_and_attach_binding(self):
        roi = np.full((48, 90), 255, np.uint8)
        roi[23:26, 36:50] = 20
        self.assertEqual(clean_cell(roi), '--')

        class DummyCore:
            grid = staticmethod(lambda im: ([], []))
            lines = staticmethod(lambda a: [])
            clean_cell = None
            crop_cell = None

        attach(DummyCore)
        self.assertIs(DummyCore.clean_cell, clean_cell)
        self.assertIs(DummyCore.crop_cell, crop_cell)

        faded_cell = np.full((48, 90), 245, np.uint8)
        faded_cell[14:34, 30:40] = 150
        self.assertIsInstance(crop_cell(faded_cell), np.ndarray)

    def test_small_dark_phone_cell_preserves_narrow_glyph(self):
        # 1700px-wide dark phone photo: narrow gender column (34x26), paper bg=145, dark ink=65
        roi = np.full((34, 26), 145, np.uint8)
        roi[10:24, 9:17] = 65
        out = crop_cell(roi)
        self.assertIsInstance(out, np.ndarray)
        self.assertGreater(out.shape[0], 10)
        self.assertGreater(out.shape[1], 10)

    def test_low_contrast_gray_paper_preserves_faint_chinese_strokes(self):
        # 1919x1080 gray-paper photo (bg=172, faint gray ink=118): old bg-65=107 cliff wiped it out
        roi = np.full((46, 84), 172, np.uint8)
        roi[14:32, 20:34] = 118
        roi[14:32, 42:56] = 120
        out = crop_cell(roi)
        self.assertIsInstance(out, np.ndarray)
        self.assertGreaterEqual(out.shape[1], 40)
        # Stretched output should have bright white paper (>230) and dark ink (<90)
        gray = out[:, :, 0]
        self.assertGreater(int(np.percentile(gray, 90)), 230)
        self.assertLess(int(gray.min()), 90)


class AdaptiveGridTests(unittest.TestCase):
    @staticmethod
    def _make_dark_table(width=1800, height=1200, bg=148, line_val=95, cols=24, rows=10, angle=0.0):
        im = np.full((height, width, 3), bg, np.uint8)
        # Simulate black desk margin on top and left
        im[:35, :] = 12
        im[:, :40] = 12
        tx0, tx1 = 90, width - 80
        # Header banner + tall leaf header + contiguous data rows
        ys = [260, 300, 400] + [400 + i * 44 for i in range(1, rows + 1)]
        for y in ys:
            im[y - 1:y + 2, tx0:tx1] = line_val
        xs = np.linspace(tx0, tx1, cols + 1).round().astype(int)
        # Interior vertical lines only (outer left/right borders omitted, like real Chinese rosters)
        for x in xs[1:-1]:
            im[300:ys[-1], x - 1:x + 2] = line_val
        if abs(angle) > 0.01:
            im = cv.warpAffine(
                im,
                cv.getRotationMatrix2D((width / 2, height / 2), -angle, 1.0),
                (width, height),
                borderValue=(12, 12, 12),
            )
        return im

    def test_recovers_dark_low_contrast_phone_table(self):
        im = self._make_dark_table(bg=146, line_val=98, cols=24, rows=10)
        # Standard core.grid fails because bg=146 < 155
        raw_xs, raw_bands = core.grid(im)
        self.assertFalse(is_healthy_grid(raw_xs, raw_bands, im))

        xs, bands = adaptive_grid(im)
        self.assertEqual(len(xs) - 1, 24)
        self.assertEqual(len(bands), 10)
        # First data band starts right below the tall leaf header (y=400), not the top banner (y=260)
        self.assertGreaterEqual(bands[0][0], 392)
        self.assertLessEqual(bands[0][0], 408)

    def test_estimates_deskew_angle_with_black_desk_borders(self):
        im = self._make_dark_table(bg=195, line_val=70, cols=24, rows=10, angle=1.8)
        est = estimate_deskew_angle(im, max_angle=3.0)
        self.assertAlmostEqual(est, 1.8, delta=0.35)

    def test_suspicious_grid_flags_edge_bleed_and_non_contiguous_bands(self):
        im = np.full((1080, 1920, 3), 240, np.uint8)
        good_xs = list(range(80, 1841, 80))
        good_bands = [(400 + i * 44, 444 + i * 44) for i in range(10)]
        self.assertFalse(is_suspicious_grid(good_xs, good_bands, im))
        # Left edge stuck at x=0 (desk or neighbor-page bleed)
        self.assertTrue(is_suspicious_grid([0] + good_xs[1:], good_bands, im))
        # Large header gap inside bands (non-contiguous)
        gapped_bands = [(220, 264)] + good_bands
        self.assertTrue(is_suspicious_grid(good_xs, gapped_bands, im))
        # Right edge stuck at x=W-1 (dark border bleed)
        self.assertTrue(is_suspicious_grid(good_xs[:-1] + [1919], good_bands, im))

    def test_adaptive_grid_preserves_tight_white_scan_right_border(self):
        # Tight white PDF scan (bg=255): table extends to W - 18px (inside the 1.5% outer margin)
        W, H = 2000, 1200
        im = np.full((H, W, 3), 255, np.uint8)
        tx0, tx1 = 40, W - 16
        ys = [260, 300, 390] + [390 + i * 44 for i in range(1, 11)]
        for y in ys:
            im[y - 1:y + 2, tx0:tx1] = 20
        xs_true = np.linspace(tx0, tx1, 24).round().astype(int)
        for x in xs_true[1:-1]:
            im[300:ys[-1], x - 1:x + 2] = 20
        xs, bands = adaptive_grid(im)
        self.assertEqual(len(xs) - 1, 23)
        self.assertEqual(len(bands), 10)
        # Must NOT chop 1.5% (30px) off bright white paper
        self.assertGreaterEqual(xs[-1], tx1 - 6)

    def test_refine_outer_right_border_expands_clipped_digits_and_keeps_real_border(self):
        W, H = 1600, 600
        im = np.full((H, W, 3), 255, np.uint8)
        xs = list(range(100, 1501, 100))  # xs[-1] = 1500
        bands = [(100 + i * 60, 160 + i * 60) for i in range(5)]
        # Draw all interior verticals, omit outer right border at x=1500
        for x in xs[:-1]:
            im[100:400, x - 1:x + 2] = 20
        # Draw digit ink crossing x=1500 up to x=1524 in row interiors
        for a, b in bands:
            im[a + 18:b - 18, 1485:1524] = 25
        expanded = refine_outer_right_border(im, xs, bands)
        self.assertGreaterEqual(expanded[-1], 1530)
        self.assertEqual(expanded[:-1], xs[:-1])

        # Once a real solid right vertical border exists at x=1500, xs[-1] must remain untouched
        im[100:400, 1499:1502] = 20
        untouched = refine_outer_right_border(im, xs, bands)
        self.assertEqual(untouched, xs)

    def test_prune_phantom_verticals_drops_stacked_glyph_strokes_preserves_real_rulings(self):
        W, H = 2600, 800
        im = np.full((H, W, 3), 255, np.uint8)
        real_xs = list(range(100, 2501, 100))  # 25 lines -> 24 columns
        bands = [(100 + i * 56, 156 + i * 56) for i in range(10)]
        for x in real_xs:
            im[100:660, x - 1:x + 2] = 20
        # Simulate stacked character strokes in first 4 rows ONLY (never crossing row top/bottom seams)
        phantom_xs = [1250, 1550]
        for px in phantom_xs:
            for a, b in bands[:4]:
                im[a + 16:b - 16, px - 1:px + 2] = 25
        noisy = sorted(real_xs + phantom_xs)
        pruned = prune_phantom_verticals(im, noisy, bands)
        self.assertEqual(pruned, real_xs)

        # If real rulings themselves are dashed/faded (med_cov < 0.72), do not prune anything
        faded_im = np.full((H, W, 3), 255, np.uint8)
        for x in real_xs:
            faded_im[100:350, x - 1:x + 2] = 20
        self.assertEqual(prune_phantom_verticals(faded_im, noisy, bands), noisy)


if __name__ == "__main__":
    unittest.main()
