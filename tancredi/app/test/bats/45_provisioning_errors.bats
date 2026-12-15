#!/usr/bin/env bats

setup () {
    load tancredi_client
    if [[ -n "${TANCREDI_SERVER_LOG:-}" ]]; then
        log_start=$(wc -c < "$TANCREDI_SERVER_LOG")
    fi
}

teardown () {
    if [[ -n "${invalid_scope_token:-}" ]]; then
        rm -f "${tancredi_rw_dir}first_access_tokens/$invalid_scope_token"
    fi
    if [[ -n "${phone_scope:-}" ]]; then
        rm -f "$phone_scope"
    fi
    if [[ -n "${phone_token:-}" ]]; then
        rm -f "${tancredi_rw_dir}tokens/$phone_token"
    fi

    # The local harness captures PHP's error log. Check only this test's requests.
    if [[ -n "${TANCREDI_SERVER_LOG:-}" ]]; then
        run tail -c "+$((log_start + 1))" "$TANCREDI_SERVER_LOG"
        [[ $status == 0 && "$output" != *"LoggingMiddleware.php("* &&
            "$output" != *"provisioning.php("* && "$output" != *"PHP Warning:"* &&
            "$output" != *"invalid-scope-provisioning-test"* && "$output" != *"missing-template-token"* ]]
    fi
}

@test "Tokenless firmware requests cannot use a model as a phone" {
    for filename in nethesis_np_x5_hwv1_0.txt nethesis_np_x5_hwv2_0.txt nethesis_np_v61_hwv1_0.txt; do
        run GET "/provisioning/$filename"
        assert_http_code 404
        assert_http_body_empty
    done
}

@test "Tokens for missing or non-phone scopes cannot retrieve configuration or assets" {
    invalid_scope_token="invalid-scope-provisioning-test"
    for scope_id in E0-E6-56-00-00-01 nethesis-NPX5 defaults; do
        printf '%s' "$scope_id" > "${tancredi_rw_dir}first_access_tokens/$invalid_scope_token"

        for filename in e0e656000001.cfg firmware/packaged-test.txt; do
            run GET "/provisioning/$invalid_scope_token/$filename"
            assert_http_code 404
            assert_http_body_empty
        done
    done
}

@test "Unmatched provisioning paths and unsupported methods keep their HTTP status without traces" {
    run GET /provisioning/unmatched/path/file.cfg
    assert_http_code 404
    [[ "$output" != *"HttpNotFoundException"* ]]

    run POST /provisioning/check/ping <<<'{}'
    assert_http_code 405
    assert_http_header Allow GET
    [[ "$output" != *"HttpMethodNotAllowedException"* ]]
}

seed_phone () {
    phone_scope=$(tancredi_scope_path E0-E6-56-00-00-02)
    cat > "$phone_scope" <<'EOF'
[metadata]
scopeType = "phone"
inheritFrom = "nethesis-NPX5"
displayName = "Incomplete phone"
[data]
tmpl_phone = "missing-test-template.tmpl"
EOF
}

@test "A phone missing its permanent token still reports a server error without a log trace" {
    seed_phone
    run GET /provisioning/e0e656000002.cfg
    assert_http_code 500
    if [[ -n "${TANCREDI_SERVER_LOG:-}" ]]; then
        run tail -c "+$((log_start + 1))" "$TANCREDI_SERVER_LOG"
        [[ "$output" == *"Provisioning failed:"*"LogicException"*"Scope.php"* ]]
    fi
}

@test "Missing templates are identified in the log without exposing the token" {
    seed_phone
    phone_token=missing-template-token
    printf '%s' 'E0-E6-56-00-00-02' > "${tancredi_rw_dir}tokens/$phone_token"
    run GET "/provisioning/$phone_token/e0e656000002.cfg"
    assert_http_code 500
    assert_http_body "Internal server error"
    [[ "$output" != *"missing-test-template.tmpl"* ]]
    if [[ -n "${TANCREDI_SERVER_LOG:-}" ]]; then
        run tail -c "+$((log_start + 1))" "$TANCREDI_SERVER_LOG"
        [[ "$output" == *"provisioning.ERROR:"*"LoaderError"*"missing-test-template.tmpl"* ]]
    fi
}
