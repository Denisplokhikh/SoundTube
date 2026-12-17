import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_app_main_import_defers_heavy_modules():
    code = (
        "import app.main, sys; "
        "print(int('yt_dlp' in sys.modules), int('ytmusicapi' in sys.modules))"
    )
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ROOT) + os.pathsep + env.get("PYTHONPATH", "")
    result = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    assert result.stdout.strip() == "0 0", result.stdout


def test_lazy_module_loads_on_first_attr_access():
    from app.core import online

    assert online.yt_dlp.YoutubeDL is not None
    assert online.yt_dlp.utils.DownloadError is not None
