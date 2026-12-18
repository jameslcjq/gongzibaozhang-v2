import unittest
import numpy as np
import core
from grid_adapter import refine_grid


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


if __name__ == "__main__":
    unittest.main()
