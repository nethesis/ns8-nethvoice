#!/bin/bash

retry=()
if [[ $1 == --after-reload ]]; then
    # Startup has already written users.json, but middleware may still be starting.
    retry=(--retry-connrefused --retry 30 --retry-delay 2 --retry-max-time 60)
elif [[ $1 == --sync-users ]]; then
    # Keep one wizard job in flight while it waits for Userman and reloads profiles.
    exec 9>/var/run/nethvoice/userman-wizard.lock || exit $?
    flock -n 9 || exit $?
    fwconsole userman --syncall --force --lock-timeout=60 9>&- || exit $?
    sleep 2
else
    while (ps aux | grep -q [f]"wconsole userman.*syncall"); do
        sleep 1
    done
    sleep 2
fi

if [[ -z "${NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN}" || -z "${NETHVOICE_MIDDLEWARE_PORT}" ]]; then
    exit 0
fi

if ! [[ "${NETHVOICE_MIDDLEWARE_PORT}" =~ ^[0-9]+$ ]]; then
    exit 0
fi

if (( NETHVOICE_MIDDLEWARE_PORT < 1 || NETHVOICE_MIDDLEWARE_PORT > 65535 )); then
    exit 0
fi

# the token is passed to curl on stdin (-K -), never on a command line
printf 'header = "Authorization: Bearer %s"\n' "${NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN}" | curl -fsS \
    "${retry[@]}" --connect-timeout 1 \
    --max-time 2 \
    -X POST \
    -K - \
    -H "Content-Type: application/json" \
    "http://127.0.0.1:${NETHVOICE_MIDDLEWARE_PORT}/admin/reload/profiles" \
    >/dev/null
