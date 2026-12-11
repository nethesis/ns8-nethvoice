#!/bin/bash

#
# Copyright (C) 2022 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# A restarted container must not advertise readiness from a previous start.
rm -f /var/run/nethvoice/freepbx-ready /var/run/nethvoice/freepbx-failed || exit $?
touch /var/run/nethvoice/freepbx-started || exit $?

# Migration can turn the image's absolute dialplan link into a relative link.
extensions_link=/etc/asterisk/extensions.conf
extensions_target=/var/www/html/freepbx/admin/modules/core/etc/extensions.conf
if [[ -L "$extensions_link" && "$(readlink "$extensions_link")" != "$extensions_target" ]]; then
    if ! ln -sfn "$extensions_target" "$extensions_link"; then
        echo "Error: cannot repair $extensions_link; continuing startup" >&2
    fi
fi

# Configure asterisk manager
cat > /etc/asterisk/manager.conf <<EOF
[general]
enabled = yes
port = ${ASTMANAGERPORT:-5038}
bindaddr = 0.0.0.0
displayconnects=no

[${AMPMGRUSER}]
secret = ${AMPMGRPASS}
deny=0.0.0.0/0.0.0.0
permit=127.0.0.1/255.255.255.0
read = system,call,log,verbose,command,agent,user,config,command,dtmf,reporting,cdr,dialplan,originate,message
write = system,call,log,verbose,command,agent,user,config,command,dtmf,reporting,cdr,dialplan,originate,message
writetimeout = 5000

#include manager_additional.conf
#include manager_custom.conf
EOF

# The HTTP and HTTPS/WSS listeners share metric routes. Require credentials
# even for local scraping, and refresh the persistent config on every start.
install -o asterisk -g asterisk -m 0640 /dev/null /etc/asterisk/prometheus.conf || exit $?
if [[ -n "${ASTERISK_PROMETHEUS_PASSWORD:-}" ]]; then
	# NS8 generates a hex password; reject configuration-file metacharacters.
	if [[ ! "${ASTERISK_PROMETHEUS_PASSWORD}" =~ ^[a-zA-Z0-9_-]+$ ]]; then
		echo 'Invalid ASTERISK_PROMETHEUS_PASSWORD format' >&2
		exit 1
	fi
	cat > /etc/asterisk/prometheus.conf <<EOF
[general]
enabled = yes
core_metrics_enabled = yes
uri = metrics
auth_username = prometheus
auth_password = ${ASTERISK_PROMETHEUS_PASSWORD}
EOF
else
	# Standalone image users must supply a password to enable metrics.
	printf '[general]\nenabled = no\n' > /etc/asterisk/prometheus.conf
fi

# Keep image-owned applications and install sources out of runtime permission repair.
rm -f /etc/asterisk/nethvoice_chown.conf || exit $?
cat > /etc/asterisk/freepbx_chown.conf <<'EOF' || exit $?
[blacklist]
directory = /var/www/html/freepbx/rest
directory = /var/www/html/freepbx/visualplan
directory = /var/www/html/freepbx/wizard
directory = /var/www/html/freepbx/admin/modules/visualplan/htdocs
directory = /var/www/html/freepbx/admin/modules/framework/amp_conf
[custom]
rdir = /var/spool/asterisk,0775,asterisk,asterisk
rdir = /var/log/asterisk,0775,asterisk,asterisk
file = /etc/asterisk/prometheus.conf,0640,asterisk,asterisk
EOF

# create asterisk.conf
cat > /etc/asterisk/asterisk.conf <<EOF
[directories]
astetcdir => /etc/asterisk
astmoddir => /usr/lib/asterisk/modules
astvarlibdir => /var/lib/asterisk
astagidir => /var/lib/asterisk/agi-bin
astspooldir => /var/spool/asterisk
astrundir => /var/run/asterisk
astlogdir => /var/log/asterisk
astdbdir => /var/lib/asterisk/db

[options]
transmit_silence_during_record=yes
languageprefix=yes
execincludes=yes
dontwarn=yes
runuser=asterisk
rungroup=asterisk
nocolor=yes

[files]
astctlpermissions=775

[modules]
autoload=yes
EOF

# Remove cdr.conf if it's empty. CDR module will create it at install.
if [ ! -s /etc/asterisk/cdr.conf ]; then
	rm -f /etc/asterisk/cdr.conf
fi

# create modules.conf
cat > /etc/asterisk/modules.conf <<EOF
[modules]
autoload=yes
preload = func_db.so
preload = res_odbc.so
preload = res_config_odbc.so
preload = cdr_adaptive_odbc.so
noload = chan_dahdi.so
noload = codec_dahdi.so
noload = res_ari_mailboxes.so
noload = res_stir_shaken.so
noload = res_pjsip_stir_shaken.so
noload = res_pjsip_phoneprov.so
noload = res_pjsip_phoneprov_provider.so
noload = cdr_csv.so
noload = cdr_syslog.so
noload = app_alarmreceiver.so
noload = res_http_media_cache.so
noload = res_phoneprov.so
EOF

# Opus in-band FEC needs packet_loss > 0; codecs.conf lives in the persistent volume
if ! grep -q '^type *= *opus' /etc/asterisk/codecs.conf 2>/dev/null; then
	cat >> /etc/asterisk/codecs.conf <<EOF

[opus]
type=opus
packet_loss=10
fec=yes
EOF
fi

# Show Asterisk logfiles module on FreePBX interface
sed -i '/^; Hide Asterisk logfile$/N;/\n\[logfiles\]$/N;/\nremove=Yes$/d' /etc/asterisk/freepbx_menu.conf

# logrotate runs as root inside the container and refuses world- or group-
# writable parent directories. Re-apply safe modes on each start because the
# packaged defaults are too permissive for both Asterisk and Apache logs.
install -d -o asterisk -g asterisk -m 0755 /var/log/asterisk /var/log/apache2

chown -c asterisk:asterisk /etc/asterisk/*.conf

# Startup runs Userman as root and the wizard runs it as asterisk.
install -o asterisk -g asterisk -m 0660 /dev/null /var/run/asterisk/userman.lock || exit $?

# Configure ODBC for asteriskcdrdb
cat > /etc/odbc.ini <<EOF
[MySQL-asteriskcdrdb]
Server = 127.0.0.1
Database = asteriskcdrdb
Port = ${NETHVOICE_MARIADB_PORT}
Driver = MariaDB Unicode
Description = ODBC on asteriskcdrdb
EOF

mkdir -p /var/spool/asterisk/outgoing /var/spool/asterisk/tmp /var/spool/asterisk/uploads /var/lib/nethserver/nethcti/templates/customer_card
chown asterisk:asterisk /var/lib/asterisk/db /var/spool/asterisk/outgoing /var/spool/asterisk/tmp /var/spool/asterisk/uploads /var/lib/nethserver/nethcti/templates/customer_card
find /var/lib/nethserver/nethcti/templates/customer_card -maxdepth 1 -type f -name '*.ejs' ! -user asterisk -exec chown asterisk:asterisk {} +

# Make sure /etc/nethcti exists and is writable and the config directory is
# writable from nethcti and freepbx containers
mkdir -p /etc/nethcti
chown -R asterisk:asterisk /etc/nethcti

# Configuration of the video gateway (MediaMTX), shared through the mediamtx
# volume: written by FreePBX, read by the gateway container that runs as the
# same asterisk uid/gid. It holds the device passwords, so no world access.
mkdir -p /etc/mediamtx
chown asterisk:asterisk /etc/mediamtx
chmod 0750 /etc/mediamtx

# Keep the phonebook volumes non-empty. NS8 backup mounts module volumes in a
# helper container, and an empty named volume can be re-initialized there with
# root ownership. Seeding a hidden file prevents ownership drift.
mkdir -p \
	/etc/phonebook/sources.d \
	/var/lib/nethvoice/phonebook/uploads
touch \
	/etc/phonebook/sources.d/.nethvoice-volume-guard \
	/var/lib/nethvoice/phonebook/uploads/.nethvoice-volume-guard
chown -R asterisk:asterisk \
	/etc/phonebook/sources.d \
	/var/lib/nethvoice/phonebook/uploads

# Permissions of the administration interface (pbx-admins volume): written by
# PHP as the Apache user only, outside the web root, no access for others.
# Seeded with the same guard file as the phonebook volumes.
mkdir -p /var/lib/nethvoice/admins
touch /var/lib/nethvoice/admins/.nethvoice-volume-guard
chown -R asterisk:asterisk /var/lib/nethvoice/admins
chmod 0700 /var/lib/nethvoice/admins

/usr/local/bin/configure-agent-recipient || exit $?

# Don't continue with initialization if the database is not ready
if [[ -z "${AMPDBUSER}" || -z "${AMPDBPASS}" ]]; then

	if [[ "${1:-}" == "/usr/bin/supervisord" ]]; then
		echo "AMPDBUSER and AMPDBPASS are not set, exiting."
		exit 0
	fi

	exec "$@"
fi

# Customized wizard page. /pbx is left out even when the new interface is
# disabled, so that it answers 404 instead of serving the previous wizard.
cat > /etc/apache2/sites-available/wizard.conf <<EOF
AliasMatch ^/(?!freepbx|pbx(?:/|\$))(.+)$ /var/www/html/freepbx/wizard/\$1
EOF

# Link rewrite configuration
if [[ ! -f /etc/apache2/sites-enabled/wizard.conf ]] ; then
	ln -sf /etc/apache2/sites-available/wizard.conf /etc/apache2/sites-enabled/wizard.conf
fi

# The new administration interface exists only once the NethVoice
# administrator is chosen in the module settings
if [[ -n "${NETHVOICE_ADMIN_USER:-}" ]]; then
	ln -sfn /etc/apache2/conf-available/nethvoice-ui.conf /etc/apache2/conf-enabled/nethvoice-ui.conf
else
	rm -f /etc/apache2/conf-enabled/nethvoice-ui.conf
fi

wizard_brand_name="${WIZARD_BRAND_NAME-}"
if [[ -z "${WIZARD_BRAND_NAME+x}" ]]; then
	wizard_brand_name="${BRAND_NAME:-NethVoice}"
fi

wizard_login_logo_url="${WIZARD_LOGIN_LOGO_URL-}"
if [[ -z "${WIZARD_LOGIN_LOGO_URL+x}" ]]; then
	wizard_login_logo_url="${LOGIN_LOGO_URL:-}"
fi

wizard_favicon_url="${WIZARD_FAVICON_URL-}"
if [[ -z "${WIZARD_FAVICON_URL+x}" ]]; then
	wizard_favicon_url="${FAVICON_URL:-}"
fi

wizard_login_background_url="${WIZARD_LOGIN_BACKGROUND_URL-}"
if [[ -z "${WIZARD_LOGIN_BACKGROUND_URL+x}" ]]; then
	wizard_login_background_url="${LOGIN_BACKGROUND_URL:-}"
fi

wizard_navbar_logo_url="${wizard_login_logo_url}"
wizard_logo_light_url="${WIZARD_LOGO_LIGHT_URL:-}"

# Serialize configuration values as JavaScript strings instead of interpolating
# them into quoted literals. Rebranding values are operator-controlled and may
# contain quotes or other characters with special meaning in JavaScript.
js_string() {
	php -r 'echo json_encode($argv[1], JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);' -- "$1"
}

# Serialize a value as a PHP string literal for config.inc.php
php_string() {
	php -r 'var_export($argv[1]);' "$1"
}

BRAND_NAME_VALUE="${wizard_brand_name}" \
BRAND_SITE_VALUE="${BRAND_SITE:-https://www.nethesis.it/soluzioni/nethvoice}" \
BRAND_DOCS_VALUE="${BRAND_DOCS:-https://docs.nethvoice.com/it/}" \
NAVBAR_LOGO_URL_VALUE="${wizard_navbar_logo_url}" \
LOGO_LIGHT_URL_VALUE="${wizard_logo_light_url}" \
LOGIN_LOGO_URL_VALUE="${wizard_login_logo_url}" \
LOGIN_BACKGROUND_URL_VALUE="${wizard_login_background_url}" \
FAVICON_URL_VALUE="${wizard_favicon_url}" \
CTI_PRODUCT_NAME_VALUE="${NETHCTI_UI_PRODUCT_NAME:-NethVoice CTI}" \
HOSTNAME_VALUE="${NETHVOICE_HOST:-}" \
INSTANCE_NAME_VALUE="${NETHVOICE_UI_NAME:-}" \
TIMEZONE_VALUE="${TIMEZONE:-}" \
php -r 'echo json_encode([
	"BRAND_NAME" => getenv("BRAND_NAME_VALUE"),
	"BRAND_SITE" => getenv("BRAND_SITE_VALUE"),
	"BRAND_DOCS" => getenv("BRAND_DOCS_VALUE"),
	"NAVBAR_LOGO_URL" => getenv("NAVBAR_LOGO_URL_VALUE"),
	"LOGO_LIGHT_URL" => getenv("LOGO_LIGHT_URL_VALUE"),
	"LOGIN_LOGO_URL" => getenv("LOGIN_LOGO_URL_VALUE"),
	"LOGIN_BACKGROUND_URL" => getenv("LOGIN_BACKGROUND_URL_VALUE"),
	"FAVICON_URL" => getenv("FAVICON_URL_VALUE"),
	"CTI_PRODUCT_NAME" => getenv("CTI_PRODUCT_NAME_VALUE"),
	"HOSTNAME" => getenv("HOSTNAME_VALUE"),
	"INSTANCE_NAME" => getenv("INSTANCE_NAME_VALUE"),
	"TIMEZONE" => getenv("TIMEZONE_VALUE"),
], JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT), "\n";' > /var/www/html/freepbx/nethvoice-ui/config.json

BRAND_NAME_VALUE="${wizard_brand_name}" \
FAVICON_URL_VALUE="${wizard_favicon_url}" \
php -r '$index = $argv[1];
$html = file_get_contents($index);
if ($html === false) {
	exit(0);
}
$title = htmlspecialchars(trim(getenv("BRAND_NAME_VALUE")) ?: "NethVoice", ENT_QUOTES);
$html = preg_replace_callback("~<title>[^<]*</title>~", fn() => "<title>" . $title . "</title>", $html, 1);
$favicon = getenv("FAVICON_URL_VALUE");
if (preg_match("~^https?://[^\\s\"<>]+$~i", $favicon)) {
	$html = preg_replace_callback("~<link rel=\"icon\" href=\"[^\"]*\"~", fn() => "<link rel=\"icon\" href=\"" . htmlspecialchars($favicon, ENT_QUOTES) . "\"", $html, 1);
}
file_put_contents($index, $html);' /var/www/html/freepbx/nethvoice-ui/index.html

# Write wizard and restapi configuration
cat > /var/www/html/freepbx/wizard/scripts/custom.js <<EOF
var customConfig = {
  BRAND_NAME: $(js_string "${wizard_brand_name}"),
  BRAND_SITE: '${BRAND_SITE:=https://www.nethesis.it/soluzioni/nethvoice}',
  BRAND_DOCS: '${BRAND_DOCS:=https://docs.nethvoice.com/it/}',
  NAVBAR_LOGO_URL: $(js_string "${wizard_navbar_logo_url}"),
  LOGIN_LOGO_URL: $(js_string "${wizard_login_logo_url}"),
  FAVICON_URL: $(js_string "${wizard_favicon_url}"),
  LOGIN_BACKGROUND_URL: $(js_string "${wizard_login_background_url}"),
  BASE_API_URL: '/freepbx/rest',
  BASE_API_URL_CTI: '/api',
  VPLAN_URL: '/freepbx/visualplan',
  OUTBOUNDS_URL: '/freepbx/admin/config.php?display=routing&view=form&id=',
  SECRET_KEY: '${NETHVOICESECRETKEY}',
  NEW_INTERFACE_ENABLED: $([[ -n "${NETHVOICE_ADMIN_USER:-}" ]] && echo true || echo false)
};

EOF

# Share only public branding with the standalone Agents UI. These are the same
# resolved values used by the Wizard navbar and the administration UI, including legacy fallbacks and
# explicit empty Wizard overrides. Do not expose the rest of customConfig.
php -r 'echo json_encode(["BRAND_NAME" => $argv[1], "NAVBAR_LOGO_URL" => $argv[2], "LOGO_LIGHT_URL" => $argv[3]], JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);' \
	"${wizard_brand_name}" "${wizard_navbar_logo_url}" "${wizard_logo_light_url}" \
	> /var/www/html/freepbx/wizard/branding.json

cat > /var/www/html/freepbx/rest/config.inc.php <<EOF
<?php
\$config = [
    'settings' => [
        'secretkey' => '${NETHVOICESECRETKEY}',
        'tancredi_port' => '${TANCREDIPORT}',
        'cti_config_path' => '/etc/nethcti'
    ],
    'nethctidb' => [
          'host' => '127.0.0.1',
          'port' => '${NETHVOICE_MARIADB_PORT}',
          'name' => 'nethcti3',
          'user' => '${NETHCTI_DB_USER}',
          'pass' => '${NETHCTI_DB_PASSWORD}'
      ],
    'streaming_gateway' => [
          'config_path' => '/etc/mediamtx/mediamtx.yml',
          'MEDIAMTX_WHEP_PORT' => $(php_string "${MEDIAMTX_WHEP_PORT:-}"),
          'MEDIAMTX_API_PORT' => $(php_string "${MEDIAMTX_API_PORT:-}"),
          'MEDIAMTX_RTSP_PORT' => $(php_string "${MEDIAMTX_RTSP_PORT:-}"),
          'MEDIAMTX_ICE_UDP_PORT' => $(php_string "${MEDIAMTX_ICE_UDP_PORT:-}"),
          'MEDIAMTX_ICE_TCP_PORT' => $(php_string "${MEDIAMTX_ICE_TCP_PORT:-}"),
          'MEDIAMTX_ICE_HOSTS' => $(php_string "${MEDIAMTX_ICE_HOSTS:-}"),
          'MEDIAMTX_PUBLIC_IP' => $(php_string "${MEDIAMTX_PUBLIC_IP:-}"),
          'NETHCTI_INTERNAL_REST_PORT9' => $(php_string "${NETHCTI_INTERNAL_REST_PORT9:-}")
      ]
];
EOF

# Create empty voicemail.conf if not exists
if [[ ! -f /etc/asterisk/voicemail.conf ]]; then
	touch /etc/asterisk/voicemail.conf
fi

# Set the mailcmd
if ! grep -q '^mailcmd=' /etc/asterisk/voicemail.conf; then
	# write mailcmd if it isn't already set
	sed -i "s|^\[general\]$|[general]\nmailcmd=/var/lib/asterisk/bin/send_email|" /etc/asterisk/voicemail.conf
elif grep -Eq '^mailcmd=(/usr/sbin/sendmail|/var/lib/asterisk/bin/googlestt_sendmail\.php)' /etc/asterisk/voicemail.conf; then
	# replace mailcmd if it references a retired delivery binary
	sed -i \
		-e "s|^mailcmd=/usr/sbin/sendmail.*|mailcmd=/var/lib/asterisk/bin/send_email|" \
		-e "s|^mailcmd=/var/lib/asterisk/bin/googlestt_sendmail\.php.*|mailcmd=/var/lib/asterisk/bin/send_email|" \
		/etc/asterisk/voicemail.conf
fi

# Configure mysql
php /initdb.d/initdb.php

# Configure freepbx
cat > /etc/freepbx.conf <<EOF
<?php
\$amp_conf['AMPDBUSER'] = '${AMPDBUSER}';
\$amp_conf['AMPDBPASS'] = '${AMPDBPASS}';
\$amp_conf['AMPDBHOST'] = '${AMPDBHOST}';
\$amp_conf['AMPDBPORT'] = '${NETHVOICE_MARIADB_PORT}';
\$amp_conf['AMPDBNAME'] = '${AMPDBNAME}';
\$amp_conf['AMPDBENGINE'] = 'mysql';
\$amp_conf['datasource'] = ''; //for sqlite3

// Whoops renders request and environment data even with display_errors disabled.
// Keep web errors in PHP's log and preserve fwconsole/AGI diagnostics.
if (PHP_SAPI !== 'cli') {
    \$bootstrap_settings['freepbx_error_handler'] = false;
}

require_once('/var/www/html/freepbx/admin/bootstrap.php');
?>
EOF

# Configure freepbx_db.conf
cat > /etc/freepbx_db.conf <<EOF
<?php

\$amp_conf['AMPDBUSER'] = '${AMPDBUSER}';
\$amp_conf['AMPDBPASS'] = '${AMPDBPASS}';
\$amp_conf['AMPDBHOST'] = '${AMPDBHOST}';
\$amp_conf['AMPDBPORT'] = '${NETHVOICE_MARIADB_PORT}';
\$amp_conf['AMPDBNAME'] = '${AMPDBNAME}';
\$amp_conf['AMPDBENGINE'] = 'mysql';
\$amp_conf['datasource'] = ''; //for sqlite3


\$db = new \PDO(\$amp_conf['AMPDBENGINE'].':host='.\$amp_conf['AMPDBHOST'].';port='.\$amp_conf['AMPDBPORT'].';dbname='.\$amp_conf['AMPDBNAME'],
	\$amp_conf['AMPDBUSER'],
	\$amp_conf['AMPDBPASS']);

\$sql = 'SELECT keyword,value FROM freepbx_settings';
\$sth = \$db->prepare(\$sql);
\$sth->execute();
while (\$row = \$sth->fetch(\PDO::FETCH_ASSOC)) {
	\$amp_conf[\$row['keyword']] = \$row['value'];
}
\$sth->closeCursor();

\$cdr_db_host = (\$amp_conf['CDRDBHOST'] ? \$amp_conf['CDRDBHOST'] : '127.0.0.1');
\$cdr_db_port = (\$amp_conf['CDRDBPORT'] ? \$amp_conf['CDRDBPORT'] : \$amp_conf['AMPDBPORT']);
\$cdr_db_name = (\$amp_conf['CDRDBNAME'] ? \$amp_conf['CDRDBNAME'] : 'asteriskcdrdb');
\$cdr_db_user = (\$amp_conf['CDRDBUSER'] ? \$amp_conf['CDRDBUSER'] : \$amp_conf['AMPDBUSER']);
\$cdr_db_pass = (\$amp_conf['CDRDBPASS'] ? \$amp_conf['CDRDBPASS'] : \$amp_conf['AMPDBPASS']);

\$cdrdb = new \PDO('mysql:host='.\$cdr_db_host.';port='.\$cdr_db_port.';dbname='.\$cdr_db_name.';charset=utf8',
	\$cdr_db_user,
	\$cdr_db_pass);

\$nethcti3db = new \PDO('mysql:host='.\$amp_conf['AMPDBHOST'].';port='.\$amp_conf['AMPDBPORT'].';dbname=nethcti3; charset=utf8',
  '${NETHCTI_DB_USER}',
  '${NETHCTI_DB_PASSWORD}');
EOF

# create recallonbusy configuration if it doesn't exist or exists but is empty
if [[ ! -s /etc/asterisk/recallonbusy.cfg ]]; then
  cat > /etc/asterisk/recallonbusy.cfg <<EOF
[recallonbusy]
Host: 127.0.0.1
Port: 5038
Username: CHANGEME
Secret: CHANGEME
Debug : False
CheckInterval: 20
EOF
fi

# configure recallonbusy
sed -i 's/^Port: .*/Port: '${ASTMANAGERPORT}'/' /etc/asterisk/recallonbusy.cfg
sed -i 's/^Username: .*/Username: proxycti/' /etc/asterisk/recallonbusy.cfg
sed -i 's/^Secret: .*/Secret: '${NETHCTI_AMI_PASSWORD}'/' /etc/asterisk/recallonbusy.cfg

# Create fias configuration if it doesn't exist
if [[ ! -f /etc/asterisk/fias.conf ]]; then
  cat > /etc/asterisk/fias.conf <<'EOF'
[fiasd]
separator="|"
record_start=2
record_end=3
remote_character_encoding="CP850"
link_check_interval=300
send_msdelay=500
timeout=15
TimeoutLE_msec=300
DebugLevel=1
address=${NETHVOICE_HOTEL_FIAS_ADDRESS}
port=${NETHVOICE_HOTEL_FIAS_PORT}


[cdr]
cdrInternalExtensions=hang
cdrExternalExtensions=anonymous
cdrInternalPatterns=/FMPR-.*/
cdrExternalPatterns=
; cdrMode
; C (Direct Charge)
; T (Meter Pulse)
cdrMode=C

[minibar]
; Favourite minibar mode
; C (Direct Charge, only if item has a price)
; M (Minibar)
psmode=M

[record_LDLR]
0="LD|DA|TI|V#2.0.2|IFPB|"
1="LR|RIGI|FLRNG#GNGLGSSFA0A1A2A3|"
; Optional FIAS Guest Group Number (GG) support: replace the active row
; above with the following row to manage NethHotel room groups from GI.
;1="LR|RIGI|FLRNG#GNGLGGGSSFA0A1A2A3|"
2="LR|RIGO|FLRNG#GSSF|"
3="LR|RIGC|FLRNG#GNGLGSROA0A1A2A3|"
4="LR|RIRE|FLRNRSMLCSDN|"
5="LR|RIWR|FLDATIRN|"
6="LR|RIWC|FLDATIRN|"
7="LR|RIWA|FLDATIRNAS|"
8="LR|RIPS|FLDATIRNPTDDDUTAMAM#P#MPSO|"
9="LR|RIPA|FLASDAP#RNTI|"

[WR2PMS]
command=/usr/share/neth-hotel-fias/wr2pms.php
format=DA_TI_RN

[WC2PMS]
command=/usr/share/neth-hotel-fias/wc2pms.php
format=DA_TI_RN

[WA2PMS]
command=/usr/share/neth-hotel-fias/wa2pms.php
format=DA_TI_RN_AS

[RE2PMS]
command=/usr/share/neth-hotel-fias/re2pms.php
format=RN_RS

[PS2PMS]
command=/usr/share/neth-hotel-fias/ps2pms.php
format=DA_DD_DU_MA_M#_MP_PT_RN_TA_TI_P#_G#_SO

[LE2PMS]
command=/usr/share/neth-hotel-fias/le2pms.php
format=

[WR2PBX]
command=/usr/share/neth-hotel-fias/wr2pbx.php
format=DA_TI_RN

[WC2PBX]
command=/usr/share/neth-hotel-fias/wc2pbx.php
format=DA_TI_RN

[GI2PBX]
command=/usr/share/neth-hotel-fias/gi2pbx.php
format=RN_G#_GN_GL_GS_SF_A0_A1_A2_A3
; When GG support is enabled in the RIGI row, replace the active format
; above with this one. GG follows GL in the expected FIAS field order.
;format=RN_G#_GN_GL_GG_GS_SF_A0_A1_A2_A3

[GO2PBX]
command=/usr/share/neth-hotel-fias/go2pbx.php
format=RN_G#_GS_SF

[GC2PBX]
command=/usr/share/neth-hotel-fias/gc2pbx.php
format=RN_G#_GN_GL_GS_RO_A0_A1_A2_A3

[PA2PBX]
command=/usr/share/neth-hotel-fias/pa2pbx.php
format=AS_DA_P#_RN_TI

[RE2PBX]
command=/usr/share/neth-hotel-fias/re2pbx.php
format=RN_RS_ML_CS_DN

[DR2PMS]
command=/usr/share/neth-hotel-fias/dr2pms.php
format=DA_TI

[MINIBAR2PMS]
command=/usr/share/neth-hotel-fias/minibar.php
format=DA_TI_RN_MA_M#_TA

[custom_fields]
A0[]="/usr/bin/logger"
A0[]="-t"
A0[]="fias"
A0[]="--"
A0[]="Check-in room"
A0[]="%ROOM%"
A0[]="reservation"
A0[]="%RESERVATION%"
A0[]="guest"
A0[]="%GUESTNAME%"
A0[]="%GUESTLANGUAGE%"
A0[]="custom field A0"
A0[]="%ARG%"
A1=
A2=
A3=

EOF
fi

# Add the optional GG configuration to FIAS files kept in the persistent
# Asterisk volume. Keep the legacy format active until administrators opt in.
if ! grep -Fq 'FLRNG#GNGLGGGSSFA0A1A2A3' /etc/asterisk/fias.conf; then
  sed -i '/^1="LR|RIGI|FLRNG#GNGLGSSFA0A1A2A3|"$/a\
; Optional FIAS Guest Group Number (GG) support: replace the active row\
; above with the following row to manage NethHotel room groups from GI.\
;1="LR|RIGI|FLRNG#GNGLGGGSSFA0A1A2A3|"' /etc/asterisk/fias.conf
fi
if ! grep -Fq 'format=RN_G#_GN_GL_GG_GS_SF_A0_A1_A2_A3' /etc/asterisk/fias.conf; then
  sed -i '/^format=RN_G#_GN_GL_GS_SF_A0_A1_A2_A3$/a\
; When GG support is enabled in the RIGI row, replace the active format\
; above with this one. GG follows GL in the expected FIAS field order.\
;format=RN_G#_GN_GL_GG_GS_SF_A0_A1_A2_A3' /etc/asterisk/fias.conf
fi

# configure fias
if [[ "${NETHVOICE_HOTEL}" -eq True && -n "${NETHVOICE_HOTEL_FIAS_ADDRESS}" && -n "${NETHVOICE_HOTEL_FIAS_PORT}" ]]; then
  sed -i 's/^address=.*/address='"${NETHVOICE_HOTEL_FIAS_ADDRESS}"'/' /etc/asterisk/fias.conf
  sed -i 's/^port=.*/port='"${NETHVOICE_HOTEL_FIAS_PORT}"'/' /etc/asterisk/fias.conf
  cat > /etc/supervisor/conf.d/fias.conf <<EOF
[program:fias]
command=/usr/share/neth-hotel-fias/fiasd.php
user=asterisk
autostart=true
autorestart=true
stdout_logfile=/dev/stdout
stdout_logfile_maxbytes=0
stdout_logfile_backups=0
stderr_logfile=/dev/stderr
stderr_logfile_maxbytes=0
stderr_logfile_backups=0

[program:fiasdispatcher]
command=/usr/share/neth-hotel-fias/dispatcher.php
user=asterisk
autostart=true
autorestart=true
stdout_logfile=/dev/stdout
stdout_logfile_maxbytes=0
stdout_logfile_backups=0
stderr_logfile=/dev/stderr
stderr_logfile_maxbytes=0
stderr_logfile_backups=0
EOF
fi

# migrate database
if ! php /initdb.d/migration.php; then
    echo 'Database migration failed' >&2
    exit 1
fi
# update database
php /initdb.d/update.php

if [[ ! -f /etc/asterisk/extensions_additional.conf ]]; then
	# First install, set needreload to true
	php -r 'include_once "/etc/freepbx_db.conf"; $db->query("UPDATE admin SET value = \"true\" WHERE variable = \"need_reload\"");'
fi

# Configure users. A failure never stops FreePBX: the user domain change is
# recorded only when its cleanup is complete, so the next start retries it.
php /configure_users.php || echo "entrypoint: user domain configuration or cleanup failed (exit $?), it will be retried at the next start" >&2

# Change Apache httpd port
sed -i "s/<VirtualHost \*:80>/<VirtualHost \*:${APACHE_PORT}>/" /etc/apache2/sites-enabled/000-default.conf
sed -i "s/Listen 80/Listen ${APACHE_PORT}/" /etc/apache2/ports.conf

# Load apache envvars
source /etc/apache2/envvars

# Asterisk 22 cannot execute the FreePBX 16 dialplan. Quarantine it until
# freepbx_init installs all modules and generates the new Gosub dialplan.
if grep -qE '(^|[,=])Macro(Exit)?\(' /etc/asterisk/extensions_additional.conf 2>/dev/null; then
    cp -p /etc/asterisk/extensions_additional.conf /etc/asterisk/extensions_additional.conf.pre-freepbx17
    printf '; Awaiting FreePBX 17 initialization\n' > /etc/asterisk/extensions_additional.conf
fi

# Install freepbx modules and apply changes after asterisk is started by supervisor
/freepbx_init.sh &

# Align the administration sessions with admins.json once, as soon as FreePBX
# is initialized, instead of waiting for the first tick of the periodic
# nethvoice-admins-sync timer. A failure never stops the container: the timer
# runs the same sync again.
(
	for ((admins_sync_attempt=1; admins_sync_attempt<=600; admins_sync_attempt++)); do
		[[ ! -f /var/run/nethvoice/freepbx-failed ]] || exit 0
		if [[ -f /var/run/nethvoice/freepbx-ready ]]; then
			runuser -u asterisk -- php /var/www/html/freepbx/rest/lib/domainAdminsSync.php ||
				echo "entrypoint: administration sessions sync failed (exit $?), the periodic sync retries" >&2
			exit 0
		fi
		sleep 1
	done
	echo "entrypoint: administration sessions sync skipped, FreePBX is not ready" >&2
) &

# After a user domain change, remove what configure_users.php could not reach
# before Asterisk started: the Asterisk database keys (also the queue members
# and the presence loaded by the running Asterisk) and the voicemail boxes of
# the deleted extensions, and release their phones in Tancredi once it answers
# (it starts after FreePBX is ready). The list stays until this succeeds, so a
# failure is retried at the next start.
(
	for ((domain_cleanup_attempt=1; domain_cleanup_attempt<=600; domain_cleanup_attempt++)); do
		[[ ! -f /var/run/nethvoice/freepbx-failed ]] || exit 0
		if [[ -f /var/run/nethvoice/freepbx-ready ]]; then
			[[ -f /var/lib/asterisk/db/nethvoice-user-domain-cleanup.json ]] || exit 0
			runuser -u asterisk -- php /configure_users.php --after-start ||
				echo "entrypoint: user domain cleanup after the start failed (exit $?), it will be retried at the next start" >&2
			exit 0
		fi
		sleep 1
	done
	echo "entrypoint: user domain cleanup after the start skipped, FreePBX is not ready" >&2
) &

# bash function to URL-encode a string
url_encode() {
    local input_string="$1"
    local encoded_string

    # URL-encode the input string using jq
    encoded_string=$(printf %s "${input_string}" | jq -sRr @uri)

    # Perform specific replacements for certain characters
    encoded_string=$(echo "${encoded_string}" | sed 's/!/%21/g;s/*/%2A/g;s/(/%28/g;s/)/%29/g;s/'"'"'/%27/g')

    echo "${encoded_string}"
}

# customize voicemail branding
sed_replacement() {
	printf '%s' "$1" | tr -d '\r\n' | sed -e 's/[\/&\\]/\\&/g'
}
voicemail_brand="${BRAND_NAME:-NethVoice}"
voicemail_brand="${voicemail_brand//[$'\r\n']/}"
voicemail_escaped_semicolon='\;'
voicemail_brand="${voicemail_brand//;/"${voicemail_escaped_semicolon}"}"
voicemail_brand_marker=/etc/asterisk/voicemail.brand
voicemail_previous_brand="$(cat "${voicemail_brand_marker}" 2>/dev/null || true)"
for voicemail_conf in /etc/asterisk/voicemail.conf*; do
	[[ -f "${voicemail_conf}" ]] || continue
	BRAND="${voicemail_brand}" PREVIOUS_BRAND="${voicemail_previous_brand}" awk '
		function stock(current, suffix) {
			return current == "FreePBX" suffix || current == "NethVoice" suffix ||
				(ENVIRON["PREVIOUS_BRAND"] != "" && current == ENVIRON["PREVIOUS_BRAND"] suffix)
		}
		/^emailsubject=/ && stock(substr($0, 14), " Voicemail Notification") { $0 = "emailsubject=" ENVIRON["BRAND"] " Voicemail Notification" }
		/^fromstring=/ && stock(substr($0, 12), " Phone System") { $0 = "fromstring=" ENVIRON["BRAND"] " Phone System" }
		{ print }
	' "${voicemail_conf}" > "${voicemail_conf}.branding" && cat "${voicemail_conf}.branding" > "${voicemail_conf}"
	rm -f "${voicemail_conf}.branding"
done
printf '%s' "${voicemail_brand}" > "${voicemail_brand_marker}"
sed 's/http:\/\/AMPWEBADDRESS\/ucp/https:\/\/'"$(sed_replacement "${NETHCTI_UI_HOST}")"'\/history/' -i /etc/asterisk/voicemail.conf*

# translate FREEPBX_LOG_LEVEL into the supervisord level
case "${FREEPBX_LOG_LEVEL:-warn}" in
    warn)  supervisord_level=warn ;;
    info)  supervisord_level=info ;;
    debug) supervisord_level=debug ;;
    *)
        echo "entrypoint: unknown FREEPBX_LOG_LEVEL '${FREEPBX_LOG_LEVEL}', using 'warn'" >&2
        supervisord_level=warn ;;
esac

# at info supervisord reports every reaped grandchild of a cron job
sed -i -E "s/^loglevel=.*/loglevel=${supervisord_level}/" /etc/supervisor/conf.d/supervisord.conf

exec "$@"
