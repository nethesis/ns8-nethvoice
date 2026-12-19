#!/bin/bash

# An initialization failure must be visible to systemd, even while supervisor runs.
ready=/var/run/nethvoice/freepbx-ready
failed=/var/run/nethvoice/freepbx-failed
rm -f "$ready" "$failed"
trap 'status=$?; rm -f "$module_status"; if ((status != 0)); then rm -f "$ready"; touch "$failed"; fi' EXIT

# wait for asterisk to start
while [[ $(/usr/sbin/asterisk -rx 'core show version' 2>/dev/null) != Asterisk* ]]; 
    do ((++attempt<300)) || exit 2
    sleep 1
done

# Install FreePBX modules if required

# Define arrays for module management
modules_to_install=(
    framework
    soundlang
    recordings
    announcement
    manager
    arimanager
    asterisk-cli
    asteriskinfo
    filestore
    backup
    pm2
    core
    cel
    calendar
    timeconditions
    userman
    cdr
    blacklist
    bosssecretary
    bulkhandler
    callback
    callforward
    callrecording
    callwaiting
    certman
    conferences
    customappsreg
    customcontexts
    dashboard
    daynight
    directdid
    disa
    donotdisturb
    extraoptions
    fax
    featurecodeadmin
    findmefollow
    iaxsettings
    infoservices
    ivr
    languages
    logfiles
    miscapps
    music
    nethcqr
    nethcti3
    nethdash
    outroutemsg
    paging
    parking
    pin
    queues
    queueexit
    queuemetrics
    queueoptions
    queueprio
    rapidcode
    recallonbusy
    returnontransfer
    ringgroups
    satellite
    setcid
    sipsettings
    visualplan
    voicemail
    vmblast
)

obsolete_modules=(
    bulkdids
    googletts
    inboundlookup
    outboundlookup
    endpointman
)

# Add or remove nethhotel
if [[ -n $NETHVOICE_HOTEL && $NETHVOICE_HOTEL == 'True' ]]; then
    modules_to_install+=("nethhotel")
else
    obsolete_modules+=("nethhotel")
fi

# FreePBX sets its language at bootstrap, so force English for this listing only.
list_modules() {
    php -r '
        require "/etc/freepbx.conf";
        FreePBX::View()->setLanguage("en_US");
        require "/var/lib/asterisk/bin/fwconsole";
    ' -- ma list
}
# This is the first FreePBX bootstrap of the container. A deprecated setting
# left in the database (initdb.php removes the known ones) makes FreePBX delete
# it and die, and the next bootstrap succeeds: try twice. Without a listing,
# install every module and remove the obsolete ones, as before.
if ! module_list=$(list_modules) && ! module_list=$(list_modules); then
    echo "Could not list the FreePBX modules, installing all of them" >&2
    module_list=
fi
module_status=$(mktemp) || exit $?
awk -F '|' '
    function trim(cell) {
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", cell)
        return cell
    }
    /^\|/ {
        name = trim($2)
        if (name ~ /^[a-z0-9_-]+$/) print name "|" trim($4)
    }
' <<< "$module_list" > "$module_status" || exit $?

php /apply-instance-bindings.php --save-transports || exit $?

# Root installers create group-writable files in the image's setgid asset directories.
(
    umask 0002

    for module in "${modules_to_install[@]}"; do
        if grep -Fxq "$module|Enabled" "$module_status"; then
            continue
        fi
        if [[ ! -s "$module_status" ]] || grep -q "^${module}|" "$module_status"; then
            echo Installing module "$module"
            fwconsole moduleadmin --skipchown install "$module" || exit $?
        fi
    done

    # Custom archives need the normal permission pass after installation.
    for module_file in $(ls /freepbx_custom_modules); do
        module=$(echo "${module_file}" | sed 's/.tar.gz//')
        mkdir -p /var/www/html/freepbx/admin/modules/"${module}"
        tar xzpf /freepbx_custom_modules/"${module_file}" --strip-component=1 -C /var/www/html/freepbx/admin/modules/${module}
        echo Installing custom module "$module"
        fwconsole moduleadmin install "$module" || exit $?
    done

    # Remove obsolete modules if required
    for module in "${obsolete_modules[@]}"; do
        if [[ ! -s "$module_status" ]] || grep -q "^${module}|" "$module_status"; then
            echo Removing obsolete module "$module"
            fwconsole moduleadmin uninstall "$module" &>/dev/null || true # ignore errors, we know module files are missing
        fi
    done
) || exit $?

# Convert legacy SIP configurations before user sync or reload.
php /convert-legacy-sip-trunks.php
if legacy_extensions=$(php -r '
    require "/etc/freepbx_db.conf";
    $query = $db->prepare("SELECT id FROM devices WHERE tech = ?");
    $query->execute(["sip"]);
    echo implode(",", preg_grep("/^[0-9]+$/D", $query->fetchAll(PDO::FETCH_COLUMN)));
' 2>/dev/null); then
    if [[ -n "$legacy_extensions" ]]; then
        # FreePBX may print credentials in its conversion errors.
        fwconsole convert2pjsip --range "$legacy_extensions" >/dev/null 2>&1 ||
            echo 'Legacy SIP extension conversion command failed' >&2
    fi
else
    echo 'Could not list legacy SIP extensions for conversion' >&2
fi

# Apply registered runtime rules without scanning the entire web tree.
ionice -c2 -n7 nice -n 10 fwconsole chown --module=framework

# Disable signature check
php -r 'include_once "/etc/freepbx_db.conf"; $db->query("UPDATE freepbx_settings SET value = 0 WHERE keyword = \"SIGNATURECHECK\"");'

# Apply rebranding to the FreePBX admin GUI (freepbx_settings table).
# The admin GUI reads branding from freepbx_settings, which the rebranding env
# vars never touched: this keeps titles/logo/favicon in sync with the other
# surfaces (CTI, wizard, reports). Same mechanism as the wizard: external URLs
# are written verbatim, empty values fall back to the in-image defaults.
freepbx_admin_brand_name="${WIZARD_BRAND_NAME:-${BRAND_NAME:-NethVoice}}"

freepbx_admin_logo_url="${FREEPBX_ADMIN_LOGO_URL-}"
if [[ -z "${FREEPBX_ADMIN_LOGO_URL+x}" ]]; then
	freepbx_admin_logo_url="${WIZARD_LOGIN_LOGO_URL:-${LOGIN_LOGO_URL:-}}"
fi

freepbx_admin_favicon_url="${FREEPBX_ADMIN_FAVICON_URL-}"
if [[ -z "${FREEPBX_ADMIN_FAVICON_URL+x}" ]]; then
	freepbx_admin_favicon_url="${WIZARD_FAVICON_URL:-${FAVICON_URL:-}}"
fi

# Write branding via a prepared statement so quotes/apostrophes in the brand
# name cannot break the query. An empty logo/favicon URL restores the in-image
# default, also after a custom URL was removed.
BRAND_NAME="${freepbx_admin_brand_name}" \
LOGO_URL="${freepbx_admin_logo_url}" \
FAVICON_URL="${freepbx_admin_favicon_url}" \
php -r '
include_once "/etc/freepbx_db.conf";
$brand = getenv("BRAND_NAME") ?: "NethVoice";
$logo = getenv("LOGO_URL");
$favicon = getenv("FAVICON_URL");
$set = function($keyword, $value) use ($db) {
	$sth = $db->prepare("UPDATE freepbx_settings SET value = :value WHERE keyword = :keyword");
	$sth->execute([":value" => $value, ":keyword" => $keyword]);
};
$html = fn($value) => htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8");
$text = fn($value) => strtr(preg_replace("/[\\x00-\\x1f\\x7f]/", "", $value),
	["\"" => "&quot;", "<" => "&lt;", ">" => "&gt;", "\\" => "&#92;"]);
$set("BRAND_TITLE", $html($brand . " Administration"));
$set("DASHBOARD_FREEPBX_BRAND", $text($brand));
$set("BRAND_FREEPBX_ALT_LEFT", $html($brand));
$set("BRAND_IMAGE_TANGO_LEFT", $html(($logo !== false && $logo !== "") ? $logo : "brand/nethvoice.png"));
$set("BRAND_IMAGE_FAVICON", $html(($favicon !== false && $favicon !== "") ? $favicon : "brand/nethvoice.ico"));
'

php /apply-instance-bindings.php || exit $?
# fwconsole chown broadens config permissions; restore the metrics secret mode.
chmod 0640 /etc/asterisk/prometheus.conf || exit $?

reload_freepbx() {
    local reload_attempt reload_status reload_output
    # NethCTI can trigger a concurrent reload. Retry only a reload-lock rejection.
    for ((reload_attempt=1; reload_attempt<=60; reload_attempt++)); do
        reload_status=0
        reload_output=$(su asterisk -s /bin/sh -c "/var/lib/asterisk/bin/fwconsole reload" 2>&1) || reload_status=$?
        printf '%s\n' "$reload_output"
        if [[ $reload_status -eq 0 ]]; then
            return 0
        fi
        if [[ $reload_status -ne 255 || "$reload_output" != *'Process is already running.'* || $reload_attempt -eq 60 ]]; then
            return "$reload_status"
        fi
        echo "FreePBX reload is busy, retrying in five seconds" >&2
        sleep 5
    done
}

# Start serving with the users already in the database.
reload_freepbx || exit $?
touch "$ready" || exit $?

# Refresh the directory and regenerate CTI configuration after startup.
(
    trap - EXIT
    fwconsole userman --syncall --force --lock-timeout=60 --verbose || {
        status=$?
        echo "FreePBX user sync failed (exit $status)" >&2
        exit "$status"
    }
    reload_freepbx || {
        status=$?
        echo "FreePBX post-sync reload failed (exit $status)" >&2
        exit "$status"
    }
    /bin/bash /var/www/html/freepbx/rest/lib/middlewareProfilesReloadHelper.sh --after-reload || {
        status=$?
        echo "FreePBX post-sync middleware refresh failed (exit $status)" >&2
        exit "$status"
    }
) &

# Tancredi starts after FreePBX is ready; RPS maintenance must not block startup.
(
    trap - EXIT
    for ((rps_attempt=1; rps_attempt<=30; rps_attempt++)); do
        tancredi_status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
            --connect-timeout 2 --max-time 5 \
            "http://127.0.0.1:${TANCREDIPORT}/tancredi/api/v1/phones")
        # An unauthenticated API request returns 403 once Tancredi is available.
        if [[ "$tancredi_status" == 200 || "$tancredi_status" == 403 ]]; then
            php /var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php --host-changed
            exit $?
        fi
        sleep 2
    done
    echo "Phone RPS reset skipped: timed out waiting for Tancredi" >&2
    exit 1
) &

# Apply low-priority background DB updates
ionice -c3 nice -n 19 php /initdb.d/slow_database_updates.php >/dev/null 2>&1 &
