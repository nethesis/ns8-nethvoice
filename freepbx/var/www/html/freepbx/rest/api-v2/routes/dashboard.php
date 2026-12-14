<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/dashboard/overview', 'nethvoiceV2DashboardOverview', ['access' => 'dashboard']],
    ['GET', '/dashboard/counters', 'nethvoiceV2DashboardCounters', ['access' => 'dashboard']],
    ['GET', '/dashboard/calls', 'nethvoiceV2DashboardCalls', ['access' => 'dashboard']],
    ['GET', '/dashboard/system', 'nethvoiceV2DashboardSystem', ['access' => 'dashboard']],
    ['GET', '/dashboard/phones', 'nethvoiceV2DashboardPhones', ['access' => 'dashboard']],
    ['GET', '/live/extensions', 'nethvoiceV2LiveExtensions', ['access' => ['dashboard', 'users', 'phones']]],
    ['GET', '/live/trunks', 'nethvoiceV2LiveTrunks', ['access' => ['dashboard', 'trunks']]],
    ['GET', '/live/users', 'nethvoiceV2LiveUsers', ['access' => ['dashboard', 'users']]],
];
