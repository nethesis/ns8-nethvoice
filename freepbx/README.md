# FreePBX container

FreePBX container for NethServer 8

## Upstream updates

Renovate tracks stable Asterisk 22 releases from the `asterisk/asterisk` GitHub
releases and reads the checksum from each release's `asterisk-<version>.sha256`
asset. It updates `ASTERISK_VERSION` and `ASTERISK_SHA256` in the Containerfile
together; the existing PR image workflow builds the updated source and checks
its SHA-256 before extraction. A package rule keeps Renovate on the 22 LTS
series.

FreePBX 17 module updates are grouped in the Dependency Dashboard and require
approval before Renovate opens a PR. They do not automerge. Before building an
approved update, refresh the changed archive checksums in
`remote-artifacts.sha256`; for framework, also update the bootstrap archive
filenames and checksum. Review the compatibility patches. From the repository
root, run `sources=$(mktemp -d)`, then
`python3 tools/prepare-freepbx-test-sources.py "$sources"` followed by
`sh tools/test-freepbx.sh "$sources"`. GitHub release tags can precede
promotion to FreePBX's stable module repository, so review release suitability.

## Vendored FreePBX modules

Boss Secretary and QueueMetrics are stored in `var/www/html/freepbx/admin/modules/`
and copied into the image at build time. Their sources, translations, and upstream
license declarations are preserved from the following release archives:

| Module | Source archive | Archive SHA-256 |
| --- | --- | --- |
| Boss Secretary | [nethesis/freepbx-bosssecretary 1.0.3](https://github.com/nethesis/freepbx-bosssecretary/archive/refs/tags/1.0.3.tar.gz) | `d59e31be47bfd36834e5003f976eb4ee9ab6f4e00394c279992d73bac32a7cde` |
| QueueMetrics | [nethesis/queuemetrics 2.11.0.4](https://github.com/nethesis/queuemetrics/archive/refs/tags/2.11.0.4.tar.gz) | `c2e353cac1d695d0ff9ec5e788db472431d8e1491f2eeceee3fb99aa317833fa` |

QueueMetrics retains the upstream `module.xml` version `2.11.0.1`, even though
its source archive is tagged `2.11.0.4`.

## PM2 dependencies

The FreePBX runtime and wizard build use Node.js and npm from the pinned
`NODE_IMAGE` in the Containerfile.

The image installs the PM2 module's Node dependencies during construction using
`pm2/package-lock.json`. The checksum-verified module's `node/package.json`
remains authoritative; do not copy or maintain a separate manifest here.
`npm ci` fails on a manifest/lockfile mismatch, unavailable packages or integrity
errors and leaves the lockfile unchanged (see the
[npm ci documentation](https://docs.npmjs.com/cli/v9/commands/npm-ci/)).
The image retains the lockfile and `node_modules`, so replacement containers
have PM2 without downloading dependencies during initialization.

To regenerate the lockfile after changing the pinned module or intentionally
refreshing its dependency graph, run from the repository root:

```bash
# Use an image built from this Containerfile, with its existing Node/npm tools.
FREEPBX_IMAGE=localhost/nethvoice-freepbx:fpbx17-review
pm2_work=$(mktemp -d)
pm2_url=$(sed -n 's/.*install_module pm2 \([^ ]*\).*/\1/p' freepbx/Containerfile)
pm2_archive="pm2-${pm2_url##*/}"
REMOTE_ARTIFACTS_MANIFEST="$PWD/freepbx/remote-artifacts.sha256" \
  sh freepbx/fetch-remote-artifact "$pm2_archive" "$pm2_url"
tar xzf "/tmp/$pm2_archive" --strip-components=1 -C "$pm2_work"
# Start with the upstream manifest and no previous dependency tree or lockfile.
rm -rf "$pm2_work/node/node_modules" "$pm2_work/node/package-lock.json"
podman run --rm --entrypoint sh \
  -v "$pm2_work/node:/work:Z" -w /work "$FREEPBX_IMAGE" -ec '
    node --version
    npm --version
    npm_cache=$(mktemp -d)
    npm install --package-lock-only --omit=dev --no-audit --no-fund --cache "$npm_cache"
    rm -rf "$npm_cache"
  '
cp "$pm2_work/node/package-lock.json" freepbx/pm2/package-lock.json
rm -rf "$pm2_work" "/tmp/$pm2_archive"
git diff -- freepbx/pm2/package-lock.json
```

Review the complete graph, resolved URLs and integrity hashes before committing.
The current lockfile was generated with Node 20.19.2 and npm 9.2.0; use the
image's toolchain again when it changes. Rebuild the FreePBX image from a clean
dependency layer and confirm the lockfile remains unchanged. In a disposable
build context, change the upstream manifest and confirm `npm ci` fails. Then
test PM2 loading, daemon startup and shutdown as `asterisk` with networking
disabled. Validate fresh Core initialization and container replacement with the
initialized database and PBX volumes retained and npm-registry access blocked,
followed by the PHP/startup regressions and QEMU installation/update jobs.

## Environment variables

- `APACHE_RUN_USER` user Apache is run with (Asterisk)
- `APACHE_RUN_GROUP` group Apache is run with (Asterisk)
- `ASTMANAGERHOST` is the ip where AMI , Asterisk Manager Interface is exposed. 127.0.0.1 in network=host configuration
- `ASTMANAGERPORT` port of AMI, Asterisk Manager Interface
- `AMPMGRUSER` User automatically configured to access ti AMI
- `AMPMGRPASS` Password of AMI user
- `AMPDBUSER` FreePBX MariaDB database user (default: freepbxuser)
- `AMPDBPASS` FreePBX MariaDB database password
- `AMPDBHOST` FreePBX MariaDB database host (default: 127.0.0.1)
- `AMPDBNAME` FreePBX MariaDB database name (default: asterisk)
- `CDRDBUSER` CDR MariaDB database user (default: freepbxuser)
- `CDRDBPASS` CDR MariaDB database pass
- `NETHCTI*`
    - `NETHCTI_DB_USER` NethCTI MariaDB database user (default: nethcti3)
    - `NETHCTI_DB_PASSWORD` NethCTI MariaDB database password
    - `NETHCTI_AMI_PASSWORD` NethCTI AMI password 
- `MEDIAMTX_*` video gateway settings used to write `/etc/mediamtx/mediamtx.yml` (mounted from the
  `mediamtx` volume, see the "Video sources and video gateway" section of the main README):
    - `MEDIAMTX_WHEP_PORT`, `MEDIAMTX_API_PORT`, `MEDIAMTX_RTSP_PORT` loopback TCP ports
    - `MEDIAMTX_ICE_UDP_PORT`, `MEDIAMTX_ICE_TCP_PORT` public ICE ports
    - `MEDIAMTX_ICE_HOSTS` comma-separated addresses announced as ICE candidates
    - `MEDIAMTX_PUBLIC_IP` public address of the PBX shown in the wizard for the device port-forward
  The image ships a minimal `ffmpeg`/`ffprobe` (RTSP input, camera codecs, JPEG output) used by
  `POST /cti/sources/test` to probe a RTSP device and grab a preview frame.
- `NETHVOICE_MARIADB_PORT` port of MariaDB phonebook database
- `PHONEBOOK_DB_NAME` name of phonebook database
- `PHONEBOOK_DB_USER` user of phonebook database
- `PHONEBOOK_DB_PASS` password of phonebook database
- `PHONEBOOK_DB_HOST` host of phonebook database
- `PHONEBOOK_LDAP_LIMIT` limit of LDAP results. Default is 500
- `PHONEBOOK_LDAP_PORT` port of LDAP server
- `PHONEBOOK_LDAP_USER` user of LDAP server
- `PHONEBOOK_LDAP_PASS` password of LDAP server
- `PHONEBOOK_EXPORT_SPEEDDIAL_AND_RAPIDCODE` export speed dial and RapidCode entries to the centralized phonebook. Default is `true`; set to `false` to disable

Note: when disabling, remove old imported rapidcode and speed dials from phonebook table `mysql phonebook -e 'SELECT * FROM phonebook WHERE sid_imported = "NethVoice RapidCodes" OR sid_imported = "speeddial"'`

- `PHONEBOOK_EXPORT_EXTENSIONS` export extensions to the centralized phonebook. Default is `true`; set to `false` to disable

Note: when disabling, remove old imported extensions from phonebook table `mysql phonebook -e 'SELECT * FROM phonebook WHERE sid_imported="nethvoice extensions"'`

- `PROXY_IP` sip proxy host or ip to be used in extensions. Default is host
- `PROXY_PORT` sip proxy port. Default is 5060
- `NETHVOICE_PROXY_SIP_PORT` SIP port of the proxy that phones and gateways connect to. Default is 5060
- `NETHVOICE_PROXY_SIPS_PORT` SIPS (TLS) port of the proxy that phones and gateways connect to. Default is 5061
- `APACHE_PORT` Port used for httpd
- `TANCREDIPORT` Port used bt Tancredi
- `BRAND_NAME` Name for branding (default: NethVoice)
- `BRAND_SITE` Site or branding (default: https://www.nethesis.it/soluzioni/nethvoice)
- `BRAND_DOCS` Site or documentation (default: ?)
- `LOGIN_LOGO_URL` Public URL for the login logo shown inside the wizard sign-in card
- `FAVICON_URL` Public URL for the browser favicon used by the wizard
- `LOGIN_BACKGROUND_URL` Public URL for the wizard login background image
- `SUBSCRIPTION_SYSTEMID` my.nethesis.it server SystemID
- `SUBSCRIPTION_SECRET` my.nethesis.it server secret
- `FREEPBX_LOG_LEVEL` supervisord verbosity: `warn` (default), `info` or `debug`; cron and the PAM session lines of each cron run are always quiet

## Wizard runtime branding

The wizard login page loads `scripts/custom.js` at runtime. That file is generated by `entrypoint.sh` inside the FreePBX container and contains the values for `LOGIN_LOGO_URL`, `FAVICON_URL` and `LOGIN_BACKGROUND_URL`.

Because of this, changing only the frontend build is not enough to validate login branding. If `scripts/custom.js` is unchanged, the wizard keeps the previous runtime logo, favicon and background even after a static deploy.

Quick runtime check inside the container:

```bash
podman exec freepbx sh -lc "sed -n '1,20p' /var/www/html/freepbx/wizard/scripts/custom.js"
```

The wizard is publicly reachable both from `/freepbx/wizard/#!/` and from the shorter `#!/` path because Apache forwards non-`/freepbx` requests to the wizard application.

The Agents UI reuses the Wizard navbar branding through `/freepbx/wizard/branding.json`, generated at the same startup step from the resolved Wizard brand name and navbar logo URL. This public file contains only `BRAND_NAME` and `NAVBAR_LOGO_URL`; it excludes the authentication configuration in `scripts/custom.js`. The default image is the Wizard's existing `images/brandDark.svg`. Wizard-specific overrides, legacy fallback and explicit empty overrides therefore apply to both interfaces without rebuilding the Agents UI. In local development, set `AGENTS_PBX_URL` to proxy the actual Wizard branding; otherwise Vite serves the default metadata and the original Wizard SVG without adding them to the production bundle.

## Phone RPS reset helper

`/var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php` renews phone provisioning tokens in Tancredi and updates the corresponding RPS provisioning URLs in Falconieri. It accepts one argument:

- `MAC_ADDRESS` resets a single phone. Colons in the address are converted to hyphens and letters are converted to uppercase.
- `--all` resets every physical phone with a MAC address in the `rest_devices_phones` table.
- `--host-changed` checks the `NETHVOICE_HOST` marker in the `asterisk.admin` table. If the stored hostname differs from the current environment value, it behaves like `--all`. If the marker is missing or unchanged, no phones are reset. The current hostname is stored before a reset attempt, so the operation is performed at most once for each hostname change.

After FreePBX modules have been initialized and `fwconsole reload` has completed, the container signals readiness and runs phone RPS maintenance in the background. It probes the local Tancredi API up to 30 times, with a 2-second connection timeout, a 5-second total timeout and a 2-second delay between probes, before running the helper with `--host-changed`. If Tancredi remains unavailable, the reset is skipped and a warning is logged without changing the hostname marker. Phone RPS maintenance does not block FreePBX startup.

The helper calls Tancredi directly at `127.0.0.1:${TANCREDIPORT}`, avoiding the public hostname and HTTP ingress. Tancredi and Falconieri requests have a 5-second connection timeout and a 15-second total timeout. Individual phone failures are logged and do not stop the helper from processing the remaining phones. Once the helper starts a hostname-change reset, its existing one-shot marker behavior still applies, including when individual phones fail.

Examples from inside the FreePBX container:

```bash
php /var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php 00:11:22:33:44:55
php /var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php --all
php /var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php --host-changed
```

## User base Environments
- `NETHVOICE_LDAP_PASS` Ldap password of user base
- `NETHVOICE_LDAP_SCHEMA` [ad|rfc2307] luser base schema
- `NETHVOICE_LDAP_BASE` ldap base
- `NETHVOICE_LDAP_PORT` ldap port
- `NETHVOICE_LDAP_USER` ldap username in the format od user@domain or basedn
- `NETHVOICE_LDAP_HOST` ldap host

If userbase is customized in FreePBX userman module, "Directory Name" in FreePBX directory configuration should be "NethServer8 [custom]" and it won't be overwritten

## Asterisk Environment variables

- `ASTMANAGERHOST` is the ip where AMI , Asterisk Manager Interface is exposed. 127.0.0.1 in network=host configuration
- `ASTMANAGERPORT` port of AMI, Asterisk Manager Interface
- `AMPMGRUSER` User automatically configured to access ti AMI
- `AMPMGRPASS` Password of AMI user
- `NETHVOICE_MARIADB_PORT` Port of MariaDB
- `ASTERISK_RTPSTART` and `ASTERISK_RTPEND` are the UDP port range for RTP packages
- `ASTERISK_SIP_PORT` and `ASTERISK_SIPS_PORT` are the UDP and TCP ports for SIP transport
- `ASTERISK_IAX_PORT` is the UDP port for IAX transport
- `ASTERISK_WS_PORT` Asterisk port for Websocket server
- `ASTERISK_WSS_PORT` Asterisk TLS port for Websocket server

## Voicemail SMTP smarthost

NethVoice send voicemail emails using smarthost. Smarthost is configured with following environment variables:

- `SMTP_ENABLED` Is SMTP smarthost enabled: [1 | ""]
- `SMTP_HOST` smarthost host "smtp.example.com"
- `SMTP_PORT` smarthost port
- `SMTP_USERNAME` smarthost username"foo@example.com"
- `SMTP_PASSWORD` smarthost password "My43Cr3t"
- `SMTP_ENCRYPTION` smarthost encryption type ["starttls"|"tls"]
- `SMTP_TLSVERIFY` verify smarthost certificate: [1 | ""]
- `SMTP_FROM_ADDRESS` from address for voicemail emails "nethvoice@example.com" or "NethVoice <foo@example.com>". If not set, the -f option can be used to set the from address from the voicemail command in FreePBX. Otherwise it will be generated from `BRAND_NAME` and `SMTP_USERNAME` (if it contains an @) or `SMTP_HOST`.

## Custom scripts launched when a call arrives and at hangup

Is it possible to execute a custom script when a call arrives and at hangup. The script must be placed in a volume inside the freepbx container, for instance `/var/lib/asterisk/agi-bin/`. The script must be executable and must have the shebang line at the beginning. The script will be executed as an AGI.

- `NETHCTI_CDR_SCRIPT` path of the script to execute on outgoing call end
- `NETHCTI_CDR_SCRIPT_CALL_IN` path of the script to execute on incoming call end
- `NETHCTI_CDR_SCRIPT_EXTENSION_RING` path of the script to execute when extension rings

You can find a sample script `/var/lib/asterisk/agi-bin/cdrscript.sample.php` and `/var/lib/asterisk/agi-bin/cdrscript_call_in.sample.php`

Scripts are launched with the following arguments:

1.   source
2.   channel
3.   endtime (only available in the hangup script)
4.   duration (only available in the hangup script)
5.   amaflags
6.   uniqueid
7.   callerid
8.   starttime
9.   answertime (only available in the hangup script)
10.  destination (only available in the hangup script)
11.  disposition (only available in the hangup script)
12.  lastapplication
13.  billableseconds (only available in the hangup script)
14.  destinationcontext
15.  destinationchannel
16.  accountcode
17.  caller name
18.  called number (only available in the hangup script)
19.  called name (only available in the hangup script)
20.  called extension (only available in extension rings script)


## FreePBX custom modules

To install a FreePBX custom module, place it's .tar.gz in the folder `/home/nethvoiceX/.config/state/freepbx_custom_modules/` and restart FreePBX
Its filename must be the name of the module .tar.gz. For instance, for installing the apicall module:

```
 runagent -m nethvoiceX
 curl -L https://github.com/Stell0/apicall-freepbx/archive/refs/heads/main.tar.gz -o ./freepbx_custom_modules/apicall.tar.gz
 systemctl --user restart freepbx
 ```
 The module will be reinstalled into container again at every restart of container

## Call transcription

Call transcription uses the [bundled Satellite component](../satellite/README.md) to transcribe and summarize calls in real time using Deepgram and OpenAI APIs.

To enable call transcription, you need to set the following settings on nethserver UI:

- `DEEPGRAM_API_KEY` Deepgram API key
- `OPENAI_API_KEY` OpenAI API key (Used for summarization, optional)
- `SATELLITE_CALL_TRANSCRIPTION_ENABLED` to enable call transcription set to "True"
- `SATELLITE_VOICEMAIL_TRANSCRIPTION_ENABLED` to enable voicemail transcription set to "True"

## Satellite TTS (satellite module)

The `satellite` FreePBX module provides TTS audio generation through
Satellite, audio preview, and saving as FreePBX recordings.

### Environment variables used by Satellite HTTP clients

- `SATELLITE_HTTP_PORT` HTTP port of local Satellite API (default: `8080`)
- `SATELLITE_API_TOKEN` required bearer token for Satellite transcription, TTS,
  and model listing requests. The module generates it in `passwords.env` at
  creation and repairs an absent or blank value during updates.

Satellite binds its HTTP listener to `127.0.0.1`; Satellite and FreePBX share
the host network so these local URLs remain reachable. No Satellite HTTP route
is exposed through the public reverse proxy.

The TTS request is sent to:

- `http://127.0.0.1:${SATELLITE_HTTP_PORT}/api/get_speech`

### Class methods (`admin/modules/satellite/Satellite.class.php`)

- `Satellite::get_available_voices()`
    - Fetches available TTS models from `http://127.0.0.1:${SATELLITE_HTTP_PORT}/api/get_models`.
    - Returns an associative array keyed by language code, each containing a sorted list of model names.

- `Satellite::tts($text, $model = '', $language = 'en', $force = false)`
    - Validates input (`text` is required).
    - Calculates checksum `md5(text|model|language)`.
    - Reuses existing `/tmp/satellite-<checksum>.mp3` when available and `$force` is `false`.
    - Calls Satellite API and stores the returned MPEG audio in `/tmp`.
    - Returns checksum on success.

- `Satellite::get_unsaved_audio($checksum)`
    - Validates checksum format (32-char hex string).
    - Returns base64-encoded temporary MP3 content for preview/download.

- `Satellite::delete_temp_audio($checksum)`
    - Validates checksum format (32-char hex string).
    - Deletes `/tmp/satellite-<checksum>.mp3` when it exists and returns `true` on success.
    - Throws an exception if the file does not exist or cannot be deleted, as per the current implementation.

- `Satellite::save_recording($filename = '', $language = 'en', $name = '', $description = '', $text = '', $model = '')`
    - Saves existing generated MP3 (`$filename`, typically the checksum returned by `tts()`) or generates one from `$text` if missing.
    - Converts audio with FreePBX Media and creates a Recording entry.
    - Converts `/tmp/satellite-<filename>.mp3` to `${ASTVARLIBDIR}/sounds/<language>/custom/<filename>.wav`.
    - Returns recording id on success, `false` on failure.

### Dialplan hooks (`admin/modules/satellite/functions.inc.php`)

- `satellite_get_config($engine)` — early config hook (currently unused).
- `satellite_get_config_late($engine)` — when `SATELLITE_CALL_TRANSCRIPTION_ENABLED` is `True`, injects MixMonitor and Stasis dialplan entries for real-time call transcription into `macro-dial-one` and `macro-dialout-trunk`.

### Example calls

Generate TTS and get checksum:

```php
$checksum = FreePBX::Satellite()->tts('Ciao, questo è un messaggio di prova', 'aura-2-melia-it');
```
or
```php
$checksum = FreePBX::Satellite()->tts('Hello, this is a test message', '', 'en');
```

Read temporary audio (base64):

```php
$audioBase64 = FreePBX::Satellite()->get_unsaved_audio($checksum);
```

Save temporary audio as recording:

```php
$recordingId = FreePBX::Satellite()->save_recording($checksum, 'en', 'Test TTS', 'Generated by Satellite TTS');
```

Save recording directly from text:

```php
$recordingId = FreePBX::Satellite()->save_recording('', 'en', 'Welcome message', 'Generated from text', 'Welcome to our service');
```

Get available TTS voices grouped by language:

```php
$voices = FreePBX::Satellite()->get_available_voices();
```

Delete a cached temporary MP3 when it is no longer needed:

```php
FreePBX::Satellite()->delete_temp_audio($checksum);
```


# Hotel
NethVoice Hotel is installed and disabled by default. To enable it, set the following environment variables and restart FreePBX container:
- `NETHVOICE_HOTEL` set to `True`

## FIAS

NethVoice Hotel FIAS is installed and disabled by default. To enable it, set the following environment variables and restart FreePBX container:

- `NETHVOICE_HOTEL_FIAS_ADDRESS` the address of the hotel PMS FIAS server
- `NETHVOICE_HOTEL_FIAS_PORT` the port of the hotel PMS FIAS server

Other configuration and finetune can be found in the file `/etc/asterisk/fias.conf` configuration file.
If you need to change the configuration, you can do it in the file `/etc/asterisk/fias.conf` and restart container mounting new version as volume. Database credentials and server configuration will be overwritten with environment variables.

### Run the complete FIAS test

The isolated test starts a local PMS simulator, the real FIAS client and the
real dispatcher. It covers the link handshake and reconnect/shutdown paths,
all command sections enabled by the default `fias.conf`, guest groups and
shared rooms, room status/DND behavior, and the minibar/CDR modes. It creates
temporary transport databases and chooses an unused six-room block; both are
removed at the end. It does not require Hotel FIAS to be enabled against a real
PMS.

Run it from an NS8 node, replacing the module identifier if needed:

```sh
NV_MODULE=nethvoice1
FIAS_E2E_DIR=/tmp/fias-e2e-manual-$(date +%s)

runagent -m "$NV_MODULE" podman exec \
  -e FIAS_E2E_ARTIFACT_DIR="$FIAS_E2E_DIR" \
  -e FIAS_E2E_SCENARIO=manual \
  -e FIAS_E2E_MODULE_ID="$NV_MODULE" \
  freepbx php /usr/share/neth-hotel-fias/fias-server-e2e.php
```

The command exits non-zero if any transport, handler, state assertion, or
cleanup check fails. Its final output prints the evidence path. To copy the
sanitized evidence bundle to the current machine:

```sh
mkdir -p tests/outputs/fias-e2e/manual
runagent -m "$NV_MODULE" sh -lc \
  'podman exec freepbx tar -C "$1" -czf - . | base64 -w0' sh "$FIAS_E2E_DIR" \
  | base64 -d | tar -xzf - -C tests/outputs/fias-e2e/manual

sed -n '1,240p' tests/outputs/fias-e2e/manual/report.md
runagent -m "$NV_MODULE" podman exec freepbx rm -rf -- "$FIAS_E2E_DIR"
```

The bundle contains:

- `report.md`: command-by-command human-readable report
- `report.json`: the same results for automation
- `commands/*.log`: trigger script, dispatched handler, parameters, wire frame,
  assertion, and associated logs for every tested command/mode
- `hotel.log`: NethHotel log lines correlated to their FIAS message
- `fiasd.log`, `fias-server.log`, and `dispatcher.log`: full protocol evidence
- `environment.json`: scenario metadata with no credentials

You can optionally pass the first room number to the PHP script. The requested
room and the following five rooms must be unused; otherwise the test stops
without altering them.

### Run install and update tests in GitHub Actions

The FIAS E2E test always runs, alongside the standard module test suite. It
runs automatically after a successful `Publish images` workflow, or it can be
dispatched manually for a branch after its images have been published:

```sh
gh workflow run test-module.yml \
  --ref fias_improve
```

The workflow runs a fresh installation on `dn1` and an update on `rl1`.
Download the `tests-logs-dn1` and `tests-logs-rl1` artifacts from that run; the
reports are under `fias-e2e/install/` and `fias-e2e/update/` respectively.
If the branch image publication is unavailable but an exact PR testing image
has already been published, pass it with `-f fias_image=<module-image-url>`.

If the harness fails, start with `report.md`, then open the referenced
`commands/*.log`. The per-command file correlates the FIAS wire frame with the
producer/handler lifecycle and any `nethhotel` lines. The three full daemon
logs are available for handshake, reconnect, timeout, or queue diagnostics.

### Configure custom FIAS actions safely

Custom actions for the FIAS `A0` through `A3` fields are configured as an
argument array. The first item is the executable; each following item is a
literal argument or one standalone placeholder:

```ini
[custom_fields]
A0[]="/usr/bin/logger"
A0[]="-t"
A0[]="fias"
A0[]="--"
A0[]="Custom field A0"
A0[]="%ARG%"
```

Supported placeholders are `%ARG%`, `%ROOM%`, `%RESERVATION%`, `%GUESTNAME%`,
and `%GUESTLANGUAGE%`. Commands are executed directly without a shell, so
command substitution, pipelines, redirection, and other shell syntax are not
supported. The FIAS daemon, dispatcher, handlers, and their custom actions run
as the unprivileged `asterisk` user. Existing scalar command templates are
tokenized before placeholder substitution for compatibility, but should be
migrated to the array form to make the argument boundaries explicit.
In legacy scalar templates, a backslash inside a double-quoted argument is
treated as an escape and removed. Existing commands that require literal
backslashes, such as regular expressions containing `\d+`, must be migrated to
the array form.
The executable and fixed arguments are administrator-controlled configuration;
FIAS placeholders must not be placed in code evaluated by a shell or interpreter
option such as `sh -c` or `php -r`.
