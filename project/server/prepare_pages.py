"""Normalize legacy Unity gzip output for a static host without custom headers."""

import gzip
import re
import shutil
import sys
from pathlib import Path


def prepare(build_dir: Path) -> None:
    index = build_dir / "index.html"
    html = index.read_text(encoding="utf-8")
    for marker in ('id="btnVR"', 'id="selProfile"', 'id="inpPair"', 'id="btnCsv"'):
        if marker not in html:
            raise ValueError(f"{index}: missing {marker}; build with WebXRBenchmark")

    assets = re.findall(r"Build/([\w.-]+\.(?:loader\.js|data|framework\.js|wasm)(?:\.gz)?)['\"]", html)
    if len(assets) != 4 or len(set(assets)) != 4:
        raise ValueError(f"{index}: expected loader, data, framework, and WebAssembly URLs")
    for asset in assets:
        source = build_dir / "Build" / asset
        if not source.is_file():
            raise FileNotFoundError(source)

    for asset in assets:
        if asset.endswith(".gz"):
            source = build_dir / "Build" / asset
            with gzip.open(source, "rb") as compressed, source.with_suffix("").open("wb") as target:
                shutil.copyfileobj(compressed, target)
            html = html.replace("Build/" + asset, "Build/" + source.stem)
            source.unlink()
    index.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
