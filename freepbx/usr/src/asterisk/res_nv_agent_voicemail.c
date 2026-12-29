/*
 * SPDX-License-Identifier: GPL-2.0-only
 * Copy a private Satellite recording through Asterisk's voicemail storage API.
 */
#include "asterisk.h"
#include "asterisk/app.h"
#include "asterisk/manager.h"
#include "asterisk/module.h"
#include "asterisk/stringfields.h"

static int identifier(const char *text, size_t minimum, size_t maximum, const char *allowed)
{
	size_t length = text ? strlen(text) : 0;
	return length >= minimum && length <= maximum && strspn(text, allowed) == length;
}

static int deposit(struct mansession *session, const struct message *message)
{
	struct ast_vm_recording_data recording = { 0 };
	const char *mailbox = astman_get_header(message, "Mailbox");
	const char *context = astman_get_header(message, "Context");
	const char *id = astman_get_header(message, "MessageID");
	char file[96], marker[64];
	int status;

	if (!identifier(mailbox, 1, 20, "0123456789") ||
		!identifier(context, 1, 50, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-") ||
		!identifier(id, 32, 32, "0123456789abcdef")) {
		astman_send_error(session, message, "Invalid deposit arguments");
		return 0;
	}
	snprintf(file, sizeof(file), "/var/run/nethvoice/agent-audio/%s", id);
	snprintf(marker, sizeof(marker), "voice-agent-message:%s", id);
	if (ast_string_field_init(&recording, 256)) {
		astman_send_error(session, message, "Audio deposit unavailable");
		return 0;
	}
	ast_string_field_set(&recording, mailbox, mailbox);
	ast_string_field_set(&recording, context, context);
	ast_string_field_set(&recording, folder, "INBOX");
	ast_string_field_set(&recording, recording_file, file);
	ast_string_field_set(&recording, recording_ext, "wav");
	ast_string_field_set(&recording, call_context, "voice-agent-message");
	ast_string_field_set(&recording, call_extension, mailbox);
	ast_string_field_set(&recording, call_callerchan, "Satellite");
	ast_string_field_set(&recording, call_callerid, marker);
	recording.call_priority = 1;
	status = ast_app_copy_recording_to_vm(&recording);
	ast_string_field_free_memory(&recording);
	if (status) {
		astman_send_error(session, message, "Recording not deposited");
	} else {
		astman_send_ack(session, message, "Recording deposited");
	}
	return 0;
}

static int load_module(void)
{
	return ast_manager_register("VoiceAgentDeposit", EVENT_FLAG_ORIGINATE, deposit, "Deposit a staged agent message")
		? AST_MODULE_LOAD_DECLINE : AST_MODULE_LOAD_SUCCESS;
}

static int unload_module(void)
{
	return ast_manager_unregister("VoiceAgentDeposit");
}

AST_MODULE_INFO_STANDARD(ASTERISK_GPL_KEY, "NethVoice agent voicemail deposit");
