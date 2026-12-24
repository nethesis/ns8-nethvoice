CREATE DATABASE IF NOT EXISTS nethcti3 DEFAULT CHARACTER SET utf8mb3 COLLATE utf8mb3_general_ci;

USE nethcti3;

CREATE TABLE IF NOT EXISTS cti_phonebook (
	id int(11) NOT NULL AUTO_INCREMENT,
	owner_id varchar(255) NOT NULL DEFAULT '',
	type varchar(255) NOT NULL DEFAULT '',
	homeemail varchar(255) DEFAULT NULL,
	workemail varchar(255) DEFAULT NULL,
	homephone varchar(25) DEFAULT NULL,
	workphone varchar(25) DEFAULT NULL,
	cellphone varchar(25) DEFAULT NULL,
	fax varchar(25) DEFAULT NULL,
	title varchar(255) DEFAULT NULL,
	company varchar(255) DEFAULT NULL,
	notes text DEFAULT NULL,
	name varchar(255) DEFAULT NULL,
	homestreet varchar(255) DEFAULT NULL,
	homepob varchar(10) DEFAULT NULL,
	homecity varchar(255) DEFAULT NULL,
	homeprovince varchar(255) DEFAULT NULL,
	homepostalcode varchar(255) DEFAULT NULL,
	homecountry varchar(255) DEFAULT NULL,
	workstreet varchar(255) DEFAULT NULL,
	workpob varchar(10) DEFAULT NULL,
	workcity varchar(255) DEFAULT NULL,
	workprovince varchar(255) DEFAULT NULL,
	workpostalcode varchar(255) DEFAULT NULL,
	workcountry varchar(255) DEFAULT NULL,
	url varchar(255) DEFAULT NULL,
	extension varchar(255) DEFAULT NULL,
	speeddial_num varchar(255) DEFAULT NULL,
	firstname varchar(255) DEFAULT NULL,
	lastname varchar(255) DEFAULT NULL,
	job varchar(255) DEFAULT NULL,
	facebook varchar(255) DEFAULT NULL,
	instagram varchar(255) DEFAULT NULL,
	linkedin varchar(255) DEFAULT NULL,
	workphone2 varchar(25) DEFAULT NULL,
	cellphone2 varchar(25) DEFAULT NULL,
	otherphone varchar(25) DEFAULT NULL,
	otheremail varchar(255) DEFAULT NULL,
	PRIMARY KEY (id),
	KEY owner_idx (owner_id),
	KEY wemail_idx (workemail),
	KEY hemail_idx (homeemail),
	KEY name_idx (name),
	KEY hphone_idx (homephone),
	KEY wphone_idx (workphone),
	KEY cphone_idx (cellphone),
	KEY extension_idx (extension),
	KEY fax_idx (fax),
	KEY company_idx (company)
) ENGINE=MyISAM DEFAULT CHARSET=utf8mb3;

CREATE TABLE IF NOT EXISTS user_nethlink (
	user varchar(255) NOT NULL UNIQUE,
	extension varchar(255) NOT NULL,
	timestamp varchar(255) DEFAULT NULL,
	nethlink_version varchar(64) DEFAULT NULL,
	os_type varchar(32) DEFAULT NULL,
	os_release varchar(128) DEFAULT NULL,
	arch varchar(32) DEFAULT NULL
) ENGINE=MyISAM DEFAULT CHARSET=utf8mb3;
-- Monthly limits of the paid AI services (feature = 'text_to_speech'),
-- set by the administrator. NULL means no limit.
CREATE TABLE IF NOT EXISTS ai_limits (
	feature varchar(32) NOT NULL PRIMARY KEY,
	monthly_limit int unsigned DEFAULT NULL,
	user_monthly_limit int unsigned DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Monthly usage of the paid AI services, per user and for the whole PBX
-- (username ''). The amount is in the unit of the service (characters for
-- text to speech).
CREATE TABLE IF NOT EXISTS ai_usage (
	feature varchar(32) NOT NULL,
	month char(7) NOT NULL,
	username varchar(255) NOT NULL,
	amount bigint unsigned NOT NULL DEFAULT 0,
	PRIMARY KEY (feature, month, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notifications (
	id bigint unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
	username varchar(255) NOT NULL,
	type varchar(32) NOT NULL,
	dedupe_key varchar(191) NOT NULL,
	data longtext NOT NULL,
	created_at datetime NOT NULL,
	read_at datetime DEFAULT NULL,
	dismissed_at datetime DEFAULT NULL,
	UNIQUE KEY notifications_dedupe (type, dedupe_key, username),
	KEY notifications_list (username, dismissed_at, created_at, id),
	KEY notifications_unread (username, dismissed_at, read_at),
	KEY notifications_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notification_preferences (
	username varchar(255) NOT NULL PRIMARY KEY,
	preferences longtext NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO notification_preferences (username, preferences) VALUES ('', JSON_OBJECT('installed_at', UNIX_TIMESTAMP()));
