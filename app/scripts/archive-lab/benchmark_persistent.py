"""Compare real OCR modes on synthetic, alternating original/180-degree pages only.

Use the exact Python environment intended for OCR. Example:
python -I -B benchmark_persistent.py --counts 1 20 100
No real files or database are accessed.
"""
import argparse
import base64
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def without_ids(result):
    return {k: v for k, v in result.items() if k not in ("job", "requestId")}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--counts", nargs="+", type=int, default=[1, 20, 100])
    parser.add_argument("--worker", type=Path, default=ROOT / "worker.py")
    args = parser.parse_args()
    if any(n < 1 or n > 100 for n in args.counts):
        raise ValueError("counts must be 1..100")
    worker = args.worker.resolve()
    original = subprocess.check_output([sys.executable, str(ROOT / "sample.py")], timeout=60)
    rotated = subprocess.check_output([sys.executable, str(ROOT / "sample.py"), "--rotate"], timeout=60)
    engine = hashlib.sha256((ROOT / "core.py").read_bytes()).hexdigest()
    output = []
    for count in args.counts:
        frames = []
        legacy = []
        start = time.monotonic()
        for i in range(count):
            data, turn = (rotated, 2) if i % 2 else (original, 0)
            job = f"synthetic-{i}"
            frame = json.loads(subprocess.check_output(
                [sys.executable, "-I", "-B", str(worker), job, f"--turn={turn}"], input=data, timeout=90
            ))
            if frame["job"] != job or frame["turn"] != turn or frame["engine"] != engine or frame["sha"] != hashlib.sha256(data).hexdigest():
                raise ValueError("legacy result identity mismatch")
            legacy.append(frame)
            frames.append({"job": job, "requestId": f"request-{i}", "turn": turn, "image": base64.b64encode(data).decode()})
        cold_seconds = time.monotonic() - start
        start = time.monotonic()
        # Finite input ensures EOF; one worker processes all jobs in serial.
        result = subprocess.check_output(
            [sys.executable, "-I", "-B", str(worker), "--serve"],
            input=b"".join(json.dumps(frame).encode() + b"\n" for frame in frames),
            timeout=min(1800, 90 * count + 30)
        )
        warm_seconds = time.monotonic() - start
        replies = [json.loads(line) for line in result.splitlines()]
        if replies[0] != {"v": 1, "mode": "persistent", "engine": engine} or len(replies) != count + 1:
            raise ValueError("persistent handshake or count mismatch")
        for i, reply in enumerate(replies[1:]):
            if reply["job"] != frames[i]["job"] or reply["requestId"] != frames[i]["requestId"] or without_ids(reply) != without_ids(legacy[i]):
                raise ValueError(f"persistent result mismatch at synthetic page {i + 1}")
        output.append({"pages": count, "legacySeconds": round(cold_seconds, 3),
                       "persistentSeconds": round(warm_seconds, 3), "equalPayloads": count})
        print(json.dumps(output[-1]), flush=True)


if __name__ == "__main__":
    main()
