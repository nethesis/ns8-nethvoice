/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"fmt"
	"sync"
	"time"
)

type pendingRun struct {
	timer *time.Timer
}

type debouncer struct {
	wait  time.Duration
	limit int
	run   func(key string)

	mu      sync.Mutex
	pending map[string]*pendingRun
	running int
}

func newDebouncer(wait time.Duration, limit int, run func(key string)) *debouncer {
	return &debouncer{wait: wait, limit: limit, run: run, pending: map[string]*pendingRun{}}
}

func (d *debouncer) add(key string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()

	if previous, ok := d.pending[key]; ok {
		previous.timer.Stop()
	} else if len(d.pending)+d.running >= d.limit {
		return false
	}
	next := &pendingRun{}
	next.timer = time.AfterFunc(d.wait, func() { d.fire(key, next) })
	d.pending[key] = next
	return true
}

func (d *debouncer) fire(key string, due *pendingRun) {
	if !d.begin(key, due) {
		return
	}
	defer d.end()
	contained(fmt.Sprintf("processing event %q", key), func() { d.run(key) })
}

func (d *debouncer) begin(key string, due *pendingRun) bool {
	d.mu.Lock()
	defer d.mu.Unlock()

	if d.pending[key] != due {
		return false
	}
	delete(d.pending, key)
	d.running++
	return true
}

func (d *debouncer) end() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.running--
}
