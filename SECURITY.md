# Security Policy

## Supported versions

Security fixes are provided for the latest desktop release (2.x) and the latest Android release (1.x). Please update to the newest release before reporting an issue.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report them privately through GitHub's private vulnerability reporting:

https://github.com/Denisplokhikh/SoundTube/security/advisories/new

Please include:

- the affected version and platform (Windows, Linux, Android, Docker/web);
- steps to reproduce or a proof of concept;
- the impact you expect;
- any relevant logs or configuration, with cookies, tokens and personal paths removed.

The maintainer will review the report as soon as possible. Please give the project a reasonable window to release a fix before public disclosure.

## Scope

In scope:

- the desktop app (Tauri shell, Python backend, web UI) and the Android app;
- the LAN web interface and sync, including PIN authentication and session cookies;
- storage and refresh of YouTube sessions and Google OAuth tokens;
- the update manifest and updater signing;
- the Docker image.

Out of scope: vulnerabilities in upstream projects (yt-dlp, InnerTubeX, FFmpeg, Deno, WebView2 and others) should be reported to their maintainers. Also note that using unofficial YouTube Music sessions may violate YouTube's terms of service or affect an account — see the disclaimer in the README.
