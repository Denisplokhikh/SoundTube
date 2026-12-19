"""Release unused Python memory when the desktop window is hidden and idle."""
from __future__ import annotations

import ctypes
import gc
import os
import sys


def _empty_working_set_windows() -> bool:
    try:
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.EmptyWorkingSet.argtypes = [wintypes.HANDLE]
        psapi.EmptyWorkingSet.restype = wintypes.BOOL
        return bool(psapi.EmptyWorkingSet(kernel32.GetCurrentProcess()))
    except Exception:
        return False


def _malloc_trim_linux() -> bool:
    try:
        libc = ctypes.CDLL("libc.so.6")
        libc.malloc_trim.argtypes = [ctypes.c_size_t]
        libc.malloc_trim.restype = ctypes.c_int
        return bool(libc.malloc_trim(0))
    except Exception:
        return False


def release_unused_memory() -> dict:
    """Collect cyclic garbage and page out the idle working set.

    Emptying the working set releases physical pages to the OS while the
    process stays responsive: pages are faulted back in on the next request
    instead of paying a multi-second Python sidecar cold start on tray restore.
    """
    collected = gc.collect()
    trimmed = False
    if os.name == "nt":
        trimmed = _empty_working_set_windows()
    elif sys.platform.startswith("linux"):
        trimmed = _malloc_trim_linux()
    return {"collected": collected, "trimmed": trimmed}
