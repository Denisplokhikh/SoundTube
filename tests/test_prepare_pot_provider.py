from __future__ import annotations

import hashlib
import os
import stat
import urllib.error
from pathlib import Path

import pytest

from scripts import prepare_pot_provider as pot

ROOT = Path(__file__).resolve().parents[1]
PAYLOAD = b"MZ" + b"fake-pot-provider-payload" * 8

ASSET_NAMES = {
    ("windows", "x64"): "bgutil-pot-windows-x86_64.exe",
    ("linux", "x64"): "bgutil-pot-linux-x86_64",
    ("linux", "arm64"): "bgutil-pot-linux-aarch64",
}
OUTPUT_NAMES = {
    ("windows", "x64"): "bgutil-ytdlp-pot-provider-rs.exe",
    ("linux", "x64"): "bgutil-ytdlp-pot-provider-rs",
    ("linux", "arm64"): "bgutil-ytdlp-pot-provider-rs",
}


def pin_fake_spec(
    monkeypatch: pytest.MonkeyPatch,
    platform_name: str,
    arch: str,
    payload: bytes = PAYLOAD,
) -> pot.ProviderBinary:
    key = (platform_name, arch)
    spec = pot.ProviderBinary(
        platform=platform_name,
        arch=arch,
        asset_name=ASSET_NAMES[key],
        sha256=hashlib.sha256(payload).hexdigest(),
        file_name=OUTPUT_NAMES[key],
    )
    monkeypatch.setitem(pot.PROVIDER_BINARIES, key, spec)
    return spec


class FakeDownloader:
    def __init__(self, payload: bytes) -> None:
        self.payload = payload
        self.calls: list[tuple[str, Path]] = []

    def __call__(self, url: str, destination: Path) -> None:
        self.calls.append((url, destination))
        destination.write_bytes(self.payload)


class FakeResponse:
    def __init__(self, chunks: list[bytes]) -> None:
        self._chunks = iter(chunks)
        self.closed = False

    def read(self, size: int = -1) -> bytes:
        return next(self._chunks, b"")

    def __enter__(self) -> FakeResponse:
        return self

    def __exit__(self, *exc: object) -> bool:
        self.closed = True
        return False


def test_pinned_specs() -> None:
    assert pot.REPOSITORY == "jim60105/bgutil-ytdlp-pot-provider-rs"
    assert pot.VERSION == "v0.8.1"
    assert pot.MAX_DOWNLOAD_BYTES == 64 * 1024 * 1024

    expected = {
        ("windows", "x64"): (
            "bgutil-pot-windows-x86_64.exe",
            "25d6b05c79176aa792454c3d1727922ca47e56cf11cb1e866615d751819b14a0",
            "bgutil-ytdlp-pot-provider-rs.exe",
        ),
        ("linux", "x64"): (
            "bgutil-pot-linux-x86_64",
            "e7c264a574fa2705b6e5dc62283a8a4e80130f27b9d7e9df44e6b09aa6151a87",
            "bgutil-ytdlp-pot-provider-rs",
        ),
        ("linux", "arm64"): (
            "bgutil-pot-linux-aarch64",
            "4f4a1f681dba45e695e1c14d314517da180a1fd374afd09d634fd80ef6d0284b",
            "bgutil-ytdlp-pot-provider-rs",
        ),
    }
    assert set(pot.PROVIDER_BINARIES) == set(expected)
    for key, (asset_name, sha256, file_name) in expected.items():
        spec = pot.binary_spec(*key)
        assert spec.asset_name == asset_name
        assert spec.sha256 == sha256
        assert spec.file_name == file_name
        assert spec.url == (
            "https://github.com/jim60105/bgutil-ytdlp-pot-provider-rs/"
            f"releases/download/v0.8.1/{asset_name}"
        )
    assert pot.binary_spec("Windows", "X64") == pot.binary_spec("windows", "x64")


def test_pinned_table_stays_in_sync_with_main_kt() -> None:
    source = (
        ROOT / "desktop-music" / "src" / "main" / "kotlin" / "Main.kt"
    ).read_text(encoding="utf-8")
    assert 'const val REPOSITORY = "jim60105/bgutil-ytdlp-pot-provider-rs"' in source
    assert 'const val VERSION = "v0.8.1"' in source
    for spec in pot.PROVIDER_BINARIES.values():
        assert f'"{spec.asset_name}"' in source
        assert f'"{spec.sha256}"' in source
        assert f'"{spec.file_name}"' in source


@pytest.mark.parametrize(
    ("platform_name", "arch"),
    [
        ("macos", "x64"),
        ("freebsd", "arm64"),
        ("windows", "arm64"),
        ("linux", "x86"),
    ],
)
def test_unknown_platform_or_arch_rejected(platform_name: str, arch: str) -> None:
    with pytest.raises(pot.PotProviderError, match="Unsupported platform/arch"):
        pot.binary_spec(platform_name, arch)


@pytest.mark.parametrize(
    ("system", "machine", "expected"),
    [
        ("win32", "AMD64", ("windows", "x64")),
        ("win32", "ARM64", ("windows", "arm64")),
        ("linux", "x86_64", ("linux", "x64")),
        ("linux", "aarch64", ("linux", "arm64")),
    ],
)
def test_detect_host(
    monkeypatch: pytest.MonkeyPatch,
    system: str,
    machine: str,
    expected: tuple[str, str],
) -> None:
    monkeypatch.setattr(pot.sys, "platform", system)
    monkeypatch.setattr(pot.platform, "machine", lambda: machine)
    assert (pot.detect_host_platform(), pot.detect_host_arch()) == expected


def test_detect_host_rejects_unknown(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pot.sys, "platform", "darwin")
    with pytest.raises(pot.PotProviderError, match="Unsupported host platform"):
        pot.detect_host_platform()

    monkeypatch.setattr(pot.platform, "machine", lambda: "riscv64")
    with pytest.raises(pot.PotProviderError, match="Unsupported host architecture"):
        pot.detect_host_arch()


@pytest.mark.parametrize(
    ("platform_name", "arch"),
    [("windows", "x64"), ("linux", "x64"), ("linux", "arm64")],
)
def test_prepare_downloads_verifies_and_installs(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    platform_name: str,
    arch: str,
) -> None:
    spec = pin_fake_spec(monkeypatch, platform_name, arch)
    downloader = FakeDownloader(PAYLOAD)
    output = tmp_path / "out"
    cache = tmp_path / "cache"

    result = pot.prepare_binary(
        platform_name, arch, output, cache, downloader=downloader
    )

    assert result == output / OUTPUT_NAMES[(platform_name, arch)]
    assert result.read_bytes() == PAYLOAD
    cached = cache / spec.asset_name
    assert cached.read_bytes() == PAYLOAD
    assert len(downloader.calls) == 1
    url, temp_path = downloader.calls[0]
    assert url == spec.url
    assert temp_path.parent == cache
    assert temp_path != cached
    assert {entry.name for entry in output.iterdir()} == {result.name}
    assert {entry.name for entry in cache.iterdir()} == {cached.name}


def test_cache_hit_skips_download(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    spec = pin_fake_spec(monkeypatch, "linux", "x64")
    cache = tmp_path / "cache"
    first_output = tmp_path / "out"
    first = FakeDownloader(PAYLOAD)
    pot.prepare_binary("linux", "x64", first_output, cache, downloader=first)
    assert len(first.calls) == 1

    def fail_downloader(url: str, destination: Path) -> None:
        raise AssertionError("downloader must not run on a valid cache hit")

    second_output = tmp_path / "out2"
    result = pot.prepare_binary(
        "linux", "x64", second_output, cache, downloader=fail_downloader
    )
    assert result == second_output / spec.file_name
    assert result.read_bytes() == PAYLOAD
    assert len(first.calls) == 1


def test_force_redownloads_even_with_valid_cache(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin_fake_spec(monkeypatch, "windows", "x64")
    output = tmp_path / "out"
    cache = tmp_path / "cache"
    first = FakeDownloader(PAYLOAD)
    result = pot.prepare_binary("windows", "x64", output, cache, downloader=first)
    assert len(first.calls) == 1
    assert result.read_bytes() == PAYLOAD

    second = FakeDownloader(PAYLOAD)
    result = pot.prepare_binary(
        "windows", "x64", output, cache, force=True, downloader=second
    )
    assert len(second.calls) == 1
    assert result.read_bytes() == PAYLOAD


def test_checksum_mismatch_rejects_download_and_preserves_existing_files(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    spec = pin_fake_spec(monkeypatch, "windows", "x64")
    output = tmp_path / "out"
    cache = tmp_path / "cache"
    output.mkdir()
    cache.mkdir()
    existing_output = output / spec.file_name
    existing_output.write_bytes(b"previous-output")
    existing_cache = cache / spec.asset_name
    existing_cache.write_bytes(PAYLOAD)

    downloader = FakeDownloader(b"tampered" * 10)
    with pytest.raises(pot.PotProviderError, match="SHA-256 mismatch"):
        pot.prepare_binary(
            "windows", "x64", output, cache, force=True, downloader=downloader
        )

    assert existing_output.read_bytes() == b"previous-output"
    assert existing_cache.read_bytes() == PAYLOAD
    assert {entry.name for entry in output.iterdir()} == {existing_output.name}
    assert {entry.name for entry in cache.iterdir()} == {existing_cache.name}


def test_failed_download_cleans_temp_files(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    spec = pin_fake_spec(monkeypatch, "linux", "arm64")
    output = tmp_path / "out"
    cache = tmp_path / "cache"

    with pytest.raises(pot.PotProviderError, match="SHA-256 mismatch"):
        pot.prepare_binary(
            "linux", "arm64", output, cache, downloader=FakeDownloader(b"wrong")
        )

    assert list(cache.iterdir()) == []
    assert list(output.iterdir()) == []
    assert not (cache / spec.asset_name).exists()
    assert not (output / spec.file_name).exists()


def test_corrupt_cache_is_redownloaded(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    spec = pin_fake_spec(monkeypatch, "windows", "x64")
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / spec.asset_name).write_bytes(b"corrupt cache")

    downloader = FakeDownloader(PAYLOAD)
    result = pot.prepare_binary(
        "windows", "x64", tmp_path / "out", cache, downloader=downloader
    )

    assert len(downloader.calls) == 1
    assert result.read_bytes() == PAYLOAD
    assert (cache / spec.asset_name).read_bytes() == PAYLOAD


def test_empty_download_rejected(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    spec = pin_fake_spec(monkeypatch, "linux", "x64")
    output = tmp_path / "out"
    cache = tmp_path / "cache"

    with pytest.raises(pot.PotProviderError, match="empty"):
        pot.prepare_binary(
            "linux", "x64", output, cache, downloader=FakeDownloader(b"")
        )

    assert not (cache / spec.asset_name).exists()
    assert not (output / spec.file_name).exists()
    assert list(cache.iterdir()) == []
    assert list(output.iterdir()) == []


def test_oversized_download_rejected(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(pot, "MAX_DOWNLOAD_BYTES", 32)
    payload = b"x" * 33
    spec = pin_fake_spec(monkeypatch, "linux", "x64", payload)
    output = tmp_path / "out"
    cache = tmp_path / "cache"

    with pytest.raises(pot.PotProviderError, match="too large"):
        pot.prepare_binary(
            "linux", "x64", output, cache, downloader=FakeDownloader(payload)
        )

    assert not (cache / spec.asset_name).exists()
    assert not (output / spec.file_name).exists()
    assert list(cache.iterdir()) == []
    assert list(output.iterdir()) == []


def test_download_asset_streams_with_urllib(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[tuple[str, float | None]] = []

    def fake_urlopen(url: str, timeout: float | None = None) -> FakeResponse:
        calls.append((url, timeout))
        return FakeResponse([b"first-", b"second"])

    monkeypatch.setattr(pot.urllib.request, "urlopen", fake_urlopen)
    destination = tmp_path / "asset.bin"
    pot.download_asset(
        "https://example.invalid/release/asset", destination, timeout=12.5
    )

    assert destination.read_bytes() == b"first-second"
    assert calls == [("https://example.invalid/release/asset", 12.5)]


def test_download_asset_rejects_stream_over_max(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(pot, "MAX_DOWNLOAD_BYTES", 8)
    monkeypatch.setattr(
        pot.urllib.request,
        "urlopen",
        lambda url, timeout=None: FakeResponse([b"12345", b"67890"]),
    )
    destination = tmp_path / "too-big.bin"

    with pytest.raises(pot.PotProviderError, match="maximum size"):
        pot.download_asset("https://example.invalid/big", destination)

    assert destination.read_bytes() == b"12345"


def test_download_asset_rejects_empty_stream(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(
        pot.urllib.request,
        "urlopen",
        lambda url, timeout=None: FakeResponse([]),
    )

    with pytest.raises(pot.PotProviderError, match="empty"):
        pot.download_asset(
            "https://example.invalid/empty", tmp_path / "empty.bin"
        )


def test_download_asset_wraps_url_errors(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def failing_urlopen(url: str, timeout: float | None = None) -> FakeResponse:
        raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)

    monkeypatch.setattr(pot.urllib.request, "urlopen", failing_urlopen)

    with pytest.raises(pot.PotProviderError, match="404"):
        pot.download_asset(
            "https://example.invalid/missing", tmp_path / "missing.bin"
        )


def test_install_sets_0755_when_posix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin_fake_spec(monkeypatch, "linux", "x64")
    chmod_calls: list[tuple[Path, int]] = []
    monkeypatch.setattr(pot, "IS_POSIX", True)
    monkeypatch.setattr(
        pot,
        "_chmod",
        lambda path, mode: chmod_calls.append((Path(path), mode)),
    )

    result = pot.prepare_binary(
        "linux",
        "x64",
        tmp_path / "out",
        tmp_path / "cache",
        downloader=FakeDownloader(PAYLOAD),
    )

    assert result.read_bytes() == PAYLOAD
    assert len(chmod_calls) == 1
    chmod_path, mode = chmod_calls[0]
    assert chmod_path.parent == tmp_path / "out"
    assert mode == 0o755


def test_install_skips_chmod_when_not_posix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin_fake_spec(monkeypatch, "windows", "x64")
    monkeypatch.setattr(pot, "IS_POSIX", False)
    monkeypatch.setattr(
        pot,
        "_chmod",
        lambda *args: pytest.fail("chmod must not run on non-POSIX hosts"),
    )

    result = pot.prepare_binary(
        "windows",
        "x64",
        tmp_path / "out",
        tmp_path / "cache",
        downloader=FakeDownloader(PAYLOAD),
    )

    assert result.read_bytes() == PAYLOAD


@pytest.mark.skipif(os.name == "nt", reason="POSIX executable bits need a POSIX host")
def test_output_is_executable_on_posix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin_fake_spec(monkeypatch, "linux", "x64")
    result = pot.prepare_binary(
        "linux",
        "x64",
        tmp_path / "out",
        tmp_path / "cache",
        downloader=FakeDownloader(PAYLOAD),
    )
    assert stat.S_IMODE(result.stat().st_mode) == 0o755


def test_cli_downloads_with_module_downloader(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    spec = pin_fake_spec(monkeypatch, "linux", "arm64")
    calls: list[tuple[str, Path]] = []

    def fake_download(url: str, destination: Path) -> None:
        calls.append((url, destination))
        destination.write_bytes(PAYLOAD)

    monkeypatch.setattr(pot, "download_asset", fake_download)
    output = tmp_path / "out"
    cache = tmp_path / "cache"

    code = pot.main(
        [
            "--platform",
            "linux",
            "--arch",
            "arm64",
            "--output",
            str(output),
            "--cache-dir",
            str(cache),
        ]
    )

    assert code == 0
    result = output / spec.file_name
    assert result.read_bytes() == PAYLOAD
    assert calls and calls[0][0] == spec.url
    assert capsys.readouterr().out.strip() == str(result)


def test_cli_cache_hit_and_force(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin_fake_spec(monkeypatch, "windows", "x64")
    downloader = FakeDownloader(PAYLOAD)
    monkeypatch.setattr(pot, "download_asset", downloader)
    args = [
        "--platform",
        "windows",
        "--arch",
        "x64",
        "--output",
        str(tmp_path / "out"),
        "--cache-dir",
        str(tmp_path / "cache"),
    ]

    assert pot.main(args) == 0
    assert len(downloader.calls) == 1
    assert pot.main(args) == 0
    assert len(downloader.calls) == 1
    assert pot.main([*args, "--force"]) == 0
    assert len(downloader.calls) == 2


def test_cli_defaults_to_host_platform_and_arch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(pot, "detect_host_platform", lambda: "linux")
    monkeypatch.setattr(pot, "detect_host_arch", lambda: "arm64")
    spec = pin_fake_spec(monkeypatch, "linux", "arm64")
    downloader = FakeDownloader(PAYLOAD)
    monkeypatch.setattr(pot, "download_asset", downloader)

    code = pot.main(
        ["--output", str(tmp_path / "out"), "--cache-dir", str(tmp_path / "cache")]
    )

    assert code == 0
    assert len(downloader.calls) == 1
    assert (tmp_path / "out" / spec.file_name).read_bytes() == PAYLOAD


def test_cli_rejects_unknown_platform(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as error:
        pot.main(
            ["--platform", "macos", "--arch", "x64", "--output", str(tmp_path)]
        )

    assert error.value.code == 2
    assert "invalid choice" in capsys.readouterr().err


def test_cli_rejects_unsupported_platform_arch_pair(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as error:
        pot.main(
            ["--platform", "windows", "--arch", "arm64", "--output", str(tmp_path)]
        )

    assert error.value.code == 1
    assert "Unsupported platform/arch" in capsys.readouterr().err
