<?php
// SPDX-License-Identifier: GPL-3.0-or-later

function sql(...$args) {
    Recorder::$log[] = ['sql', $args[0], $args[1] ?? 'query'];
    $rows = array_values(Recorder::rowsFor($args[0], []));
    return ($args[1] ?? 'query') === 'getAll' ? $rows : true;
}
