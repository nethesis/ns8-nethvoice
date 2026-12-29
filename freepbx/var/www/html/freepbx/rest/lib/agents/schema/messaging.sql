CREATE TABLE IF NOT EXISTS asterisk.voice_agent_messaging_settings (
    agent_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    chat_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    chat_model VARCHAR(100) CHARACTER SET ascii DEFAULT NULL,
    context_messages SMALLINT UNSIGNED NOT NULL DEFAULT 30,
    context_hours SMALLINT UNSIGNED NOT NULL DEFAULT 24,
    internal_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    voicemail_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    callback_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    callback_start CHAR(5) CHARACTER SET ascii NOT NULL DEFAULT '09:00',
    callback_end CHAR(5) CHARACTER SET ascii NOT NULL DEFAULT '18:00',
    chat_since DATETIME(6) DEFAULT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS asteriskcdrdb.voice_agent_message_sessions (
    id CHAR(32) PRIMARY KEY,
    agent_id VARCHAR(48) NOT NULL,
    participant VARCHAR(128) NOT NULL,
    channel ENUM('phone','chat') NOT NULL,
    started_at DATETIME(6) NOT NULL,
    ended_at DATETIME(6) NULL,
    KEY session_ended (ended_at)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

CREATE TABLE IF NOT EXISTS asteriskcdrdb.voice_agent_conversations (
    id CHAR(32) PRIMARY KEY,
    agent_id VARCHAR(48) NOT NULL,
    assistant_id VARCHAR(48) NOT NULL,
    origin ENUM('consultation','chat','internal') NOT NULL,
    caller_session CHAR(32) NOT NULL,
    recipient_session CHAR(32) NULL,
    caller_account BIGINT UNSIGNED NULL,
    caller_extension VARCHAR(20) NULL,
    caller_username VARCHAR(64) NULL,
    recipient_account BIGINT UNSIGNED NOT NULL,
    recipient_extension VARCHAR(20) NOT NULL,
    recipient_username VARCHAR(64) NOT NULL,
    state ENUM('open','closed') NOT NULL DEFAULT 'open',
    created_at DATETIME(6) NOT NULL,
    active_until DATETIME(6) NOT NULL,
    consultation_until DATETIME(6) NULL,
    KEY conversation_recipient (assistant_id,recipient_account,state,active_until),
    FOREIGN KEY (caller_session) REFERENCES asteriskcdrdb.voice_agent_message_sessions(id),
    FOREIGN KEY (recipient_session) REFERENCES asteriskcdrdb.voice_agent_message_sessions(id)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

CREATE TABLE IF NOT EXISTS asteriskcdrdb.voice_agent_messages (
    sequence BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    id CHAR(32) NOT NULL UNIQUE,
    conversation_id CHAR(32) NOT NULL,
    direction ENUM('to_recipient','to_caller') NOT NULL,
    kind ENUM('invitation','instructions','decision','question','answer','relay','delivery_notice','chat_turn') NOT NULL,
    reply_to CHAR(32) NULL,
    transport_reply_to VARCHAR(128) NULL,
    body BLOB NULL,
    state ENUM('pending','delivering','delivered','retry_scheduled','uncertain','failed') NOT NULL,
    channel ENUM('session','chat','voicemail','phone') NULL,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    compose_attempts TINYINT UNSIGNED DEFAULT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(6) NOT NULL,
    next_at DATETIME(6) NULL,
    expires_at DATETIME(6) NOT NULL,
    lease CHAR(32) NULL,
    receipt_id CHAR(32) NULL,
    error_code VARCHAR(64) NULL,
    KEY message_schedule (state,next_at,sequence),
    KEY message_order (conversation_id,direction,sequence,state),
    KEY message_retention (state,created_at),
    FOREIGN KEY (conversation_id) REFERENCES asteriskcdrdb.voice_agent_conversations(id)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

CREATE TABLE IF NOT EXISTS asteriskcdrdb.voice_agent_message_attempts (
    message_id CHAR(32) NOT NULL,
    attempt INT UNSIGNED NOT NULL,
    channel ENUM('session','chat','voicemail','phone') NOT NULL,
    started_at DATETIME(6) NOT NULL,
    finished_at DATETIME(6) NULL,
    outcome ENUM('delivering','delivered','unavailable','uncertain','retry') NOT NULL,
    error_code VARCHAR(64) NULL,
    PRIMARY KEY (message_id,attempt),
    FOREIGN KEY (message_id) REFERENCES asteriskcdrdb.voice_agent_messages(id)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

CREATE TABLE IF NOT EXISTS asteriskcdrdb.voice_agent_chat_cursors (
    agent_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    enabled_since DATETIME(6) NOT NULL,
    position BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB;
