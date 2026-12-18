"""Synthetic 24-column payroll grid for local regression. Writes PNG to stdout."""
import sys
import cv2
import numpy as np

page = np.full((1600, 2600, 3), 255, np.uint8)
for x in range(100, 2501, 100):
    cv2.line(page, (x, 640), (x, 880), (0, 0, 0), 3)
for y in range(640, 881, 60):
    cv2.line(page, (100, y), (2500, y), (0, 0, 0), 3)
bold = '--bold' in sys.argv
for i in range(4):
    for j, value in enumerate([str(i+1), "1234", "TEST", "A"]):
        cv2.putText(page, value, (j*100 + (110 if bold else 105 + i*4), 680 + i*60), 0, 0.9 if bold else 0.74, (0, 0, 0), 2 if bold else 1)
if '--rotate' in sys.argv:
    page = cv2.rotate(page, cv2.ROTATE_180)
sys.stdout.buffer.write(cv2.imencode(".png", page)[1].tobytes())




