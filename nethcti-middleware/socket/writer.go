/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package socket

import (
	"errors"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"

	"github.com/gorilla/websocket"
)

type connWriter struct {
	conn     *websocket.Conn
	mutex    sync.Mutex
	username atomic.Pointer[string]
	outbox   outbox
}

func newConnWriter(conn *websocket.Conn) *connWriter {
	return &connWriter{conn: conn}
}

func (w *connWriter) WriteMessage(messageType int, data []byte) error {
	w.mutex.Lock()
	defer w.mutex.Unlock()
	return w.conn.WriteMessage(messageType, data)
}

func (w *connWriter) loggedInAs(username string) bool {
	current := w.username.Load()
	return current != nil && strings.EqualFold(*current, username)
}

func (w *connWriter) shutdown() bool {
	w.outbox.mutex.Lock()
	defer w.outbox.mutex.Unlock()

	wasOpen := !w.outbox.closed
	w.outbox.closed = true
	w.outbox.pending = nil
	return wasOpen
}

func (w *connWriter) closed() bool {
	w.outbox.mutex.Lock()
	defer w.outbox.mutex.Unlock()
	return w.outbox.closed
}

func connectionClosed(err error) bool {
	return errors.Is(err, net.ErrClosed) ||
		errors.Is(err, websocket.ErrCloseSent) ||
		errors.Is(err, syscall.EPIPE) ||
		errors.Is(err, syscall.ECONNRESET)
}
