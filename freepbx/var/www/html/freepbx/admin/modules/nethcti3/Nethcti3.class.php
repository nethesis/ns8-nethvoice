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

namespace FreePBX\modules;

class Nethcti3 extends \FreePBX_Helpers implements \BMO
{
    private const DISPLAY_NAME_MAX_LENGTH = 50;

    protected $FreePBX;
    protected $db;
    protected $astman;
    protected $phoneKeyLabelsClient = null;
    private static $reloadScheduled = false;

    public function __construct($freepbx = null) {
        if ($freepbx == null)
            throw new Exception("Not given a FreePBX Object");

        $this->FreePBX = $freepbx;
        $this->db = $freepbx->Database;
        $this->astman = $freepbx->astman;
    }

    /**
     * Set the same display name on a list of FreePBX extensions.
     * Names are normalized to the 50-character users.name field width.
     * SIP callerid includes the main extension; users.name and AstDB cidname do not.
     *
     * @return bool true when at least one stored value changed
     */
    public function setExtensionsDisplayName($extensions, $displayname, $mainextension) {
        if (!is_array($extensions)) {
            throw new \InvalidArgumentException('Extensions must be an array');
        }

        $displayname = iconv_substr((string) $displayname, 0, self::DISPLAY_NAME_MAX_LENGTH, 'UTF-8');
        if ($displayname === false) {
            throw new \InvalidArgumentException('Display name must be valid UTF-8');
        }
        $mainextension = trim((string) $mainextension);
        if ($mainextension === '') {
            throw new \InvalidArgumentException('Main extension must not be empty');
        }
        $callerid = $displayname.' <'.$mainextension.'>';
        $extensions = array_unique(array_map('strval', $extensions));

        $selectUserName = $this->db->prepare('SELECT `name` FROM `users` WHERE `extension` = ?');
        $updateUserName = $this->db->prepare('UPDATE `users` SET `name` = ? WHERE `extension` = ?');
        $selectSipCallerId = $this->db->prepare('SELECT `data` FROM `sip` WHERE `id` = ? AND `keyword` = "callerid"');
        $writeSipCallerId = $this->db->prepare('REPLACE INTO `sip` SET `id` = ?, `keyword` = "callerid", `data` = ?');
        $changed = false;

        foreach ($extensions as $extension) {
            $extension = trim($extension);
            if ($extension === '') {
                continue;
            }

            $selectUserName->execute(array($extension));
            $userName = $selectUserName->fetch(\PDO::FETCH_ASSOC);
            if ($userName !== false && (string) $userName['name'] !== $displayname) {
                $updateUserName->execute(array($displayname, $extension));
                $changed = true;
            }

            $selectSipCallerId->execute(array($extension));
            $sipCallerId = $selectSipCallerId->fetch(\PDO::FETCH_ASSOC);
            if ($sipCallerId === false || (string) $sipCallerId['data'] !== $callerid) {
                $writeSipCallerId->execute(array($extension, $callerid));
                $changed = true;
            }

            $astdbName = $this->astman->database_get('AMPUSER', $extension.'/cidname');
            if ($astdbName === false || (string) $astdbName !== $displayname) {
                if (!$this->astman->database_put('AMPUSER', $extension.'/cidname', $displayname)) {
                    throw new \RuntimeException('Unable to update AstDB display name for extension '.$extension);
                }
                $changed = true;
            }
        }

        return $changed;
    }

    /**
     * Synchronize an updated Userman display name with its FreePBX extensions.
     */
    public function usermanUpdateUser($id, $display, $data) {
        try {
            $user = $this->FreePBX->Userman->getUserByID($id);
            if (empty($user) || empty($user['default_extension']) || $user['default_extension'] === 'none') {
                return false;
            }

            $extensions = array($user['default_extension']);
            $stmt = $this->db->prepare(
                'SELECT `extension` FROM `rest_devices_phones`'.
                ' WHERE `user_id` = ? AND `extension` IS NOT NULL AND `extension` != ""'
            );
            $stmt->execute(array($id));
            $extensions = array_merge($extensions, $stmt->fetchAll(\PDO::FETCH_COLUMN));

            $displayname = isset($user['displayname']) ? $user['displayname'] : '';
            $previousName = $this->extensionDisplayName($user['default_extension']);
            $changed = $this->setExtensionsDisplayName($extensions, $displayname, $user['default_extension']);
            if ($changed) {
                $this->scheduleReload();
            }
            $this->updateMainExtensionKeyLabels($user['default_extension'], $previousName, $displayname);
            return $changed;
        } catch (\Throwable $e) {
            error_log('Unable to synchronize display name for Userman user '.$id.': '.$e->getMessage());
            return false;
        }
    }

    private function extensionDisplayName($extension) {
        $stmt = $this->db->prepare('SELECT `name` FROM `users` WHERE `extension` = ?');
        $stmt->execute(array($extension));
        $name = $stmt->fetchColumn();
        return $name === false ? null : (string) $name;
    }

    private function updateMainExtensionKeyLabels($mainextension, $previousName, $displayname) {
        $previousName = trim((string) $previousName);
        $displayname = trim((string) $displayname);
        $storedName = iconv_substr($displayname, 0, self::DISPLAY_NAME_MAX_LENGTH, 'UTF-8');
        if ($previousName === '' || $displayname === '' || $storedName === false || $previousName === trim($storedName)) {
            return;
        }
        try {
            include_once __DIR__.'/../../../rest/lib/libPhoneKeyLabels.php';
            $result = updateReassignedKeyLabels($mainextension, $previousName, $displayname, $this->phoneKeyLabelsClient);
            if ($result['key_labels_incomplete']) {
                error_log('Phone key labels of extension '.$mainextension.' not fully updated to the new display name');
            }
        } catch (\Throwable $e) {
            error_log('Unable to update the phone key labels of extension '.$mainextension.': '.$e->getMessage());
        }
    }

    public function usermanDelUser($id, $display, $data) {
        try {
            include_once '/var/www/html/freepbx/rest/lib/libExtensions.php';
            $data = is_array($data) ? $data : array();
            $prepared = userRemovalPrepared($id, isset($data['username']) ? trim((string) $data['username']) : '');
            if (!$prepared && !hasMainExtension($data)) {
                return true;
            }
            orphanUserExtensions($id, $data, $prepared);
            $this->scheduleReload();
            return true;
        } catch (\Throwable $e) {
            error_log('Unable to keep the extensions of deleted Userman user '.$id.': '.$e->getMessage());
            return false;
        }
    }

    public function usermanAddUser($id, $display, $data) {
        try {
            include_once '/var/www/html/freepbx/rest/lib/libExtensions.php';
            $user = $this->FreePBX->Userman->getUserByID($id);
            if (reattachOrphanExtension($user) === false) {
                return false;
            }
            $this->addInstanceMember((string) $user['username']);
            $this->scheduleReload();
            return true;
        } catch (\Throwable $e) {
            error_log('Unable to restore the extensions of Userman user '.$id.': '.$e->getMessage());
            return false;
        }
    }

    private function addInstanceMember($username) {
        try {
            include_once '/var/www/html/freepbx/rest/lib/libUsers.php';
            include_once '/var/www/html/freepbx/rest/lib/libUsersAdmin.php';
            if (!usersAdminAddMembers(usersAdminDefaultClient(), array($username))) {
                error_log('Cannot add '.$username.' to the members of this NethVoice');
            }
        } catch (\Throwable $e) {
            error_log('Cannot add '.$username.' to the members of this NethVoice: '.$e->getMessage());
        }
    }

    private function scheduleReload() {
        if (self::$reloadScheduled) {
            return;
        }

        self::$reloadScheduled = true;
        register_shutdown_function(function () {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null 2>&1 &');
        });
    }

    public function install() {
    }
    public function uninstall() {
    }
    public function backup() {
    }
    public function restore($backup) {
    }

    /*Write a CTI configuration file in JSON format*/
    public function writeCTIConfigurationFile($filename, $obj) {
    try {
        // Write configuration file
        require('/var/www/html/freepbx/rest/config.inc.php');
        $res = file_put_contents($config['settings']['cti_config_path']. $filename,json_encode($obj, JSON_PRETTY_PRINT),LOCK_EX);
        chown($config['settings']['cti_config_path']. $filename,'asterisk');
        chgrp($config['settings']['cti_config_path']. $filename,'asterisk');
    } catch (Exception $e) {
        error_log($e->getMessage());
        return FALSE;
    }
        return $res;
    }

    /*Get trunks configuration*/
    public function getTrunksConfiguration() {
        try {
            $dbh = \FreePBX::Database();
            $result = array();
            $trunks = \FreePBX::Core()->listTrunks();
            foreach($trunks as $trunk) {
                $result[$trunk['channelid']] = (object)array(
                    "tech"=>$trunk["tech"],
                    "trunkid"=>$trunk["trunkid"],
                    "name"=>$trunk["name"],
                    "usercontext"=>$trunk["usercontext"],
                    "maxchans"=>$trunk["maxchans"],
                    "host"=>"",
                    "username"=>"",
                    "registration"=>"none",
                );
                // Get host, username and registration
                if ($trunk["tech"] == "sip") {
                    $sql = 'SELECT `keyword`,`data` FROM `sip` WHERE (`id` = CONCAT("tr-peer-",?) AND ( `keyword` = "host" OR `keyword` = "username")) OR (`id` = CONCAT("tr-reg-",?) AND `keyword` = "register")';
                    $sth = $dbh->prepare($sql);
                    $sth->execute([$trunk["trunkid"],$trunk["trunkid"]]);
                    $res = $sth->fetchAll(\PDO::FETCH_ASSOC);
                    foreach ($res as $row) {
                        switch ($row['keyword']) {
                            case "host":
                                $result[$trunk['channelid']]->host = $row['data'];
                                break;
                            case "username":
                                $result[$trunk['channelid']]->username = $row['data'];
                                break;
                            case "register":
                                $result[$trunk['channelid']]->registration = "send";
                                break;
                        }
                    }
                } elseif ($trunk["tech"] == "pjsip") {
                    $sql = 'SELECT `keyword`,`data` FROM `pjsip` WHERE `id` = ? AND ( `keyword` = "sip_server" OR `keyword` = "username" OR `keyword` = "registration")';
                    $sth = $dbh->prepare($sql);
                    $sth->execute([$trunk["trunkid"]]);
                    $res = $sth->fetchAll(\PDO::FETCH_ASSOC);
                    foreach ($res as $row) {
                        switch ($row['keyword']) {
                            case "sip_server":
                                $result[$trunk['channelid']]->host = $row['data'];
                                break;
                            case "username":
                                $result[$trunk['channelid']]->username = $row['data'];
                                break;
                            case "registration":
                                $result[$trunk['channelid']]->registration = $row['data'];
                                break;
                        }
                    }
                } elseif ($trunk["tech"] == "iax") {
                    $sql = 'SELECT `keyword`,`data` FROM `iax` WHERE (`id` = CONCAT("tr-peer-",?) AND ( `keyword` = "host" OR `keyword` = "username")) OR (`id` = CONCAT("tr-reg-",?) AND `keyword` = "register")';
                    $sth = $dbh->prepare($sql);
                    $sth->execute([$trunk["trunkid"],$trunk["trunkid"]]);
                    $res = $sth->fetchAll(\PDO::FETCH_ASSOC);
                    foreach ($res as $row) {
                        switch ($row['keyword']) {
                            case "host":
                                $result[$trunk['channelid']]->host = $row['data'];
                                break;
                            case "username":
                                $result[$trunk['channelid']]->username = $row['data'];
                                break;
                            case "register":
                                $result[$trunk['channelid']]->registration = "send";
                                break;
                        }
                    }
                }
            }
        } catch (Exception $e) {
            error_log($e->getMessage());
            return FALSE;
        }
        return $result;
    }

    /*Get queues configuration*/
    public function getQueuesConfiguration() {
        try {
            $result = array();
            $queues = \FreePBX::Queues()->listQueues();
            if (!is_array($queues)) {
                $queues = array();
            }

            //get dynmembers
            global $astman;
            $dbqpenalities = $astman->database_show('QPENALTY');
            if (!is_array($dbqpenalities)) {
                $dbqpenalities = array();
            }
            $penalities=array();
            //build an array of members for each queue
            foreach ($dbqpenalities as $dbqpenality => $tmp) {
                if (preg_match ('/\/QPENALTY\/([0-9]+)\/agents\/([0-9]+)/',$dbqpenality,$matches)) {
                    $penalities[$matches[1]][] = $matches[2];
                }
            }
            //create result object
            foreach ($queues as $queue) {
                $queue_details = queues_get($queue[0]);

                //dynmembers = array() if there isn't dynmembers in $penalities for this queue
                if (!isset($penalities[$queue[0]])) {
                    $penalities[$queue[0]] = array();
                }
                $result[$queue[0]] = (object) array("id" => $queue[0], "name" => $queue[1], "dynmembers" => $penalities[$queue[0]], "sla"=>($queue_details['servicelevel'] ?? ''));
            }
            //add oppanel special queues
            $profiles = getCTIPermissionProfiles(false,false,false);
            if (!is_array($profiles)) {
                $profiles = array();
            }
            foreach ($profiles as $profile){
                if (isset($profile['macro_permissions']['operator_panel']) && $profile['macro_permissions']['operator_panel']['value'] == true) {
                    $exten = "ctiopqueue".$profile['id'];
                    $result[$exten] = (object) array("id" => $exten, "name" => "Waiting Queue ".$profile['id'], "dynmembers" => array(),"sla" => "60");
                }
            }
        } catch (Exception $e) {
            error_log($e->getMessage());
            return FALSE;
        }
        return $result;
    }

    /*Get FeatureCodes configuration*/
    public function getFeaturecodesConfiguration() {
    try {
        $results = array();
        $codes_to_pick = array("pickup","confbridge_conf","que_toggle","dnd_toggle","incall_audio","audio_test"); //Add here more codes
        $featurecodes = featurecodes_getAllFeaturesDetailed();
        if (!is_array($featurecodes)) {
            $featurecodes = array();
        }
        foreach ($featurecodes as $featurcode) {
            if (in_array($featurcode['featurename'],$codes_to_pick)) {
                if (isset($featurcode['customcode']) && $featurcode['customcode'] != '') {
                    $results[$featurcode['featurename']] = $featurcode['customcode'];
                } else {
                    $results[$featurcode['featurename']] = $featurcode['defaultcode'];
                }
            }
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return FALSE;
    }
        return (object) $results;
    }

    public function getTransferContext() {
        try {
            $dbh = \FreePBX::Database();
            $sql = 'SELECT `value` FROM `freepbx_settings` WHERE `keyword` = "TRANSFER_CONTEXT"';
            $sth = $dbh->prepare($sql);
            $sth->execute();
            $res = $sth->fetchColumn();
            if ($res === false) {
                $res = '';
            }
        } catch (Exception $e) {
            error_log($e->getMessage());
            return FALSE;
        }
        return $res;
    }

    public function writeConfig($conf){
          $this->FreePBX->WriteConfig($conf);
          if (isset($conf['queues_nethcti.conf'])) {
              // Make sure that there is queues_nethcti.conf in queues.conf
              $dir = $this->FreePBX->Config->get('ASTETCDIR');
              $queues_conf = explode("\n",file_get_contents($dir.'/'.'queues.conf'));
              if (! in_array('#include queues_nethcti.conf',$queues_conf)) {
                  $new_queues_conf = array();
                  foreach ($queues_conf as $row) {
                      if ($row === '#include queues_post_custom.conf') $new_queues_conf[] = '#include queues_nethcti.conf';
                      $new_queues_conf[] = $row;
                  }
                  $this->FreePBX->WriteConfig(array('queues.conf' => implode("\n",$new_queues_conf)));
              }
          }
    }

    // Generate configuration for Operator Panel waiting queues
    public function genConfig() {
        $out = array('queues_nethcti.conf' => '');
        include_once('/var/www/html/freepbx/rest/lib/libCTI.php');
        foreach (getCTIPermissionProfiles(false,false,false) as $profile){
            if (isset($profile['macro_permissions']['operator_panel']) && $profile['macro_permissions']['operator_panel']['value'] == true) {
                $exten = "ctiopqueue".$profile['id'];
                $out['queues_nethcti.conf'] .= "[$exten]\nannounce-frequency=0\nannounce-holdtime=no\nannounce-position=no\njoinempty=yes\nleavewhenempty=no\n\n";
            }
        }
        return $out;
    }

    // Add custom headers for trunks to trunks module
    public static function myGuiHooks() {
        return array("core", "INTERCEPT" => array("modules/core/page.trunks.php", "modules/core/page.routing.php"));
    }

    public function doGuiHook(&$currentcomponent, $module) {}

    public function doGuiIntercept($filename, &$output) {
        # Show the custom field in the trunks module
        if ($filename == "modules/core/page.trunks.php" && $_REQUEST['display'] == "trunks" && !empty($_REQUEST['tech']) && strtolower($_REQUEST['tech']) == "pjsip") {
            $trunkid = str_replace("OUT_", "", $_REQUEST['extdisplay']);
            $disable_topos_header = $this->getConfig('disable_topos_header', $trunkid);
            $disable_srtp_header = $this->getConfig('disable_srtp_header', $trunkid);
            $topos_section = '
                <!--DISABLE TOPOS-->
                <div class="element-container">
                    <div class="row">
                        <div class="col-md-12">
                            <div class="row">
                                <div class="form-group">
                                    <div class="col-md-3">
                                        <label class="control-label" for="disable_topos_header">'._("Disable TOPOS proxy header").'</label>
                                        <i class="fa fa-question-circle fpbx-help-icon" data-for="disable_topos_header"></i>
                                    </div>
                                    <div class="col-md-9 radioset">
                                        <input type="radio" name="disable_topos_header" id="disable_topos_headeryes" value="yes" '.($disable_topos_header == 1?"CHECKED":"").'>
                                        <label for="disable_topos_headeryes">'. _("Yes") .'</label>
                                        <input type="radio" name="disable_topos_header" id="disable_topos_headerno" value="no" '.($disable_topos_header == 0 || empty($disable_topos_header) ? "CHECKED" : "").'>
                                        <label for="disable_topos_headerno">'._("No").'</label>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="row">
                        <div class="col-md-12">
                            <span id="disable_topos_header-help" class="help-block fpbx-help-block">'. _("If yes, send topos=0 header to nethvoice-proxy to disable TOPOS for this trunk").'</span>
                        </div>
                    </div>
                </div>
                <!--END DISABLE TOPOS-->';
            $disable_srtp_header_section = '
                <!--DISABLE SRTP-->
                <div class="element-container">
                    <div class="row">
                        <div class="col-md-12">
                            <div class="row">
                                <div class="form-group">
                                    <div class="col-md-3">
                                        <label class="control-label" for="disable_srtp_header">'._("Disable SRTP proxy header").'</label>
                                        <i class="fa fa-question-circle fpbx-help-icon" data-for="disable_srtp_header"></i>
                                    </div>
                                    <div class="col-md-9 radioset">
                                        <input type="radio" name="disable_srtp_header" id="disable_srtp_headeryes" value="yes" '.($disable_srtp_header == 1?"CHECKED":"").'>
                                        <label for="disable_srtp_headeryes">'. _("Yes") .'</label>
                                        <input type="radio" name="disable_srtp_header" id="disable_srtp_headerno" value="no" '.($disable_srtp_header == 0 || empty($disable_srtp_header) ? "CHECKED" : "").'>
                                        <label for="disable_srtp_headerno">'._("No").'</label>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="row">
                        <div class="col-md-12">
                            <span id="disable_srtp_header-help" class="help-block fpbx-help-block">'. _("If yes, send isTrunk=1 header to nethvoice-proxy to disable SRTP for this trunk").'</span>
                        </div>
                    </div>
                </div>
                <!--END DISABLE SRTP-->';
            $output = str_replace('<!--END OUTBOUND PROXY-->','<!--END OUTBOUND PROXY-->'.$topos_section.$disable_srtp_header_section,$output);
        } elseif ($filename == "modules/core/page.routing.php" && $_REQUEST['display'] == "routing") {
            // always show the Outbound Routes notification on pattern and disable radio button #7795
            $string_to_find = '<input type="radio" name="notification_on" id="call" value="call"';
            $string_to_replace = '<input type="radio" name="notification_on" id="call" value="call" disabled>';
            $output = preg_replace('/'.$string_to_find.'.*/', $string_to_replace, $output);
            $string_to_find = '<input type="radio" name="notification_on" id="pattern" value="pattern"';
            $string_to_replace = '<input type="radio" name="notification_on" id="pattern" value="pattern" checked>';
            $output = preg_replace('/'.$string_to_find.'.*/', $string_to_replace, $output);
        }
    }

    public static function myConfigPageInits() {
        return array("extensions", "recallonbusy", "trunks");
    
    }

    public function doConfigPageInit($display) {
        global $astman;
        if ($display == "extensions" && !empty($_REQUEST['recallonbusy'])) {
                // Save Recall On Busy option for the extension
                $astman->database_put("ROBconfig",$_REQUEST['extdisplay'],$_REQUEST['recallonbusy']);
        } elseif ($display == "recallonbusy") {
                if (!empty($_REQUEST['default'])) {
                        $this->setConfig('default',$_REQUEST['default']);
                }
                if (!empty($_REQUEST['digit'])) {
                        $this->setConfig('digit',$_REQUEST['digit']);
                }
                needreload();
        } elseif ($display == "trunks") {
            global $db;
            $action = $_REQUEST['action'] ?? '';
            if ($action == "edittrunk" && !empty($_REQUEST['extdisplay'])) {
                if (!empty($_REQUEST['disable_topos_header'])) {
                    // save topos configuratino for the trunk on trunk edit
                    $disable_topos_header = $_REQUEST['disable_topos_header'] == "yes" ? 1 : 0;
                    $trunkid = str_replace("OUT_", "", $_REQUEST['extdisplay']);
                    $this->setConfig('disable_topos_header', $disable_topos_header, $trunkid);
                }
                if (!empty($_REQUEST['disable_srtp_header'])) {
                    // save srtp configuration for the trunk on trunk edit
                    $disable_srtp_header = $_REQUEST['disable_srtp_header'] == "yes" ? 1 : 0;
                    $trunkid = str_replace("OUT_", "", $_REQUEST['extdisplay']);
                    $this->setConfig('disable_srtp_header', $disable_srtp_header, $trunkid);
                }
            } elseif ($action == "addtrunk") {
                // Get the future trunk id
                $sql = 'SELECT trunkid FROM trunks';
                $sth = $db->prepare($sql);
                $sth->execute();
                $trunkid = 1;
                while ($res = $sth->fetchColumn()) {
                    if ($res > $trunkid) {
                        break;
                    }
                    $trunkid++;
                }
                if ($res == $trunkid) {
                    $trunkid++;
                }
                if (!empty($_REQUEST['disable_topos_header'])){
                    // save topos configuration for the trunk on trunk add
                    $disable_topos_header = $_REQUEST['disable_topos_header'] == "yes" ? 1 : 0;
                    $this->setConfig('disable_topos_header', $disable_topos_header, $trunkid);
                }
                if (!empty($_REQUEST['disable_srtp_header'])){
                    // save srtp configuration for the trunk on trunk add
                    $disable_srtp_header = $_REQUEST['disable_srtp_header'] == "yes" ? 1 : 0;
                    $this->setConfig('disable_srtp_header', $disable_srtp_header, $trunkid);
                }
            } elseif ($action == "deltrunk") {
                $trunkid = str_replace("OUT_", "", $_REQUEST['extdisplay']);
                // delete topos configuration for the trunk
                $this->delConfig('disable_topos_header', $trunkid);
                // delete srtp configuration for the trunk
                $this->delConfig('disable_srtp_header', $trunkid);
            }
        }
}
}
