import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _zip(path: Path, members: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w") as archive:
        for name, payload in members.items():
            archive.writestr(name, payload)
    return path


def test_prepare_stages_only_ffmpeg_and_deno(tmp_path, monkeypatch):
    from scripts import prepare_media_tools

    target = "x86_64-pc-windows-msvc"
    cache = tmp_path / "cache"
    deno_zip = _zip(tmp_path / "deno.zip", {"deno.exe": b"deno"})
    directory = f"{prepare_media_tools.FFMPEG_BUILD}-win64-lgpl-8.1"
    ffmpeg_zip = _zip(
        tmp_path / f"{directory}.zip",
        {
            f"{directory}/bin/ffmpeg.exe": b"ffmpeg",
            f"{directory}/bin/ffprobe.exe": b"ffprobe",
        },
    )
    downloads = iter([deno_zip, ffmpeg_zip])
    monkeypatch.setattr(
        prepare_media_tools,
        "_download",
        lambda url, expected_hash, cache_dir: next(downloads),
    )

    output = tmp_path / "tools"
    prepare_media_tools.prepare(target, output, cache, deno_only=False)
    assert sorted(path.name for path in output.iterdir()) == ["deno.exe", "ffmpeg.exe"]
    assert (output / "ffmpeg.exe").read_bytes() == b"ffmpeg"


def test_sidecar_spec_does_not_stage_ffprobe():
    spec = (ROOT / "melodown-server.spec").read_text(encoding="utf-8")
    staging = spec[spec.index('for name in ('):spec.index('for name in (') + 120]
    assert "ffprobe" not in staging
