<?php
// SPDX-License-Identifier: GPL-3.0-or-later

namespace FreePBX\modules\Core\Components {
    class Outboundrouting {
        public function __call($method, $args) { return \Recorder::call('Outboundrouting', $method, $args); }
    }
}

namespace {
    function sql(...$args) {
        Recorder::$log[] = ['sql', $args[0], $args[1] ?? 'query'];
        $rows = array_values(Recorder::rowsFor($args[0], []));
        return ($args[1] ?? 'query') === 'getAll' ? $rows : true;
    }
}
