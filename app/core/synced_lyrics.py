"""Additional timed lyrics sources. Return standard LRC for the existing player."""

import logging
import re
from xml.etree import ElementTree as ET

import httpx

from app.config import settings

logger = logging.getLogger(__name__)
USER_AGENT = "SoundTube (https://github.com/Denisplokhikh/SoundTube; Denisplokhikh@users.noreply.github.com)"


def ttml_to_lrc(xml: str) -> str:
    if not xml or "<!DOCTYPE" in xml:
        return ""
    lines = []
    for p in ET.fromstring(xml).iterfind(".//{*}body//{*}p"):
        start = p.get("begin") or next((el.get("begin") for el in p.iter() if el.get("begin")), "")
        text = " ".join("".join(p.itertext()).split())
        if not text or not re.fullmatch(r"(?:\d{1,3}:){0,2}\d{1,5}(?:\.\d+)?(?:ms|s)?", start):
            continue
        seconds = 0.0
        for part in start.rstrip("ms").split(":"):
            seconds = seconds * 60 + float(part)
        ms = round(seconds if start.endswith("ms") else seconds * 1000)
        if ms < 60_000_000:
            lines.append(f"[{ms // 60000:02}:{ms // 1000 % 60:02}.{ms % 1000:03}]{text}")
    return "\n".join(lines)


async def _better(client, title, artist, duration):
    params = {"s": title, "a": artist}
    if duration:
        params["d"] = duration
    response = await client.get("https://lyrics-api.boidu.dev/getLyrics", params=params)
    return ttml_to_lrc(response.json()["ttml"]) if response.is_success else ""


async def _red(client, title, artist, duration):
    response = await client.get("https://lrc.red/search.json", params={"q": f"{title} {artist}"})
    if response.is_success:
        for hit in response.json()["hits"]:
            if (hit["title"].casefold() == title.casefold() and hit["artist"].casefold() == artist.casefold()
                    and (not duration or abs(hit["duration"] - duration) <= 5)
                    and re.fullmatch(r"[A-Z0-9]{12}", hit["isrc"])):
                result = await client.get(f"https://lrc.red/s/{hit['isrc']}.ttml")
                return ttml_to_lrc(result.text) if result.is_success else ""
    return ""


async def fetch_synced(title: str, artist: str, duration: float | None) -> str:
    if not title or not artist:
        return ""
    async with httpx.AsyncClient(timeout=8, proxy=settings.proxy, headers={"User-Agent": USER_AGENT}) as client:
        for name, fetch in (("BetterLyrics", _better), ("lrc.red", _red)):
            try:
                lrc = await fetch(client, title, artist, round(duration or 0))
                if lrc:
                    return f"[by:{name}]\n{lrc}"
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, ET.ParseError):
                logger.debug("Invalid or unavailable lyrics from %s", name)
    return ""
