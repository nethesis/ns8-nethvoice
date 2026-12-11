*** Settings ***
Library   SSHLibrary
Library   Collections
Resource  ../api.resource

*** Test Cases ***
Check get-recordings-storage action output
    ${response} =  Run task    module/${module_id}/get-recordings-storage    {}
    Dictionary Should Contain Key    ${response}    additional_disk
    Dictionary Should Contain Key    ${response}    path
    Should Not Be True    ${response['additional_disk']}
    Should Be True    ${response['size']} > 0
    Should Be True    ${response['available']} <= ${response['size']}
