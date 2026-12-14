*** Settings ***
Library   SSHLibrary
Library   Collections
Resource  ../api.resource

*** Test Cases ***
Check get-recordings-storage action output
    ${response} =  Run task    module/${module_id}/get-recordings-storage    {}
    Dictionary Should Contain Key    ${response}    additional_disk
    Dictionary Should Contain Key    ${response}    path
    Dictionary Should Contain Key    ${response}    label
    # additional_disk depends on the node disks and volumes.conf: not checked
    Should Be True    ${response['size']} > 0
    Should Be True    ${response['available']} <= ${response['size']}
