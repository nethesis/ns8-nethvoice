"""Fingerprint the packaged consultation question on synthetic caller audio."""
import io
from pathlib import Path
import re
import subprocess
import unicodedata
import wave

from media import wav_bytes


RATE = 8000
REASON_QUESTION = r"qual.{1,5}il motivo della chiamata"
PROMPTS = Path(__file__).resolve().parents[2] / "satellite" / "voice_agent" / "prompts"


def initial_and_reminder(waveform, speech):
    if len(waveform) > 2 or len(speech) > 2:
        return False
    # Treat a waveform and an ASR window starting within a second as the same
    # playback. Either method can be the only one to recognize a turn.
    onsets = sorted(waveform + [onset for onset in speech
                                if all(abs(onset - hit) > 1.0 for hit in waveform)])
    return len(onsets) == 2 and 8 <= onsets[1] - onsets[0] <= 13


def transcribed_questions(words, offset):
    """Return each question's spoken onset, even inside a longer audio turn."""
    for pos, (_, start) in enumerate(words):
        for count in (5, 6):
            text = " ".join(word for word, _ in words[pos:pos + count]).casefold()
            normalized = "".join(c for c in unicodedata.normalize("NFKD", text)
                                 if not unicodedata.combining(c))
            if re.fullmatch(REASON_QUESTION, normalized.strip(" .,!?")):
                yield round(offset + start, 3)
                break


def question_windows(audio, language, *, capture_info=None, speech_onset=None):
    import numpy as np

    with wave.open(io.BytesIO(audio), "rb") as wav:
        rate = wav.getframerate()
        payload = wav.readframes(wav.getnframes())
    if rate != RATE:
        payload = subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-f", "wav", "-i", "pipe:0",
             "-ar", str(RATE), "-ac", "1", "-f", "s16le", "pipe:1"],
            input=audio, capture_output=True, check=True, timeout=20).stdout
    caller = np.frombuffer(payload, dtype="<i2").astype(float)
    encoded = 255 - np.frombuffer((PROMPTS / f"{language}-reason.ulaw").read_bytes(),
                                 dtype=np.uint8).astype(int)
    sign = np.where(encoded & 128, -1, 1)
    prompt = ((((encoded & 15) * 8 + 132) << ((encoded >> 4) & 7)) - 132) * sign
    prompt = prompt.astype(float) - prompt.mean()
    width = len(prompt)
    hits, peak = [], 0.0
    if len(caller) >= width:
        # Find the normalized correlation at every possible sample alignment.
        nfft = 1 << (len(caller) + width - 2).bit_length()
        correlation = np.fft.irfft(np.fft.rfft(caller, nfft) *
                                   np.fft.rfft(prompt[::-1], nfft), nfft)[width-1:len(caller)]
        energy = np.cumsum(np.r_[0, caller ** 2])
        correlation /= np.sqrt(np.maximum(1, energy[width:] - energy[:-width]) * (prompt @ prompt))
        peak = round(float(correlation.max()), 3)
        above = np.flatnonzero(correlation >= .55)
        for region in np.split(above, np.flatnonzero(np.diff(above) >= width) + 1):
            if len(region):
                hits.append(round(float(region[np.argmax(correlation[region])]) / RATE, 3))

    # Score separate audible turns if network playback altered the waveform.
    # Whole-call ASR can miss repeated words surrounded by long silence.
    frame = RATE // 50
    blocks = caller[:len(caller) // frame * frame].reshape(-1, frame)
    voiced = np.flatnonzero(np.mean(blocks ** 2, axis=1) > 180 ** 2)
    if capture_info is not None:
        capture_info["duration_s"] = round(len(caller) / RATE, 3)
        if len(hits) == 1 or (not hits and speech_onset is not None and len(caller) >= width):
            # One recognized question can be either playback. Show the strongest fingerprint
            # in each possible companion window, even when it misses the gate.
            onset = hits[0] if hits else speech_onset
            capture_info["anchor"] = {"source": "waveform" if hits else "speech", "onset_s": onset}
            anchor = round(onset * RATE)
            for label, low, high in (("earlier", -13, -8), ("later", 8, 13)):
                start = max(0, anchor + low * RATE)
                stop = min(len(correlation) - 1, anchor + high * RATE)
                if start > stop:
                    capture_info[label] = {"captured_onsets_s": None}
                    continue
                best = start + int(np.argmax(correlation[start:stop + 1]))
                active = (voiced * frame >= start) & (voiced * frame < stop + width)
                capture_info[label] = {
                    "captured_onsets_s": [round(start / RATE, 3), round(stop / RATE, 3)],
                    "peak": round(float(correlation[best]), 3),
                    "peak_onset_s": round(best / RATE, 3),
                    "signal_ms": int(np.count_nonzero(active)) * 20,
                }
    windows = []
    for region in np.split(voiced, np.flatnonzero(np.diff(voiced) > 30) + 1):
        if not len(region) or region[-1] - region[0] < 12:
            continue
        start = max(0, (region[0] - 3) * frame)
        end = min(len(caller), (region[-1] + 4) * frame)
        windows.append((float(start) / RATE, wav_bytes(RATE, payload[start*2:end*2])))
    return hits, peak, windows
