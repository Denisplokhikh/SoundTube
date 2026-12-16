"""Pre-download and verify the pinned bgutil-ytdlp-pot-provider-rs binary.

The desktop helper (desktop-music/src/main/kotlin/Main.kt) downloads the same
pinned release on demand into <dataDir>/bgutil-pot-provider/. This script lets
release/build steps prepare that file ahead of time with SHA-256 verification.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import os
import platform
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

REPOSITORY = "jim60105/bgutil-ytdlp-pot-provider-rs"
VERSION = "v0.8.1"
MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
DOWNLOAD_TIMEOUT_SECONDS = 300
CHUNK_SIZE = 64 * 1024
EXECUTABLE_MODE = 0o755
DEFAULT_CACHE_DIR = Path("build") / "pot-provider-cache"
PLATFORMS = ("windows", "linux")
ARCHES = ("x64", "arm64")

IS_POSIX = os.name == "posix"


class PotProviderError(RuntimeError):
    """Raised when the pinned provider binary cannot be prepared."""


@dataclass(frozen=True)
class ProviderBinary:
    platform: str
    arch: str
    asset_name: str
    sha256: str
    file_name: str

    @property
    def url(self) -> str:
        return f"https://github.com/{REPOSITORY}/releases/download/{VERSION}/{self.asset_name}"


# Keep in sync with binarySpec() in desktop-music/src/main/kotlin/Main.kt.
PROVIDER_BINARIES: dict[tuple[str, str], ProviderBinary] = {
    ("windows", "x64"): ProviderBinary(
        platform="windows",
        arch="x64",
        asset_name="bgutil-pot-windows-x86_64.exe",
        sha256="25d6b05c79176aa792454c3d1727922ca47e56cf11cb1e866615d751819b14a0",
        file_name="bgutil-ytdlp-pot-provider-rs.exe",
    ),
    ("linux", "x64"): ProviderBinary(
        platform="linux",
        arch="x64",
        asset_name="bgutil-pot-linux-x86_64",
        sha256="e7c264a574fa2705b6e5dc62283a8a4e80130f27b9d7e9df44e6b09aa6151a87",
        file_name="bgutil-ytdlp-pot-provider-rs",
    ),
    ("linux", "arm64"): ProviderBinary(
        platform="linux",
        arch="arm64",
        asset_name="bgutil-pot-linux-aarch64",
        sha256="4f4a1f681dba45e695e1c14d314517da180a1fd374afd09d634fd80ef6d0284b",
        file_name="bgutil-ytdlp-pot-provider-rs",
    ),
}

Downloader = Callable[[str, Path], None]


def binary_spec(platform_name: str, arch: str) -> ProviderBinary:
    """Return the pinned binary spec for an OS/architecture pair."""

    key = (platform_name.strip().lower(), arch.strip().lower())
    spec = PROVIDER_BINARIES.get(key)
    if spec is None:
        supported = ", ".join(f"{name}/{cpu}" for name, cpu in PROVIDER_BINARIES)
        raise PotProviderError(
            f"Unsupported platform/arch: {platform_name}/{arch} (supported: {supported})"
        )
    return spec


def detect_host_platform() -> str:
    if sys.platform.startswith("win"):
        return "windows"
    if sys.platform.startswith("linux"):
        return "linux"
    raise PotProviderError(
        f"Unsupported host platform: {sys.platform}; pass --platform and --arch"
    )


def detect_host_arch() -> str:
    machine = platform.machine().lower()
    if machine in {"amd64", "x86_64", "x64"}:
        return "x64"
    if machine in {"arm64", "aarch64"}:
        return "arm64"
    raise PotProviderError(
        f"Unsupported host architecture: {machine}; pass --platform and --arch"
    )


def _sha256(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _chmod(path: Path, mode: int) -> None:
    os.chmod(path, mode)


def _make_executable(path: Path) -> None:
    if IS_POSIX:
        _chmod(path, EXECUTABLE_MODE)


def download_asset(
    url: str,
    destination: Path,
    *,
    max_bytes: int | None = None,
    timeout: float = DOWNLOAD_TIMEOUT_SECONDS,
) -> None:
    """Stream a URL into destination, rejecting empty or oversized responses."""

    limit = MAX_DOWNLOAD_BYTES if max_bytes is None else max_bytes
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        response = urllib.request.urlopen(url, timeout=timeout)
    except (urllib.error.URLError, OSError) as error:
        raise PotProviderError(f"Could not download {url}: {error}") from error

    total = 0
    try:
        with response, destination.open("wb") as target:
            while True:
                chunk = response.read(CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise PotProviderError(
                        f"Download exceeds maximum size of {limit} bytes: {url}"
                    )
                target.write(chunk)
    except PotProviderError:
        raise
    except (OSError, http.client.HTTPException) as error:
        raise PotProviderError(f"Download failed for {url}: {error}") from error
    if total == 0:
        raise PotProviderError(f"Downloaded file is empty: {url}")


def _cached_asset_matches(path: Path, spec: ProviderBinary) -> bool:
    try:
        if not path.is_file():
            return False
        size = path.stat().st_size
        if size <= 0 or size > MAX_DOWNLOAD_BYTES:
            return False
        return _sha256(path) == spec.sha256
    except OSError:
        return False


def _verify_asset(path: Path, spec: ProviderBinary) -> None:
    if not path.is_file():
        raise PotProviderError(f"Download did not produce a file: {spec.asset_name}")
    size = path.stat().st_size
    if size == 0:
        raise PotProviderError(f"Downloaded asset is empty: {spec.asset_name}")
    if size > MAX_DOWNLOAD_BYTES:
        raise PotProviderError(
            f"Downloaded asset is too large: {spec.asset_name} "
            f"({size} bytes; limit {MAX_DOWNLOAD_BYTES})"
        )
    actual = _sha256(path)
    if actual != spec.sha256:
        raise PotProviderError(
            f"SHA-256 mismatch for {spec.asset_name}: "
            f"expected {spec.sha256}, got {actual}"
        )


def _download_to_cache(spec: ProviderBinary, cache_path: Path, downloader: Downloader) -> None:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(
        prefix=f".{spec.asset_name}.", suffix=".download", dir=cache_path.parent
    )
    os.close(handle)
    temporary = Path(temporary_name)
    try:
        downloader(spec.url, temporary)
        _verify_asset(temporary, spec)
        os.replace(temporary, cache_path)
    finally:
        temporary.unlink(missing_ok=True)


def _install_binary(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(
        prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(handle, "wb") as target, source.open("rb") as origin:
            shutil.copyfileobj(origin, target, length=CHUNK_SIZE)
            target.flush()
            os.fsync(target.fileno())
        _make_executable(temporary)
        os.replace(temporary, destination)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def prepare_binary(
    platform_name: str,
    arch: str,
    output_dir: Path,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    *,
    force: bool = False,
    downloader: Downloader | None = None,
) -> Path:
    """Ensure the verified binary exists in output_dir and return its path."""

    spec = binary_spec(platform_name, arch)
    fetch = download_asset if downloader is None else downloader
    output_dir = Path(output_dir)
    cache_dir = Path(cache_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)

    cache_path = cache_dir / spec.asset_name
    if force or not _cached_asset_matches(cache_path, spec):
        _download_to_cache(spec, cache_path, fetch)

    destination = output_dir / spec.file_name
    _install_binary(cache_path, destination)
    return destination


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--platform",
        choices=PLATFORMS,
        help="target operating system (default: host platform)",
    )
    parser.add_argument(
        "--arch",
        choices=ARCHES,
        help="target CPU architecture (default: host architecture)",
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="directory for bgutil-ytdlp-pot-provider-rs[.exe]",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=DEFAULT_CACHE_DIR,
        help=f"verified download cache (default: {DEFAULT_CACHE_DIR})",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="re-download even when the cached asset matches its checksum",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        platform_name = args.platform or detect_host_platform()
        arch = args.arch or detect_host_arch()
        destination = prepare_binary(
            platform_name,
            arch,
            args.output,
            args.cache_dir,
            force=args.force,
        )
    except (PotProviderError, OSError) as error:
        parser.exit(1, f"error: {error}\n")
    print(destination)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
