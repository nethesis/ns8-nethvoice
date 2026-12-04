<?php

// Run through test/run.sh, or with tancredi_conf pointing to a test config.
require_once __DIR__ . '/../vendor/autoload.php';

$root = dirname(__DIR__);
$twig = new \Twig\Environment(new \Twig\Loader\FilesystemLoader($root . '/data/templates'), ['autoescape' => false]);
$twig->addFilter(new \Twig\TwigFilter('preg_replace', function ($subject, $pattern, $replacement) {
    return preg_replace($pattern, $replacement, $subject);
}));
$defaults = parse_ini_file($root . '/data/scopes/defaults.ini', true);
$models = [
    'snom-D120' => 'snom.tmpl',
    'snom-D865' => 'snomD8XX.tmpl',
    'gigaset-P710' => 'gigasetP.tmpl',
    'gigaset-P810' => 'gigasetP8XX.tmpl',
    'gigaset-Maxwell3' => 'gigaset-Maxwell.tmpl',
    'sangoma-S500' => 'sangoma.tmpl',
];
$hostile = 'R&D "Sales" <Team> x</P41400><P2>1</P2><fkey idx="9">';
$escaped = 'R&amp;D &quot;Sales&quot; &lt;Team&gt; x&lt;/P41400&gt;&lt;P2&gt;1&lt;/P2&gt;&lt;fkey idx=&quot;9&quot;&gt;';
$normals = ['Anna Bianchi', 'Zoë Müller-Łukasz', "Mario D'Angelo"];
$render = function (string $model, string $name) use ($root, $defaults, $twig): string {
    $scope = parse_ini_file($root . '/data/scopes/' . $model . '.ini', true);
    $variables = array_merge($defaults['data'], $scope['data'], [
        'mac' => '00-00-00-00-00-01',
        'short_mac' => '000000000001',
        'hostname' => 'voice.example.test',
        'provisioning_url_path' => '/provisioning/',
        'tok2' => 'test-token',
        'account_username_1' => '201',
        'account_display_name_1' => $name,
        'linekey_type_1' => 'blf',
        'linekey_value_1' => '202',
        'linekey_label_1' => $name,
        'expkey_type_1' => 'blf',
        'expkey_value_1' => '203',
        'expkey_label_1' => $name,
        'softkey_label_1' => $name,
    ]);
    return $twig->render($variables['tmpl_phone'], $variables);
};
$checks = 0;
foreach ($models as $model => $template) {
    $scope = parse_ini_file($root . '/data/scopes/' . $model . '.ini', true);
    if ($scope['data']['tmpl_phone'] !== $template) {
        throw new \RuntimeException("$model must render $template");
    }
    $places = null;
    foreach ($normals as $normal) {
        $output = $render($model, $normal);
        $count = substr_count($output, $normal) + ($normal === htmlspecialchars($normal, ENT_QUOTES) ? 0 : substr_count($output, htmlspecialchars($normal, ENT_QUOTES)));
        if ($count < 2 || ($places !== null && $count !== $places)) {
            throw new \RuntimeException("$model must write the name $normal as display name and key label, found $count times");
        }
        $places = $count;
        ++$checks;
    }
    $apostrophe = $render($model, "Mario D'Angelo");
    if ($template !== 'gigaset-Maxwell.tmpl' && !str_contains($apostrophe, 'label="Mario D\'Angelo"') && !str_contains($apostrophe, ">Mario D'Angelo</P")) {
        throw new \RuntimeException("$model must keep the apostrophe of a key label written by a macro unchanged");
    }
    $output = $render($model, $hostile);
    if (str_contains($output, '</P41400><P2>') || str_contains($output, '"Sales"') || str_contains($output, '<Team>') || str_contains($output, '<fkey idx="9">')) {
        throw new \RuntimeException("$model writes a display name or a key label without escaping it");
    }
    if (substr_count($output, $escaped) !== $places) {
        throw new \RuntimeException("$model must escape the name in the $places places of the normal name, found " . substr_count($output, $escaped));
    }
    ++$checks;
}
echo "Passed $checks XML display name and key label assertions across " . count($models) . " templates\n";
