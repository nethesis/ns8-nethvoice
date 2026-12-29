<?php
// SPDX-License-Identifier: GPL-3.0-or-later

namespace FreePBX\modules\Core\Components {
    class Outboundrouting {
        public function __call($method, $args) { return \Recorder::call('Outboundrouting', $method, $args); }
    }
}

namespace {
    function core_trunks_getDetails(...$args) {
        return Recorder::call('core', 'trunks_getDetails', $args);
    }
}
