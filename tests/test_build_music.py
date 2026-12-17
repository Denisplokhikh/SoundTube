import os
import platform
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def test_jlink_args_use_compression_for_jdk_version():
    from scripts import build_music

    args_21 = build_music.jlink_args("java.base", 21)
    args_17 = build_music.jlink_args("java.base", 17)
    assert "zip-6" in args_21
    assert "2" in args_17
    for args in (args_21, args_17):
        assert args[:2] == ["--add-modules", "java.base"]
        assert args[-2:] == ["--output", "runtime"]
        assert "--strip-debug" in args and "--no-man-pages" in args and "--no-header-files" in args


def test_runtime_marker_changes_with_runtime_version():
    from scripts import build_music

    assert build_music.RUNTIME_VERSION
    assert build_music.host_marker() == (
        f"{os.name}-{platform.machine().lower()}-v{build_music.RUNTIME_VERSION}"
    )


def test_minimal_modules_exclude_java_se():
    from scripts import build_music

    modules = build_music.RUNTIME_MODULES.split(",")
    assert "java.base" in modules
    assert "jdk.crypto.ec" in modules
    assert "java.se" not in modules
    assert "java.desktop" not in modules
