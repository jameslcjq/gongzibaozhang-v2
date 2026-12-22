# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all

datas = []
binaries = []
hiddenimports = ['cv2', 'numpy', 'PIL', 'yaml', 'pyclipper', 'shapely']

for pkg in ('rapidocr_onnxruntime', 'onnxruntime'):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

a = Analysis(
    ['worker_entry.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['tkinter', 'matplotlib', 'openpyxl', 'ssl'],
    noarchive=False,
    optimize=0,
)

# 排除识别链路未使用的二进制：OpenCV 视频解码、PIL 非 JPEG/PNG 插件与字体/色彩管理、OpenSSL/SSL。
_SLIM_DROP = (
    'opencv_videoio_ffmpeg',
    '_avif.',
    '_webp.',
    '_imagingft.',
    '_imagingcms.',
    'libssl-',
    'libcrypto-',
    '_ssl.',
    '_hashlib.',
)
a.binaries = [
    b for b in a.binaries
    if not any(k in b[0].replace('\\', '/').split('/')[-1] for k in _SLIM_DROP)
]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='archive-ocr-worker',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='archive-ocr',
)
