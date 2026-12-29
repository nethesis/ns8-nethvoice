# NethVoice

NethVoice porting to NethServer 8

## Install

Instantiate the module with:

    add-module ghcr.io/nethesis/nethvoice:latest 1

The output of the command will return the instance name.
Output example:

    {"module_id": "nethvoice1", "image_name": "nethvoice", "image_url": "ghcr.io/nethserver/nethvoice:latest"}

### Call recordings on an additional disk

The `spool` volume (call recordings, voicemail and the other Asterisk spool files) is listed in the `org.nethserver.volumes` image label: when the node has an additional disk, the Software Center asks where to store it at install, restore and clone time. From the command line, pass the base path printed by `volumectl list-base-paths`:

    api-cli run add-module --data '{"image":"ghcr.io/nethesis/nethvoice:latest","node":1,"volumes":{"spool":"/mnt/disk00"}}'

The `get-recordings-storage` action returns the disk that stores the volume and its usage, shown on the Status page. The Software Center asks for the disk only at install, restore and clone time: to move the volume of an installed instance, run `volumectl move-volume` on the node (core 3.26.0 or later). See [Move a volume of an installed application](https://nethserver.github.io/ns8-core/modules/volumes/#move-a-volume-of-an-installed-application).

## Proxy 

This module is intended to be used with the ns8-nethvoice-proxy module as SIP proxy

## Configure

Module can be configured from cluster-admin NethServer 8 interface.

A user domain can be assigned to one NethVoice instance only: `configure-module` refuses a domain already used by another instance (`user_domain_in_use`), while an instance can always keep its current domain (restore and clone keep it too). `get-configuration` and `get-defaults` return `user_domains_in_use`, the domains of the other instances, each with the ids of the instances that use it: the Settings page and the first configuration show them as used and do not allow choosing them.

Changing the user domain of a configured instance removes the users of the old domain from the PBX; the Settings page asks to confirm it by typing the instance name. At its next start the `freepbx` container (`freepbx/configure_users.php`) sees that the domain differs from the one recorded in FreePBX (an empty `USER_DOMAIN` never counts as a change) and deletes every extension with its devices (also numeric SIP/PJSIP devices left without a user; trunks are never touched), SIP account, follow me, PIN, paging group membership and video source association (the source stays); phones stay in the inventory without an extension, as when an extension is deleted; destinations that pointed to a deleted extension or to its voicemail (`vmb`, `vmu`, `vms`, `vmi`) become "hang up"; ring groups lose their members and queues their `Local/` members; no FreePBX user keeps a default extension. The new domain is recorded only at the end, so a cleanup that fails runs again at the next start (the entrypoint logs the failure and FreePBX starts anyway). Once Asterisk runs, `configure_users.php --after-start` removes what lives outside the database: the Asterisk database keys of the deleted extensions (`AMPUSER`, `DEVICE`, call forwarding, do not disturb, call waiting, `CustomPresence`, queue penalties, their `Local/` members of `Queue/PersistentMembers`, also removed from the running queues) and their voicemail boxes with the messages; once Tancredi answers it also releases the SIP account of the phones left without an extension, as every FreePBX reload does (the reloads of the start run before Tancredi is up); the list of extensions (`/var/lib/asterisk/db/nethvoice-user-domain-cleanup.json`) stays until this succeeds, and an extension created again meanwhile is skipped. The NethVoice administrator and the other administrators of the previous domain lose access (see [Administration interfaces](#administration-interfaces)).

### Reports rebranding

Reports UI rebranding is managed from the cluster-admin `Rebranding` page. The selected values are propagated through the `get-rebranding` and `set-rebranding` tasks into the `REPORTS_UI_*` environment variables, then exposed to the `reports-ui` container and finally rendered into runtime configuration by `reports/ui/config-gen.sh`.

The current report branding fields are:

- `REPORTS_UI_BRAND_NAME`
- `REPORTS_UI_LOGIN_LOGO_URL`
- `REPORTS_UI_FAVICON_URL`
- `REPORTS_UI_LOGIN_BACKGROUND_URL`
- `REPORTS_UI_LOGIN_BACKGROUND_COLOR`

To make also provisioniong RPS work with Falconieri, you need to manualy set `SUBSCRIPTION_SECRET` and `SUBSCRIPTION_SYSTEMID` into `~/.config/state/environment` 
file and restart freepbx container with `systemctl --user restart freepbx`

Also `PUBLIC_IP` environment variable should be configured

## Administration interfaces

NethVoice has two administration interfaces, both served by the `freepbx` container on the NethVoice host
(`NETHVOICE_HOST`) and using the same REST API:

- the previous interface (wizard), at `https://<nethvoice_host>/`: sign in with the local `admin` account.
  Its password is set at the first configuration and changed from the Settings page or with
  `set-nethvoice-admin-password`;
- the new interface, at `https://<nethvoice_host>/pbx`: only users of the user domain sign in, with
  their own password. It exists only once a NethVoice administrator is chosen: until then `/pbx`
  answers 404 and the previous interface does not link it. The local `admin` account cannot sign in
  to it.

### NethVoice administrator

The NethVoice administrator is a user of the user domain with full access to the new interface
(`superadmin`). It is stored in `NETHVOICE_ADMIN_USER` and returned by `get-configuration` as
`admin_user` (empty when not set). Choose it from:

- the Settings page of the module, card "Administration access";
- the NethVoice administrator step of the first configuration (it can be skipped);
- `configure-module`, field `admin_user`: omit it to keep the current administrator;
- the `set-admin-user` action:

      api-cli run module/nethvoice1/set-admin-user --data '{"admin_user": "mario.rossi"}'

The user must exist in the current user domain and is stored with the case of the directory. Its name
must start with a letter or digit and contain only letters, digits, `.`, `_` and `-` (at most 190
characters, no `..`); `admin`, `guest`, `krbtgt`, `ldapservice` and names starting with `support-` are
refused. Validation errors on the `admin_user` field: `admin_user_required`, `admin_user_invalid`,
`admin_user_not_found`.

The administrator can be changed, not removed: `configure-module` refuses an empty `admin_user`
(`admin_user_required`) once it is set. It is cleared only when the user domain changes, unless the same
request chooses a user of the new domain; restore and clone keep it. `configure-module` stores it in
`50users`, right before the user domain.

FreePBX reads `NETHVOICE_ADMIN_USER` only at start, when it enables or disables `/pbx`.
`configure-module` restarts it as usual. `set-admin-user` restarts it only when the running value
differs, and only when there are no active calls (`restart-services-when-convenient --wait-calls`: the
task checks every second and gives up waiting after 3 hours); it waits for a start in progress, runs one
restart at a time (lock `set-admin-user.lock` in the state directory) and compares the running value again
after the wait, so a restart done meanwhile is not repeated; a stopped FreePBX gets the value at its next
start. `get-configuration` returns `admin_user_applied`: true when the running FreePBX has `admin_user`;
the Settings page shows the restart as pending until then, or that the PBX is not running when
`freepbx_running` (`systemctl --user is-active freepbx.service`, true also while it restarts) is false.

The replaced administrator does not wait for the restart: before the new value is stored, both actions
revoke the administrator of the running FreePBX with `adminRevoke.php` (sessions, API keys, FreePBX GUI
sessions, and a marker that keeps nobody administrator until FreePBX runs with the new value). Choosing
again the administrator FreePBX still runs with (A, B, then A again before the restart), or an
administrator after a user domain change, removes the marker. With FreePBX stopped nothing is revoked, and
a marker that names the new administrator is removed from the `pbx-admins` volume. When the revocation
fails, nothing is changed and the task fails with `{"error": "previous_admin_not_revoked"}` (or
`freepbx_unreachable`, `marker_not_cleared`) on its output: check that FreePBX runs and repeat the action.

Two-factor authentication is mandatory for the administrator: it is set up at the first sign-in, and
until then the session reaches only the two-factor setup. When the administrator loses the
authenticator app, the cluster administrator resets it with `reset-admin-two-factor` (also from the
"Administration access" card): two-factor authentication is disabled, the sessions and API keys of the
administrator end and the setup starts again at the next sign-in:

    api-cli run module/nethvoice1/reset-admin-two-factor --data '{}'

It resets the configured administrator only: while FreePBX still runs with the previous one it fails. On
failure the task output is `{"error": <code>}`, translated by the Settings page: `no_administrator`,
`two_factor_unavailable`, `administrator_pending_restart`, `freepbx_not_running` (other failures:
`reset_failed`).

This two-factor authentication protects the administration interface only: it is separate from the one
of NethVoice CTI and NethLink, which it never reads or changes, and it works without nethcti-middleware.
FreePBX stores it in `/var/lib/nethvoice/admins/two-factor.json` (volume `pbx-admins`, mode 0600, owner
`asterisk`, bound to the user domain like `admins.json`): TOTP secrets encrypted with
`NETHVOICE_ADMIN_TWO_FACTOR_KEY` (`passwords.env`, included in the backup with the volume), the
recovery codes only as keyed hashes, the last code used and the lockout (5 wrong codes lock it for 15
minutes). Without the key no code is accepted and no setup starts; a file that cannot be read or
trusted (corrupt, writable by others) refuses every sign-in after the password check, and
`reset-admin-two-factor` fails with `two_factor_unavailable`. A clone gets
a new key and no `two-factor.json`: its administrators set up two-factor authentication again.

### Other administrators

From the Access control page of the new interface the administrator grants access to other users of the
user domain, choosing their sections, whether they are read-only and whether two-factor authentication is
mandatory for them (otherwise each user can still enable it). In a user domain managed by this cluster the
administrator can also create the user from there; with an external domain the page only grants access to
existing users (`domain_not_manageable`). No group is created or read in the user domain: group
membership grants nothing.

There is no module action for these grants: they are stored in `/var/lib/nethvoice/admins/admins.json` in
the `freepbx` container (volume `pbx-admins`, included in the module backup), written by FreePBX only
(directory mode 0700, file mode 0600, owner `asterisk`):

```json
{
    "version": 1,
    "domain": "ad.example.com",
    "admins": {
        "anna.verdi": {
            "permissions": ["users", "phones"],
            "read_only": true,
            "two_factor_required": false,
            "created_at": "2026-12-01T10:00:00Z",
            "updated_at": "2026-12-01T10:00:00Z"
        }
    }
}
```

- `permissions`: `["full_access"]`, or a list of sections among `dashboard`, `users`, `trunks`,
  `routes`, `phones`, `agents`, `integrations`;
- `read_only`: the user only reads the granted sections;
- `two_factor_required`: the user must set up two-factor authentication at the first sign-in.

Entries written for another user domain (`domain`) are ignored, and the sync described below rewrites such a file once for
the current domain without entries (`[NOTICE]` in the log), as it does with the two-factor file and with a
revoked administrator marker of another domain (the marker records its `domain`). A file that cannot be trusted (unknown
format, writable by others, larger than 1 MB) gives access to the NethVoice administrator only. Every
minute, and once when FreePBX starts, the `nethvoice-admins-sync` timer aligns the open sessions with the
file and the user domain: it ends the sessions of users no longer granted, suspends locked users,
removes the grants and revokes the API keys of users deleted from the domain, and deletes the
two-factor authentication of users who are no longer administrators.

### Test phone

The new interface registers a browser phone at sign-in to place test calls. Every user who signs in has a
test phone of its own, so administrators never take the phone from each other and can call each other:
a FreePBX extension created at the first sign-in on the first free number from `770000` to `770099`
(the PBX is reloaded once; the interface shows that the phone is being prepared). It has the accountcode
`nv-admin`, no user, CTI user or device, and is left out of the user limit, the call statistics, the
destinations and the extension lists. Another tab or browser of the same user takes the phone over.
Only the NethVoice administrator and the users with write access to the trunks section call through
trunks (the `NETHVOICE_ADMINPHONE/trunks/<extension>` key of the Asterisk database, written for each
session). The phone is removed when its user is no longer an administrator (also by the sync), and its
secret changes when the access of the user is reduced, suspended or revoked, or its two-factor
authentication is reset. The phones are stored in the `adminphones` entries of the nethcti3 kvstore;
the single phone shared by every administrator in earlier versions becomes the phone of the NethVoice
administrator.

## Asterisk Prometheus metrics

Asterisk includes `res_prometheus` and serves metrics on its existing local HTTP
listener at `http://127.0.0.1:${ASTERISK_WS_PORT}/metrics`. The port is allocated
per instance; read `ASTERISK_WS_PORT` from the module's environment.

The Basic Auth username is `prometheus`. Before starting FreePBX, NS8 generates
`ASTERISK_PROMETHEUS_PASSWORD` in the module's `passwords.env` if it is missing.
The password survives restarts, updates and backups; cloning generates a new
password. Startup also handles backups made before this credential existed.
The container regenerates `/etc/asterisk/prometheus.conf` from this secret on
every start. For standalone FreePBX containers, supply
`ASTERISK_PROMETHEUS_PASSWORD` using letters, digits, underscores or hyphens;
metrics are disabled when it is absent.

Run Prometheus on the same node and configure a scrape job using the instance's
allocated port, for example:

```yaml
scrape_configs:
  - job_name: nethvoice1-asterisk
    metrics_path: /metrics
    basic_auth:
      username: prometheus
      password_file: /etc/prometheus/nethvoice1.password
    static_configs:
      - targets: ['127.0.0.1:20030'] # Replace with ASTERISK_WS_PORT
```

Securely copy the value of `ASTERISK_PROMETHEUS_PASSWORD` into the password file,
readable only by Prometheus. Its network namespace must be able to reach the
node's loopback listener. From the module shell, this command prompts for the
password and prints the metrics:

```bash
curl --user prometheus "http://127.0.0.1:${ASTERISK_WS_PORT}/metrics"
```

Asterisk shares HTTP routes with its existing HTTPS/WSS listener, so `/metrics`
also requires authentication there. No additional port or Traefik route is
created.

## Notify for services

After FreePBX configurations have been applied, some containers should be restarted or reloaded.
The `watcher.path` units looks for files named `<action>_<service>` inside the `notify` directory.

If a container wants to signal a restart, it must mount the file using the `volume` option. Eg:
```
--volume=./notify:/notify
```

Then, create a file named `<action>_<service>`, like `reload_nethcti-server`.
The file must be created inside the container. Example:
```
touch /notify/restart_nethcti-server
```

## Phonebook integration

The module defines the `pbookreader` role that allows to call the following API:

- `get-phonebook-credentials`: return the phonebook credentials, including the host, port, username and password

This role can be used by other modules to access the phonebook.

The module is a provider for the `<module_id>/srv/tcp/phonebook` service.
It raises an event named `phonebook-settings-changed` with the following payload:

- `module_id`: the module id
- `node_id`: the node id
- `module_uuid`: the module uuid
- `reason`: the reason for the change

Consumers of the events must then run the `get-phonebook-credentials` action on `module_id` to get the updated phonebook credentials.

## Chat integration

Other modules (e.g. WebTop) can embed the NethVoice chat. They read `NETHCTI_UI_HOST` and `CHAT_ENABLED`
from the module environment (`module/<module_id>/environment` in Redis).

The `set-integrations` action raises an event named `chat-settings-changed` with the following payload:

- `module_id`: the module id
- `node_id`: the node id
- `module_uuid`: the module uuid
- `chat_enabled`: whether the chat is enabled
- `reason`: the reason for the change

A change of the CTI host raises `pbx-settings-changed` (`configure-module`).

## NethCTI Middleware management

The module includes a small CLI helper named `ctictl` to call administrative middleware endpoints defined under `/admin/*`.


- **List available admin APIs**:

```bash
ctictl --list
```

- **Import a CSV into a user's phonebook**:

```bash
ctictl /admin/phonebook/import --file contacts.csv -P username=giacomo
```

- **Trigger a profiles reload (super-admin required)**:

```bash
ctictl /admin/reload/profiles
```

Notes:

- `ctictl` reads the super-admin token from the `NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN` environment variable, or falls back to a `passwords.env` file if present.
- Use `-v` / `--verbose` to see request/response details and headers.


## Chat

The NethVoice chat (NethServer/dev#7648) is switched on from the Integrations page, or with
`set-integrations` and `{"chat_enabled": true}`. It adds two units running the `nethvoice-ejabberd`
image (see `ejabberd/README.md`): `chat-server` (ejabberd: XMPP over WebSocket, file uploads) and
`chat-gateway` (push notifications, mobile app web services). Both listen on loopback only.

- Ports: `CHAT_C2S_PORT`, `CHAT_HTTP_PORT`, `CHAT_COMPONENT_PORT`, `CHAT_GW_PORT`, four TCP ports of the module range.
- Traefik routes on the CTI host: `/xmpp-websocket`, `/upload`, `/chat-gw`; `/chat-gw` also on the PBX host, the domain the mobile app logs in with. Removed when the chat is off.
- Volumes: `chat-data` (ejabberd database), `chat-upload` (attachments), `chat-gw` (gateway database).
  The backup takes consistent snapshots of the two databases (`state/chat.db`, `state/chat-gw.db`) and the upload volume.
- Secret: `CHAT_COMPONENT_SECRET` in `passwords.env`.
- Erlang runs without epmd or a distribution port: `ejabberdctl` reaches the server through a Unix socket in the container.
- CTI groups: every CTI operator group is a group chat (`cti-<name>` room) kept by the gateway every 2 minutes.
  Its members are the group's operators only: seeing a group in the operators panel (`all_groups`, `grp_`) does
  not make a member. Members join and leave with the CTI; a deleted group's room is destroyed; a renamed group
  gets a new room.
- Settings, on the Integrations page or in `set-integrations` (defaults in brackets): `chat_retention_days` (365,
  3650 means forever) days kept for messages and uploads, `chat_upload_quota_mb` (200) upload space per user,
  `chat_upload_max_file_mb` (25) largest upload. `CHAT_DEBUG` (unset) turns on verbose logs of the chat programs.

  ```
  api-cli run module/nethvoice1/set-integrations --data '{"chat_enabled": true, "chat_retention_days": 180}'
  ```

## Softphone codecs

Softphone devices (web client, NethLink, mobile app) get the codec list
`opus,g722,ulaw,alaw,h264,vp8`, physical phones `g722,ulaw,alaw,h264,vp8`.
Every module update, restore and import rewrites the lists of existing devices,
so a list changed by hand does not last.

An instance can keep a different softphone list, for example to avoid the
Opus transcoding cost on a busy call center whose provider line is G.711 or G.729:

    api-cli run module/nethvoice1/set-softphone-codecs --data '{"softphone_codecs": "alaw,h264,vp8"}'

The list is stored in `NETHVOICE_SOFTPHONE_CODECS`. The action rewrites the
codec list of the existing softphone devices and reloads FreePBX: calls in
progress stay up and the next call of each device uses the new list. Softphone
devices created from then on get it too. Physical phones are not changed.
Updates, restores and clones keep the setting. An empty value restores the
default:

    api-cli run module/nethvoice1/set-softphone-codecs --data '{"softphone_codecs": ""}'

- Codecs are comma separated, lowercase, in order of preference: audio `opus`,
  `g722`, `ulaw`, `alaw`; video `h264`, `vp8`. At least one audio codec is
  required. These are the codecs that the web client, NethLink and the mobile
  app all support.
- List only one audio codec. Asterisk uses the first codec in the order of the
  side that starts the call, so a softphone that still offers Opus keeps Opus
  even when G.711 comes first in the list.
- Calls between two softphones use the configured codec too (G.711 instead of
  Opus): lower audio quality and less tolerance to packet loss.
- A value set by hand in the environment that is not valid is ignored with a
  warning at the next update and softphones keep the default list.
- Device creation reads the list that the database migration stores in the
  `softphone_codecs` row of the `asterisk.admin` table; do not edit it by hand.

## Video sources and video gateway

Video sources (door intercoms, cameras, NethServer/dev#7535) are configured in the wizard
(Applications > Video sources). The URL scheme sets the type:

- `http(s)://`: legacy image source, a JPEG polled by nethcti-server;
- `rtsp(s)://`: video stream, pulled on demand by the `mediamtx` unit and served to the CTI clients
  over WebRTC (WHEP). The device is always read over RTSP/TCP: when it sits in a customer LAN, a single
  TCP port-forward of its RTSP port (allowed only from the PBX public IP, shown in the wizard) or a VPN is enough.

Credentials are stored apart from the URL (pasted credentials are split out) and are write-only in the
REST API. Every source has up to 10 ordered gates (door openers): `dtmf` (code sent to the source
extension) or `url` (HTTP GET/POST with optional credentials). The legacy `open` field is kept in
sync with the first DTMF gate. The wizard "Check" probes the device directly with ffprobe/ffmpeg
(a minimal build in the FreePBX image) and shows a preview frame, the codecs and the specific reason
of a failure; H.265 is reported because most browsers cannot play it.

TLS certificates of `https://` and `rtsps://` devices are verified (system CA store, host name or IP
address) by the wizard Check (`ffprobe -tls_verify 1`, curl), by nethcti-server (snapshots of image
sources, URL gates) and by the gateway; an untrusted certificate makes the Check fail with reason
`tls_error`. For devices with a self-signed certificate a source has the option "Skip TLS certificate
verification" (`tls_skip_verify`, off by default, shown only when the source URL or a URL gate uses
TLS). It applies to everything the PBX contacts for that source: the Check, the nethcti-server
requests of that source only (`tls_skip_verify` in `streaming.json`) and the gateway. MediaMTX cannot
skip the verification, it can only pin the certificate (`sourceFingerprint`): when an `rtsps://`
source with the option is saved, FreePBX reads the SHA-256 fingerprint of the certificate the device
presents (column `tls_fingerprint`, kept when the device is unreachable at save time and it is the
same device) and writes it in the path. If the device certificate changes later (renewal, reset), the
gateway refuses the device until the source is saved again; the Check of the stored source reports it
with the warning `tls_certificate_changed`. Without a fingerprint MediaMTX verifies the certificate
with the Go defaults (system roots, host name); the CA certificates are added to
the `nethvoice-mediamtx` image by `build-images.sh` (the upstream image has none).
The `https://` devices of a source with the option (image URL and URL gates, contacted by
nethcti-server) are pinned the same way (`tls_fingerprint` of the source and of each gate in
`streaming.json`): nethcti-server checks the certificate before sending the request and its
credentials, and refuses a different one (gate error `gate_certificate_changed`). A source with the
option is never saved without the certificate of each of its TLS devices: if one cannot be read and
none is stored for that device, the save fails with a validation error. Sources saved by an older
version keep working unpinned and are flagged in the wizard ("certificate not pinned") until they are
saved again.

Device addresses: loopback, link-local and unspecified addresses (the PBX itself, the cloud metadata
service), in any numeric form and after resolving the host name, are refused when a source or a gate
is saved, by the Check (reason `address_not_allowed`) and by nethcti-server before every request.
The Check returns the content of an image source only when it is a JPEG or PNG image (at most 5 MB);
nethcti-server never follows redirects and limits the responses (5 MB for snapshots, 64 KB for
gates). The Check never puts the device URL with its credentials on a command line: ffprobe reads it
from a file (`-/i`), ffmpeg from a concat script, both mode 0600 and removed after the check.

- Unit: `mediamtx.service`, image `nethvoice-mediamtx` (mirror of `docker.io/bluenviron/mediamtx`),
  host network, read-only, uid/gid 990:991, no capabilities. Unused listeners (RTMP, SRT, HLS, MoQ,
  playback, metrics) are disabled.
- Configuration: `/etc/mediamtx/mediamtx.yml` in the `mediamtx` volume, written atomically by FreePBX
  (nethcti3 `retrieve_conf`) at every reload and start, together with `/etc/nethcti/streaming.json`, and
  hot-reloaded by MediaMTX. It is the only source of truth (changes through the MediaMTX API are lost)
  and it is never backed up: restore and clone regenerate it from the database. It holds the device
  passwords: mode 0640, owner asterisk.
- One gateway path per RTSP source, `streaming-gw/<permission>` (e.g. `streaming-gw/vs_front_door`,
  the CTI permission of the source). Traefik routes `https://<NETHCTI_UI_HOST>/streaming-gw/` to the
  WHEP listener without stripping the prefix, so the WHEP `Location` header stays valid. CORS is
  answered by MediaMTX.
- Authorization: `authMethod: http` with `authHTTPExclude: []`, every request (readers, local RTSP
  readers and the control API included) is checked with
  `POST http://127.0.0.1:${NETHCTI_INTERNAL_REST_PORT9}/mediamtx/auth` on nethcti-server. That path
  is served only on the loopback REST port of the streaming plugin (the nethcti-server HTTP proxy
  forwards only `/streaming`). nethcti-server allows only WebRTC readers that present a short-lived,
  single-use token (`POST /streaming/token`, sent as `Authorization: Bearer <token>` on the WHEP
  request, never in the query string) of a user with the permission of the source; local RTSP readers
  are denied. A user has at most 3 sessions per source and 30 in total (429 `too_many_sessions` from
  `/streaming/token`), at most 300 tokens per minute (429 `too_many_requests`), and a source at most
  100 readers (`maxReaders`). A catch-all path makes unknown paths answer 401 like the configured
  ones. nethcti-server records the allowed sessions and kicks them through the control API
  (`mediamtx.api_port` in `/etc/nethcti/services.json`, from `MEDIAMTX_API_PORT`) when the user loses
  the permission or the source is removed. The control API is allowed only to the user
  `nethcti-server` with the password `MEDIAMTX_API_PASSWORD` (`passwords.env`, generated by
  `create-module` and, on existing instances, by `update-module.d/23video_gateway_api_password`;
  `mediamtx.api_password` in `services.json`): without it the API is refused.
- Ports (environment):

  | Variable | Protocol | Exposure | Use |
  | --- | --- | --- | --- |
  | `MEDIAMTX_WHEP_PORT` | TCP | 127.0.0.1, behind traefik | WHEP HTTP |
  | `MEDIAMTX_API_PORT` | TCP | 127.0.0.1 only, never routed | control API (returns the device passwords), only for the `nethcti-server` user, to list and kick sessions |
  | `MEDIAMTX_RTSP_PORT` | TCP | 127.0.0.1 only | RTSP server for local readers |
  | `MEDIAMTX_ICE_UDP_PORT` | UDP | public, firewall | WebRTC ICE |
  | `MEDIAMTX_ICE_TCP_PORT` | TCP | public, firewall | WebRTC ICE over TCP (fallback) |

  New installs take the TCP ports from the module range (indexes 42-45). The ICE UDP port is always a
  separate single-port allocation, outside `UDP_PORTS_RANGE`, so it never changes the size of the RTP
  block (a different size makes `update-module.d/20allocate_ports` move all the RTP/SIP ports).
  Existing instances get all of them from `update-module.d/20allocate_video_gateway_ports`; if
  `20allocate_ports` ever moves the UDP block it also drops the ICE UDP allocation, which is then
  allocated again. The ICE ports are listed by `get-ports-list` and opened by `create-module/90firewall`.
- ICE addresses: `MEDIAMTX_ICE_HOSTS` (public and, behind NAT, private address of the node) and
  `MEDIAMTX_PUBLIC_IP` come from the nethvoice-proxy service record, like `ICEENFORCE` for Janus.
  When the PBX is behind NAT, the ICE ports must be forwarded too.

## Timer logs

These units are silenced to keep the journal small:

- `nethvoice-calendar-sync.service` (every minute)
- `nethvoice-queue-stats-reset.service` (every minute)
- `nethvoice-hotel-alarms.service` (every minute)
- `satellite-recordings-cleanup.service` (every 10 minutes)
- `chat-retention.service` (daily)

Each one sets:

```
StandardOutput=null
StandardError=null
LogLevelMax=warning
```

`StandardOutput` and `StandardError` drop the command output. `LogLevelMax` drops
the `Starting`/`Finished` lines and the `podman` container events. Unit failures are
still logged.

To restore the logs of one unit, add a drop-in. Example for
`nethvoice-calendar-sync.service` on instance `nethvoice1`:

```bash
runagent -m nethvoice1
mkdir -p ~/.config/systemd/user/nethvoice-calendar-sync.service.d
cat > ~/.config/systemd/user/nethvoice-calendar-sync.service.d/override.conf <<'EOF'
[Service]
StandardOutput=journal
StandardError=inherit
LogLevelMax=
EOF
systemctl --user daemon-reload
```

Read them with:

```bash
journalctl --user -u nethvoice-calendar-sync.service -f
```

To silence the unit again, remove the drop-in directory and run `systemctl --user
daemon-reload`.

The drop-in is lost when the module is updated or reinstalled.

## Monitoring and alerts

Requirements: core 3.24.0 or later, metrics app 1.7.0 or later. With an
older metrics app the alert rules are ignored.

Every 5 minutes the node runs `export-metrics` and passes its output to the
metrics app. The module publishes its alert rules from
`imageroot/etc/metrics/alert-rules/` at create and update time.

The alerts are disabled by default: enable them from the "Alerts" card of the
Settings page, or with the `set-alerts` action:

    api-cli run module/nethvoice1/set-alerts --data '{"alerts_enabled": true}'

The switch is stored in `NETHVOICE_ALERTS_ENABLED` (`True`/`False`). When it
is off the alert rules are removed from the metrics app; the metrics are
still exported.

| Alert | Severity | Fires when |
|---|---|---|
| `ServiceDown` | critical | a service is stopped for 10 minutes (`reason="stopped"`) or restarted at least 3 times in 10 minutes (`reason="crash_loop"`) |
| `NethVoiceDnsFailure` | warning | for 15 minutes a public name does not resolve on the DNS resolver of the node (`reason="not_resolved"`), the proxy name does not point to the proxy public or private IP (`reason="ip_mismatch"`), or the resolver does not answer within 5 seconds (`reason="no_answer"`) |
| `NethVoiceDnsSlow` | warning | for 15 minutes the DNS resolver of the node takes more than 3 seconds to resolve a public name; never together with `NethVoiceDnsFailure` for the same name |
| `NethVoiceAIKeyInvalid` | critical | with transcription on, Deepgram or OpenAI rejects the API key (HTTP 401; for OpenAI only with error code `invalid_api_key`, so a restricted key without the Models read scope is not reported) for 10 minutes |
| `NethVoiceAICreditExhausted` | critical | Satellite reports that a provider refused a call for lack of credit; clears after the next successful call |
| `NethVoiceTrunkUnreachable` | critical | for 10 minutes a trunk that bypasses the proxy is not registered (`reason="registration_failed"`), the remote side of a `receive` trunk is not registered (`reason="not_registered"`), or the provider of an IP trunk that bypasses the proxy does not answer OPTIONS (`reason="qualify_failed"`; not when Asterisk could not send them) |
| `NethVoiceTrunkNotMonitored` | warning | for 10 minutes an IP or `receive` pjsip trunk has a name Asterisk cannot use as SIP user (a space or another character outside letters, digits and `_ . + - ! ~ * ' ( )`) and no From User: Asterisk sends no OPTIONS to it, so its provider is never checked (`reason="name_invalid"`); `send` trunks are watched through their registration |

Notes:

- Services are read from systemd: freepbx (Asterisk), mariadb, janus, mediamtx,
  nethcti-ui, nethcti-server, nethcti-middleware, phonebook, tancredi,
  satellite, satellite-mqtt, satellite-pgsql, reports-api, reports-redis,
  reports-ui, sftp, saml2-proxy, oauth2-proxy. Disabled services and services
  never started are not watched.
- Trunks that go through the proxy (registrations and IP trunk OPTIONS) are
  checked by NethVoice proxy, only over UDP: over TCP and TLS Asterisk sends
  from a random port and the proxy cannot tell which NethVoice instance a
  trunk belongs to, so those trunks are not checked yet. A registration overridden in
  `pjsip.registration_custom.conf` is not checked. NethVoice exports
  `nethvoice_trunk_proxy_info{trunk,proxy_trunk}` so the proxy alerts can show
  the trunk name next to the address the proxy sees.
- A trunk name is also the Asterisk endpoint name and, when the trunk has
  no From User, the From user of the OPTIONS checks. With a space in the
  name Asterisk logs "Unable to create outbound OPTIONS request" and never
  checks the trunk: calls work, but `NethVoiceTrunkUnreachable` is not
  raised for it (for a `receive` trunk the offline endpoint state is
  ignored) and `NethVoiceTrunkNotMonitored` is raised instead. Fix: rename
  the trunk without spaces from FreePBX (Connectivity > Trunks), apply the
  configuration, then update custom dialplans or custom trunks that dial
  `PJSIP/...@<old name>`, and expect the call history and the reports to
  show the trunk under its new name from then on. The wizard warns while a
  new name holds a space; the module never renames a trunk. Do not set From
  User to work around it: it replaces the caller ID in the From header of
  every call.
- The DNS resolver of the node is the one in `/etc/resolv.conf`. A resolver
  that does not answer raises `NethVoiceDnsFailure` with
  `reason="no_answer"` for every public name; it has no response time.
- When a check cannot run (AI provider unreachable, freepbx
  stopped) it is skipped and no alert fires:
  `nethvoice_exporter_collector_up{collector}` is 0.
- The `asterisk_*` metrics of Asterisk (res_prometheus, password
  `ASTERISK_PROMETHEUS_PASSWORD` in `passwords.env`) and the `satellite_*`
  metrics of Satellite are copied as they are and stored by the metrics app.

Every five minutes, including when alerts are disabled, the PBX also reads
`core show taskprocessors` once. The following gauges group processors into
`pjsip`, `stasis` and `other`. Only families present in the listing appear.

| Metric | Interpretation |
|---|---|
| `nethvoice_asterisk_taskprocessor_queued_tasks` | Sum of current queue depths in the family. Short spikes can fall between exports. |
| `nethvoice_asterisk_taskprocessor_max_depth` | Largest historical depth reported by any current processor in the family. It has no incident timestamp and can fall when processors reset or disappear. |
| `nethvoice_asterisk_taskprocessor_at_high_water` | Count of processors whose sampled depth meets their individual high-water threshold. |

Check `nethvoice_exporter_collector_up{collector="taskprocessors"}` for task queue
read failures. A failed read omits these gauges from the next successful export.
NS8 keeps the previous textfile after an export timeout and preserves its
modification time when a successful export produces identical output. Check
the node's `refresh-module-metrics.service` journal for export timeouts.

Check the output by hand:

```bash
runagent -m nethvoice1 export-metrics
```

### Dashboard

Each instance publishes its own Grafana dashboard, "NethVoice <module_id>"
(uid `ns8-<module_id>`), also when the alerts are disabled. The template is
`imageroot/etc/metrics/dashboards/nethvoice-overview.json`: at create, update,
clone and restore time `publish-metrics-config` replaces `__MODULE_ID__` and
stores it in the `module/<module_id>/metrics_dashboards` hash, then the
metrics app restarts Grafana to load it.

- Health now: services down, trunks failing, checks that could not run,
  whether the data is fresh, and the active (firing or pending) alerts of the
  instance and of its proxy. A trunk or service is shown failing with the
  same checks as the alerts, without their wait time. The alerts table is
  empty also when the alerts are disabled.
- Trends: calls and channels, calls per hour, trunk and service state over
  time, phones online, AI calls per hour.
- Resources: CPU, memory, OOM kills and disk of the NethVoice containers and
  of its NethVoice proxy.

The proxy is the NethVoice proxy of the same node. Data is collected every
5 minutes, so the panels show trends, not live state. The Data tile shows
Stale when the Asterisk uptime has not changed for 15 minutes: the
`export-metrics` output is no longer updated and the other panels show old
values.

## Facts

The `get-facts` action returns anonymous usage facts of the instance: NS8
collects them with the facts of the other modules and sends them to
my.nethesis.it (see "Subscription" in the NS8 core documentation). Only
counts, booleans and fixed values are collected: never names, usernames,
extensions, phone numbers, addresses, URLs or secrets. A fact that cannot be
read (a container that is down, a table that does not exist yet) is left
out and logged; the other facts are still returned.

Check the output by hand:

```bash
api-cli run module/nethvoice1/get-facts
```

### Users and devices

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_users_count` | int | Users whose main extension is not `none` |
| `nethvoice_mobile_users_count` | int | Mobile app devices (`rest_devices_phones` rows of type `mobile`) |
| `nethvoice_users_by_origin` | object | Users with a main extension, as `{"normal": {...}, "admin": {...}}`: `admin` are the users with access to the administration interface (administrators file or NethVoice administrator), `normal` the others. Each one counts the users by how they got their extension: `ui` created in the Users page or in the setup of the new interface, `csv` imported from a CSV file in the new interface, `csv_legacy` imported from a CSV file in the previous wizard, `legacy_wizard` extension assigned in the previous wizard, `existing` an account of the user domain that got an extension in the new interface, `unknown` users configured before this was recorded |
| `nethvoice_admin_users_count` | int | Users with a main extension that also have access to the administration interface |
| `nethvoice_devices_count` | int | Devices assigned to a user |
| `nethvoice_devices_by_type` | object | Devices assigned to a user, by type (`physical`, `webrtc`, `nethlink`, `mobile`, ...) |
| `nethvoice_physical_devices_by_vendor` | object | Assigned physical phones, by vendor |
| `nethvoice_physical_devices_by_model` | object | Assigned physical phones, by model |
| `nethvoice_physical_phones_count` | int | Extensions of the physical phones assigned to a user |
| `nethvoice_physical_phones_registered` | int | Of those, the extensions with a registered contact that answers (`pjsip show contacts`, status other than `Unavail`) |
| `nethvoice_mobile_app_users_count` | int | Users with a mobile app (Acrobits) extension |
| `nethvoice_mobile_app_users_with_calls_last_14d` | int | Of those, the users whose mobile app extension made or answered a call in the last 14 days (CDR channel or destination channel) |
| `nethvoice_cti_users_count` | int | Users with CTI settings |
| `nethvoice_cti_2fa_enabled_count` | int | NethVoice CTI users with two-factor authentication enabled |
| `nethvoice_nethlink_active_count` | int | NethLink clients seen in the last 14 days |
| `nethvoice_nethlink_by_version` | object | NethLink clients seen in the last 14 days, by version |
| `nethvoice_nethlink_by_os_type` | object | NethLink clients seen in the last 14 days, by operating system |
| `nethvoice_nethlink_by_os_release` | object | NethLink clients seen in the last 14 days, by operating system release |
| `nethvoice_nethlink_by_arch` | object | NethLink clients seen in the last 14 days, by architecture |

### Telephony

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_trunks_count` | int | Trunks |
| `nethvoice_trunks_by_tech` | object | Trunks by technology |
| `nethvoice_trunks_by_provider` | object | PJSIP trunks by provider template |
| `nethvoice_trunks_registration` | object | Outbound registrations of the trunks (`pjsip show registrations`): `registered`, `rejected`, `other` (unregistered or any other state). IP trunks without registration are not counted |
| `nethvoice_inbound_routes_count` | int | Inbound routes |
| `nethvoice_outbound_routes_count` | int | Outbound routes |
| `nethvoice_ivr_count` | int | IVRs |
| `nethvoice_queues_count` | int | Queues |
| `nethvoice_ringgroups_count` | int | Ring groups |
| `nethvoice_cqr_count` | int | CQRs |
| `nethvoice_announcements_count` | int | Announcements |
| `nethvoice_offhour_count` | int | Off-hour rules |
| `nethvoice_calls_last_24h` | int | CDR rows of the last 24 hours |
| `nethvoice_total_calls` | int | CDR rows |

### Configuration and administration

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_setup_completed` | bool | The first configuration is completed |
| `nethvoice_setup_completed_by` | string or null | Interface that completed it: `new_ui`, `legacy_wizard`, or `unknown` when it was completed before this was recorded; null while not completed |
| `nethvoice_setup_step` | int or null | Step of the first configuration that is not completed, in the numbering shared by the two interfaces (0-13); null when completed or not started |
| `nethvoice_admin_ui_enabled` | bool | The new administration interface is enabled (a NethVoice administrator is set) |
| `nethvoice_admins_count` | int | Users granted access in the administrators file, apart from the NethVoice administrator |
| `nethvoice_admins_by_access` | object | Those users by access: `administrator`, `limited`, `read_only` |
| `nethvoice_admins_by_section` | object | Limited users, by section they can use |
| `nethvoice_admins_two_factor_required_count` | int | Administrators that must use two-factor authentication |
| `nethvoice_admins_two_factor_enabled_count` | int | Administrators with two-factor authentication enabled |
| `nethvoice_admins_active_last_30d` | int | Administrators that used the new interface in the last 30 days |
| `nethvoice_legacy_wizard_active_last_30d` | int | Local accounts (`admin`, local limited accounts) that opened the previous wizard in the last 30 days. Recorded since this version |
| `nethvoice_legacy_wizard_last_used_days_ago` | int or null | Days since the previous wizard was last opened; null if never since this version |
| `nethvoice_api_keys_count` | int | Active API keys |
| `nethvoice_api_keys_by_mode` | object | Active API keys by mode: `read`, `write` |
| `nethvoice_api_keys_used_last_30d` | int | API keys used in the last 30 days |
| `nethvoice_authentication_method` | string | Authentication method of NethVoice CTI |
| `nethvoice_user_domain_type` | string | Schema of the user domain (`ad`, `rfc2307`) |
| `nethvoice_user_domain_location` | string | Location of the user domain (`internal`, `external`) |
| `nethvoice_subscription_enabled` | bool | The system has a subscription |
| `nethvoice_alerts_enabled` | bool | Monitoring alerts are enabled |
| `nethvoice_hotel_enabled` | bool | The hotel module is enabled |
| `nethvoice_chat_enabled` | bool | The chat is enabled |
| `nethvoice_rebranding_active` | bool | Rebranding is in effect: at least one surface has custom values (custom values are accepted only when the subscription allows rebranding) |
| `nethvoice_rebranding_surfaces` | object | Surfaces with custom values: `cti`, `admin_ui` (new interface, previous wizard and FreePBX, also when they show the logos of the CTI), `reports`, `nethlink` (company name or address), `mobile_app` (rebranded mobile app) |

### CTI and integrations

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_cti_profiles_count` | int | CTI profiles |
| `nethvoice_cti_groups_count` | int | CTI groups |
| `nethvoice_streaming_count` | int | Video sources |
| `nethvoice_streaming_by_type` | object | Video sources by type: `image`, `rtsp` |
| `nethvoice_streaming_gates_by_type` | object | Gates of the video sources by opening method: `dtmf`, `url` |
| `nethvoice_door_phones_count` | int | Video sources configured as door phones |
| `nethvoice_video_gateway_enabled` | bool | The RTSP video gateway (MediaMTX) has its ports and is running |
| `nethvoice_paramurl_count` | int | Parameterized URLs |
| `nethvoice_customer_cards_count` | int | Customer cards |
| `nethvoice_customer_card_templates_custom_count` | int | Customer card templates added to the stock ones |
| `nethvoice_db_connections_by_type` | object | Database connections of the customer cards, by type (`mysql`, `postgres`, `mssql:*`, `other`) |
| `nethvoice_phonebook_sources_by_type` | object | Phonebook sources by type: `mysql`, `mssql`, `csv`, `infinity`, `other` |
| `nethvoice_phonebook_sync_by_status` | object | Phonebook sources by outcome of their last synchronization: `ok`, `partial`, `failed`, `running` |
| `nethvoice_integration_tokens_by_type` | object or null | Users holding an integration token, by type: `phone_island` (phone-island widget), `chat_island` (chat-island widget), `mobile_app`, `nethlink`. Read from the NethVoice CTI sessions (`sessions.json` of the middleware); null when the middleware is not running |
| `nethvoice_integration_active_last_30d` | object or null | Same types: users whose integration token of that type authenticated a request in the last 30 days (recorded by the middleware since this version, at most every 5 minutes per user and type; cleared when the token is revoked) |

### Chat

All null when the chat is enabled but its database cannot be read, all 0 when the chat is disabled (`nethvoice_chat_enabled`, above). The databases are read only to count rows: messages, names and addresses never leave the system. Group chats exclude the private rooms of the call consultations, active users exclude guests and the call consultation assistant.

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_chat_users_count` | int or null | Accounts that used the chat and are still CTI users |
| `nethvoice_chat_active_users_last_30d` | int or null | Users that sent a direct or group message in the last 30 days |
| `nethvoice_chat_messages_last_30d` | object or null | Messages of the last 30 days, kept in the archive (retention `chat_retention_days`), as `{"direct": n, "group": n}`. A direct message counts once even though both people keep a copy |
| `nethvoice_chat_group_rooms_count` | int or null | Group chats: CTI groups and rooms created by users |
| `nethvoice_chat_push_users_count` | int or null | Users with at least one device registered for push notifications (browser or mobile app) |

### AI and voice agents

| Fact | Type | Meaning |
|---|---|---|
| `nethvoice_ai_call_summary_enabled` | bool | AI call summary is enabled |
| `nethvoice_ai_call_transcription_enabled` | bool | AI call transcription is enabled |
| `nethvoice_ai_voicemail_transcription_enabled` | bool | AI voicemail transcription is enabled |
| `nethvoice_voice_agents_enabled` | bool | Voice agents are enabled in the module settings |
| `nethvoice_voice_agents_count` | int | Voice agents (removed ones excluded) |
| `nethvoice_voice_agents_by_kind` | object | Voice agents by kind: `builtin`, `custom` |
| `nethvoice_voice_agents_enabled_count` | int | Enabled voice agents |
| `nethvoice_voice_agents_published_count` | int | Voice agents with a published version |
| `nethvoice_voice_agents_bindings_by_provider` | object | AI provider connections by provider: `openai`, `grok` |
| `nethvoice_voice_agents_routes_count` | int | Inbound routes whose destination is a voice agent (direct destination only, not through IVRs or time conditions) |
| `nethvoice_voice_agents_tools_count` | int | Built-in tools enabled in at least one published voice agent |
| `nethvoice_voice_agents_runs_last_30d` | int | Voice agent runs started in the last 30 days (within the monitoring retention, 90 days by default) |
| `nethvoice_voice_agents_runs_last_30d_by_outcome` | object | Those runs by outcome: `running`, `completed`, `fallback`, `failed`, `interrupted`, `transferred`, `ended_by_agent` |
| `nethvoice_voice_agents_runs_last_30d_by_provider` | object | Those runs by provider: `openai`, `grok`, `other` |
| `nethvoice_voice_agents_minutes_last_30d` | float | Total duration of those runs, in minutes |

## Uninstall

To uninstall the instance:

    remove-module --no-preserve nethvoice1

## Building images locally

This repository now has two testing paths:

- `test-module.sh` for the full Robot Framework integration suite against a
    real NS8 node
- `local_testing/run.sh` for fast, local REST API validation with Podman

### Local REST API testing

Use the local suite when you need a quick feedback loop for FreePBX and
Tancredi REST endpoints without provisioning a full NS8 environment.

Prerequisites:

- `podman`
- `python3`
- network access to pull the published test images, unless you override them
    with locally built tags

Run the default local REST suite:

        ./local_testing/run.sh

Useful local commands:

        ./local_testing/run.sh start
        ./local_testing/run.sh run-manifest ./local_testing/manifests/default.json
        ./local_testing/run.sh request GET /freepbx/rest/trunks
        ./local_testing/run.sh cleanup

The local suite starts MariaDB, FreePBX, and Tancredi in a disposable Podman
pod, seeds a known baseline of local REST users, computes the REST auth headers,
and executes a declarative manifest of API calls.

For the local suite structure, manifest format, extension workflow, and
debugging tips, see `local_testing/LOCAL_TESTING.md`.

### Full NS8 integration testing

Test the module using the `test-module.sh` script:

```bash
bash build-images.sh
```

To rebuild only selected images during development, set `BUILD_IMAGES` to a
comma-separated list of full image names or short names:

```bash
BUILD_IMAGES=freepbx,janus REPOBASE=localhost/ns8-nethvoice bash build-images.sh
```

The script writes build timings to `build-timings.tsv` by default. Override the
path with `BUILD_TIMING_FILE` when comparing repeated runs.

### Local build variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `REPOBASE` | `ghcr.io/nethesis` | Registry/repository prefix used for the built images. Use a local prefix such as `localhost/ns8-nethvoice` when testing locally. |
| `IMAGETAG` | `latest` locally, current ref name in workflows | Tag applied to the built images. Slashes are normalized to dashes. |
| `BUILD_IMAGES` | empty | Comma-separated list of image names to build. Both full names (`nethvoice-freepbx`) and short names (`freepbx`) are accepted. Empty means build everything. |
| `BUILD_TIMING_FILE` | `build-timings.tsv` | Output file written at the end of the run with one timing row per image. |
| `REUSE_IMAGES` | empty, `1` in workflows | Reuse a published image when its sources did not change, instead of building it again (see below). Requires `skopeo`. |

Package-manager cache mounts are enabled inside the Containerfiles where they
already exist. The consolidated branch does not use Buildah registry layer cache
in either local builds or GitHub Actions.

### Rebuilding selected images

Use `BUILD_IMAGES` to limit a local iteration to the image you are changing:

```bash
BUILD_IMAGES=freepbx,janus \
REPOBASE=localhost/ns8-nethvoice \
IMAGETAG=dev-test \
bash build-images.sh
```

Local builds stay serial by default to avoid Buildah containers-storage
contention when multiple builds share the same storage root. Fast feedback comes
from building only the affected images, from the existing dependency/layer reuse
inside each Containerfile, and from the remote matrix workflow described below.

### Remote workflow layout

The repository uses one reusable workflow, `.github/workflows/build-images.yml`,
and two callers:

- `.github/workflows/publish-images.yml` for branch pushes and manual dispatches
- `.github/workflows/create-testing-pr-image.yml` for same-repository pull
  requests

Both callers build the same ordered matrix groups with `max-parallel: 3`:

1. `freepbx`
2. `cti` (`cti-server,cti-middleware,cti-ui`)
3. `services` (`mariadb,tancredi,phonebook,satellite,sftp,saml2-proxy,oauth2-proxy,ejabberd,mediamtx`)
4. `reports` (`reports-api,reports-ui`)
5. `janus`
6. `module` (`nethvoice`)

Component tests run in dedicated workflows, only when the component sources
change: `cti-middleware-tests.yml`, `satellite-tests.yml` and
`tancredi-tests.yml`. `cti-middleware-apidoc.yml` publishes the NethCTI
Middleware API documentation on Bump.sh.

The reusable workflow accepts:

| Input/secret | Meaning |
| --- | --- |
| `imagetag` | Tag to publish, normalized before use |
| `build-images` | Comma-separated image list for the selected matrix group |
| `reuse-images` | Reuse the images whose sources did not change, defaults to `true` |
| `runner-version` | Runner label, defaults to `ubuntu-latest` |
| `secrets.netrcb64` | Optional Base64-encoded `.netrc` used for authenticated downloads |

Every image except the module one also gets a source tag (`src-<hash>`),
computed from the committed `build-images.sh` and the image build context
directory. With `REUSE_IMAGES=1`, `build-images.sh` checks the registry for the
source tag of each selected image: when it exists, the sources did not change
and the workflow copies that image to the new tag instead of building it again.
Only the images whose sources changed are built. Any change to
`build-images.sh` rebuilds every image.

A reused image does not get the security updates of its base image. To rebuild
every image, run the "Publish images" workflow manually with `rebuild` enabled:
the source tags then move to the rebuilt images.

`.github/workflows/clean-registry.yml` deletes the images of a branch when the
branch is deleted, and every week the images left with source tags only for
more than 7 days.

GitHub Actions also keeps `ui/node_modules` in `actions/cache`, keyed by
`ui/yarn.lock`. When a UI dependency changes, commit the updated lockfile so the
workflow cache key changes with it.

### Components

The NethVoice components are part of this repository and follow the module
version. Change them here, not in the former component repositories, which are
no longer updated.

| Directory | Former repository | Branch | Imported commit |
| --- | --- | --- | --- |
| `nethcti-server` | [nethesis/nethcti-server](https://github.com/nethesis/nethcti-server) | `ns8` | [08c8bc3](https://github.com/nethesis/nethcti-server/commit/08c8bc374ab609e94db8f349ffbce62084b2f00d) |
| `nethcti-server/root/usr/lib/node/nethcti-server/packages/astproxy` | [nethesis/astproxy](https://github.com/nethesis/astproxy) | `master` | [dc4590e](https://github.com/nethesis/astproxy/commit/dc4590e43d57351cf3dac3b3909e4d426866aedf) |
| `nethcti-middleware` | [nethesis/nethcti-middleware](https://github.com/nethesis/nethcti-middleware) | `main` | [de4bff0](https://github.com/nethesis/nethcti-middleware/commit/de4bff0e2ae79f4b41a57603dcdd38c503048ee6) |
| `nethvoice-cti` | [nethesis/nethvoice-cti](https://github.com/nethesis/nethvoice-cti) | `main` | [9dd9486](https://github.com/nethesis/nethvoice-cti/commit/9dd948698f3b6c5bc9cc54513b66d50d0d37bf86) |
| `reports` | [nethesis/nethvoice-report](https://github.com/nethesis/nethvoice-report) | `ns8` | [b2a14d8](https://github.com/nethesis/nethvoice-report/commit/b2a14d8998e46fe19455497463e96b8db0f73591) |
| `satellite` | [nethesis/satellite](https://github.com/nethesis/satellite) | `voice_agents` | [b8acbcc](https://github.com/nethesis/satellite/commit/b8acbccd80b363bfe6f42dac17bdb53b854ee28f) |
| `tancredi/app` | [nethesis/tancredi](https://github.com/nethesis/tancredi) | `master` | [a27892d](https://github.com/nethesis/tancredi/commit/a27892de5e004fd310400c47939ed6f083ba84da) |

When a component directory already had a `README.md` for the module image, the
component one is kept as `README.upstream.md`.

[phone-island](https://github.com/nethesis/phone-island) and
[chat-island](https://github.com/nethesis/chat-island) stay in their own
repositories: they are integrated in other products too.

`freepbx/nethvoice-ui` is the new administration interface and first-configuration
wizard of NethVoice. It was born in this repository: the `nethvoice-freepbx` image
builds it and serves it at `/pbx/` next to the previous wizard, with the same
REST API. See [Administration interfaces](#administration-interfaces) and
`freepbx/nethvoice-ui/README.md`.

### Adding or updating an external resource

When a build depends on an external resource such as a wrapper image, Git
checkout, tarball, or installer:

1. Prefer immutable references: a version tag, commit SHA, or checksum-verified
   URL.
2. Avoid committing `latest`, branch names, or temporary development tags as the
   default source.
3. If the resource is downloaded through a checksum helper, update both the URL
   and the checksum source together.
4. If the resource is a wrapper/base image assembled in `build-images.sh`, keep
   the stable tag change in the script and test only the affected image group.
5. If the resource affects a specific Containerfile stage, rebuild only that
   image locally first, then let the GitHub Actions matrix rebuild the matching
   group.

### Adding a new build dependency

For system packages, language packages, or tools downloaded during the build:

1. Add the dependency in the narrowest relevant Containerfile stage.
2. Keep manifest files (`package.json`, `package-lock.json`, `yarn.lock`, and
   similar files) copied before the application source when possible, so
   dependency installation can still reuse unchanged layers.
3. Use the existing package-manager command style already present in that image
   (`npm ci`, distro package manager, Composer, and so on).
4. Rebuild the affected image locally with `BUILD_IMAGES=...`.
5. If the dependency affects the UI workflow cache, update and commit the
   matching lockfile so the remote cache key changes too.
6. After pushing, verify the corresponding GitHub Actions matrix group still
   succeeds.

### Working temporarily with a development tag

If you must test a branch-like or temporary development tag for an external
component, keep it out of mergeable defaults:

1. Make the change only in a disposable local checkout or a dedicated temporary
   branch.
2. For wrapper images, refresh the local source image first so Buildah does not
   reuse an older local copy:

   ```bash
   buildah pull quay.io/oauth2-proxy/oauth2-proxy:v7.15.6
   ```

   If you need a complete reset, remove the affected local image from
   containers-storage and rebuild only the impacted image group.
3. Use a temporary `IMAGETAG` for the produced test images.
4. Before opening or updating a reviewable PR, replace the temporary reference
   with a stable version tag or SHA, or revert the change entirely.
5. Remember that GitHub-hosted runners start from clean storage, so stale
   branch-like image tags are primarily a local-development concern on the
   consolidated branch.

## Running tests locally

This module uses the NS8 standard testing infrastructure. For instructions on how to run the test suite locally, refer to the [Running tests locally](https://github.com/NethServer/ns8-github-actions/blob/v1/README.md#running-tests-locally) section of the ns8-github-actions repository.

## Release procedure

The same procedure applies to the [ns8-nethvoice-proxy](https://github.com/NethServer/ns8-nethvoice-proxy) module.

The release is managed with the [gh-ns8](https://github.com/NethServer/gh-ns8) extension for the GitHub CLI:

```bash
gh extension install NethServer/gh-ns8
```

Run every command from the repository root. The examples below release version `1.7.10`.

### 1. Check the repository status

```bash
gh ns8 module-release check
```

The output lists the open issues and the merged PRs since the latest release:

- PRs without a linked issue, merged into `main`
- Verified issues with all PRs merged into `main`: ready to release
- Verified issues with PRs still open: ready to release as soon as the PRs are merged
- Issues in progress or testing with PRs merged into `main`: release blockers
- Issues in progress or testing with PRs still open: they do not block the release

A new version can be released only when there are no release blockers.

### 2. Create the release

```bash
gh ns8 module-release create --with-linked-issues 1.7.10
```

### 3. Clean up intermediate testing releases

```bash
gh ns8 module-release clean 1.7.10
```

### 4. Comment the linked issues

```bash
gh ns8 module-release comment 1.7.10
```

The command adds a comment with the released version to every linked issue.
It can be used for testing releases too.

Finally, open the links printed in the terminal, close the issues and remove the `verified` label.

## Music

This project incorporates a number of royalty-free, creative commons licensed music files. These files are distributed under the Creative Commons Attribution-ShareAlike 3.0 license through explicit permission from their authors. The license can be found at: http://creativecommons.org/licenses/by-sa/3.0/

* [macroform-cold_day] - Paul Shuler (Macroform), paulshuler@gmail.com

* [macroform-robot_dity] - Paul Shuler (Macroform), paulshuler@gmail.com

* [macroform-the_simplicity] - Paul Shuler (Macroform), paulshuler@gmail.com

* [manolo_camp-morning_coffee] - Manolo Camp, beatbastard@gmx.net

* [reno_project-system] - Reno Project, renoproject@hotmail.com

## Voice agents preview

Enable the preview in Integrations to configure and publish GPT-Live agents.
NethVoice builds FreePBX and Satellite together. The runtime accepts v8 and v9
publications, including opt-in attended transfers.
See [architecture, installation and operations](docs/voice-agents.md) and
[validation and acceptance gaps](docs/voice-agents-validation.md).
