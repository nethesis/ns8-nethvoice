<?php

#
# Copyright (C) 2017 Nethesis S.r.l.
# http://www.nethesis.it - nethserver@nethesis.it
#
# This script is part of NethServer.
#
# NethServer is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License,
# or any later version.
#
# NethServer is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with NethServer.  If not, see COPYING.
#

require_once('/etc/freepbx.conf');

function getUserPortalUrl() {
    $providerUrl = $_ENV['NETHVOICE_USER_PORTAL_URL'] ?? '';
    if (empty($providerUrl)) {
        return '';
    }
    return rtrim($providerUrl, '/') . '/api';
}

function setUserPortalCurlDefaults($ch, $headers = array()) {
    if (!empty($headers)) {
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    }
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 15);
}

function getToken() {
    $providerUrl = getUserPortalUrl();
    $username = $_ENV['REDIS_USER'] ?? '';
    $password = $_ENV['REDIS_PASSWORD'] ?? '';
    if (empty($providerUrl) || empty($username) || empty($password)) {
        error_log(__FILE__.':'.__LINE__.' users-admin provider or credentials unavailable');
        return '';
    }

    $post = [
        "username" => $username,
        "password" => $password,
        "auth_backend" => "api-server",
    ];

    $ch = curl_init($providerUrl . '/login');
    setUserPortalCurlDefaults($ch, ['Content-Type: application/json']);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($post));

    // execute!
    $response = curl_exec($ch);
    if (curl_errno($ch)) {
        error_log(__FILE__.':'.__LINE__.' curl error: '.curl_error($ch));
    }
    $resJSON = json_decode($response);

    // close the connection, release resources used
    curl_close($ch);

    if (!is_object($resJSON) || empty($resJSON->token)) {
        error_log(__FILE__.':'.__LINE__.' users-admin login failed');
        return '';
    }

    // return token
    return $resJSON->token;
}

// Accounts of the user domain that are never PBX users.
const USERS_HIDDEN_ACCOUNTS = ['admin', 'administrator', 'guest', 'krbtgt', 'ldapservice'];

function getUser($username) {
    # add domain part if needed
    if (strpos($username, '@') === false && !empty($_ENV['NETHVOICE_LDAP_HOST'])) {
        return "$username@{$_ENV['NETHVOICE_LDAP_HOST']}";
    }
    return $username;
}

function userExists($username, $token = null) {
    return userExistence($username, $token) === true;
}

function userExistence($username, $token = null): ?bool {
    $providerUrl = getUserPortalUrl();
    if ($token === null) {
        $token = getToken();
    }
    if (empty($providerUrl) || empty($token)) {
        return null;
    }

    $header = array();
    $header[] = 'Content-type: application/json';
    $header[] = 'Authorization: Bearer '. $token;

    $ch = curl_init($providerUrl . '/list-users');
    setUserPortalCurlDefaults($ch, $header);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode(array()));

    // execute!
    $response = curl_exec($ch);
    if (curl_errno($ch)) {
        error_log(__FILE__.':'.__LINE__.' curl error: '.curl_error($ch));
    }
    $resJson = json_decode($response);

    // close the connection, release resources used
    curl_close($ch);

    if (!is_object($resJson) || !isset($resJson->users)) {
        error_log(__FILE__.':'.__LINE__.' users-admin list failed');
        return null;
    }

    foreach ($resJson->users as $user => $props) {
        if ($props->user == $username) {
            return true;
        }
    }
    return false;
}

function userHasExtension($username) {
    $user = FreePBX::create()->Userman->getUserByUsername($username);
    return !empty($user) && !empty($user['default_extension']) && $user['default_extension'] !== 'none';
}

function getPassword($username) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT rest_users.password FROM rest_users JOIN userman_users ON rest_users.user_id = userman_users.id WHERE userman_users.username = ?';
    $stmt = $dbh->prepare($sql);
    $stmt->execute([getUser($username)]);
    $password = $stmt->fetchColumn();
    return ($password === false) ? null : $password;
}

function setPassword($username, $password) {
    $dbh = FreePBX::Database();

    // Check if we already know user id, sync userman if not
    $sql =  'SELECT id FROM userman_users WHERE username = ?' ;
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($username));
    $id = $stmt->fetchColumn();
    if (empty($id)) {
        system('fwconsole userman --syncall --force > /dev/null &');
    }

    $sql =  'INSERT INTO rest_users (user_id,password)'.
            ' SELECT id, ?'.
            ' FROM userman_users'.
            ' WHERE username = ?'.
            ' ON DUPLICATE KEY UPDATE password = ?';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($password, $username, $password));
}

function _generateRandomPassword($length,$characters) {
    $charactersLength = strlen($characters);
    $randomString = '';
    for ($i = 0; $i < $length; $i++) {
        $randomString .= $characters[rand(0, $charactersLength - 1)];
    }
    return $randomString;
}

function generateRandomPassword($length = 8, $complex = true) {
    $characters = array(
        'abcdefghijklmnopqrstuvwxyz',
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        '0123456789',
        '!#?,.'
    );

    if (!$complex) {
        return _generateRandomPassword($length,$characters[0].$characters[1]);
    }

    if ($length < count($characters)) {
        $length = count($characters); // length can't be less than 4 char if we want at least one between lowercase, uppercase, numbers and symbols
    }
    $typesCharNum = array();
    foreach ($characters as $c) {
        $typesCharNum[] = 1; //number of chars for each of types (lowercase, uppercase, numbers and symbols)
    }
    while (array_sum($typesCharNum) < $length) {
        $typesCharNum[rand(0,3)] += 1; //add chars count to a random type of chars
    }
    $password = '';
    foreach ($characters as $index => $c) {
        $password .= _generateRandomPassword($typesCharNum[$index],$c);
    }
    $password = str_split($password); //convert string to array
    shuffle($password); //mix array element
    return implode('', $password); //return imploded array
}

function getUserID($username) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT `id` FROM `userman_users` WHERE `username` = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($username));
    $data = $sth->fetchColumn();
    return ($data === false) ? null : $data;
}

function countUsers() {
    $blacklist = ['admin', 'administrator', 'guest', 'krbtgt','ldapservice'];
    $users = FreePBX::create()->Userman->getAllUsers();
    $i = 0;
    foreach ($users as $user) {
        if (in_array(strtolower($users[$i]['username']), $blacklist)) {
            unset($users[$i]);
        }
        $i++;
    }
    return count(array_values($users));
}

/**
 * Users of the PBX with password, devices and profile.
 *
 * $batched reads the passwords, profiles and devices of all the users with two
 * queries instead of three per user (v2 API); the result is the same.
 */
function getAllUsers($all = "true", bool $batched = false) {
    global $astman;
    $blacklist = USERS_HIDDEN_ACCOUNTS;
    $users = FreePBX::create()->Userman->getAllUsers();
    $dbh = FreePBX::Database();
    // Get registration status of extensions
    if (empty($astman->memAstDB)) {
        $astman->LoadAstDB();
    }
    $registrations = array();
    foreach ($astman->getDBCache() as $key => $value) {
        if (strpos($key,'/registrar/contact/') === 0) {
            $registrations[] = preg_replace('/^\/registrar\/contact\/([0-9]*);@[a-z0-9]*$/', '$1' ,$key);
        }
    }
    $details = $batched ? usersDetailsByAccount($dbh) : null;
    foreach ($users as $i => $user) {
        if (in_array(strtolower($user['username']), $blacklist)) {
            unset($users[$i]);
        } else {
            if($all === "false" && $user['default_extension'] == 'none') {
                unset($users[$i]);
            } else {
                if ($details !== null) {
                    $users[$i]['password'] = $details['passwords'][mb_strtolower((string) getUser($user['username']))] ?? null;
                    $users[$i]['devices'] = array();
                    foreach ($details['devices'][(string) $user['default_extension']] ?? [] as $d) {
                        $d['registered'] = array_search($d['extension'],$registrations) !== FALSE;
                        $users[$i]['devices'][] = $d;
                    }
                    $profile = $details['profiles'][mb_strtolower((string) $user['username'])] ?? null;
                    $users[$i]['profile'] = $profile === null ? null : (int) $profile;
                    continue;
                }
                $users[$i]['password'] = getPassword($user['username']);
                $sql = 'SELECT rest_devices_phones.*'.
                  ' FROM rest_devices_phones'.
                  ' JOIN userman_users ON rest_devices_phones.user_id = userman_users.id'.
                  ' WHERE userman_users.default_extension = ?';
                $stmt = $dbh->prepare($sql);
                $stmt->execute(array($user['default_extension']));
                $users[$i]['devices'] = array();
                while ($d = $stmt->fetch(\PDO::FETCH_ASSOC)) {
                    if (array_search($d['extension'],$registrations)!==FALSE) {
                        $d['registered'] = TRUE;
                    } else {
                        $d['registered'] = FALSE;
                    }
                    $users[$i]['devices'][] = $d;
                }
                $sql = 'SELECT rest_users.profile_id'.
                  ' FROM rest_users'.
                  ' JOIN userman_users ON rest_users.user_id = userman_users.id'.
                  ' WHERE userman_users.username = ?';
                $stmt = $dbh->prepare($sql);$stmt->execute(array($user['username']));
                $profileRow = $stmt->fetch(\PDO::FETCH_ASSOC);
                $profile = $profileRow === false ? null : $profileRow['profile_id'];
                $users[$i]['profile'] = $profile === null ? null : (int) $profile;
            }
        }
    }
    return $users;
}

/**
 * Passwords and profiles by user name, devices by the extension of their owner,
 * read like the per-user queries of getAllUsers(): user names compare without
 * case and the first row wins.
 */
function usersDetailsByAccount($dbh): array {
    $details = ['passwords' => [], 'profiles' => [], 'devices' => []];
    $stmt = $dbh->prepare('SELECT userman_users.username, rest_users.password, rest_users.profile_id FROM rest_users JOIN userman_users ON rest_users.user_id = userman_users.id');
    $stmt->execute();
    while ($row = $stmt->fetch(\PDO::FETCH_ASSOC)) {
        $key = mb_strtolower((string) $row['username']);
        if (!array_key_exists($key, $details['passwords'])) {
            $details['passwords'][$key] = $row['password'];
            $details['profiles'][$key] = $row['profile_id'];
        }
    }
    $stmt = $dbh->prepare('SELECT userman_users.default_extension AS nethvoice_owner_extension, rest_devices_phones.* FROM rest_devices_phones JOIN userman_users ON rest_devices_phones.user_id = userman_users.id');
    $stmt->execute();
    while ($d = $stmt->fetch(\PDO::FETCH_ASSOC)) {
        $owner = (string) $d['nethvoice_owner_extension'];
        unset($d['nethvoice_owner_extension']);
        $details['devices'][$owner][] = $d;
    }
    return $details;
}

/** configuredUsersCount() from the user list alone, without registrations, passwords and devices. */
function configuredUsersCountLight(): int {
    return count(array_filter((array) FreePBX::create()->Userman->getAllUsers(), function ($user) {
        return !in_array(strtolower($user['username']), USERS_HIDDEN_ACCOUNTS) && $user['default_extension'] != 'none';
    }));
}

function configuredUsersCount() {
    return count(array_filter(getAllUsers(), function($user) {return $user['default_extension'] != "none";}));
}

function communityUsersLimit() {
    return 8;
}

function usersSyncRunning(): bool {
    system('ps aux | grep -q [f]"wconsole userman.*syncall"', $out);
    return $out === 0;
}

function usersMobiles(): array {
    $dbh = FreePBX::Database();
    $sql = 'SELECT rest_users.mobile, userman_users.username'.
      ' FROM rest_users'.
      ' JOIN userman_users ON userman_users.id = rest_users.user_id';
    return $dbh->sql($sql, 'getAll', \PDO::FETCH_ASSOC);
}

function usersNormalizeMobile($mobile) {
    $mobile = preg_replace('/^\+/', '00', $mobile);
    $mobile = preg_replace('/[^0-9]/', '', $mobile);
    if ($mobile == "") {
        $mobile = NULL;
    }
    return $mobile;
}

function usersSetMobile($username, $mobile): void {
    $dbh = FreePBX::Database();
    $sql =  'INSERT INTO rest_users (user_id,mobile)'.
            ' SELECT id, ?'.
            ' FROM userman_users'.
            ' WHERE username = ?'.
            ' ON DUPLICATE KEY UPDATE mobile = ?';

    $stmt = $dbh->prepare($sql);
    $mobile = usersNormalizeMobile($mobile);
    $stmt->execute(array($mobile, $username, $mobile));
}
