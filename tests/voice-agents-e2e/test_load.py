import io
import struct
import unittest
from unittest.mock import Mock
import wave

from load import heard_capacity_prompt, media_events, score_received_greeting


def recorded_audio(amplitude):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as wav:
        wav.setparams((1, 2, 8000, 0, 'NONE', ''))
        wav.writeframes(bytes(320) + struct.pack('<h', amplitude) * 160)
    return buffer.getvalue()


class LoadEvidenceTests(unittest.TestCase):
    def test_silence_unrecognized_audio_and_unmatched_greeting_stay_distinct(self):
        speech = Mock()
        self.assertEqual(score_received_greeting(speech, None)['greeting_evidence'], 'capture_unavailable')
        self.assertEqual(score_received_greeting(speech, (15, recorded_audio(90))), {
            'greetings': 0, 'greeting_evidence': 'below_audio_threshold',
        })
        speech.greeting_words.assert_not_called()
        audio = recorded_audio(1000)
        speech.greeting_words.return_value = []
        self.assertEqual(score_received_greeting(speech, (15, audio)), {
            'greetings': 0, 'greeting_evidence': 'audio_unrecognized', 'first_audible_frame_ms': 35,
        })
        speech.greeting_words.return_value = [('attenda', .1)]
        self.assertEqual(score_received_greeting(speech, (15, audio))['greeting_evidence'], 'words_unmatched')
        speech.greeting_words.return_value = list(zip('benvenuti al laboratorio corallo'.split(), (.1, .2, .4, .6)))
        self.assertEqual(score_received_greeting(speech, (15, audio)), {
            'greetings': 1, 'greeting_evidence': 'matched', 'first_audible_frame_ms': 35, 'onset_ms': 115,
        })

    def test_capacity_prompt_checks_words_and_accepts_both_locales(self):
        speech = Mock()
        self.assertFalse(heard_capacity_prompt(speech, None))
        speech.transcribe.assert_not_called()
        speech.transcribe.return_value = 'All circuits are busy now. Please try your call again later.'
        self.assertTrue(heard_capacity_prompt(speech, b'wave'))
        speech.transcribe.assert_called_once_with(b'wave', 'en')
        speech.transcribe.side_effect = ['unmatched', 'Tutte le linee sono occupate.']
        self.assertTrue(heard_capacity_prompt(speech, b'wave'))
        speech.transcribe.side_effect = ['Try again.', 'Buonasera.']
        self.assertFalse(heard_capacity_prompt(speech, b'wave'))

    def test_media_timeline_excludes_unrelated_events_and_content(self):
        self.assertEqual(media_events([
            {'event_type': 'provider_output', 'elapsed_ms': 100, 'transcript': 'private'},
            {'event_type': 'span', 'phase': 'greeting', 'duration_ms': 40},
            {'event_type': 'provider_warning', 'provider_code': 'media_output_degraded', 'elapsed_ms': 120},
            {'event_type': 'terminal', 'error_code': 'media_backpressure', 'elapsed_ms': 500},
            {'event_type': 'terminal', 'error_code': 'transfer_failed'},
        ]), [
            {'event_type': 'provider_output', 'elapsed_ms': 100},
            {'event_type': 'span', 'phase': 'greeting', 'duration_ms': 40},
            {'event_type': 'provider_warning', 'provider_code': 'media_output_degraded', 'elapsed_ms': 120},
            {'event_type': 'terminal', 'error_code': 'media_backpressure', 'elapsed_ms': 500},
        ])
