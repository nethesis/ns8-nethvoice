*** Settings ***
Library    SSHLibrary
Library    Collections
Resource  ../api.resource

*** Test Cases ***
Check if the facts are returned as expected
    ${response} =  Run task    module/${module_id}/get-facts    {}

    Should Be Equal As Integers    ${response['nethvoice_users_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_mobile_users_count']}    0

    Should Be Equal As Integers    ${response['nethvoice_trunks_count']}    0
    Dictionary Should Contain Key    ${response}    nethvoice_trunks_by_tech
    ${by_tech} =    Set Variable    ${response['nethvoice_trunks_by_tech']}
    ${by_tech_sum} =    Evaluate    sum($by_tech.values()) if $by_tech else 0
    Should Be Equal As Integers    ${by_tech_sum}    ${response['nethvoice_trunks_count']}
    Dictionary Should Contain Key    ${response}    nethvoice_trunks_by_provider
    Should Be Empty    ${response['nethvoice_trunks_by_provider']}

    Should Be Equal As Integers    ${response['nethvoice_inbound_routes_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_outbound_routes_count']}    0

    Should Be Equal As Integers    ${response['nethvoice_ivr_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_queues_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_ringgroups_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_cqr_count']}    0

    Should Be Equal As Integers    ${response['nethvoice_calls_last_24h']}    0
    Should Be Equal As Integers    ${response['nethvoice_total_calls']}    0
    ${calls_24h} =    Convert To Integer    ${response['nethvoice_calls_last_24h']}
    ${total_calls} =    Convert To Integer    ${response['nethvoice_total_calls']}
    Should Be True    ${calls_24h} <= ${total_calls}

    Should Be Equal As Integers    ${response['nethvoice_cti_profiles_count']}    3
    Should Be Equal As Integers    ${response['nethvoice_cti_groups_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_cti_users_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_cti_2fa_enabled_count']}    0

    Should Be Equal As Integers    ${response['nethvoice_devices_count']}    0
    Dictionary Should Contain Key    ${response}    nethvoice_devices_by_type
    ${by_type} =    Set Variable    ${response['nethvoice_devices_by_type']}
    ${by_type_sum} =    Evaluate    sum($by_type.values()) if $by_type else 0
    Should Be Equal As Integers    ${by_type_sum}    ${response['nethvoice_devices_count']}
    Dictionary Should Contain Key    ${response}    nethvoice_physical_devices_by_vendor
    Dictionary Should Contain Key    ${response}    nethvoice_physical_devices_by_model
    Should Be Empty    ${response['nethvoice_physical_devices_by_vendor']}
    Should Be Empty    ${response['nethvoice_physical_devices_by_model']}

    Should Be Equal As Integers    ${response['nethvoice_streaming_count']}    0
    Dictionary Should Contain Key    ${response}    nethvoice_streaming_by_type
    Should Be Equal As Integers    ${response['nethvoice_streaming_by_type']['image']}    0
    Should Be Equal As Integers    ${response['nethvoice_streaming_by_type']['rtsp']}    0
    Dictionary Should Contain Key    ${response}    nethvoice_streaming_gates_by_type
    Should Be Equal As Integers    ${response['nethvoice_paramurl_count']}    0

    Dictionary Should Contain Key    ${response}    nethvoice_customer_cards_count
    Dictionary Should Contain Key    ${response}    nethvoice_nethlink_active_count
    Dictionary Should Contain Key    ${response}    nethvoice_nethlink_by_version
    Dictionary Should Contain Key    ${response}    nethvoice_nethlink_by_os_type
    Dictionary Should Contain Key    ${response}    nethvoice_nethlink_by_os_release
    Dictionary Should Contain Key    ${response}    nethvoice_nethlink_by_arch
    ${nethlink_by_version} =    Set Variable    ${response['nethvoice_nethlink_by_version']}
    ${nethlink_by_version_sum} =    Evaluate    sum($nethlink_by_version.values()) if $nethlink_by_version else 0
    Should Be Equal As Integers    ${nethlink_by_version_sum}    ${response['nethvoice_nethlink_active_count']}
    Dictionary Should Contain Key    ${response}    nethvoice_announcements_count
    Dictionary Should Contain Key    ${response}    nethvoice_offhour_count

    Dictionary Should Contain Key    ${response}    nethvoice_hotel_enabled

    Dictionary Should Contain Key    ${response}    nethvoice_ai_call_summary_enabled
    Dictionary Should Contain Key    ${response}    nethvoice_ai_call_transcription_enabled
    Dictionary Should Contain Key    ${response}    nethvoice_ai_voicemail_transcription_enabled

    Should Not Be True    ${response['nethvoice_ai_text_to_speech_available']}
    Should Be Equal As Integers    ${response['nethvoice_ai_text_to_speech_users_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_ai_text_to_speech_characters_current_month']}    0
    Should Be Equal As Integers    ${response['nethvoice_ai_text_to_speech_characters_previous_month']}    0
    Should Be Equal As Integers    ${response['nethvoice_ai_text_to_speech_active_users_current_month']}    0
    Should Be Equal As Integers    ${response['nethvoice_ai_text_to_speech_active_users_previous_month']}    0
    Should Be Equal    ${response['nethvoice_ai_text_to_speech_monthly_limit']}    ${None}
    Should Be Equal    ${response['nethvoice_ai_text_to_speech_user_monthly_limit']}    ${None}

    FOR    ${month}    IN    current_month    previous_month
        Should Be Equal As Integers    ${response['nethvoice_ai_transcriptions_${month}']}    0
        Should Be Equal As Integers    ${response['nethvoice_ai_transcriptions_failed_${month}']}    0
        Should Be Equal As Integers    ${response['nethvoice_ai_transcribed_minutes_${month}']}    0
        Should Be Equal As Integers    ${response['nethvoice_ai_summaries_${month}']}    0
    END

    Dictionary Should Contain Key   ${response}    nethvoice_subscription_enabled
    Dictionary Should Contain Key   ${response}    nethvoice_alerts_enabled
    Dictionary Should Contain Key   ${response}    nethvoice_user_domain_type
    Dictionary Should Contain Key   ${response}    nethvoice_user_domain_location

    Dictionary Should Contain Key   ${response}    nethvoice_admin_ui_enabled
    Should Be Equal As Integers    ${response['nethvoice_admins_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_admins_by_access
    Dictionary Should Contain Key   ${response}    nethvoice_admins_by_section
    Dictionary Should Contain Key   ${response}    nethvoice_admins_two_factor_required_count
    Dictionary Should Contain Key   ${response}    nethvoice_admins_two_factor_enabled_count
    Dictionary Should Contain Key   ${response}    nethvoice_admins_active_last_30d
    Should Be Equal As Integers    ${response['nethvoice_api_keys_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_api_keys_by_mode
    Should Be Equal As Integers    ${response['nethvoice_api_keys_used_last_30d']}    0

    Dictionary Should Contain Key   ${response}    nethvoice_legacy_wizard_active_last_30d
    Dictionary Should Contain Key   ${response}    nethvoice_legacy_wizard_last_used_days_ago
    Dictionary Should Contain Key   ${response}    nethvoice_setup_completed
    Dictionary Should Contain Key   ${response}    nethvoice_setup_completed_by
    Dictionary Should Contain Key   ${response}    nethvoice_setup_step
    Dictionary Should Contain Key   ${response}    nethvoice_users_by_origin
    Should Be Equal As Integers    ${response['nethvoice_admin_users_count']}    0
    Should Not Be True    ${response['nethvoice_rebranding_active']}
    Dictionary Should Contain Key   ${response}    nethvoice_rebranding_surfaces
    Should Be Equal As Integers    ${response['nethvoice_mobile_app_users_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_mobile_app_users_with_calls_last_14d']}    0
    Should Be Equal As Integers    ${response['nethvoice_trunks_registration']['registered']}    0
    Should Be Equal As Integers    ${response['nethvoice_trunks_registration']['rejected']}    0
    Should Be Equal As Integers    ${response['nethvoice_physical_phones_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_physical_phones_registered']}    0

    Should Not Be True    ${response['nethvoice_voice_agents_enabled']}
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_voice_agents_by_kind
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_enabled_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_published_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_voice_agents_bindings_by_provider
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_routes_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_tools_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_voice_agents_runs_last_30d']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_voice_agents_runs_last_30d_by_outcome
    Dictionary Should Contain Key   ${response}    nethvoice_voice_agents_runs_last_30d_by_provider
    Dictionary Should Contain Key   ${response}    nethvoice_voice_agents_minutes_last_30d

    Dictionary Should Contain Key   ${response}    nethvoice_phonebook_sources_by_type
    Dictionary Should Contain Key   ${response}    nethvoice_phonebook_sync_by_status
    Dictionary Should Contain Key   ${response}    nethvoice_db_connections_by_type
    Should Be Equal As Integers    ${response['nethvoice_customer_card_templates_custom_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_door_phones_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_video_gateway_enabled

    Should Not Be True    ${response['nethvoice_chat_enabled']}
    Should Be Equal As Integers    ${response['nethvoice_chat_users_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_chat_active_users_last_30d']}    0
    Should Be Equal As Integers    ${response['nethvoice_chat_messages_last_30d']['direct']}    0
    Should Be Equal As Integers    ${response['nethvoice_chat_messages_last_30d']['group']}    0
    Should Be Equal As Integers    ${response['nethvoice_chat_group_rooms_count']}    0
    Should Be Equal As Integers    ${response['nethvoice_chat_push_users_count']}    0
    Dictionary Should Contain Key   ${response}    nethvoice_integration_tokens_by_type
    Dictionary Should Contain Key   ${response}    nethvoice_integration_active_last_30d

    Dictionary Should Contain Key   ${response}    nethvoice_ai_call_summary_enabled
    Dictionary Should Contain Key   ${response}    nethvoice_ai_call_transcription_enabled
    Dictionary Should Contain Key   ${response}    nethvoice_ai_voicemail_transcription_enabled
