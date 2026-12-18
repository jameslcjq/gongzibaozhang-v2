"""Local-only M5 regression. No image, reference value or OCR text in reports."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ROOT = Path("E:/工资档案采集")
CACHE = Path(os.environ["LOCALAPPDATA"]) / "PayrollOCRBench"
LAB = Path(__file__).resolve().parent
PINS = {
    CACHE/"names.txt": "a4fed97dc3b245f780333e97fa9848873d73fa6257fee14718628e9b8d0312d0",
    CACHE/"ids.txt": "9cec6a946bed3873544cffe168f77a7b8ef7c0edc76cb9f959aa6ab1022850fd",
    CACHE/"pay.txt": "9463224f2636ccab092a54332e28c50b668cfd08da577524209967aee03cde79",
    ROOT/"metrics.py": "bcfc81e9b396f856a5c626c24bfc198c4da9eeb614b162f5513a0718d902e04d",
    ROOT/"bench/before.json": "2fbaae48d68266891ce78572de026259ef30f831ab9ab026d52d76a4f764d455",
}


def reference():
    for path, expected in PINS.items():
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError("reference hash")
    # Reuse pinned M5 reference rules without importing prepare (creates cache directories).
    source = (ROOT/"metrics.py").read_text(encoding="utf8")
    scope = {"cache": CACHE}
    exec(source.split("from prepare import *", 1)[1].split("def stats(", 1)[0], scope)
    if len(scope["truth"]) != 884 or len(scope["ids"]) != 29:
        raise ValueError("reference size")
    return scope["ids"], scope["truth"], json.loads((ROOT/"bench/before.json").read_bytes())


def page(i):
    path = Path("D:/Scan/2021") / f"SKM_C286i26121010100_{i:04}.jpg"
    if path.stat().st_size > 12*1024*1024:
        raise ValueError("image size")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != baseline[str(i)][0]:
        raise ValueError("image hash")
    return data


def run(i):
    try:
        result = subprocess.run(["node", "-e", """
          const bytes = require('node:fs').readFileSync(0)
          require('./engine.cjs').recognize(bytes).then(
            r=>process.stdout.write(JSON.stringify(r)),()=>process.exitCode=1)
        """], cwd=LAB, input=page(i), capture_output=True, timeout=110, check=True)
        r = json.loads(result.stdout)
        n = len(ids[i-1])
        if r["turn"] != 1 or len(r["rows"]) != n or len(r["bands"]) != n:
            return i, "structure", [], []
        import re
        seen, errors = [], []
        for row, cells in enumerate(r["rows"]):
            match = re.search(r"低置信列 ([0-9,]+)", r["warnings"][row])
            flagged = match.group(1).split(",") if match else []
            for col, value in enumerate(cells):
                key = f"{i}_{row}_{col}"
                if key in truth:
                    seen.append(key)
                    if value != truth[key]:
                        errors.append((key, str(col+1) in flagged))
        return i, "ok", seen, errors
    except Exception as exc:
        return i, type(exc).__name__, [], []


if __name__ == "__main__":
    ids, truth, baseline = reference()
    for i in range(1, 30):
        page(i)
    print("Verified 29 image hashes and 5 reference hashes", flush=True)
    seen, errors, failed = set(), [], []
    with ThreadPoolExecutor(max_workers=2) as pool:
        for i, status, keys, diff in pool.map(run, range(1, 30)):
            seen.update(keys)
            errors.extend(diff)
            if status != "ok":
                failed.append(i)
            print(i, status, len(seen), len(errors), flush=True)
    for label, cols in [("id", {1}), ("name", {2}), ("amount", {9,15,21,23,12,17,22,25})]:
        group = {k for k in truth if int(k.split("_")[2]) in cols}
        print(label, len(group), len(group-seen), sum(k in group for k, _ in errors))
    print("failed", failed, "missing", len(truth.keys()-seen), "differences/flagged", errors)
    sys.exit(int(bool(failed or truth.keys()-seen or any(
        not flagged or key not in {"9_0_2","28_3_2"} for key, flagged in errors))))
