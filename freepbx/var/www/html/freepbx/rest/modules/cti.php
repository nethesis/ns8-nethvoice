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
#
use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

include_once('lib/libCTI.php');
include_once('lib/libMiddleware.php');
include_once('lib/libStreaming.php');
include_once('lib/libDoorPhones.php');
include_once('lib/libSecurity.php');
include_once('lib/libParamUrls.php');
include_once('lib/libCTIGroups.php');
include_once('lib/libCTIProfiles.php');
include_once(__DIR__ . '/../lib/libCTIIntegrations.php');

/* GET /cti/profiles
Return: [{id:1, name: admin, macro_permissions [ oppanel: {value: true, permissions [ {name: "foo", description: "descrizione...", value: false},{..} ]}
*/
$app->get('/cti/profiles', function (Request $request, Response $response, $args) {
    $results = getCTIPermissionProfiles(false,false,true);
    if (!$results) {
        return $response->withStatus(500);
    }
    return jsonResponse($response, $results,200);
});


/* GET /cti/profiles/{id}
Return: {id:1, name: admin, macro_permissions [ oppanel: {value: true, permissions [ {name: "foo", description: "descrizione...", value: false}
*/
$app->get('/cti/profiles/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $results = getCTIPermissionProfiles($id,false,true);
        if (!$results) {
            return $response->withStatus(500);
        }
        return jsonResponse($response, $results,200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});


/* GET /cti/permissions
Return: [{"cdr": {"permissions": [{"description": "descrizione...", "id": "2", "name": "sms", "value": true  },  { ...}]},{"phonebook": {"permissions": [{"description": "descrizione...", "id": "2", "name": "sms", "value": true  },  { ...}]}]
*/
$app->get('/cti/permissions', function (Request $request, Response $response, $args) {
    try {
       	$results = getCTIPermissions();
        if (!$results) {
            return $response->withStatus(500);
        }
        return jsonResponse($response, $results,200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});


/* POST /cti/profiles/{id} {"id":"1","name":"base","macro_permissions":{"phonebook":{"value":false,"permissions":[]},"oppanel":{"value":true,"permissions":[{"id":"1","name":"intrude","description":"descrizione...","value":false}
*/
$app->post('/cti/profiles/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $profile = $request->getParsedBody();

        if (!nethvoiceRequestIsSuperadmin($request)) {
            [$status, $message, $profile] = ctiProfileUpdateCheck($id, $profile);
            if ($status !== null) {
                return jsonResponse($response, array('message' => $message), $status);
            }
        }

        $outcome = ctiProfileWithLock(fn() => postCTIProfile($profile,$id));
        if ($outcome === null) {
            return jsonResponse($response, array('message' => CTI_PROFILES_LOCKED), 423);
        }
        $res = $outcome[0];

        if ($res) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
            triggerMiddlewareProfilesReload();
            return jsonResponse($response, array('status' => true), 200);
        } else {
            throw new Exception('Error editing profile');
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});


/* POST /cti/profiles {name: admin, permissions: [{name: "foo", type: customer_card, value: false} return id */
$app->post('/cti/profiles', function (Request $request, Response $response, $args) {
    try {
        $profile = $request->getParsedBody();
        if (!nethvoiceRequestIsSuperadmin($request)) {
            [$status, $message, $profile] = ctiProfileCreateCheck($profile);
            if ($status !== null) {
                return jsonResponse($response, array('message' => $message), $status);
            }
        }
        $id = postCTIProfile($profile);
        if ($id) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
            triggerMiddlewareProfilesReload();

            return jsonResponse($response, array('id' => $id ), 200);
        } else {
            throw new Exception('Error creating new profile');
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* GET /cti/profiles/users/{user_id} Return profile id of the user*/
$app->get('/cti/profiles/users/{user_id}', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $route = $request->getAttribute('route');
        $user_id = $route->getArgument('user_id');
        $sql = 'SELECT `profile_id` FROM `rest_users` WHERE `user_id` = ?';
        $sth = $dbh->prepare($sql);
        $sth->execute(array($user_id));
        $profile_id = $sth->fetchColumn();
        if (!$profile_id) {
            return $response->withStatus(404);
        }
        return jsonResponse($response, array('id' => (string) $profile_id),200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});


/* POST /cti/profiles/users/{user_id} => {profile_id: <profile_id>} */
$app->post('/cti/profiles/users/{user_id}', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $route = $request->getAttribute('route');
        $user_id = $route->getArgument('user_id');
        $data = $request->getParsedBody();
        $profile_id = $data['profile_id'];

        $res = setCTIUserProfile($user_id,$profile_id);
        if ($res !== TRUE) {
            throw new Exception($res['error']);
        }

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        triggerMiddlewareProfilesReload();

        return jsonResponse($response, array('status' => true), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* DELETE /cti/profiles/{id} */
$app->delete('/cti/profiles/{id}', function (Request $request, Response $response, $args) {
    $route = $request->getAttribute('route');
    $id = $route->getArgument('id');
    if (deleteCTIProfile($id)) {
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        triggerMiddlewareProfilesReload();
        return jsonResponse($response, array('status' => true), 200);
    } else {
        return $response->withStatus(500);
    }
});

/* GET /cti/groups
Return: [{id:1, name: support}, {id:2, name:development}]
*/
$app->get('/cti/groups', function (Request $request, Response $response, $args) {
    try {
        return jsonResponse($response, ctiGroupsList(FreePBX::Database()), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* GET /cti/groups/users/:id
Return: {id:1, name: support}
*/
$app->get('/cti/groups/users/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');

        return jsonResponse($response, ctiUserGroupIds(FreePBX::Database(), $id), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* GET /cti/users/groups/:id
Return [{"user_id":"14","name":"fooo"},{"user_id":"13","name":"fooo"}]
*/
$app->get('/cti/users/groups/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');

        return jsonResponse($response, ctiGroupMembers(FreePBX::Database(), $id), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});


/* POST /cti/groups {"name": "sviluppo"}
*/
$app->post('/cti/groups', function (Request $request, Response $response, $args) {
    try {
        $data = $request->getParsedBody();
        if (!nethvoiceRequestIsSuperadmin($request)) {
            $name = is_array($data) ? ($data['name'] ?? null) : null;
            $issue = ctiGroupNameIssue(FreePBX::Database()->query('SELECT `id`, `name` FROM `rest_cti_groups`')->fetchAll(PDO::FETCH_ASSOC), null, $name);
            if ($issue !== null) {
                return jsonResponse($response, array('message' => $issue[1]), $issue[0]);
            }
            $data['name'] = trim($name);
        }
        $res = ctiCreateGroup($data['name']);
        if ($res === false) {
            throw new Exception('Error creating group');
        }
        $group_id = $res;

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        triggerMiddlewareProfilesReload();

        return jsonResponse($response, $group_id, 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* PUT /cti/groups/{id} {"name": "support"} */
$app->put('/cti/groups/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();
        list($status, $body, $renamed) = ctiRenameGroup(
            FreePBX::Database(),
            phonebookDatabase(),
            NethCTI::Database(),
            PHONEBOOK_SOURCES_DIR,
            $route->getArgument('id'),
            is_array($data) && isset($data['name']) ? $data['name'] : null
        );
        if ($renamed) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
            triggerMiddlewareProfilesReload();
        }

        return jsonResponse($response, $body, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* DELETE /cti/groups/{id} */
$app->delete('/cti/groups/{id}', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');

        list($status, $body) = ctiDeleteGroup($dbh, $id, fn($name) => ctiDeleteGroupSharing($dbh, phonebookDatabase(), NethCTI::Database(), PHONEBOOK_SOURCES_DIR, $name));
        if ($status !== 200) {
            return jsonResponse($response, $body, $status);
        }
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        triggerMiddlewareProfilesReload();

        return jsonResponse($response, array('status' => true), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/groups/users/3 groups: [1, 4, 5]
*/
$app->post('/cti/groups/users/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $user_id = $route->getArgument('id');
        $data = $request->getParsedBody();

        ctiSetUserGroups(FreePBX::Database(), $user_id, $data['groups']);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        triggerMiddlewareProfilesReload();

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/dbconn { host: string, port: numeric, type: string, user: string, pass: string, name: string }
*/
$app->post('/cti/dbconn', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        // Delete previous assignments
        $dbh = NethCTI::Database();
        $saveError = ctiDbConnectionSaveError($dbh, $data);
        if ($saveError !== null) {
            return jsonResponse($response, $saveError[1], $saveError[0]);
        }
        ctiCreateDbConnection($dbh, $data);

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * PUT /cti/paramurl/:id { id: string, profiles: array, url: string, only_queues: boolean }
 */
$app->put('/cti/paramurl/{id}', function (Request $request, Response $response, $args) {
  try {
      $route = $request->getAttribute('route');
      $id = $route->getArgument('id');
      $data = $request->getParsedBody();
      $args = array();
      $fields = array();

      if (!isset($data['url'], $data['profiles']) || !is_array($data['profiles'])) {
        return jsonResponse($response, array('status' => 'Invalid CTI source data'), 400);
      }

      $profiles = array();
      foreach ($data['profiles'] as $profile) {
        if (filter_var($profile, FILTER_VALIDATE_INT) === false || (int) $profile <= 0) {
          return jsonResponse($response, array('status' => 'Invalid CTI profile id'), 400);
        }
        $profiles[] = (int) $profile;
      }
      $profiles = array_values(array_unique($profiles));
      $names = nethvoiceParamUrlNamesInput($data, !nethvoiceRequestIsSuperadmin($request));
      if ($names === null) {
        return jsonResponse($response, array('status' => 'Invalid parameterized URL name'), 400);
      }

      $dbh = FreePBX::Database();
      foreach ($profiles as $p) {
        $sql = 'INSERT INTO rest_cti_profiles_paramurl (profile_id, url, only_queues) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE profile_id=VALUES(profile_id), url=VALUES(url), only_queues=VALUES(only_queues)';
        $sth = $dbh->prepare($sql);
        $only_queues = !empty($data['only_queues']) ? 1 : 0;
        $res = $sth->execute(array($p, $data["url"], $only_queues));
        if ($res === FALSE) {
          throw new Exception($sth->errorInfo()[2]);
        }
      }

      $sql = 'DELETE FROM rest_cti_profiles_paramurl WHERE url = ?';
      $query_params = array($data['url']);
      if (!empty($profiles)) {
        $sql .= ' AND profile_id NOT IN ('.implode(',', array_fill(0, count($profiles), '?')).')';
        $query_params = array_merge($query_params, $profiles);
      }
      $sth = $dbh->prepare($sql);
      $res = $sth->execute($query_params);
      if ($res === FALSE) {
          throw new Exception($sth->errorInfo()[2]);
      }
      nethvoiceSaveParamUrlNames($dbh, $profiles, $names);
      system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
      return $response->withStatus(200);
  } catch (Exception $e) {
      error_log($e->getMessage());
      return $response->withStatus(500);
  }
});

/*
 * PUT /cti/dbconn { host: string, port: numeric, type: string, user: string, pass: string, name: string }
*/
$app->put('/cti/dbconn/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $data = $request->getParsedBody();

        $allowed = ['host', 'port', 'type', 'user', 'pass', 'name'];
        if (!is_array($data) || !$data || array_diff(array_keys($data), $allowed)) {
            return jsonResponse($response, ['message' => 'Invalid database connection fields'], 400);
        }

        $dbh = NethCTI::Database();
        $saveError = ctiDbConnectionSaveError($dbh, $data, $id);
        if ($saveError !== null) {
            return jsonResponse($response, $saveError[1], $saveError[0]);
        }
        $data = nethvoiceKeepStoredPassword($data, ctiStoredDbConnection($dbh, $id), 'pass', CTI_DBCONN_TARGET_FIELDS);
        if ($data === null) {
            return jsonResponse($response, ['message' => CTI_DBCONN_PASSWORD_REQUIRED], 400);
        }
        if (!$data) {
            return $response->withStatus(200);
        }

        ctiUpdateDbConnection($dbh, $id, $data);

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/paramurl { "url": string, "profiles": array, "only_queues": boolean }
*/
$app->post('/cti/paramurl', function (Request $request, Response $response, $args) {
  try {
      $route = $request->getAttribute('route');
      $data = $request->getParsedBody();
      $names = nethvoiceParamUrlNamesInput($data, !nethvoiceRequestIsSuperadmin($request));
      if ($names === null) {
        return jsonResponse($response, array('status' => 'Invalid parameterized URL name'), 400);
      }
      $url = $data['url'];
      $profiles = $data['profiles'];
      $only_queues = ($data['only_queues']) ? 1 : 0;
      $dbi = FreePBX::Database();
      foreach ($profiles as $profileId) {
        $sql = 'INSERT INTO rest_cti_profiles_paramurl(profile_id, url, only_queues) VALUES (?, ?, ?)';
        $sth = $dbi->prepare($sql);
        $res = $sth->execute(array($profileId, $url, $only_queues));
        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }
      }
      nethvoiceSaveParamUrlNames($dbi, is_array($profiles) ? $profiles : array(), $names);
      system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
      return $response->withStatus(200);
  } catch (Exception $e) {
      error_log($e->getMessage());
      return $response->withStatus(500);
  }
});

/*
 * POST /cti/paramurls/delete
*/
$app->post('/cti/paramurl/delete', function (Request $request, Response $response, $args) {
  try {
      $route = $request->getAttribute('route');
      $data = $request->getParsedBody();
      $url = $data['url'];
      $profiles = $data['profiles'];
      $dbi = FreePBX::Database();
      foreach ($profiles as $profileId) {
        $sql = 'DELETE FROM rest_cti_profiles_paramurl WHERE profile_id=? AND url=?';
        $sth = $dbi->prepare($sql);
        $res = $sth->execute(array($profileId, $url));
        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }
      }
      system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
      return $response->withStatus(200);
  } catch (Exception $e) {
      error_log($e->getMessage());
      return $response->withStatus(500);
  }
});

/*
 * GET /cti/dbconn { host: string, port: numeric, type: string, user: string, pass: string, name: string }
*/
$app->get('/cti/dbconn', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        $res = ctiDbConnections(NethCTI::Database());

        $superadmin = nethvoiceRequestIsSuperadmin($request);
        $res = nethvoiceWithoutStoredPasswords($res, 'pass', $superadmin);

        return jsonResponse($response, $superadmin ? $res : ctiWithPbxServerFlags($res));
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->post('/cti/dbconn/test', function (Request $request, Response $response, $args) {
    try {
        $data = $request->getParsedBody();
        if (!is_array($data)) {
            return jsonResponse($response, ['message' => 'Invalid database connection fields'], 400);
        }
        $connection = [];
        foreach (['host', 'port', 'type', 'user', 'name'] as $field) {
            $value = $data[$field] ?? '';
            if (!is_scalar($value) || ($field !== 'user' && trim((string) $value) === '')) {
                return jsonResponse($response, ['message' => "Missing value: $field"], 400);
            }
            $connection[$field] = trim((string) $value);
        }
        $connection['pass'] = isset($data['pass']) && is_scalar($data['pass']) ? (string) $data['pass'] : '';

        if ($connection['pass'] === '' && isset($data['id']) && $data['id'] !== '') {
            $stored = ctiStoredDbConnection(NethCTI::Database(), $data['id']);
            if ($stored === null) {
                return jsonResponse($response, ['message' => 'Database connection not found'], 404);
            }
            $connection = nethvoiceKeepStoredPassword($connection, $stored, 'pass', CTI_DBCONN_TARGET_FIELDS);
            if ($connection === null) {
                return jsonResponse($response, ['message' => CTI_DBCONN_PASSWORD_REQUIRED], 400);
            }
            $connection['pass'] = $connection['pass'] ?? '';
        }

        $result = ctiTestDbConnection($connection);
        if ($result === null) {
            return jsonResponse($response, ['message' => 'Cannot reach the CTI server'], 502);
        }
        return jsonResponse($response, ['status' => $result], 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * DELETE /cti/dbconn/:id
*/
$app->delete('/cti/dbconn/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $data = $request->getParsedBody();

        $res = ctiDeleteDbConnection(NethCTI::Database(), $id);

        return jsonResponse($response, $res);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/dbconn/type
*/
$app->get('/cti/dbconn/type', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        return jsonResponse($response, CTI_DBCONN_TYPES);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/template { name: string, custom: bool, html: string }
*/
$app->get('/cti/customer_card/template', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        $tpl_path = '/var/lib/nethserver/nethcti/templates/customer_card';

        return jsonResponse($response, ctiCardTemplates($tpl_path));
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/template { name: string, custom: bool, html: string }
*/
$app->post('/cti/customer_card/template', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        $custom = $data['custom'];
        $name = ctiCardTemplateFile($data['name'], $custom);
        $html = base64_decode($data['html']);
        $tpl_path = '/var/lib/nethserver/nethcti/templates/customer_card';

        ctiWriteCardTemplate($tpl_path, $name, $html);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * PUT /cti/customer_card/template/:name { name: string, custom: bool, html: string }
*/
$app->put('/cti/customer_card/template/{name}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        $tpl_path = '/var/lib/nethserver/nethcti/templates/customer_card';
        $custom = $data['custom'];
        $name = ctiCardTemplateFile($data['name'], $custom);

        if (file_exists($tpl_path. '/'. $name)) {
            $html = base64_decode($data['html']);
            ctiWriteCardTemplate($tpl_path, $name, $html);
        } else {
            return $response->withStatus(404);
        }
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * DELETE /cti/template/:name
*/
$app->delete('/cti/customer_card/template/{name}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $name = $route->getArgument('name');
        if (!nethvoiceRequestIsSuperadmin($request) && !preg_match('/^[a-z0-9]+$/D', $name)) {
            throw new Exception('template not found');
        }

        $tpl_path = '/var/lib/nethserver/nethcti/templates/customer_card';

        $deleteStatus = ctiCardTemplateDeleteStatus($tpl_path, $name, fn() => NethCTI::Database());
        if ($deleteStatus !== null) {
            return jsonResponse($response, $deleteStatus[1], $deleteStatus[0]);
        }

        ctiDeleteCardTemplate($tpl_path, $name);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->post('/cti/customer_card/preview', function (Request $request, Response $response, $args) {
    try {
        [$status, $body] = ctiCustomerCardPreviewResponse(
            $request->getParsedBody(),
            'ctiServerRequest',
            [new NethvoiceDatabaseLookup(), 'cardTemplateExists']
        );
        return jsonResponse($response, $body, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, ['message' => 'An error occurred'], 500);
    }
});

$app->post('/cti/customer_card/template/preview', function (Request $request, Response $response, $args) {
    try {
        [$status, $body] = ctiCardTemplatePreviewResponse($request->getParsedBody(), 'ctiServerRequest');
        return jsonResponse($response, $body, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, ['message' => 'An error occurred'], 500);
    }
});

/*
 * GET /cti/customer_card { id: numeric, query: string, template: string, dbconn_id: integer, creation: datetime }
*/
$app->get('/cti/customer_card', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();
        $params = ctiCustomerCardFilters($request->getQueryParams());
        if ($params === null) {
            return jsonResponse($response, array('message' => 'Invalid customer card filter'), 400);
        }

        return jsonResponse($response, ctiCustomerCards(NethCTI::Database(), FreePBX::Database(), $params));
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/customer_card { name: string, query: string, template: string, dbconn_id: integer, profiles: [int, ...] }
*/
$app->post('/cti/customer_card', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $data = $request->getParsedBody();

        $name = $data['name'];
        $query = base64_decode($data['query']);
        $template = $data['template'];
        $dbconn_id = $data['dbconn_id'];
        $profiles = $data['profiles'];

        $nameIssue = ctiCustomerCardNameIssue($name);
        if ($nameIssue !== null) {
            return jsonResponse($response, ['message' => $nameIssue, 'field' => 'name'], 400);
        }
        $dbh = NethCTI::Database();
        if (ctiCustomerCardNameInUse($dbh, $name)) {
            return jsonResponse($response, ['message' => CTI_CARD_NAME_IN_USE, 'field' => 'name'], 409);
        }

        ctiCreateCustomerCard($dbh, FreePBX::Database(), $name, $query, $template, $dbconn_id, $profiles);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * PUT /cti/customer_card/:id { name: string, query: string, template: string, dbconn_id: integer, profiles: [int, ...] }
*/
$app->put('/cti/customer_card/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $data = $request->getParsedBody();

        $dbh = NethCTI::Database();
        $stored = ctiStoredCustomerCard($dbh, $id);

        if ($stored === null) {
            return $response->withStatus(404);
        }

        $name = $stored['name'];
        $permission_id = $stored['permission_id'];
        $renamed = isset($data['name']) && $data['name'] !== $name;

        if ($renamed) {
            $nameIssue = ctiCustomerCardNameIssue($data['name']);
            if ($nameIssue !== null) {
                return jsonResponse($response, ['message' => $nameIssue, 'field' => 'name'], 400);
            }
            if (!nethvoiceRequestIsSuperadmin($request) && ctiCustomerCardNameInUse($dbh, $data['name'], $id)) {
                return jsonResponse($response, ['message' => CTI_CARD_NAME_IN_USE, 'field' => 'name'], 409);
            }
        }

        ctiApplyCustomerCardUpdate($dbh, $id, $data, $name, $permission_id, $renamed);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * DELETE /cti/customer_card/:id
*/
$app->delete('/cti/customer_card/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');

        ctiDeleteCustomerCard(NethCTI::Database(), $id);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/streaming
 * Return the video sources: [{ descr, type, url, user, has_secret, frame-rate, exten, open, gates, tls_skip_verify, tls_fingerprint, permission, gateway_path, profiles }]
 * Secrets (source and gate passwords) are never returned.
 * Limited administrators also get "pbx_server": true when the URL or a gate URL
 * points to an address of the PBX node, a source they cannot save.
 */
$app->get('/cti/streaming', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $res = [];
        $networks = nethvoiceRequestIsSuperadmin($request) ? null : streaming_node_networks();
        $sth = $dbh->prepare('SELECT `profile_id` FROM `rest_cti_profiles_permissions` JOIN `rest_cti_permissions` ON `rest_cti_permissions`.`id` = `rest_cti_profiles_permissions`.`permission_id` WHERE `rest_cti_permissions`.`name` = ?');
        foreach (streaming_load_sources($dbh) as $source) {
            $item = streaming_public_source($source);
            if ($networks !== null) {
                $item['pbx_server'] = ctiStreamingNodeSource($source, null, $networks);
            }
            $item['profiles'] = [];
            $sth->execute([$item['permission']]);
            foreach ($sth->fetchAll(PDO::FETCH_ASSOC) as $pid) {
                $item['profiles'][] = (string) $pid['profile_id'];
            }
            $res[] = $item;
        }
        return jsonResponse($response, $res);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/streaming/doorphones
 * Provisioned door phones (model with the "cap_door_phone" capability)
 * assigned to an extension: [{ mac, model, model_name, extension, name, ip,
 * registered, url, user, has_secret, dtmf_code, sources }]. "ip" comes from
 * the SIP registration of the extension (null if not registered), "url" is
 * the suggested RTSP URL (empty without "ip"), "sources" the names of the
 * sources that already use the extension. Secrets are never returned.
 */
$app->get('/cti/streaming/doorphones', function (Request $request, Response $response, $args) {
    try {
        $items = door_phone_list(streaming_load_sources(FreePBX::Database()));
        return jsonResponse($response, array_values($items));
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/streaming/doorphones/:mac
 * Prepare a video source for a door phone: generate its RTSP password (and
 * user name) if it has none yet, store them as Tancredi phone variables, so
 * that its provisioning writes them on the device, and ask the device to
 * fetch its configuration. Answer the form prefill
 * { descr, exten, url, user, has_secret, door_phone, gates, ip, registered,
 *   credentials_generated }: the password is not returned, POST
 * /cti/streaming and POST /cti/sources/test use the stored one when they get
 * "door_phone" (the MAC), the same "user" and no "secret".
 */
$app->post('/cti/streaming/doorphones/{mac}', function (Request $request, Response $response, $args) {
    try {
        $mac = streaming_door_phone_mac((string) $args['mac']);
        if ($mac === null) {
            return jsonResponse($response, ['status' => 'invalid door phone'], 400);
        }
        $sources = streaming_load_sources(FreePBX::Database());
        $items = door_phone_list($sources);
        if (!isset($items[$mac])) {
            return jsonResponse($response, ['status' => 'door phone not found'], 404);
        }
        $phone = door_phone_variables($mac);
        $generated = door_phone_ensure_credentials($mac, $phone, $items[$mac]['extension']);
        if ($generated) {
            $items = door_phone_list($sources);
        }
        $prefill = streaming_door_phone_prefill($items[$mac]);
        $prefill['credentials_generated'] = $generated;
        return jsonResponse($response, $prefill);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/streaming/doorphones/:mac/sync
 * Called after the settings of a door phone are saved: the sources linked to
 * it take its current password and the configuration is applied when one
 * changed. Answer { updated }.
 */
$app->post('/cti/streaming/doorphones/{mac}/sync', function (Request $request, Response $response, $args) {
    try {
        $mac = streaming_door_phone_mac((string) $args['mac']);
        if ($mac === null) {
            return jsonResponse($response, ['status' => 'invalid door phone'], 400);
        }
        $updated = door_phone_sync_sources(FreePBX::Database(), $mac);
        if ($updated > 0) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        }
        return jsonResponse($response, ['updated' => $updated]);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * POST /cti/streaming/reachability { url, door_phone }
 * Whether the PBX can open a TCP connection to the device of a source URL
 * (rtsp, rtsps, http, https; 2 seconds, nothing is sent to the device): { host, port, private, reachable,
 * public_address, public_url }. "private" tells that the address belongs to a
 * private network. With "door_phone", when the device is not reachable, the
 * public address the door phone registers from is suggested if the PBX
 * reaches it on the same port.
 * Any port is checked (devices behind NAT are often published on other
 * ports); the node and the cluster VPN are never contacted (reachable
 * false); at most STREAMING_REACHABILITY_LIMIT checks per minute (429).
 */
$app->post('/cti/streaming/reachability', function (Request $request, Response $response, $args) {
    try {
        $data = $request->getParsedBody();
        if (!is_array($data) || !isset($data['url']) || !is_string($data['url'])) {
            return jsonResponse($response, ['status' => 'Invalid source URL', 'field' => 'url'], 400);
        }
        if (!streaming_rate_limit(sys_get_temp_dir() . '/nethvoice-streaming-reachability.json', STREAMING_REACHABILITY_LIMIT, STREAMING_REACHABILITY_WINDOW)) {
            return jsonResponse($response, ['status' => 'too many reachability checks, try again in a minute'], 429);
        }
        $mac = null;
        if (isset($data['door_phone']) && is_string($data['door_phone']) && $data['door_phone'] !== '') {
            $mac = streaming_door_phone_mac($data['door_phone']);
            if ($mac === null) {
                return jsonResponse($response, ['status' => 'invalid door phone', 'field' => 'door_phone'], 400);
            }
        }
        return jsonResponse($response, door_phone_reachability(trim($data['url']), $mac));
    } catch (StreamingValidationException $e) {
        return jsonResponse($response, ['status' => $e->getMessage(), 'field' => $e->getField()], 400);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/paramurls { url: string, profiles: array, only_queue: boolean }
 */
$app->get('/cti/paramurls', function (Request $request, Response $response, $args) {
  try {
      $dbh = FreePBX::Database();
      $sql = 'SELECT * FROM rest_cti_profiles_paramurl';
      $sth = $dbh->prepare($sql);
      $sth->execute();
      $res = $sth->fetchAll(PDO::FETCH_ASSOC);
      if (sizeof($res) == 0) {
        return jsonResponse($response, $res);
      }
      $sql = 'SELECT id, url, group_concat(profile_id) AS profiles, only_queues FROM rest_cti_profiles_paramurl GROUP BY url';
      $sth = $dbh->prepare($sql);
      $sth->execute();
      $res = $sth->fetchAll(PDO::FETCH_ASSOC);
      $names = nethvoiceParamUrlNamesByProfile($dbh);
      for ($i = 0; $i < count($res); $i++) {
        if ($res[$i]["only_queues"] == "1") {
          $res[$i]["only_queues"] = true;
        } else {
          $res[$i]["only_queues"] = false;
        }
        $groupNames = array();
        foreach (explode(',', (string) $res[$i]['profiles']) as $profileId) {
          $groupNames[$profileId] = $names[$profileId] ?? '';
        }
        $res[$i]['names'] = (object) $groupNames;
      }
      return jsonResponse($response, $res);
  } catch (Exception $e) {
      error_log($e->getMessage());
      return $response->withStatus(500);
  }
});

/*
 * Answer a video source validation/conflict error, or log and answer 500.
 */
function streamingErrorResponse(Response $response, Throwable $e): Response
{
    if ($e instanceof StreamingValidationException) {
        if ($e->getDetail() !== '') {
            error_log('video source not saved, ' . $e->getField() . ': ' . $e->getMessage() . ': ' . $e->getDetail());
        }
        return jsonResponse($response, ['status' => $e->getMessage(), 'field' => $e->getField()], 400);
    }
    if ($e instanceof StreamingNotFoundException) {
        return jsonResponse($response, ['status' => $e->getMessage()], 404);
    }
    if ($e instanceof StreamingConflictException) {
        return jsonResponse($response, ['status' => $e->getMessage()], 409);
    }
    error_log($e->getMessage());
    return $response->withStatus(500);
}

/*
 * PUT /cti/streaming/:descr
 * { currentDescr, descr, url, user, secret, exten, frame-rate, open, gates: [{ id, name, type, code | url, method, username, password }], tls_skip_verify, profiles }
 * "currentDescr" (or the route argument) is the current name of the source.
 * An empty or missing "secret" (or gate "password") keeps the stored one; an empty "user" (or gate "username") removes the credentials.
 * Without "gates", the legacy "open" code replaces the first DTMF gate.
 * "door_phone" works as for POST /cti/streaming.
 */
$app->put('/cti/streaming/{descr}', function (Request $request, Response $response, $args) {
    try {
        $data = $request->getParsedBody();
        if (!is_array($data)) {
            return jsonResponse($response, ['status' => 'Invalid request'], 400);
        }
        $superadmin = nethvoiceRequestIsSuperadmin($request);
        ctiStreamingCheckDoorPhoneConfirmation($data, $superadmin);
        $currentDescr = isset($data['currentDescr']) && is_string($data['currentDescr']) && $data['currentDescr'] !== '' ? $data['currentDescr'] : (string) $args['descr'];
        ctiUpdateStreamingSource(FreePBX::Database(), $data, $superadmin, $currentDescr);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(200);
    } catch (Throwable $e) {
        return streamingErrorResponse($response, $e);
    }
});

/*
 * POST /cti/streaming
 * { descr, url, user, secret, exten, frame-rate, open, gates: [{ name, type, code | url, method, username, password }], tls_skip_verify, profiles, door_phone, door_phone_confirm_address }
 * "door_phone" (MAC of a door phone, see POST /cti/streaming/doorphones/:mac)
 * without "secret" and with the door phone user name uses its stored password,
 * only when the URL host is an address the door phone registers from (400,
 * field "secret", otherwise: the password must be typed).
 * The type ("image" for http(s), "rtsp" for rtsp(s)) follows the URL scheme;
 * credentials pasted into the URL are stored separately.
 * "tls_skip_verify" (default false, stored as false when neither the URL nor
 * a URL gate uses TLS) skips the certificate verification for the source URL
 * and its URL gates: the certificate each TLS device (rtsps:// or https://
 * source URL, https:// URL gates) presents now is pinned, and the source is
 * not saved (400) if one cannot be read and none is stored for that device.
 * Loopback and link-local device addresses are refused (400, field "url" or
 * "gates[N].url").
 */
$app->post('/cti/streaming', function (Request $request, Response $response, $args) {
    try {
        $data = $request->getParsedBody();
        if (!is_array($data)) {
            return jsonResponse($response, ['status' => 'Invalid request'], 400);
        }
        ctiCreateStreamingSource(FreePBX::Database(), $data, nethvoiceRequestIsSuperadmin($request));
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(200);
    } catch (Throwable $e) {
        return streamingErrorResponse($response, $e);
    }
});

/*
 * POST /cti/sources/test { url, user, secret, descr, tls_skip_verify, details, door_phone, door_phone_confirm_address }
 *
 * Check a video source and return a preview. "descr" is the name of a stored
 * source: when "secret" is empty its stored password is used, and when
 * "tls_skip_verify" is absent its stored value is used, but only for the same
 * scheme, host and port.
 *
 * TLS certificates (https://, rtsps://) are verified unless "tls_skip_verify".
 *
 * RTSP sources, or any source with "details": true, answer 200 with
 * { success, type, image (base64), mime, video: { codec, width, height },
 *   audio: { codec, sample_rate }, h265, warnings, reason, message,
 *   tls_fingerprint }
 * where reason is one of auth_failed, connection_refused, timeout, not_found,
 * tls_error, unsupported, address_not_allowed, unknown. Legacy clients
 * (http(s) URL, no "details") get the base64 image as a JSON string, or 500
 * on error.
 *
 * Loopback, link-local and unspecified device addresses are refused
 * ("address_not_allowed"); an image source answers only with a JPEG or PNG
 * image, any other content is "unsupported" and never returned.
 *
 * The stored password of a source that skips the TLS verification is sent
 * only to a device that presents the pinned certificate: otherwise the check
 * fails (reason tls_error, warning tls_certificate_changed, the new
 * tls_fingerprint) without contacting the device with it.
 */
$app->post('/cti/sources/test', function (Request $request, Response $response, $args) {
    try {
        [$status, $body] = ctiCheckStreamingSource($request->getParsedBody(), nethvoiceRequestIsSuperadmin($request), fn() => FreePBX::Database());
        if ($body === null) {
            return $response->withStatus($status);
        }
        return jsonResponse($response, $body, $status);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * GET /cti/sources/gateway
 * Network facts the administrator needs to expose a RTSP device to the PBX:
 * { public_ip, ice_hosts, ice_udp_port, ice_tcp_port, path_prefix }
 */
$app->get('/cti/sources/gateway', function (Request $request, Response $response, $args) {
    try {
        require('/var/www/html/freepbx/rest/config.inc.php');
        return jsonResponse($response, ctiStreamingGatewayInfo($config['streaming_gateway'] ?? []));
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/*
 * DELETE /cti/streaming/:name
*/
$app->delete('/cti/streaming/{name}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $name = $route->getArgument('name');
        streaming_delete_source(FreePBX::Database(), $name);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return $response->withStatus(200);
    } catch (Throwable $e) {
        return streamingErrorResponse($response, $e);
    }
});
