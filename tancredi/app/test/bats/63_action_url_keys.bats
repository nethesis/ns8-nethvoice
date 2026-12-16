#!/usr/bin/env bats

#
# Action URL keys: an HTTP GET or POST request sent by the phone when the key
# is pressed (e.g. to open a gate). Provisioned on the Nethesis and Fanvil
# phones only, as DSS key type 20 with value "get:<url>" or "post:<url>".
#

NETHESIS_MAC="E0-E6-56-AA-BB-A1"
NETHESIS_UA="Nethesis NPX5 2.0.0.0 E0:E6:56:AA:BB:A1"
FANVIL_MAC="0C-38-3E-AA-BB-A2"
FANVIL_UA="Fanvil X5U 2.12.1 0c383eaabba2"
GATE_URL="http://192.0.2.10/cgi-bin/relay.cgi?gate=1&state=on"

setup () {
    load tancredi_client
}

teardown_file () {
    load tancredi_client
    run DELETE "/tancredi/api/v1/phones/${NETHESIS_MAC}"
    run DELETE "/tancredi/api/v1/phones/${FANVIL_MAC}"
}

action_url_variables () {
    cat <<EOF
        "linekey_type_1": "action_url_get",
        "linekey_value_1": "${GATE_URL}",
        "linekey_label_1": "Gate GET",
        "linekey_type_2": "action_url_post",
        "linekey_value_2": "${GATE_URL}",
        "linekey_label_2": "",
        "softkey_type_3": "action_url_post",
        "softkey_value_3": "${GATE_URL}",
        "softkey_label_3": "Gate",
        "softkey_type_4": "action_url_get",
        "softkey_value_4": "${GATE_URL}",
        "softkey_label_4": ""
EOF
}

assert_action_url_keys () {
    # line keys
    assert_http_body "Fkey1 Type               :20"
    assert_http_body "Fkey1 Value              :get:${GATE_URL}"
    assert_http_body "Fkey1 Title              :Gate GET"
    assert_http_body "Fkey2 Type               :20"
    assert_http_body "Fkey2 Value              :post:${GATE_URL}"
    # empty title: the line key macros get no default label (as DND, Transfer...)
    assert_http_body_re "Fkey2 Title +:$"
    # soft keys: shown on the idle screen as DSS keys
    assert_http_body_re "Desktop Softkey +:[^;]*;[^;]*;dss3;dss4;"
    assert_http_body "Fkey3 Type     :20"
    assert_http_body "Fkey3 Value    :post:${GATE_URL}"
    assert_http_body "Fkey3 Title    :Gate"
    assert_http_body "Fkey4 Type     :20"
    assert_http_body "Fkey4 Value    :get:${GATE_URL}"
    assert_http_body "Fkey4 Title    :URL"
    ! assert_http_body "{{"
    ! assert_http_body "{%"
}

@test "Action URL key types are hidden on the models without them" {
    for model in yealink-T46 snom-D785 gigaset-Maxwell3 sangoma-S305 akuvox-SPR63G fanvil-X3; do
        run GET "/tancredi/api/v1/models/${model}"
        assert_http_code "200"
        assert_http_body_re '"cap_linekey_type_blacklist":"[^"]*action_url_get,action_url_post"'
        assert_http_body_re '"cap_softkey_type_blacklist":"[^"]*action_url_get,action_url_post"'
    done
    for model in yealink-T46 snom-D785; do
        run GET "/tancredi/api/v1/models/${model}"
        assert_http_body_re '"cap_expkey_type_blacklist":"[^"]*action_url_get,action_url_post"'
    done
}

@test "Action URL key types are available on the Nethesis and Fanvil desk phones" {
    for model in nethesis-NPX5 nethesis-NPX210 fanvil-X5U fanvil-V64; do
        run GET "/tancredi/api/v1/models/${model}"
        assert_http_code "200"
        ! assert_http_body "action_url"
    done
}

@test "Nethesis NP-X5 renders the Action URL line keys and soft keys" {
    run DELETE "/tancredi/api/v1/phones/${NETHESIS_MAC}"
    run POST /tancredi/api/v1/phones <<EOF
{
    "mac": "${NETHESIS_MAC}",
    "model": "nethesis-NPX5",
    "display_name": "Nethesis Action URL test",
    "variables": {
$(action_url_variables)
    }
}
EOF
    assert_http_code "201"

    run GET "/tancredi/api/v1/phones/${NETHESIS_MAC}"
    assert_http_code "200"
    tok1=$(extract_field "tok1")
    [[ -n "$tok1" ]]

    run GET_PROVISIONING "$NETHESIS_UA" "/provisioning/${tok1}/e0e656aabba1.cfg"
    assert_http_code "200"
    assert_action_url_keys
}

@test "Fanvil X5U renders the Action URL line keys and soft keys" {
    run DELETE "/tancredi/api/v1/phones/${FANVIL_MAC}"
    run POST /tancredi/api/v1/phones <<EOF
{
    "mac": "${FANVIL_MAC}",
    "model": "fanvil-X5U",
    "display_name": "Fanvil Action URL test",
    "variables": {
$(action_url_variables)
    }
}
EOF
    assert_http_code "201"

    run GET "/tancredi/api/v1/phones/${FANVIL_MAC}"
    assert_http_code "200"
    tok1=$(extract_field "tok1")
    [[ -n "$tok1" ]]

    run GET_PROVISIONING "$FANVIL_UA" "/provisioning/${tok1}/0c383eaabba2.cfg"
    assert_http_code "200"
    assert_action_url_keys
}
