*** Settings ***
Library           SSHLibrary

*** Variables ***
${SSH_KEYFILE}    %{HOME}/.ssh/id_ecdsa

*** Keywords ***
Connect to the node
    Open Connection   ${NODE_ADDR}
    Login With Public Key    root    ${SSH_KEYFILE}
    ${output} =    Execute Command    systemctl is-system-running  --wait
    Should Be True    '${output}' == 'running' or '${output}' == 'degraded'

Pause the node metrics jobs
    # The metrics jobs run "runagent -m" on each module: if one overlaps a
    # module removal, the removal fails (NethServer/dev#8428). Stop them for
    # the whole test run. The units do not exist on cores before 3.24.0.
    Execute Command    systemctl stop refresh-module-metrics.timer refresh-volume-metrics.timer refresh-module-metrics.service refresh-volume-metrics.service

*** Settings ***
Suite Setup       Run Keywords    Connect to the Node    AND    Pause the node metrics jobs
