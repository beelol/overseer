#!/bin/sh
set -eu
if [ "${1:-}" = --version ]; then
    printf '%s\n' '1.11.0'
    exit
fi
session_dir=
resumed=false
scenario=FIXTURE_SCENARIO
cancelled=false
while [ "$#" -gt 0 ]; do
    case "$1" in
        --session-dir) session_dir=$2; shift ;;
        --session) resumed=true; shift ;;
    esac
    shift
done
saved_session() {
    transcript="$session_dir/fixture_12345678-1234-4123-8123-123456789abc.jsonl"
    printf '%s\n' '{"type":"session","version":3,"id":"12345678-1234-4123-8123-123456789abc","cwd":"fixture","timestamp":"2000-01-01T00:00:00.000Z"}' \
        '{"type":"message","id":"message-1","parentId":null,"timestamp":"2000-01-01T00:00:00.000Z","message":{"role":"user","content":"Synthetic prompt"}}' \
        '{"type":"message","id":"message-2","parentId":"message-1","timestamp":"2000-01-01T00:00:00.000Z","message":{"role":"assistant","content":[],"stopReason":"toolUse"}}' > "$transcript"
    if [ "$scenario" = broken_session ]; then
        printf '%s' '{"type":' >> "$transcript"
    fi
}
tool_start() {
    printf '%s\n' '{"type":"tool_execution_start","toolCallId":"fixture-call","toolName":"write","args":{"path":"sample.txt","content":"example"}}'
}
approval() {
    call_id=$1
    printf '%s\n' '{"type":"extension_ui_request","id":"abcdeabc-1234-4123-8123-123456789abc","method":"confirm","title":"Overseer workspace change","message":"{\"toolCallId\":\"'"${call_id}"'\",\"change\":{\"tool\":\"write\",\"path\":\"sample.txt\",\"content\":\"example\"}}"}'
}
finish() {
    printf '%s\n' '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Synthetic reply"}],"usage":{"input":100,"output":12,"totalTokens":112},"stopReason":"stop"}}'
    printf '%s\n' '{"type":"agent_settled","aborted":false}'
}
while IFS= read -r frame; do
    case "$frame" in
        *'"type":"get_commands"'*)
            printf '%s\n' '{"type":"response","command":"get_commands","id":"get_commands","success":true,"data":{"commands":[{"name":"overseer-workspace-policy","source":"extension"}]}}'
            ;;
        *'"type":"get_state"'*)
            printf '%s\n' '{"type":"response","command":"get_state","id":"get_state","success":true,"data":{"sessionId":"12345678-1234-4123-8123-123456789abc","thinkingLevel":"off","autoCompactionEnabled":true,"isStreaming":false,"isCompacting":false,"model":{"id":"fixture:latest","api":"openai-completions","provider":"FIXTURE_PROVIDER","baseUrl":"FIXTURE_URL/v1","contextWindow":8192,"maxTokens":1024}}}'
            ;;
        *'"type":"prompt"'*)
            printf '%s\n' '{"type":"response","command":"prompt","id":"prompt","success":true,"data":{"disposition":"started"}}'
            printf '%s\n' '{"type":"agent_start"}'
            if [ "$resumed" = true ]; then
                finish
                continue
            fi
            case "$scenario" in
                unsupported_ui)
                    printf '%s\n' '{"type":"extension_ui_request","id":"abcdeabc-1234-4123-8123-123456789abc","method":"editor","title":"Synthetic editor"}'
                    ;;
                malformed_ui)
                    printf '%s\n' '{"type":"extension_ui_request","id":"invalid-fixture-id","method":"confirm","title":"Overseer workspace change","message":null}'
                    ;;
                failed_session|broken_session|closed_session)
                    tool_start
                    saved_session
                    if [ "$scenario" = closed_session ]; then exit 1; fi
                    printf '%s\n' '{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"Synthetic provider error"}}' \
                        '{"type":"agent_settled","aborted":false}'
                    ;;
                spoofed_ui)
                    tool_start
                    approval other-call
                    ;;
                *)
                    tool_start
                    approval fixture-call
                    ;;
            esac
            ;;
        *'"type":"extension_ui_response"'*)
            case "$frame" in
                *'"cancelled":true'*) cancelled=true ;;
                *'"confirmed":false'*'"id":"abcdeabc-1234-4123-8123-123456789abc"'*)
                    if [ "$scenario" = duplicate_ui ]; then
                        approval fixture-call
                    else
                        finish
                    fi
                    ;;
                *) exit 1 ;;
            esac
            ;;
        *'"type":"abort"'*)
            [ "$cancelled" = true ] || exit 1
            printf '%s\n' '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Synthetic UI cancellation received"}],"stopReason":"aborted"}}' \
                '{"type":"agent_settled","aborted":true}'
            ;;
        *'"type":"get_session_stats"'*)
            saved_session
            printf '%s\n' '{"type":"response","command":"get_session_stats","id":"get_session_stats","success":true,"data":{"sessionId":"12345678-1234-4123-8123-123456789abc","sessionFile":"fixture.jsonl","contextUsage":{"tokens":112,"contextWindow":8192}}}'
            ;;
    esac
done
