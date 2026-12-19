package kbrain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

// A probe answer is a handful of steps; the log tails are capped by K-brain at
// 3 MiB of text, which JSON escaping can roughly double.
const (
	providerProbeMaxAnswer   = 1 << 20
	diagnosticsLogsMaxAnswer = 16 << 20
)

// ProviderProbe serves "Test connection" in provider settings for a direct
// K-brain target: K-brain runs the DNS, connect, TLS, models and chat steps over
// the same route a chat request takes and the answer is returned as is. A
// backend without capabilities.provider_probe answers unsupported instead of an
// error, so the button can explain itself. check_only asks only that question.
func (r *Relay) ProviderProbe(ctx context.Context, request *gatewayv2.ProviderProbeRequest) (*gatewayv2.ProviderProbeResponse, error) {
	if request == nil {
		return nil, errors.New("provider probe request is required")
	}
	supported, err := r.diagnosticsCapability(ctx, "provider_probe")
	if err != nil {
		return nil, err
	}
	if !supported {
		return &gatewayv2.ProviderProbeResponse{Unsupported: true}, nil
	}
	if request.GetCheckOnly() {
		return &gatewayv2.ProviderProbeResponse{}, nil
	}
	providerID := strings.TrimSpace(request.GetProviderId())
	if providerID == "" {
		providerID = "draft"
	}
	input := map[string]any{
		"providerId":     providerID,
		"type":           strings.TrimSpace(request.GetProviderType()),
		"baseUrl":        strings.TrimSpace(request.GetBaseUrl()),
		"apiKey":         strings.TrimSpace(request.GetApiKey()),
		"useSystemProxy": request.GetUseSystemProxy(),
		"modelsUrl":      strings.TrimSpace(request.GetModelsUrl()),
		"requestFormat":  strings.TrimSpace(request.GetRequestFormat()),
	}
	if request.IsFullUrl != nil {
		input["isFullUrl"] = request.GetIsFullUrl()
	}
	if headers := request.GetCustomHeaders(); headers != nil {
		items := make([]map[string]string, 0, len(headers.GetHeaders()))
		for _, header := range headers.GetHeaders() {
			items = append(items, map[string]string{"key": header.GetName(), "value": header.GetValue()})
		}
		input["customHeaders"] = items
	}
	if model := strings.TrimSpace(request.GetModel()); model != "" {
		input["model"] = model
	}
	data, found, err := r.diagnosticsRequest(ctx, http.MethodPost, "/v1/settings/providers/"+url.PathEscape(providerID)+"/probe", input, providerProbeMaxAnswer, "provider probe", false)
	if err != nil {
		return nil, err
	}
	if !found {
		return &gatewayv2.ProviderProbeResponse{Unsupported: true}, nil
	}
	return &gatewayv2.ProviderProbeResponse{ProbeJson: string(data)}, nil
}

// DiagnosticsLogs serves the WebUI's diagnostics export for a direct K-brain
// target: the log tails K-brain already redacted in-process, returned as is. A
// backend without capabilities.diagnostics_logs answers unsupported, and so does
// one the Gateway reaches off loopback: K-brain serves its logs to loopback
// clients only (403), which no retry changes.
func (r *Relay) DiagnosticsLogs(ctx context.Context, request *gatewayv2.DiagnosticsLogsRequest) (*gatewayv2.DiagnosticsLogsResponse, error) {
	if request == nil {
		return nil, errors.New("diagnostics logs request is required")
	}
	supported, err := r.diagnosticsCapability(ctx, "diagnostics_logs")
	if err != nil {
		return nil, err
	}
	if !supported {
		return &gatewayv2.DiagnosticsLogsResponse{Unsupported: true}, nil
	}
	data, found, err := r.diagnosticsRequest(ctx, http.MethodGet, "/v1/diagnostics/logs", nil, diagnosticsLogsMaxAnswer, "diagnostics logs", true)
	if err != nil {
		return nil, err
	}
	if !found {
		return &gatewayv2.DiagnosticsLogsResponse{Unsupported: true}, nil
	}
	return &gatewayv2.DiagnosticsLogsResponse{LogsJson: string(data)}, nil
}

// diagnosticsCapability reports whether the backend declares the capability. A
// relay without /v1/health is an older backend, not a failure.
func (r *Relay) diagnosticsCapability(ctx context.Context, name string) (bool, error) {
	health, err := r.client.verifiedHealth(ctx, handshakeCapabilityMaxAge)
	if errors.Is(err, errHealthUnavailable) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return health.CapabilityAtLeast(name, 1), nil
}

// routeNotFound is the text K-brain answers an unknown route with.
const routeNotFound = "route not found"

// diagnosticsRequest returns the JSON object K-brain answered. found is false
// when the route is gone (the handshake was cached before a downgrade): a 404
// with no reason or K-brain's "route not found". A 404 that names something
// else ("provider not found") is a rejected request like any other failure and
// keeps K-brain's {"error": ...} text. forbiddenIsMissing also reads a 403 as
// not found, for routes K-brain serves to loopback clients only.
func (r *Relay) diagnosticsRequest(ctx context.Context, method, path string, input any, maxAnswer int64, label string, forbiddenIsMissing bool) (data []byte, found bool, err error) {
	resp, err := r.client.request(ctx, method, path, input, nil)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = resp.Body.Close() }()
	data, err = io.ReadAll(io.LimitReader(resp.Body, maxAnswer+1))
	if err != nil {
		return nil, false, err
	}
	if int64(len(data)) > maxAnswer {
		return nil, false, fmt.Errorf("kbrain %s response is too large", label)
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		var failure struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(data, &failure)
		reason := strings.TrimSpace(failure.Error)
		if resp.StatusCode == http.StatusNotFound && (reason == "" || reason == routeNotFound) {
			return nil, false, nil
		}
		if resp.StatusCode == http.StatusForbidden && forbiddenIsMissing {
			return nil, false, nil
		}
		if reason != "" {
			return nil, false, errors.New(reason)
		}
		return nil, false, fmt.Errorf("kbrain %s request: %s", label, resp.Status)
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(data, &object); err != nil || object == nil {
		return nil, false, fmt.Errorf("kbrain %s response is not a JSON object", label)
	}
	return data, true, nil
}
