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


def initial_and_reminder(waveform, speech, fragments=()):
    if len(waveform) > 2 or len(speech) > 2 or len(fragments) > 2:
        return False
    # Treat a waveform and an ASR window starting within a second as the same
    # playback. Either method can be the only one to recognize a turn.
    onsets = waveform + [onset for onset in speech
                         if all(abs(onset - hit) > 1.0 for hit in waveform)]
    onsets = sorted(onsets + [onset for onset in fragments
                              if all(abs(onset - hit) > 1.0 for hit in onsets)])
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


def _fragment_scores(caller, prompt, candidate):
    """Measure five ordered parts of the packaged question around a candidate onset."""
    import numpy as np

    scores, positions = [], []
    width, jitter = round(.16 * RATE), round(.12 * RATE)
    for fifth in range(5):
        begin = len(prompt) * fifth // 5
        end = len(prompt) * (fifth + 1) // 5
        # Compare the loudest 160 ms in each disjoint fifth at its expected
        # position. Small shifts can accumulate across the caller's RTP frames.
        offset = max(range(begin, end - width + 1, RATE // 100),
                     key=lambda k: prompt[k:k + width] @ prompt[k:k + width])
        reference = prompt[offset:offset + width] - prompt[offset:offset + width].mean()
        lo = max(0, candidate + offset - jitter)
        hi = min(len(caller), candidate + offset + jitter + width)
        samples = caller[lo:hi]
        energy = np.cumsum(np.r_[0, samples ** 2])
        score = np.correlate(samples, reference, mode="valid")
        score /= np.sqrt(np.maximum(1, energy[width:] - energy[:-width]) * (reference @ reference))
        strongest = int(np.argmax(score))
        scores.append(score[strongest])
        positions.append(lo + strongest)
    return scores if all(np.diff(positions) > 0) else [0.] * 5


def _fragment_onsets(caller, prompt, correlation, start, stop):
    import numpy as np

    above = np.flatnonzero(correlation[start:stop + 1] >= .40) + start
    onsets = []
    for region in np.split(above, np.flatnonzero(np.diff(above) >= len(prompt)) + 1):
        if not len(region):
            continue
        candidate = int(region[np.argmax(correlation[region])])
        scores = _fragment_scores(caller, prompt, candidate)
        # Require evidence from the whole phrase, in order, and near-exact
        # identity in at least four of the five separately aligned fragments.
        if min(scores) >= .70 and sum(score >= .90 for score in scores) >= 4:
            onsets.append(round(candidate / RATE, 3))
    return onsets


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
        # A strong prefix surrounded by silence can cross the full-template
        # threshold on its own. Qualify farewell evidence across the whole phrase.
        qualified = [onset for onset in hits
                     if min(_fragment_scores(caller, prompt, round(onset * RATE))) >= .55]
        capture_info["qualified_waveform_onsets_s"] = qualified
        if len(qualified) == 1 or (not qualified and speech_onset is not None and len(caller) >= width):
            # One recognized question can be either playback. Show the strongest fingerprint
            # in each possible companion window, even when it misses the gate.
            onset = qualified[0] if qualified else speech_onset
            capture_info["anchor"] = {"source": "waveform" if qualified else "speech", "onset_s": onset}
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
                    "fragment_onsets_s": _fragment_onsets(caller, prompt, correlation, start, stop),
                }
    windows = []
    for region in np.split(voiced, np.flatnonzero(np.diff(voiced) > 30) + 1):
        if not len(region) or region[-1] - region[0] < 12:
            continue
        start = max(0, (region[0] - 3) * frame)
        end = min(len(caller), (region[-1] + 4) * frame)
        windows.append((float(start) / RATE, wav_bytes(RATE, payload[start*2:end*2])))
    return hits, peak, windows
