<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/users', 'nethvoiceV2UsersList', ['access' => 'lookup']],
    ['GET', '/users/sync/status', 'nethvoiceV2UsersSyncStatus', ['access' => 'users']],
    ['POST', '/users/sync', 'nethvoiceV2UsersSync', ['access' => 'users']],
    ['GET', '/users/export', 'nethvoiceV2UsersExport', ['access' => 'users']],
    ['POST', '/users/imports', 'nethvoiceV2UsersImportStart', ['access' => 'users']],
    ['GET', '/users/imports/{id}', 'nethvoiceV2UsersImportStatus', ['access' => 'users']],
    ['GET', '/users/mobiles', 'nethvoiceV2UsersMobiles', ['access' => 'users']],
    ['PUT', '/users/{username}/mobile', 'nethvoiceV2UsersSetMobile', ['access' => 'users']],
    ['PATCH', '/users/{username}/account', 'nethvoiceV2UsersUpdateAccount', ['access' => 'users']],
    ['PUT', '/users/{username}/account/password', 'nethvoiceV2UsersSetAccountPassword', ['access' => 'users']],
    ['DELETE', '/users/{username}/account', 'nethvoiceV2UsersDeleteAccount', ['access' => 'users']],
    ['PUT', '/users/{username}/main-extension', 'nethvoiceV2UsersSetMainExtension', ['access' => 'users']],
    ['DELETE', '/users/{username}/main-extension', 'nethvoiceV2UsersRemoveMainExtension', ['access' => 'users']],
    ['PUT', '/users/{username}/groups', 'nethvoiceV2UsersSetGroups', ['access' => 'users']],
    ['PUT', '/users/{username}/profile', 'nethvoiceV2UsersSetProfile', ['access' => 'users']],
    ['GET', '/user-domain', 'nethvoiceV2UserDomain', ['access' => 'users']],
    ['GET', '/user-domain/accounts', 'nethvoiceV2UserDomainAccounts', ['access' => 'users']],
    ['GET', '/license/user-limits', 'nethvoiceV2UserLimits', ['access' => 'lookup']],
    ['GET', '/main-extensions/orphans', 'nethvoiceV2OrphanExtensions', ['access' => 'users']],
    ['POST', '/main-extensions/orphans/release', 'nethvoiceV2ReleaseOrphanExtensions', ['access' => 'users']],
    ['PUT', '/main-extensions/{extension}/owner', 'nethvoiceV2ReassignMainExtension', ['access' => 'users']],
    ['PUT', '/main-extensions/{extension}/voicemail', 'nethvoiceV2EnableVoicemail', ['access' => 'users']],
    ['DELETE', '/main-extensions/{extension}/voicemail', 'nethvoiceV2DisableVoicemail', ['access' => 'users']],
    ['PUT', '/main-extensions/{extension}/devices/{type}', 'nethvoiceV2AddSoftwareDevice', ['access' => 'users']],
    ['DELETE', '/main-extensions/{extension}/devices/{type}', 'nethvoiceV2RemoveSoftwareDevice', ['access' => 'users']],
    ['GET', '/main-extensions/bulk-settings', 'nethvoiceV2BulkSettings', ['access' => 'users']],
    ['PATCH', '/main-extensions/bulk-settings', 'nethvoiceV2ApplyBulkSettings', ['access' => 'users']],
    ['GET', '/voicemails', 'nethvoiceV2Voicemails', ['access' => 'users']],
    ['GET', '/destinations', 'nethvoiceV2Destinations', ['access' => 'users']],
    ['GET', '/groups', 'nethvoiceV2Groups', ['access' => 'lookup']],
    ['POST', '/groups', 'nethvoiceV2CreateGroup', ['access' => 'users']],
    ['PUT', '/groups/{id}', 'nethvoiceV2RenameGroup', ['access' => 'users']],
    ['DELETE', '/groups/{id}', 'nethvoiceV2DeleteGroup', ['access' => 'users']],
    ['GET', '/groups/{id}/members', 'nethvoiceV2GroupMembers', ['access' => 'users']],
    ['PUT', '/groups/{id}/members', 'nethvoiceV2SetGroupMembers', ['access' => 'users']],
    ['GET', '/profiles', 'nethvoiceV2Profiles', ['access' => 'lookup']],
    ['POST', '/profiles', 'nethvoiceV2CreateProfile', ['access' => 'users']],
    ['GET', '/profiles/{id}', 'nethvoiceV2Profile', ['access' => 'users']],
    ['PUT', '/profiles/{id}', 'nethvoiceV2UpdateProfile', ['access' => 'users']],
    ['DELETE', '/profiles/{id}', 'nethvoiceV2DeleteProfile', ['access' => 'users']],
];
