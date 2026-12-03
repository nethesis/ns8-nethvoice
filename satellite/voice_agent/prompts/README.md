# Consultation prompts

These are mono, 8 kHz G.711 μ-law recordings padded with silence to 20 ms frames. Satellite plays the file to the caller when an attended GPT-Live consultation needs a reason.

| File | Recorded words | Source voice |
|---|---|---|
| `it-reason.ulaw` | Qual è il motivo della chiamata? | [Piper Paola medium, CC0 dataset](https://huggingface.co/rhasspy/piper-voices/blob/main/it/it_IT/paola/medium/MODEL_CARD) |
| `en-reason.ulaw` | What is the reason for your call? | [Piper LJ Speech medium, public-domain dataset](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/ljspeech/medium/MODEL_CARD) |

Generated offline with Piper 1.8.0. The installed images need only the recordings.
