"""Build the host-specific JVM runtime alongside the desktop sidecar."""
import os
import platform
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "desktop-music"
wrapper = [str(root / "gradlew.bat")] if os.name == "nt" else ["sh", "gradlew"]
subprocess.run([*wrapper, "installDist"], cwd=root, check=True)

runtime = root / "runtime"
java = runtime / "bin" / ("java.exe" if os.name == "nt" else "java")
marker = runtime / ".soundtube-host"
expected_host = f"{os.name}-{platform.machine().lower()}"
try:
    host_matches = marker.read_text(encoding="utf-8").strip() == expected_host
except OSError:
    # Older builds did not write the marker; the host java binary name is enough
    # to reject a runtime copied from another OS.
    host_matches = True
if not (java.is_file() and host_matches):
    if runtime.exists():
        shutil.rmtree(runtime)
    jlink = shutil.which("jlink")
    if not jlink and os.environ.get("JAVA_HOME"):
        candidate = Path(os.environ["JAVA_HOME"]) / "bin" / ("jlink.exe" if os.name == "nt" else "jlink")
        jlink = str(candidate) if candidate.is_file() else None
    if not jlink:
        raise SystemExit(
            "jlink не найден: установите JDK 17 и добавьте его bin в PATH (или задайте JAVA_HOME)"
        )
    subprocess.run(
        [
            jlink,
            "--add-modules",
            "java.se,jdk.crypto.ec,jdk.unsupported,jdk.zipfs",
            "--strip-debug",
            "--no-man-pages",
            "--no-header-files",
            "--output",
            "runtime",
        ],
        cwd=root,
        check=True,
    )
    marker.write_text(expected_host + "\n", encoding="utf-8")
