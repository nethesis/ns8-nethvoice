/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestNethlinkVersion(t *testing.T) {
	ctx := context.Background()

	version, err := NethlinkVersion(ctx, "nobody.nethlink")
	require.NoError(t, err)
	require.Empty(t, version)

	require.NoError(t, SetNethlinkHeartbeat(ctx, NethlinkHeartbeat{Username: "mario.rossi", Extension: "200", NethlinkVersion: "1.9.0"}))

	version, err = NethlinkVersion(ctx, "mario.rossi")
	require.NoError(t, err)
	require.Equal(t, "1.9.0", version)
}
