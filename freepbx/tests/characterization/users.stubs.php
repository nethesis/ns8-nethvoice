<?php
// SPDX-License-Identifier: GPL-3.0-or-later

function drawselects(...$args) {
    Recorder::$log[] = ['call', 'drawselects', 'drawselects', Recorder::plain($args)];
    return ['app-blackhole' => ['hangup' => 'Hangup'], 'ext-local' => ['201' => 'Alice Example <201>']];
}

function customcontexts_getcontexts(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'getcontexts', Recorder::plain($args)];
    return [['cti-profile-7', 'CTI Profile Base'], ['cti-profile-12', 'CTI Profile Night']];
}

function customcontexts_getincludes(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'getincludes', Recorder::plain($args)];
    return [];
}

function customcontexts_customcontexts_get(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'customcontexts_get', Recorder::plain($args)];
    return [];
}

function customcontexts_customcontexts_add(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'customcontexts_add', Recorder::plain($args)];
}

function customcontexts_customcontexts_edit(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'customcontexts_edit', Recorder::plain($args)];
}

function customcontexts_customcontexts_editincludes(...$args) {
    Recorder::$log[] = ['call', 'customcontexts', 'customcontexts_editincludes', Recorder::plain($args)];
}
