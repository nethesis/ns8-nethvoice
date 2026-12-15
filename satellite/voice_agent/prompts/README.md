# Consultation prompts

These legacy mono, 8 kHz G.711 μ-law recordings are padded with silence to 20 ms frames. The E2E runner uses them to detect regressions. GPT-Live asks for the reason using the current Receptionist voice.

| File | Recorded words | Source voice |
|---|---|---|
| `it-reason.ulaw` | Qual è il motivo della chiamata? | [Piper Paola medium, CC0 dataset](https://huggingface.co/rhasspy/piper-voices/blob/main/it/it_IT/paola/medium/MODEL_CARD) |
| `en-reason.ulaw` | What is the reason for your call? | [Piper LJ Speech medium, public-domain dataset](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/ljspeech/medium/MODEL_CARD) |

Generated offline with Piper 1.8.0.
