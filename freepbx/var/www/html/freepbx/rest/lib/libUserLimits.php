<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

function configuredUsersCountExcept($users, $username) {
    return count(array_filter($users, function($user) use ($username) {
        return $user['default_extension'] != 'none' && (string) $user['username'] !== (string) $username;
    }));
}

function mainExtensionsLimitReached($username, $mainextension): bool {
    return configuredUsersCountExcept(getAllUsers(), $username) >= communityUsersLimit() &&
        (empty($_ENV['SUBSCRIPTION_SYSTEMID']) || empty($_ENV['SUBSCRIPTION_SECRET'])) &&
        !empty($mainextension);
}

function mainExtensionsUserLimits(): array {
    $limits = array(
        'configured' => configuredUsersCount(),
    );
    if (empty($_ENV['SUBSCRIPTION_SYSTEMID']) || empty($_ENV['SUBSCRIPTION_SECRET'])) {
        $limits['limit'] = communityUsersLimit();
        $limits['configurable'] = communityUsersLimit()-configuredUsersCount();
    } else {
        $limits['limit'] = false;
        $limits['configurable'] = false;
    }
    return $limits;
}
