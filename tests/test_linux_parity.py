from pathlib import Path
from types import SimpleNamespace

import pytest

from app.core import innertube, youtube_session


def test_private_session_files_are_chmod_0600(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    calls = []
    real_chmod = youtube_session.os.chmod

    def chmod(path, mode):
        calls.append((Path(path).name, mode))
        return real_chmod(path, mode)

    monkeypatch.setattr(youtube_session.os, "chmod", chmod)
    monkeypatch.setattr(
        youtube_session,
        "validate_cookie",
        lambda cookie: {
            "cookie": youtube_session._clean_cookie(cookie),
            "visitor_data": "vd",
            "data_sync_id": "ds",
            "auth_user": "0",
            "name": "Listener",
        },
    )
    youtube_session.save_from_cookie("SAPISID=secret; SID=x")
    assert ("youtube_session.json.tmp", 0o600) in calls
    assert ("youtube_session.json", 0o600) in calls
    assert ("youtube_accounts.json.tmp", 0o600) in calls
    assert ("youtube_accounts.json", 0o600) in calls

    calls.clear()
    jar = youtube_session.netscape_cookie_file()
    assert jar is not None and jar.is_file()
    assert ("youtube_session.cookies.txt", 0o600) in calls

    calls.clear()
    assert youtube_session.netscape_cookie_file() == jar
    assert ("youtube_session.cookies.txt", 0o600) in calls
    youtube_session.clear()


@pytest.mark.asyncio
async def test_terminate_kills_helper_process_group_on_posix(monkeypatch):
    killed = []

    class Proc:
        returncode = None
        pid = 4321
        waited = False

        def kill(self):
            raise AssertionError("should kill the whole process group")

        async def wait(self):
            self.waited = True
            return -9

    proc = Proc()
    monkeypatch.setattr(innertube, "signal", SimpleNamespace(SIGKILL=9))
    monkeypatch.setattr(
        innertube,
        "os",
        SimpleNamespace(
            name="posix",
            killpg=lambda pgid, sig: killed.append((pgid, sig)),
            getpgid=lambda pid: pid + 100,
        ),
    )
    await innertube._terminate(proc)
    assert killed == [(4421, 9)]
    assert proc.waited


@pytest.mark.asyncio
async def test_terminate_falls_back_to_single_kill(monkeypatch):
    class Proc:
        returncode = None
        pid = 9
        killed = False
        waited = False

        def kill(self):
            self.killed = True

        async def wait(self):
            self.waited = True
            return -9

    def missing(_pid):
        raise ProcessLookupError

    proc = Proc()
    monkeypatch.setattr(
        innertube,
        "os",
        SimpleNamespace(name="posix", killpg=None, getpgid=missing),
    )
    await innertube._terminate(proc)
    assert proc.killed and proc.waited


@pytest.mark.asyncio
async def test_sabr_launch_failure_returns_none(monkeypatch):
    async def launch(*_args):
        raise OSError("java missing")

    monkeypatch.setattr(innertube, "_process", object())
    monkeypatch.setattr(innertube, "_launch", launch)
    try:
        assert await innertube.sabr("abcdefgh123") is None
    finally:
        monkeypatch.setattr(innertube, "_process", None)
