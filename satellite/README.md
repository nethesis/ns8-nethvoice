# Satellite

Satellite is a Python application that creates a bridge between Asterisk PBX and Deepgram speech recognition services. It connects to Asterisk ARI (Asterisk REST Interface) and waits for channels to enter stasis. When a channel enters stasis with the application name "satellite", it creates a snoop channel and sends external media to its RTP server address. The RTP server distinguishes various channels from the UDP source port, captures the audio, and forwards it to Deepgram for real-time speech-to-text transcription. Transcription results are then published to an MQTT broker for further processing. If OpenAI API key is provided, it will be used to generate a summary of the transcriptions.

The original project documentation is in [README.upstream.md](README.upstream.md).

## Downgrading Satellite

Saving a Live 1 agent after the upgrade stores `gpt-live-1.1`. Older Satellite
versions that only support `gpt-live-1` reject that profile with
`invalid_provider_model`. Before downgrading, back up current profiles and
make sure you can restore compatible versions of the affected agents.

## Shared voice-agent runtime

The NethVoice Satellite image runs `python main.py` in the existing
`satellite.service` container. One event loop owns startup, signals and shutdown.
The unit enables the voice-agent listener with `VOICE_AGENT_ENABLED=true`.
Voice-agent routing stays in `voice_agent/`; optional transcription stays in
`transcription.py`, `asterisk_bridge.py`, `mqtt_client.py` and `api.py`.
Transcription and its HTTP API start when
`SATELLITE_CALL_TRANSCRIPTION_ENABLED` or
`SATELLITE_VOICEMAIL_TRANSCRIPTION_ENABLED` is `True` (case insensitive).
Standalone deployments that omit both flags also start transcription and its API.

The two HTTP apps keep their existing loopback ports and authentication. Only
exact signed webhook paths on the voice-agent listener are forwarded publicly;
transcription endpoints are not mounted on that listener. Each component retains
its own ARI connection and Stasis application (`voice-agent` versus `ARI_APP`).
Transcription startup and MQTT/ARI reconnection failures recover locally without
restarting agent calls. Shutdown stops both listeners, cancels transcription
connection/connector tasks, closes RTP streams and terminates/reaps per-request
transcription workers. PostgreSQL startup work runs outside the shared event loop.
The process no longer supervises or restarts component subprocesses. A fatal
process failure still affects both components; systemd restarts the application.

From the module root, run `BUILD_IMAGES=satellite bash build-images.sh` to build
`nethvoice-satellite` from this directory. See the [voice agents guide](../docs/voice-agents.md) for configuration and routing.
The module build and CI use the same
checkout for Satellite and the FreePBX contracts. The published image follows the
NethVoice module tag. The application runs as UID/GID 65532 with the existing
service credentials and event volume.

With the preview enabled, Satellite serves readiness even before the first
agent is published. With the preview off, NS8 runs Satellite only when call or
voicemail transcription is enabled. PostgreSQL can stay available for
historical transcripts.

Configuration and Integrations saves queue a background apply. The reconciler
reads the desired settings, provisions the runtime accounts and waits for
active work to drain before replacing a running Satellite. Integrations
reports whether the apply is pending, applied or failed.

Upgrades disable and remove the former `voice-agent` container while retaining
its event volume. The `:U` mount repairs legacy volume ownership for UID 65532;
`:Z` preserves its private SELinux label. Credentials are filtered into
`satellite.env`, without unrelated module secrets.

## Update the voice-agent dependency lock

`requirements-agent.in` lists the direct voice-agent dependencies with exact
pins. Two files are generated from it with `uv pip compile`:

- `requirements-agent.hashes.txt`, every package with its hashes, which the
  images and CI install with `--require-hashes`;
- `requirements-agent.lock`, the same versions without hashes, used as a
  constraint for the transcription dependencies in `requirements.txt`.

Renovate updates the pins in `requirements-agent.in` and reruns the command
written in the header of both files, hashes included. It also opens a weekly
"Refresh pip-compile outputs" pull request that updates the indirect
dependencies.

To change a dependency by hand, edit `requirements-agent.in` and run the
commands from the file headers in this directory:

```sh
uv pip compile --python-version=3.12 --exclude-newer=P5D --generate-hashes \
  --output-file=requirements-agent.hashes.txt requirements-agent.in
uv pip compile --python-version=3.12 --exclude-newer=P5D \
  --output-file=requirements-agent.lock requirements-agent.in
python3 tools/verify-agent-lock.py
```

Keep the default header and the `--option=value` form: Renovate reads the
command from the header and refuses `--no-header`, `--no-annotate` and `-o`.
`--exclude-newer=P5D` ignores releases younger than five days, the same
minimum release age Renovate applies to the direct pins, so indirect
dependencies follow it too. Add `--upgrade-package <name>` to update an
indirect dependency.

CI and both image builds verify that the two lock files agree and that they
carry every pin of `requirements-agent.in`, and install
voice-agent wheels with their checked-in hashes. The combined image then
resolves transcription dependencies under the same version constraints.

Satellite gets OS security updates by refreshing the pinned Python base image
through Renovate and rebuilding the images with the updated digest.

## Voicemail transcription

Voicemail transcription is enabled by setting the environment variable `SATELLITE_VOICEMAIL_TRANSCRIPTION_ENABLED` to `True` (also on NS8 interface)
`DEEPGRAM_API_KEY` should be set to a valid Deepgram API key

The extension should have:
- voicemail enabled
- voicemail email configured
- voicemail email attachment enabled

The voicemail transcription is added to the voicemail message body and saved by Satellite in its transcription database

## Call transcription

Call transcription is enabled by setting the environment variable `SATELLITE_CALL_TRANSCRIPTION_ENABLED` to `True` (also on NS8 interface)
`DEEPGRAM_API_KEY` should be set to a valid Deepgram API key
`OPENAI_API_KEY` should be set to a valid OpenAI API key (For the call summary, optional)

`SATELLITE_AI_MODEL` selects the transcript cleanup and sentiment model (default `gpt-6-luna`).

`SATELLITE_SUMMARY_MODEL` selects the model for individual sections and the combined call summary (default `gpt-6.1-terra`).

`SATELLITE_MONITORING_TRANSCRIPTION_MODEL` selects the Realtime monitoring transcription model (default `gpt-live-transcribe`).

Calls are transcribed in real time and the transcription is published to an MQTT broker for further processing.

On topic `satellite/transcription` real time transcription is published.
Example:

```
satellite/transcription {"uniqueid": "1750153516.571", "transcription": "Prova", "timestamp": 17.1, "speaker_name": "Foo 1", "speaker_number": "201", "is_final": false}
satellite/transcription {"uniqueid": "1750153516.571", "transcription": "Prova", "timestamp": 17.1, "speaker_name": "Foo 1", "speaker_number": "201", "is_final": true}
```

On topic `satellite/final` final transcription and summary are published.
Example:
```
satellite/final {"uniqueid": "1750153516.571", "raw_transcription": "\nFoo 1: Prova\nprova prova\nfunzioni allora\n"}
satellite/final {"uniqueid": "1750153516.571", "clean_transcription": "Foo 1: Prova  \nProva prova  \nFunzioni allora  "}
satellite/final {"uniqueid": "1750153516.571", "summary": "- Foo 1: \"Prova\"\n- \"prova prova\"\n- \"funzioni allora\""}
```

## Environment variables

`ASTERISK_URL`: http://127.0.0.1:${ASTERISK_WS_PORT}

`ARI_APP`: ${SATELLITE_ARI_APP}

`ARI_USERNAME`: ${SATELLITE_ARI_USERNAME}

`RTP_PORT`: ${SATELLITE_RTP_PORT}

`MQTT_URL`: mqtt://127.0.0.1:${SATELLITE_MQTT_PORT}

`MQTT_TOPIC_PREFIX`: satellite

`LOG_LEVEL`: ${SATELLITE_LOG_LEVEL}

`MQTT_USERNAME`: ${SATELLITE_MQTT_USERNAME}

`DEEPGRAM_API_KEY`: ${SATELLITE_DEEPGRAM_API_KEY}

`OPENAI_API_KEY`: ${SATELLITE_OPENAI_API_KEY}

`HTTP_PORT`: ${SATELLITE_HTTP_PORT}

`PGVECTOR_HOST`: 127.0.0.1

`PGVECTOR_PORT`: ${SATELLITE_PGSQL_PORT}

`PGVECTOR_DATABASE`: ${SATELLITE_PGSQL_DB}

`PGVECTOR_USER`: ${SATELLITE_PGSQL_USER}

`PGVECTOR_PASSWORD`: ${SATELLITE_PGSQL_PASSWORD}


## NethServer 8 variables

`SATELLITE_RTP_PORT`: 

`SATELLITE_ARI_USERNAME`: satellite

`SATELLITE_HTTP_PORT`:

`SATELLITE_MQTT_PORT`:

`SATELLITE_VOICEMAIL_TRANSCRIPTION_ENABLED`:

`SATELLITE_MQTT_USERNAME`: satellite

`SATELLITE_LOG_LEVEL`: verbosity of the satellite container, `WARNING` by default.
`INFO` restores the per-stream, per-channel and per-request lines; `DEBUG` adds more.
The value also sets uvicorn's level, so it governs the HTTP access log too.

`SATELLITE_ARI_APP`: satellite

`NETHVOICE_SATELLITE_IMAGE`:

`SATELLITE_CALL_TRANSCRIPTION_ENABLED`:

`SATELLITE_PGSQL_PORT`: 

`SATELLITE_PGSQL_DB`: satellite

`SATELLITE_PGSQL_USER`: satellite


## Testing real time call transcription

```
export $(grep SATELLITE_MQTT_PASSWORD passwords.env); podman exec -it satellite-mqtt mosquitto_sub -h 127.0.0.1 -p "${SATELLITE_MQTT_PORT:-1883}" -u "$SATELLITE_MQTT_USERNAME" -P "$SATELLITE_MQTT_PASSWORD" -t "#" -v
```

## Testing /api/get_transcription endpoint

```
export $(grep SATELLITE_API_TOKEN passwords.env);curl "http://127.0.0.1:${SATELLITE_HTTP_PORT}/api/get_transcription" --show-error --request POST --form "multichannel=false" --form "encoding=linear16" --form "sample_rate=8000" --form "channels=1" --form "persist=false" --form "summary=false" --header "Authorization: Bearer ${SATELLITE_API_TOKEN}" --form "file=@test.wav;type=audio/wav"
```
