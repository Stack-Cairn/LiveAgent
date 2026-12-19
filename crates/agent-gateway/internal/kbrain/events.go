package kbrain

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	v2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

// ToChatEvent translates one canonical K-brain event into the legacy Gateway
// event vocabulary. Provider-specific response/chat-message fields never cross
// this boundary.
func ToChatEvent(event Event) (*v2.ChatEvent, *v2.ChatControlEvent, error) {
	return toChatEvent(event, nil)
}

// toChatEvent is ToChatEvent with the recorded arguments of a tool call, which
// the question tool's plain-text result is read against.
func toChatEvent(event Event, callArgs func(id string) map[string]any) (*v2.ChatEvent, *v2.ChatControlEvent, error) {
	payload := map[string]any{}
	if len(event.Payload) != 0 && string(event.Payload) != "null" {
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return nil, nil, fmt.Errorf("decode kbrain event payload: %w", err)
		}
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, err
	}
	base := &v2.ChatEvent{ConversationId: event.ConversationID, Data: string(data)}
	switch strings.TrimSpace(event.Type) {
	case "run.accepted":
		return nil, &v2.ChatControlEvent{RequestId: event.RunID, ConversationId: event.ConversationID, Type: "started"}, nil
	case "user.message.appended":
		base.Type = v2.ChatEvent_USER_MESSAGE
	case "assistant.text.delta":
		base.Type = v2.ChatEvent_TOKEN
	case "assistant.message.created":
		base.Type = v2.ChatEvent_TOKEN
		if usage, ok := payload["usage"].(map[string]any); ok {
			payload["usage"] = liveAgentUsage(usage)
		}
	case "usage.updated":
		// One report per model call; the WebUI anchors its live context ring on it.
		base.Type = v2.ChatEvent_TOKEN
		payload = map[string]any{"text": "", "usage": liveAgentUsage(payload), "usageLive": true}
	case "assistant.thinking.delta":
		base.Type = v2.ChatEvent_THINKING
	case "assistant.sources":
		base.Type = v2.ChatEvent_HOSTED_SEARCH
	case "tool.call":
		base.Type = v2.ChatEvent_TOOL_CALL
		if call, ok := payload["tool_call"].(map[string]any); ok {
			for key, value := range call {
				payload[key] = value
			}
		}
	case "tool.result":
		base.Type = v2.ChatEvent_TOOL_RESULT
		if result, ok := payload["tool_result"].(map[string]any); ok {
			name, _ := result["name"].(string)
			id, _ := result["id"].(string)
			isError := result["failed"] == true || result["cancelled"] == true
			payload["id"], payload["name"] = result["id"], toolResultName(name)
			payload["isError"] = isError
			output, _ := result["output"].(string)
			var args map[string]any
			if callArgs != nil && id != "" {
				args = callArgs(id)
			}
			details := resultDetails(name, output, args, isError, decodeQuestionAnswers(result["question_answers"]))
			var exitCode *int
			if code, ok := result["exit_code"].(float64); ok {
				value := int(code)
				exitCode = &value
			}
			timedOut := result["timed_out"] == true
			duration, _ := result["duration_ms"].(float64)
			details = withRunInfo(name, details, exitCode, timedOut, int64(duration))
			// The raw tool_result is forwarded too, so its copy loses sensitive values as well.
			elicitations := sanitizeElicitationRecords(result["elicitations"])
			if elicitations != nil {
				result["elicitations"] = elicitations
			}
			if details = withElicitationDetails(details, elicitations); details != nil {
				payload["details"] = details
			}
			content := []any{map[string]any{"type": "text", "text": result["output"]}}
			if blocks, ok := result["content"].([]any); ok {
				for _, value := range blocks {
					block, ok := value.(map[string]any)
					if !ok {
						continue
					}
					if block["type"] == "image" {
						mime, _ := block["mime_type"].(string)
						if mime == "" {
							mime = "image/png"
						}
						content = append(content, map[string]any{"type": "image", "data": block["image_url"], "mimeType": mime})
					}
				}
			}
			payload["content"] = content
		}
	case "approval.reviewed":
		base.Type = v2.ChatEvent_TOOL_STATUS
		if object, ok := payloadAsMap(payload); ok {
			if report, ok := object["report"].(map[string]any); ok {
				object["status"] = fmt.Sprintf("AI review [%v]: %v", report["risk"], report["reason"])
			}
		}
	case "tool.status":
		base.Type = v2.ChatEvent_TOOL_STATUS
	case "run.progress":
		base.Type = v2.ChatEvent_TOOL_STATUS
		payload = map[string]any{"status": "kbrain-progress:" + string(data)}
	case "trajectory.retry":
		// A failed model request waits before its next attempt: the turn's status
		// counts down to it. Background tasks report their own retries.
		if taskID, _ := payload["task_id"].(string); taskID != "" {
			return nil, nil, nil
		}
		attempt, _ := payload["attempt"].(float64)
		delay, _ := payload["delay_ms"].(float64)
		progress, err := json.Marshal(map[string]any{
			"stage":         "retrying",
			"retry_attempt": int64(attempt),
			"retry_max":     retryMax(payload, attempt),
			"retry_at_ms":   time.Now().UnixMilli() + int64(max(delay, 0)),
		})
		if err != nil {
			return nil, nil, err
		}
		base.Type = v2.ChatEvent_TOOL_STATUS
		payload = map[string]any{"status": "kbrain-progress:" + string(progress)}
	case "run.completed":
		return nil, &v2.ChatControlEvent{RequestId: event.RunID, ConversationId: event.ConversationID, Type: "completed"}, nil
	case "run.failed":
		message := ""
		var detail *v2.ChatErrorDetail
		if terminal, ok := payloadAsMap(payload); ok {
			message, _ = terminal["error"].(string)
			detail = chatErrorDetail(terminal["error_detail"])
		}
		return nil, &v2.ChatControlEvent{RequestId: event.RunID, ConversationId: event.ConversationID, Type: "failed", Message: message, ErrorDetail: detail}, nil
	case "run.cancelled":
		return nil, &v2.ChatControlEvent{RequestId: event.RunID, ConversationId: event.ConversationID, Type: "cancelled"}, nil
	default:
		return nil, nil, nil
	}
	data, err = json.Marshal(payload)
	if err != nil {
		return nil, nil, err
	}
	base.Data = string(data)
	return base, nil, nil
}

// retryMax is how many retries the turn's status counts to. K-brain's max counts
// every attempt including the first; retries_remaining, when present, is the
// exact number still to come after this one.
func retryMax(payload map[string]any, attempt float64) int64 {
	if remaining, ok := payload["retries_remaining"].(float64); ok && remaining >= 0 {
		return int64(max(attempt, attempt+remaining-1))
	}
	attempts, _ := payload["max"].(float64)
	return int64(max(attempt, attempts-1))
}

func payloadAsMap(payload map[string]any) (map[string]any, bool) { return payload, payload != nil }

// chatErrorDetail reads K-brain's `error_detail` of a failed run. A detail
// without a kind is not a classification and is dropped, like the clients do.
func chatErrorDetail(value any) *v2.ChatErrorDetail {
	object, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	kind, _ := object["kind"].(string)
	kind = strings.TrimSpace(kind)
	if kind == "" {
		return nil
	}
	detail := &v2.ChatErrorDetail{Kind: kind}
	if status, ok := object["upstream_status"].(float64); ok && status > 0 && status < 1000 {
		detail.UpstreamStatus = int32(status)
	}
	if message, ok := object["provider_message"].(string); ok {
		detail.ProviderMessage = strings.TrimSpace(message)
	}
	if stage, ok := object["stage"].(string); ok {
		detail.Stage = strings.TrimSpace(stage)
	}
	return detail
}

// liveAgentUsage maps a K-brain usage report to LiveAgent's usage fields. K-brain's
// input_tokens include cache reads and writes; LiveAgent's input excludes them.
func liveAgentUsage(usage map[string]any) map[string]any {
	count := func(key string) int64 {
		value, _ := usage[key].(float64)
		if value < 0 {
			return 0
		}
		return int64(value)
	}
	input, output := count("input_tokens"), count("output_tokens")
	cacheRead, cacheWrite := count("cached_tokens"), count("cache_write_tokens")
	return map[string]any{
		"input":       max(0, input-cacheRead-cacheWrite),
		"output":      output,
		"cacheRead":   cacheRead,
		"cacheWrite":  cacheWrite,
		"totalTokens": input + output,
	}
}
