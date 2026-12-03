<?php
// SPDX-License-Identifier: GPL-3.0-or-later

class CI_Table {
    private array $rows = [];
    public function set_template($template): void {}
    public function set_heading($heading): void {}
    public function add_row($row): void { $this->rows[] = $row; }
    public function generate(): string {
        return '<table><tbody>' . implode('', array_map(
            fn($row) => '<tr><td>' . implode('</td><td>', $row) . '</td></tr>',
            $this->rows
        )) . '</tbody></table>';
    }
}

function form_input($attributes) { return '<input>'; }
function form_hidden($name, $value) { return '<input type="hidden">'; }
if (!function_exists('_')) {
    function _($message) { return $message; }
}
function drawselects($destination, $index, $restrict, $table) {
    $GLOBALS['selectors'][] = [$destination, $index];
    return '<select>' . ($destination ? '<option selected>' . $destination . '</option>' : '') . '</select>';
}

$selectors = [];
$headers = [];
$saved = 'voice-agent-internal,s,1';
$entries = [['position' => 1, 'condition' => 'VIP', 'destination' => $saved]];
ob_start();
require __DIR__ . '/../var/www/html/freepbx/admin/modules/nethcqr/views/entries.php';
$markup = ob_get_clean();
if ($selectors !== [[$saved, 1], ['', 'DESTID']] || substr_count($markup, $saved) !== 1 ||
    !preg_match('/<template id="nethcqr_new_destination"><select><\/select>.*?<\/template>/s', $markup)) {
    throw new RuntimeException('CQR add-entry template inherited its saved destination');
}
echo "PASS: CQR saved destination stays in its row and new rows start blank\n";
