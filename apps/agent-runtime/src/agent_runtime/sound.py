"""The agent's sound card: a silent virtual one (PulseAudio's null sink) that its browser plays into, so that during a
browser hand-over the owner can hear the page (a captcha's audio challenge). Nothing is recorded unless the owner turns
sound on in that hand-over, and what is recorded goes only to them, sealed (browser_relay.py). The agent never hears it.

Chromium connects to the sound server when it starts, so the card is set up when the runtime starts, before any browser.
"""

from __future__ import annotations

import array
import math
import shutil
import subprocess
import threading
from collections.abc import Callable

SINK = "fleet"
#-- speech is clear at 16 kHz mono; 200 ms a chunk keeps each message small (~9 KB sealed)
RATE = 16_000
CHUNK_S = 0.2
CHUNK_BYTES = int(RATE * CHUNK_S) * 2
#-- below this (RMS of 16-bit samples) a chunk is silence and isn't sent
SILENCE_RMS = 30


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(list(args), capture_output=True, text=True, timeout=15, check=False)


def sink_ready() -> bool:
    try:
        return SINK in run("pactl", "list", "short", "sinks").stdout.split()
    except (OSError, subprocess.SubprocessError):
        return False


def start_sound_card(log: Callable[[str], None]) -> bool:
    """The sound server and its virtual card, set as the default output. False where there is none (no PulseAudio in this
    image, a developer's machine): hand-overs are then silent."""
    if not shutil.which("pulseaudio") or not shutil.which("pactl"):
        return False
    try:
        if run("pactl", "info").returncode != 0:
            run("pulseaudio", "--daemonize", "--exit-idle-time=-1", "--disallow-exit")
        if not sink_ready():
            run("pactl", "load-module", "module-null-sink", f"sink_name={SINK}")
        run("pactl", "set-default-sink", SINK)
    except (OSError, subprocess.SubprocessError) as error:
        log(f"sound: no sound card ({error})")
        return False
    ready = sink_ready()
    if not ready:
        log("sound: the sound card didn't start; hand-overs are silent")
    return ready


def silent(chunk: bytes) -> bool:
    samples = array.array("h", chunk[: len(chunk) - len(chunk) % 2])
    return not samples or math.sqrt(sum(sample * sample for sample in samples) / len(samples)) < SILENCE_RMS


class Recorder:
    """What the browser plays, while it runs: `on_chunk` gets each 200 ms of sound that isn't silence."""

    def __init__(self, on_chunk: Callable[[bytes], None]) -> None:
        self.on_chunk = on_chunk
        self.process: subprocess.Popen | None = None

    def start(self) -> bool:
        if self.process and self.process.poll() is None:
            return True
        if not shutil.which("parec") or not sink_ready():
            return False
        self.process = subprocess.Popen(
            ["parec", "-d", f"{SINK}.monitor", "--format=s16le", f"--rate={RATE}", "--channels=1", "--latency-msec=50"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        threading.Thread(target=self.read, args=(self.process,), name="sound", daemon=True).start()
        return True

    def read(self, process: subprocess.Popen) -> None:
        stream = process.stdout
        while stream and process.poll() is None:
            chunk = stream.read(CHUNK_BYTES)
            if not chunk:
                break
            if not silent(chunk):
                self.on_chunk(chunk)

    def stop(self) -> None:
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
        self.process = None
