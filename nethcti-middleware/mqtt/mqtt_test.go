/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package mqtt

import (
	"testing"

	paho "github.com/eclipse/paho.mqtt.golang"
	"github.com/stretchr/testify/assert"
)

// fakeClient overrides only the methods SubscribeToTopic uses
type fakeClient struct {
	paho.Client
	open       bool
	subscribed []string
}

func (f *fakeClient) IsConnectionOpen() bool { return f.open }

func (f *fakeClient) Subscribe(topic string, qos byte, cb paho.MessageHandler) paho.Token {
	f.subscribed = append(f.subscribed, topic)
	return &paho.DummyToken{}
}

func useFakeClient(t *testing.T, f paho.Client) {
	t.Helper()
	prevClient, prevHandlers := client, handlers
	t.Cleanup(func() { client, handlers = prevClient, prevHandlers })
	client = f
	handlers = make(map[string]MessageHandler)
}

func noopHandler(topic string, payload []byte) interface{} { return nil }

func TestSubscribeToTopicDefersWhileConnecting(t *testing.T) {
	f := &fakeClient{open: false}
	useFakeClient(t, f)

	err := SubscribeToTopic("satellite/transcription", noopHandler)

	assert.NoError(t, err)
	assert.Empty(t, f.subscribed, "Subscribe must not be called before the connection is open")
	assert.Contains(t, handlers, "satellite/transcription", "the OnConnect handler needs the stored topic")
}

func TestSubscribeToTopicSubscribesWhenConnected(t *testing.T) {
	f := &fakeClient{open: true}
	useFakeClient(t, f)

	err := SubscribeToTopic("satellite/transcription", noopHandler)

	assert.NoError(t, err)
	assert.Equal(t, []string{"satellite/transcription"}, f.subscribed)
	assert.Contains(t, handlers, "satellite/transcription")
}

func TestSubscribeToTopicWithoutClient(t *testing.T) {
	useFakeClient(t, nil)

	assert.Error(t, SubscribeToTopic("satellite/transcription", noopHandler))
}
