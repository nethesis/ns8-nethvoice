/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"fmt"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/assert"
)

func TestDebouncerWaitsFromTheLastEvent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var ran atomic.Int32
		d := newDebouncer(3*time.Second, 10, func(string) { ran.Add(1) })

		for range 5 {
			assert.True(t, d.add("1.1"))
			time.Sleep(2 * time.Second)
		}
		synctest.Wait()
		assert.Zero(t, ran.Load())

		time.Sleep(time.Second)
		synctest.Wait()
		assert.EqualValues(t, 1, ran.Load())

		assert.True(t, d.add("1.1"))
		time.Sleep(3 * time.Second)
		synctest.Wait()
		assert.EqualValues(t, 2, ran.Load())
	})
}

func TestDebouncerRefusesNewKeysWhenFull(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		release := make(chan struct{})
		d := newDebouncer(3*time.Second, 3, func(string) { <-release })

		for i := range 3 {
			assert.True(t, d.add(fmt.Sprint(i)))
		}
		assert.False(t, d.add("3"))
		assert.True(t, d.add("2"))

		time.Sleep(3 * time.Second)
		synctest.Wait()
		assert.False(t, d.add("3"), "running keys count")

		close(release)
		synctest.Wait()
		assert.True(t, d.add("3"))
		time.Sleep(3 * time.Second)
	})
}

func TestDebouncerSurvivesAPanic(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var ran []string
		d := newDebouncer(3*time.Second, 1, func(key string) {
			ran = append(ran, key)
			if key == "1.1" {
				panic("broken call")
			}
		})
		for _, key := range []string{"1.1", "2.1"} {
			assert.True(t, d.add(key), key)
			time.Sleep(3 * time.Second)
			synctest.Wait()
		}
		assert.Equal(t, []string{"1.1", "2.1"}, ran)
	})
}

func TestProductionWaitsAndLimit(t *testing.T) {
	assert.Equal(t, 3*time.Second, pendingEvents.wait)
	assert.Equal(t, 1000, pendingEvents.limit)
}
