#!/usr/bin/env python3
"""Image build check: the pinned faster-whisper / PyAV / onnxruntime combination can decode audio and run VAD.

Catches library API breaks (e.g. PyAV 19 removing av.open(metadata_errors=…)) at build time instead of as a
422 on the first real /stt call. Needs no model files."""
import io
import math
import struct
import wave

from faster_whisper.audio import decode_audio
from faster_whisper.vad import VadOptions, get_speech_timestamps

buf = io.BytesIO()
with wave.open(buf, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(22050)          # Piper's output rate: forces a resample to 16 kHz
    w.writeframes(b"".join(struct.pack("<h", int(6000 * math.sin(i / 7))) for i in range(22050)))
audio = decode_audio(io.BytesIO(buf.getvalue()))
assert audio.ndim == 1 and abs(len(audio) - 16000) < 400, audio.shape
get_speech_timestamps(audio, VadOptions())
import piper  # noqa: E402,F401  (espeak-ng bridge loads)

print(f"selfcheck ok: decoded {len(audio)} samples @16 kHz, VAD ran")
