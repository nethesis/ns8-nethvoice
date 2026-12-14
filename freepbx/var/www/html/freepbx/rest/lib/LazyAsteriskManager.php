<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

// Included by rest/index.php after the FreePBX bootstrap, which defines AGI_AsteriskManager.

/**
 * Asterisk manager connection opened on first use.
 *
 * The FreePBX bootstrap logs in to the manager on every request, while most REST
 * requests never talk to Asterisk. index.php bootstraps with skip_astman and puts
 * this object in place of the unconnected one: the first request, connected()
 * or reconnect() logs in with the same settings and in the same order as the
 * bootstrap (manager proxy first, then Asterisk).
 */
class NethvoiceLazyAsteriskManager extends AGI_AsteriskManager
{
    private bool $lazyStarted = false;
    private array $lazySettings;

    public function __construct(array $ampConf, $config = null, array $options = [], string $events = 'off')
    {
        parent::__construct($config, $options);
        $this->lazySettings = [
            'host' => (string) ($ampConf['ASTMANAGERHOST'] ?? ''),
            'proxy_port' => $ampConf['ASTMANAGERPROXYPORT'] ?? '',
            'port' => $ampConf['ASTMANAGERPORT'] ?? '',
            'user' => $ampConf['AMPMGRUSER'] ?? '',
            'secret' => $ampConf['AMPMGRPASS'] ?? '',
            'events' => $events,
        ];
    }

    private function lazyConnect(): void
    {
        if ($this->lazyStarted) {
            return;
        }
        $this->lazyStarted = true;
        $s = $this->lazySettings;
        if ($s['proxy_port'] && $this->connect($s['host'] . ':' . $s['proxy_port'], $s['user'], $s['secret'], $s['events'])) {
            return;
        }
        if (!$this->connect($s['host'] . ':' . $s['port'], $s['user'], $s['secret'], $s['events'])) {
            if (function_exists('freepbx_log')) {
                freepbx_log(FPBX_LOG_CRITICAL, 'Connection attempt to AMI failed');
            }
        }
    }

    function connect($server = null, $username = null, $secret = null, $events = 'on')
    {
        $this->lazyStarted = true;
        return parent::connect($server, $username, $secret, $events);
    }

    function connected()
    {
        $this->lazyConnect();
        return parent::connected();
    }

    function send_request($action, $parameters = array(), $retry = true)
    {
        $this->lazyConnect();
        return parent::send_request($action, $parameters, $retry);
    }

    function disconnect()
    {
        // Nothing to close when the connection was never opened.
        if (!$this->lazyStarted) {
            return;
        }
        parent::disconnect();
    }
}

/** Replaces the manager object of the bootstrap (skip_astman) with the lazy one. */
function nethvoiceUseLazyAsteriskManager(): void
{
    global $astman, $amp_conf, $bootstrap_settings;
    $lazy = new NethvoiceLazyAsteriskManager(
        (array) $amp_conf,
        $bootstrap_settings['astman_config'] ?? null,
        (array) ($bootstrap_settings['astman_options'] ?? []),
        (string) ($bootstrap_settings['astman_events'] ?? 'off')
    );
    $astman = $lazy;
    FreePBX::create()->astman = $lazy;
}
