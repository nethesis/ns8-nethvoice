#!/usr/bin/env bats

@test "XML templates escape display names and key labels and keep normal names unchanged" {
    run php "${TANCREDI_APP_ROOT}/test/xml-label-rendering.php"
    if [[ "$status" -ne 0 ]]; then
        echo "$output" >&2
        return 1
    fi
}
