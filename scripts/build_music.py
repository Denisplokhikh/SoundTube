"""Build the host-specific JVM runtime alongside the desktop sidecar."""
import os
import platform
import shutil
import subprocess
from pathlib import Path

RUNTIME_VERSION = "2"
# Modules actually used by desktop-music (verified with `java --limit-modules`
# starting MainKt). Avoid `java.se`: it pulls java.desktop and all of its
# bundled font/image libraries (~20+ MB) into every build.
RUNTIME_MODULES = (
    "java.base,java.instrument,java.logging,java.management,java.net.http,"
    "jdk.unsupported,jdk.crypto.ec,java.naming,java.security.jgss,java.xml"
)


def host_marker() -> str:
    return f"{os.name}-{platform.machine().lower()}-v{RUNTIME_VERSION}"


def jlink_args(modules: str, jdk_major: int) -> list[str]:
    # JDK 21 replaced `--compress=2` with `--compress=zip-6` (2 still works but
    # triggers a deprecation warning); pick the correct spelling per JDK.
    compress = "zip-6" if jdk_major >= 21 else "2"
    return [
        "--add-modules",
        modules,
        "--strip-debug",
        "--no-man-pages",
        "--no-header-files",
        "--compress",
        compress,
        "--output",
        "runtime",
    ]


def jdk_major(jlink: str) -> int:
    try:
        output = subprocess.check_output([jlink, "--version"], text=True)
    except (OSError, subprocess.CalledProcessError):
        return 17
    head = output.strip().splitlines()[0] if output.strip() else ""
    digits = ""
    for char in head:
        if char.isdigit():
            digits += char
        else:
            break
    try:
        return int(digits) if digits else 17
    except ValueError:
        return 17


def locate_jlink() -> str | None:
    jlink = shutil.which("jlink")
    if not jlink and os.environ.get("JAVA_HOME"):
        candidate = Path(os.environ["JAVA_HOME"]) / "bin" / ("jlink.exe" if os.name == "nt" else "jlink")
        jlink = str(candidate) if candidate.is_file() else None
    return jlink


def main() -> None:
    root = Path(__file__).resolve().parents[1] / "desktop-music"
    wrapper = [str(root / "gradlew.bat")] if os.name == "nt" else ["sh", "gradlew"]
    subprocess.run([*wrapper, "installDist"], cwd=root, check=True)

    runtime = root / "runtime"
    java = runtime / "bin" / ("java.exe" if os.name == "nt" else "java")
    marker = runtime / ".soundtube-host"
    expected = host_marker()
    try:
        marker_matches = marker.read_text(encoding="utf-8").strip() == expected
    except OSError:
        # Older builds did not write a marker; their runtime includes java.se.
        marker_matches = False
    if not (java.is_file() and marker_matches):
        if runtime.exists():
            shutil.rmtree(runtime)
        jlink = locate_jlink()
        if not jlink:
            raise SystemExit(
                "jlink не найден: установите JDK 17 и добавьте его bin в PATH (или задайте JAVA_HOME)"
            )
        subprocess.run([jlink, *jlink_args(RUNTIME_MODULES, jdk_major(jlink))], cwd=root, check=True)
        marker.write_text(expected + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
