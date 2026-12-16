#!/bin/bash
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later

# Run in a disposable FreePBX image container with --network=none and no volumes.
# This starts a separate Asterisk with no SIP/channel drivers or customer data.
set -euo pipefail
ulimit -c 0

env -i PATH=/usr/bin:/bin /usr/bin/env php -r 'exit(PHP_MAJOR_VERSION === 8 ? 0 : 1);'
/usr/bin/php -r 'exit(PHP_MAJOR_VERSION === 8 ? 0 : 1);'
echo 'PHP works with the user-cron PATH and the legacy absolute path'
php "$(dirname "$0")/runtime/core_sounds.php"
php -d zend.assertions=1 -d assert.exception=1 "$(dirname "$0")/agents/destination-select.php"

runuser -u asterisk -- env -i HOME=/var/lib/asterisk PATH=/usr/bin:/bin bash -euo pipefail <<'NODE_TEST'
node -e 'console.log(process.version); if (parseInt(process.versions.node) < 26) process.exit(1)'
npm --version
npx --version
test "$(npm prefix -g)" = /usr/local

pm2=/var/www/html/freepbx/admin/modules/pm2/node/node_modules/pm2/bin/pm2
PM2_HOME=$(mktemp -d)
export PM2_HOME
trap '"$pm2" kill >/dev/null 2>&1 || true; rm -rf "$PM2_HOME"' EXIT
cat > "$PM2_HOME/idle.js" <<'IDLE_APP'
require('node:fs').writeFileSync(process.env.PM2_HOME + '/ready', '');
process.send('ready');
setInterval(() => {}, 1000);
IDLE_APP
"$pm2" start "$PM2_HOME/idle.js" --name runtime-test --wait-ready --no-autorestart
test -f "$PM2_HOME/ready"
"$pm2" jlist | jq -e 'any(.[]; .name == "runtime-test" and .pm2_env.status == "online")' >/dev/null
NODE_TEST
echo 'Node, npm and npx work with the asterisk cron PATH and PM2 runs an app'

wizard=/var/www/html/freepbx/wizard
for bundle in scripts vendor; do
    asset=$(grep -oE "scripts/${bundle}\.[[:xdigit:]]+\.js" "$wizard/index.html" | head -1)
    test -s "$wizard/$asset"
done
echo 'The wizard index references both generated JavaScript bundles'

cron_class=/var/www/html/freepbx/admin/libraries/BMO/Cron.class.php
framework_cron_class=/var/www/html/freepbx/admin/modules/framework/amp_conf/htdocs/admin/libraries/BMO/Cron.class.php
grep -A1 -F 'function installCrontab($arr) {' "$cron_class" | grep -Eq '^[[:space:]]*return;$'
cmp -s "$cron_class" "$framework_cron_class"
echo 'The no-op Cron class replaces both the live and the framework copy'
php -r 'require "/var/www/html/freepbx/admin/libraries/Composer/vendor/autoload.php";
    require $argv[1];
    $cron = new FreePBX\Cron("asterisk");
    $cron->removeAll("/nonexistent/cron-test");
    exit($cron->remove("* * * * * /nonexistent/cron-test") === false ? 0 : 1);' "$cron_class"
echo 'The Cron class removal methods take their lock and run'

test_dir=$(mktemp -d)
asterisk_pid=
cleanup() {
    if [[ -n "$asterisk_pid" ]]; then
        kill "$asterisk_pid" 2>/dev/null || true
        for ((attempt=0; attempt<50; attempt++)); do
            if ! kill -0 "$asterisk_pid" 2>/dev/null; then break; fi
            sleep 0.1
        done
        kill -KILL "$asterisk_pid" 2>/dev/null || true
        wait "$asterisk_pid" 2>/dev/null || true
    fi
    rm -rf "$test_dir"
}
trap cleanup EXIT
mkdir -p "$test_dir"/{etc,data,run,log,spool,cache}
ln -s /var/lib/asterisk/documentation "$test_dir/data/documentation"
test -L /etc/asterisk/extensions.conf
test -r /etc/asterisk/extensions.conf
cp -a /etc/asterisk/extensions*.conf "$test_dir/etc/"
cat > "$test_dir/etc/asterisk.conf" <<EOF
[directories]
astetcdir => $test_dir/etc
astmoddir => /usr/lib/asterisk/modules
astvarlibdir => $test_dir/data
astdbdir => $test_dir/data
astkeydir => $test_dir/data
astdatadir => /var/lib/asterisk
astagidir => $test_dir/data
astspooldir => $test_dir/spool
astrundir => $test_dir/run
astlogdir => $test_dir/log
astcachedir => $test_dir/cache
[options]
runuser = asterisk
rungroup = asterisk
EOF
cat > "$test_dir/etc/modules.conf" <<'EOF'
[modules]
autoload=no
load=codec_g729.so
load=format_g729.so
load=format_sln.so
load=format_mp3.so
load=res_convert.so
load=pbx_config.so
EOF
dd if=/dev/zero of="$test_dir/input.sln" bs=160 count=20 status=none
chown -R asterisk:asterisk "$test_dir"
asterisk -f -q -C "$test_dir/etc/asterisk.conf" > "$test_dir/startup.log" 2>&1 &
asterisk_pid=$!
ast() { asterisk -C "$test_dir/etc/asterisk.conf" -rx "$1"; }
codec_running() {
    ast 'module show like codec_g729.so' 2>/dev/null |
        grep -E '^codec_g729\.so[[:space:]].*[[:space:]][0-9]+[[:space:]]+Running[[:space:]]' >/dev/null
}
for ((attempt=0; attempt<100; attempt++)); do
    if codec_running; then break; fi
    if ! kill -0 "$asterisk_pid" 2>/dev/null; then break; fi
    sleep 0.1
done
if ! codec_running; then
    ast 'module show' >&2 || true
    cat "$test_dir/startup.log" >&2
    if ! kill -0 "$asterisk_pid" 2>/dev/null; then
        status=0
        wait "$asterisk_pid" || status=$?
        echo "Asterisk exited with status $status" >&2
    fi
    echo 'G.729 failed to load' >&2
    exit 1
fi
ast 'core waitfullybooted' >/dev/null
ast 'module show like pbx_config.so' | grep -E '^pbx_config\.so[[:space:]].*[[:space:]][0-9]+[[:space:]]+Running[[:space:]]' >/dev/null
ast 'dialplan show from-internal' | grep -F "[ Context 'from-internal'" >/dev/null
echo 'The image bootstrap dialplan loads before FreePBX initialization'
ast "file convert $test_dir/input.sln $test_dir/encoded.g729"
test -s "$test_dir/encoded.g729"
ast "file convert $test_dir/encoded.g729 $test_dir/decoded.sln"
test -s "$test_dir/decoded.sln"
echo 'G.729 loads and encodes/decodes synthetic audio with a non-executable stack'

ast 'module show like format_mp3.so' | grep -E '^format_mp3\.so[[:space:]].*Running' >/dev/null
sox -n -r 8000 -c 1 "$test_dir/input.mp3" trim 0 0.2
ast "file convert $test_dir/input.mp3 $test_dir/decoded-mp3.sln"
test -s "$test_dir/decoded-mp3.sln"
echo 'format_mp3 loads and decodes existing MP3 audio'
