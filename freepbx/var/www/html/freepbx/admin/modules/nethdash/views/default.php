<?php
global $amp_conf;
$brand = htmlspecialchars((string) (($amp_conf['DASHBOARD_FREEPBX_BRAND'] ?? '') ?: 'NethVoice'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8', false);
?>
<div class="container-fluid">
	<h1><?php echo $brand;?></h1>
	<h1><?php echo _("Advanced Settings")?></h1>
        <a href="/nethvoice/"><?php echo sprintf(_("Back to %s interface"), $brand);?></a>
</div>
