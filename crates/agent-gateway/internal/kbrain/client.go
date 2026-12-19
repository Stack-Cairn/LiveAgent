package kbrain

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const protocolVersion = "kbrain.agent.v1"

// Client is the small HTTP/SSE boundary used by Gateway remote targets. The
// provider wire format remains behind K-brain; Gateway only sees canonical
// sessions, runs, and events.
type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
	// EphemeralPort says that whoever starts this loopback K-brain lets it pick
	// a new port every time: the port is then no part of its identity.
	EphemeralPort bool

	handshakeMu  sync.Mutex
	handshake    Health
	handshakeErr error
	// handshakeGen increments on every observed contract violation; a probe
	// started before the newest violation may not repopulate the cache.
	handshakeGen   uint64
	handshakeURL   string
	handshakeToken string
	handshakeAt    time.Time
}

type ModelRef struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

type Session struct {
	ID                string    `json:"id"`
	Title             string    `json:"title"`
	CWD               string    `json:"cwd"`
	Model             ModelRef  `json:"model"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
	MessageCount      int32     `json:"message_count"`
	Pinned            bool      `json:"pinned"`
	Shared            bool      `json:"shared"`
	Archived          bool      `json:"archived,omitempty"`
	Messages          []Message `json:"messages,omitempty"`
	TotalMessageCount int32     `json:"total_message_count,omitempty"`
	// Child-session relation (K-brain child_sessions capability). Top-level
	// sessions omit all three; depth 0 is the top level.
	ParentSessionID string `json:"parent_session_id,omitempty"`
	Origin          string `json:"origin,omitempty"`
	Depth           int32  `json:"depth,omitempty"`
	// Child reports the model has not seen yet and whether they wait for the
	// user's next run (K-brain child_reports capability).
	PendingChildReports []ChildReportRef `json:"pending_child_reports,omitempty"`
	ChildReportsHeld    bool             `json:"child_reports_held,omitempty"`
	// Role is the role the session was created with, without its prompt
	// (K-brain session_roles capability). It never changes.
	Role *SessionRole `json:"role,omitempty"`
}

// SessionRole is a session's role snapshot as summaries carry it. Access is
// "readonly" for a read-only role; any other non-empty value is read as
// read-only too (roleJSON).
type SessionRole struct {
	ID     string      `json:"id"`
	Name   string      `json:"name"`
	Avatar *RoleAvatar `json:"avatar,omitempty"`
	Access string      `json:"access,omitempty"`
}

// RoleAvatar is a role's glyph and preset color name, and the Kubai Icons name
// of its icon when it has one (capability role_avatar_icons). The glyph stays
// the fallback for clients that cannot show the icon.
type RoleAvatar struct {
	Glyph string `json:"glyph"`
	Color string `json:"color"`
	Icon  string `json:"icon,omitempty"`
}

// roleAvatarIconsCapability: a role's avatar may carry an icon name.
const roleAvatarIconsCapability = "role_avatar_icons"

// validRoleAvatarIcon reports whether name has the shape K-brain accepts for an
// avatar icon: lowercase letters and digits in words joined by "-", at most 64
// characters.
func validRoleAvatarIcon(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for _, word := range strings.Split(name, "-") {
		if word == "" {
			return false
		}
		for _, r := range word {
			if (r < 'a' || r > 'z') && (r < '0' || r > '9') {
				return false
			}
		}
	}
	return true
}

// ChildReportRef names one child-session report: the child's session id, its
// title and how its run ended ("completed", "failed", "cancelled").
type ChildReportRef struct {
	SessionID string `json:"session_id"`
	Title     string `json:"title"`
	State     string `json:"state"`
}

type SessionPage struct {
	Sessions   []Session `json:"sessions"`
	TotalCount int32     `json:"total_count"`
}

type HistorySearchMatch struct {
	Source         string   `json:"source"`
	ConversationID string   `json:"conversationId"`
	Title          string   `json:"title"`
	CWD            string   `json:"cwd,omitempty"`
	SegmentIndex   int32    `json:"segmentIndex"`
	SegmentID      string   `json:"segmentId"`
	MessageIndex   *int32   `json:"messageIndex,omitempty"`
	MessageID      string   `json:"messageId,omitempty"`
	Role           string   `json:"role,omitempty"`
	Snippet        string   `json:"snippet"`
	Score          float64  `json:"score"`
	RawScore       *float64 `json:"rawScore,omitempty"`
	UpdatedAt      int64    `json:"updatedAt"`
}

type HistorySearchResponse struct {
	Matches   []HistorySearchMatch `json:"matches"`
	Truncated bool                 `json:"truncated,omitempty"`
}

func (p *SessionPage) UnmarshalJSON(data []byte) error {
	var list []Session
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		if err := json.Unmarshal(data, &list); err != nil {
			return err
		}
		p.Sessions, p.TotalCount = list, int32(len(list))
		return nil
	}
	type sessionPage SessionPage
	var decoded sessionPage
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*p = SessionPage(decoded)
	if p.TotalCount == 0 {
		p.TotalCount = int32(len(p.Sessions))
	}
	return nil
}

type HistoryResponse struct {
	Session           Session `json:"session"`
	Revision          string  `json:"revision"`
	OldestOffset      int32   `json:"oldest_offset"`
	MessageOffsets    []int32 `json:"message_offsets"`
	TotalMessageCount int32   `json:"total_message_count"`
	HasMoreBefore     bool    `json:"has_more_before"`
}

type Message struct {
	ID           string            `json:"id,omitempty"`
	Role         string            `json:"role"`
	Content      []ContentBlock    `json:"content,omitempty"`
	ToolCalls    []ToolCall        `json:"tool_calls,omitempty"`
	ToolCallID   string            `json:"tool_call_id,omitempty"`
	Name         string            `json:"name,omitempty"`
	Provider     string            `json:"provider,omitempty"`
	Model        string            `json:"model,omitempty"`
	Usage        *Usage            `json:"usage,omitempty"`
	HostedSearch []json.RawMessage `json:"hosted_search,omitempty"`
	StopReason   string            `json:"stop_reason,omitempty"`
	CreatedAt    time.Time         `json:"created_at,omitempty"`
	// Error is why a reply that streamed part of its text stopped (stop_reason
	// "error"); ErrorDetail classifies a failure; CancelReason says why a run
	// was cancelled ("shutdown" when the backend restarted).
	Error        string       `json:"error,omitempty"`
	ErrorDetail  *ErrorDetail `json:"error_detail,omitempty"`
	CancelReason string       `json:"cancel_reason,omitempty"`
	// Origin is "background" on a user-role notice K-brain delivered on its own
	// (a wait result, a process exit, a background task report).
	Origin   string `json:"origin,omitempty"`
	Authored bool   `json:"authored,omitempty"`
	// ChildReports names the child sessions a background message reports on.
	ChildReports []ChildReportRef `json:"child_reports,omitempty"`
}

// ErrorDetail classifies a failed run: kind is a stable code (invalid_api_key,
// rate_limited, context_limit, ...) and the upstream fields are optional.
type ErrorDetail struct {
	Kind            string `json:"kind"`
	UpstreamStatus  int    `json:"upstream_status,omitempty"`
	ProviderMessage string `json:"provider_message,omitempty"`
}

// OriginBackground marks a user-role message the user did not write.
const OriginBackground = "background"

// OriginDelegated marks the task a parent conversation handed to a child session.
const OriginDelegated = "delegated"

type ContentBlock struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	ImageURL string `json:"image_url,omitempty"`
	FileURL  string `json:"file_url,omitempty"`
	Filename string `json:"filename,omitempty"`
	MIMEType string `json:"mime_type,omitempty"`
}

type ToolCall struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
	// ExitCode, TimedOut and DurationMs describe how the call ran (history only;
	// a shell tool's exit status, 0 included). Display only.
	ExitCode   *int  `json:"exit_code,omitempty"`
	TimedOut   bool  `json:"timed_out,omitempty"`
	DurationMs int64 `json:"duration_ms,omitempty"`
	// QuestionAnswers are the answers recorded on a question or AskUserQuestion
	// call (Stack-Cairn/K-brain#168), as in question.resolved. Display only.
	QuestionAnswers []QuestionAnswer `json:"question_answers,omitempty"`
	// Elicitations are the MCP forms the call asked the user to fill in
	// (Stack-Cairn/K-brain#174), sensitive values removed. Display only.
	Elicitations []json.RawMessage `json:"elicitations,omitempty"`
}

// QuestionAnswer is one answer to question.requested, as K-brain records it.
// SelectedLabels (capability question_selected_labels) are the options picked;
// with them, SelectedLabel is the user's own text and only set with Custom.
// Old-style answers have no SelectedLabels: SelectedLabel is the typed text
// when Custom, otherwise the option picked.
type QuestionAnswer struct {
	QuestionID     string   `json:"question_id"`
	Prompt         string   `json:"prompt,omitempty"`
	SelectedLabel  string   `json:"selected_label,omitempty"`
	SelectedLabels []string `json:"selected_labels,omitempty"`
	Custom         bool     `json:"custom,omitempty"`
}

type Usage struct {
	InputTokens      int32 `json:"input_tokens,omitempty"`
	OutputTokens     int32 `json:"output_tokens,omitempty"`
	CachedTokens     int32 `json:"cached_tokens,omitempty"`
	CacheWriteTokens int32 `json:"cache_write_tokens,omitempty"`
}

type RunOptions struct {
	Reasoning      string `json:"reasoning,omitempty"`
	Mode           string `json:"mode,omitempty"`
	Search         string `json:"search,omitempty"`
	ApprovalPolicy string `json:"approval_policy,omitempty"`
	PermissionMode string `json:"permission_mode,omitempty"`
	// ReviewScope is set by StartRun from capability ai_review_per_run; callers leave it empty.
	ReviewScope     string          `json:"review_scope,omitempty"`
	WorkspaceRoots  []WorkspaceRoot `json:"workspace_roots,omitempty"`
	Tools           *ToolSelection  `json:"tools,omitempty"`
	PlanModeEnabled bool            `json:"plan_mode_enabled,omitempty"`
	// MCPElicitation is set by withMCPElicitation from capability mcp_elicitation;
	// callers leave it false.
	MCPElicitation bool     `json:"mcp_elicitation,omitempty"`
	MCPServerIDs   []string `json:"mcp_server_ids,omitempty"`
	// Sandbox confines the run's commands with the backend's OS sandbox
	// (capability run_sandbox). Runs asking for it are refused, never started
	// unconfined, when the backend cannot enforce it.
	Sandbox *RunSandbox `json:"sandbox,omitempty"`
}

type RunSandbox struct {
	Mode    string `json:"mode"`
	Network bool   `json:"network"`
}

type WorkspaceRoot struct {
	Path   string `json:"path"`
	Access string `json:"access"`
}

type ToolSelection struct {
	Policies map[string]string `json:"policies,omitempty"`
	Enabled  []string          `json:"enabled,omitempty"`
	Disabled []string          `json:"disabled,omitempty"`
}

type PromptRequest struct {
	ConversationID  string `json:"conversation_id"`
	ClientRequestID string `json:"client_request_id"`
	Prompt          string `json:"prompt,omitempty"`
	// Content follows Prompt in the user message: attachments as canonical blocks.
	Content []ContentBlock `json:"content,omitempty"`
	// TurnID names the user message, so checkpoints and rewind find the turn.
	TurnID string `json:"turn_id,omitempty"`
	// HookPolicy "backend" runs the session hooks in K-brain; HookScopeID groups
	// the hook state of one Gateway conversation.
	HookPolicy  string `json:"hook_policy,omitempty"`
	HookScopeID string `json:"hook_scope_id,omitempty"`
	// PromptCommand 表示 Prompt 是 "/name args" 提示词指令，由 K-brain 展开，历史保留原文。
	PromptCommand bool        `json:"prompt_command,omitempty"`
	Model         *ModelRef   `json:"model,omitempty"`
	Options       *RunOptions `json:"options,omitempty"`
	// RoleID is the role a new conversation's session is created with (WebUI
	// ChatRequest.role_id). It belongs to session creation, not to the run, so
	// it is never sent with the run or stored with a queued run.
	RoleID string `json:"-"`
}

type RunAccepted struct {
	Version        string `json:"version"`
	ConversationID string `json:"conversation_id"`
	RunID          string `json:"run_id"`
	AcceptedSeq    int64  `json:"accepted_seq"`
}

type Event struct {
	Version        string          `json:"version"`
	Seq            int64           `json:"seq"`
	ConversationID string          `json:"conversation_id"`
	RunID          string          `json:"run_id"`
	ParentRunID    string          `json:"parent_run_id,omitempty"`
	Type           string          `json:"type"`
	CreatedAt      time.Time       `json:"created_at"`
	Payload        json.RawMessage `json:"payload,omitempty"`
}

func New(baseURL, token string, httpClient *http.Client) (*Client, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return nil, errors.New("kbrain base URL is required")
	}
	if httpClient == nil {
		httpClient = &http.Client{}
	}
	return &Client{BaseURL: baseURL, Token: strings.TrimSpace(token), HTTP: httpClient}, nil
}

// isBackend reports whether a stored base URL names this client's K-brain.
func (c *Client) isBackend(stored string) bool {
	if stored == c.BaseURL {
		return true
	}
	if !c.EphemeralPort {
		return false
	}
	before, beforeErr := url.Parse(stored)
	now, nowErr := url.Parse(c.BaseURL)
	if beforeErr != nil || nowErr != nil {
		return false
	}
	ip := net.ParseIP(now.Hostname())
	return ip != nil && ip.IsLoopback() &&
		before.Scheme == now.Scheme && before.Hostname() == now.Hostname() && before.Path == now.Path
}

func (c *Client) request(ctx context.Context, method, path string, input any, output any) (*http.Response, error) {
	return c.requestLimited(ctx, method, path, input, output, 0, 0)
}

// requestLimited applies byte limits only to callers that opt in, such as the
// filesystem relay where JSON escaping can expand a bounded text save sixfold.
func (c *Client) requestLimited(ctx context.Context, method, path string, input any, output any, maxSend, maxRead int64) (*http.Response, error) {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return nil, err
		}
		if maxSend > 0 && int64(len(data)) > maxSend {
			return nil, errors.New("kbrain request exceeds size limit")
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, body)
	if err != nil {
		return nil, err
	}
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	if output != nil {
		defer func() { _ = resp.Body.Close() }()
		if maxRead > 0 {
			data, err := io.ReadAll(io.LimitReader(resp.Body, maxRead+1))
			if err != nil {
				return resp, err
			}
			if int64(len(data)) > maxRead {
				return resp, errors.New("kbrain response exceeds size limit")
			}
			if err := json.Unmarshal(data, output); err != nil {
				return resp, err
			}
		} else if err := json.NewDecoder(resp.Body).Decode(output); err != nil {
			return resp, err
		}
	}
	return resp, nil
}

func (c *Client) ListSessions(ctx context.Context, page, pageSize int, cwd string, cwdEmpty, shared bool) (SessionPage, error) {
	query := url.Values{}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 50
	}
	query.Set("page", strconv.Itoa(page))
	query.Set("page_size", strconv.Itoa(pageSize))
	if cwd != "" {
		query.Set("cwd", cwd)
	}
	if cwdEmpty {
		query.Set("cwd_empty", "true")
	}
	if shared {
		query.Set("shared", "true")
	}
	var out SessionPage
	resp, err := c.request(ctx, http.MethodGet, "/v1/sessions?"+query.Encode(), nil, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain list sessions: %s", resp.Status)
	}
	if out.TotalCount == 0 {
		out.TotalCount = int32(len(out.Sessions))
	}
	return out, nil
}

// ListArchivedSessions lists only archived sessions (capability session_archive).
func (c *Client) ListArchivedSessions(ctx context.Context, page, pageSize int) (SessionPage, error) {
	query := url.Values{}
	query.Set("page", strconv.Itoa(max(page, 1)))
	if pageSize < 1 {
		pageSize = 50
	}
	query.Set("page_size", strconv.Itoa(pageSize))
	query.Set("archived", "only")
	var out SessionPage
	resp, err := c.request(ctx, http.MethodGet, "/v1/sessions?"+query.Encode(), nil, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain list archived sessions: %s", resp.Status)
	}
	if out.TotalCount == 0 {
		out.TotalCount = int32(len(out.Sessions))
	}
	return out, nil
}

func (c *Client) SearchHistory(ctx context.Context, query string, limit int) (HistorySearchResponse, error) {
	var out HistorySearchResponse
	resp, err := c.request(ctx, http.MethodPost, "/v1/history/search", map[string]any{"query": strings.TrimSpace(query), "limit": limit}, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain history search: %s", resp.Status)
	}
	return out, nil
}

func (c *Client) UpdateSession(ctx context.Context, sessionID string, input map[string]any) (Session, error) {
	var out Session
	resp, err := c.request(ctx, http.MethodPatch, "/v1/sessions/"+url.PathEscape(sessionID), input, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain update session: %s", resp.Status)
	}
	return out, nil
}

func (c *Client) DeleteSession(ctx context.Context, sessionID string) error {
	resp, err := c.request(ctx, http.MethodDelete, "/v1/sessions/"+url.PathEscape(sessionID), nil, nil)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("kbrain delete session: %s", resp.Status)
	}
	return nil
}

func (c *Client) GetSession(ctx context.Context, sessionID string) (Session, error) {
	var out Session
	resp, err := c.request(ctx, http.MethodGet, "/v1/sessions/"+url.PathEscape(sessionID), nil, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain get session: %s", resp.Status)
	}
	return out, nil
}

func (c *Client) GetHistory(ctx context.Context, sessionID string, maxMessages int, beforeOffset *int32) (HistoryResponse, error) {
	return c.getHistoryPage(ctx, sessionID, maxMessages, beforeOffset, "")
}

func (c *Client) getHistoryPage(ctx context.Context, sessionID string, maxMessages int, beforeOffset *int32, revision string) (HistoryResponse, error) {
	query := url.Values{}
	if maxMessages < 1 {
		maxMessages = 360
	}
	query.Set("max_messages", strconv.Itoa(maxMessages))
	query.Set("include_active", "false")
	if revision != "" {
		query.Set("expected_revision", revision)
	}
	if beforeOffset != nil {
		query.Set("before_offset", strconv.Itoa(int(*beforeOffset)))
	}
	var out HistoryResponse
	path := "/v1/sessions/" + url.PathEscape(sessionID) + "/history?" + query.Encode()
	resp, err := c.request(ctx, http.MethodGet, path, nil, &out)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("kbrain get history: %s", resp.Status)
	}
	return out, nil
}

func (c *Client) CreateSession(ctx context.Context, cwd string, model ModelRef) (string, error) {
	return c.CreateSessionWithRole(ctx, cwd, model, "")
}

// sessionRoleUnavailableCode is the error code of a turn refused because its
// picked role cannot be used; the WebUI and the desktop use the same code.
const sessionRoleUnavailableCode = "session_role_unavailable"

// errSessionRoleUnavailable: the picked role cannot be used (the backend has no
// roles, or K-brain refused the role). The turn fails; a session is never
// created without the role the user picked.
var errSessionRoleUnavailable = errors.New(sessionRoleUnavailableCode)

// requireSessionRoles fails when a role is picked and the backend does not
// report session_roles.
func (c *Client) requireSessionRoles(ctx context.Context, roleID string) error {
	if strings.TrimSpace(roleID) == "" {
		return nil
	}
	health, err := c.verifiedHealth(ctx, handshakeCapabilityMaxAge)
	if err != nil {
		return err
	}
	if !health.FrozenCapability("session_roles") {
		return fmt.Errorf("%w: the role %q was picked, but the backend has no session roles; remove the role to send without it", errSessionRoleUnavailable, strings.TrimSpace(roleID))
	}
	return nil
}

// CreateSessionWithRole creates a session with the role from /v1/roles (K-brain
// session_roles); a role with a model replaces model. The session must carry
// the role back; one created without it is deleted again.
func (c *Client) CreateSessionWithRole(ctx context.Context, cwd string, model ModelRef, roleID string) (string, error) {
	var out struct {
		ID    string       `json:"id"`
		Role  *SessionRole `json:"role,omitempty"`
		Error string       `json:"error,omitempty"`
	}
	body := map[string]any{"cwd": cwd, "model": model}
	roleID = strings.TrimSpace(roleID)
	if roleID != "" {
		body["role_id"] = roleID
	}
	resp, err := c.request(ctx, http.MethodPost, "/v1/sessions", body, &out)
	if err != nil {
		return "", err
	}
	if resp.StatusCode == http.StatusBadRequest && roleID != "" &&
		(strings.Contains(out.Error, "role_id") || strings.Contains(out.Error, strconv.Quote(roleID))) {
		return "", fmt.Errorf("%w: K-brain refused the role %q: %s", errSessionRoleUnavailable, roleID, out.Error)
	}
	if resp.StatusCode != http.StatusCreated {
		return "", fmt.Errorf("kbrain create session: %s", resp.Status)
	}
	if strings.TrimSpace(out.ID) == "" {
		return "", errors.New("kbrain create session returned no id")
	}
	if roleID != "" && (out.Role == nil || out.Role.ID != roleID) {
		if err := c.DeleteSession(ctx, out.ID); err != nil {
			// Never mapped to the conversation; say it is left behind.
			return "", fmt.Errorf("kbrain did not create the session with role %q, and deleting session %s failed: %v", roleID, out.ID, err)
		}
		return "", fmt.Errorf("kbrain did not create the session with role %q", roleID)
	}
	return out.ID, nil
}

// withReviewScope copies the run options with review_scope "per_run" on backends with
// capability ai_review_per_run, so the permission mode alone decides AI review. Older
// backends reject unknown run options, so the (capability-fresh) handshake must prove it.
// Every path that submits a run (StartRun, the backend queue) goes through it.
func (c *Client) withReviewScope(ctx context.Context, in PromptRequest) PromptRequest {
	if in.Options == nil {
		return in
	}
	health, err := c.verifiedHealth(ctx, handshakeCapabilityMaxAge)
	if err != nil || !health.FrozenCapability("ai_review_per_run") {
		return in
	}
	options := *in.Options
	options.ReviewScope = "per_run"
	in.Options = &options
	return in
}

func (c *Client) StartRun(ctx context.Context, sessionID string, in PromptRequest) (RunAccepted, int, error) {
	var out RunAccepted
	// Every run needs a valid handshake: a backend that contradicts
	// kbrain.agent.v1 must not accept work in any permission mode.
	if err := c.requireRunOptions(ctx, in.Options); err != nil {
		return out, 0, err
	}
	in = c.withReviewScope(ctx, in)
	in = c.withMCPElicitation(ctx, in)
	resp, err := c.request(ctx, http.MethodPost, "/v1/sessions/"+sessionID+"/runs", in, &out)
	if err != nil {
		return out, 0, err
	}
	if resp.StatusCode != http.StatusAccepted && resp.StatusCode != http.StatusOK {
		return out, resp.StatusCode, fmt.Errorf("kbrain start run: %s", resp.Status)
	}
	if out.Version != "" && out.Version != protocolVersion {
		return out, resp.StatusCode, fmt.Errorf("unsupported kbrain protocol %q", out.Version)
	}
	if strings.TrimSpace(out.ConversationID) != "" && out.ConversationID != sessionID {
		return out, resp.StatusCode, fmt.Errorf("kbrain run accepted for unexpected session %q", out.ConversationID)
	}
	if strings.TrimSpace(out.RunID) == "" {
		return out, resp.StatusCode, errors.New("kbrain run accepted without run_id")
	}
	if out.AcceptedSeq < 1 {
		return out, resp.StatusCode, errors.New("kbrain run accepted without accepted_seq")
	}
	return out, resp.StatusCode, nil
}

func (c *Client) GetSettings(ctx context.Context) (json.RawMessage, error) {
	return c.settingsRequest(ctx, http.MethodGet, "/v1/settings", nil)
}

func (c *Client) UpdateSettings(ctx context.Context, args json.RawMessage) (json.RawMessage, error) {
	return c.settingsRequest(ctx, http.MethodPut, "/v1/settings", args)
}

// Discovery applies a draft without persisting it; credential reuse is owned
// by K-brain, which rejects reuse against a changed endpoint.
func (c *Client) DiscoverProviderModels(ctx context.Context, providerID string, input any) (json.RawMessage, error) {
	providerID = strings.TrimSpace(providerID)
	if providerID == "" {
		providerID = "draft"
	}
	return c.settingsRequest(ctx, http.MethodPost, "/v1/settings/providers/"+url.PathEscape(providerID)+"/models", input)
}

// RequestFailure is a K-brain request that failed with a machine-readable
// reason: a failed model discovery answers 502 with errorCode
// (invalid_api_key, not_found, rate_limited, unreachable, upstream_error) and,
// when the provider answered, its HTTP status and a short redacted message.
type RequestFailure struct {
	err             error
	Code            string
	UpstreamStatus  int
	UpstreamMessage string
}

func (f *RequestFailure) Error() string { return f.err.Error() }

func (f *RequestFailure) Unwrap() error { return f.err }

func (c *Client) settingsRequest(ctx context.Context, method, path string, input any) (json.RawMessage, error) {
	resp, err := c.request(ctx, method, path, input, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		// K-brain explains a rejected request in {"error": ...}; keep that text,
		// and the reason fields of a failed model discovery.
		var failure struct {
			Error           string `json:"error"`
			ErrorCode       string `json:"errorCode"`
			UpstreamStatus  int    `json:"upstreamStatus"`
			UpstreamMessage string `json:"upstreamMessage"`
		}
		if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&failure) == nil && strings.TrimSpace(failure.Error) != "" {
			err := fmt.Errorf("kbrain settings request: %s: %s", resp.Status, strings.TrimSpace(failure.Error))
			if code := strings.TrimSpace(failure.ErrorCode); code != "" {
				return nil, &RequestFailure{err: err, Code: code, UpstreamStatus: failure.UpstreamStatus, UpstreamMessage: strings.TrimSpace(failure.UpstreamMessage)}
			}
			return nil, err
		}
		return nil, fmt.Errorf("kbrain settings request: %s", resp.Status)
	}
	var out json.RawMessage
	decoder := json.NewDecoder(resp.Body)
	if err := decoder.Decode(&out); err != nil {
		return nil, fmt.Errorf("decode kbrain settings response: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, errors.New("kbrain settings response must contain one JSON value")
	}
	return out, nil
}

func (c *Client) HistorySearch(ctx context.Context, args json.RawMessage) (json.RawMessage, error) {
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage(`{}`)
	}
	var out json.RawMessage
	resp, err := c.request(ctx, http.MethodPost, "/v1/history/search", args, &out)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("kbrain history search: %s", resp.Status)
	}
	if len(out) == 0 {
		return json.RawMessage(`{}`), nil
	}
	return out, nil
}

func (c *Client) MemoryManage(ctx context.Context, command string, args json.RawMessage) (json.RawMessage, error) {
	command = strings.TrimSpace(command)
	if command == "" {
		return nil, errors.New("memory command is required")
	}
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage(`{}`)
	}
	input := struct {
		Command string          `json:"command"`
		Args    json.RawMessage `json:"args"`
	}{Command: command, Args: args}
	var out json.RawMessage
	resp, err := c.request(ctx, http.MethodPost, "/v1/memory/manage", input, &out)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("kbrain memory manage: %s", resp.Status)
	}
	if len(out) == 0 {
		return json.RawMessage(`null`), nil
	}
	return out, nil
}

func (c *Client) CancelRun(ctx context.Context, sessionID, runID string) error {
	resp, err := c.request(ctx, http.MethodPost, "/v1/sessions/"+sessionID+"/runs/"+runID+"/cancel", map[string]any{}, nil)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("kbrain cancel run: %s", resp.Status)
	}
	return nil
}

// CronManage exposes the shipped backend cron API through one Gateway action
// boundary. The K-brain backend remains the owner of task and run state.
// cronOpsAdvanceWork reports whether a cron_apply payload can add or re-enable
// scheduled work. Only delete, reorder and `{"enabled": false}` updates are
// work-reducing; anything else, including payloads it cannot read, fails closed.
func cronOpsAdvanceWork(input any) bool {
	body, ok := input.(map[string]any)
	if !ok {
		return true
	}
	ops, ok := body["ops"].([]any)
	if !ok {
		return true
	}
	for _, raw := range ops {
		op, ok := raw.(map[string]any)
		if !ok {
			return true
		}
		switch op["op"] {
		case "delete", "reorder":
			continue
		case "update":
			patch, ok := op["patch"].(map[string]any)
			if ok && len(patch) == 1 && patch["enabled"] == false {
				continue
			}
		}
		return true
	}
	return false
}

func (c *Client) CronManage(ctx context.Context, action, taskID, taskJSON string) (json.RawMessage, error) {
	action = strings.TrimSpace(action)
	taskID = strings.TrimSpace(taskID)
	var input any
	if strings.TrimSpace(taskJSON) != "" {
		if err := json.Unmarshal([]byte(taskJSON), &input); err != nil {
			return nil, fmt.Errorf("invalid cron payload: %w", err)
		}
	}
	// Starting or scheduling agent work needs a valid handshake; reads, cancels,
	// clears and changes that only remove or disable tasks stay available on a
	// broken backend so users can still stop scheduled work.
	if action == "run_now" || action == "cron_apply" && cronOpsAdvanceWork(input) {
		if err := c.requireHandshake(ctx, ""); err != nil {
			return nil, err
		}
	}
	var method, path string
	var body any
	switch action {
	case "snapshot":
		cron, err := c.cronRequest(ctx, http.MethodGet, "/v1/cron", nil)
		if err != nil {
			return nil, err
		}
		hooks, err := c.cronRequest(ctx, http.MethodGet, "/v1/hooks", nil)
		if err != nil {
			return nil, err
		}
		return json.Marshal(map[string]json.RawMessage{"cron": cron, "hooks": hooks})
	case "occurrences":
		return c.cronRequest(ctx, http.MethodPost, "/v1/planning", map[string]any{"action": "cron.occurrences", "input": input})
	case "cron_apply":
		method, path, body = http.MethodPut, "/v1/cron", input
	case "hooks_apply":
		method, path, body = http.MethodPut, "/v1/hooks", input
	case "list_runs":
		if taskID == "" {
			return nil, errors.New("cron list_runs requires task_id")
		}
		limit := 100
		if obj, ok := input.(map[string]any); ok {
			if value, ok := obj["limit"].(float64); ok && value > 0 {
				limit = int(value)
			}
		}
		path = "/v1/cron/" + url.PathEscape(taskID) + "/runs?limit=" + strconv.Itoa(limit)
		method = http.MethodGet
	case "clear_runs":
		if taskID == "" {
			return nil, errors.New("cron clear_runs requires task_id")
		}
		method, path = http.MethodDelete, "/v1/cron/"+url.PathEscape(taskID)+"/runs"
	case "run_now":
		if taskID == "" {
			return nil, errors.New("cron run_now requires task_id")
		}
		method, path = http.MethodPost, "/v1/cron/"+url.PathEscape(taskID)+"/run-now"
	case "cancel_run":
		if taskID == "" {
			return nil, errors.New("cron cancel_run requires task_id")
		}
		method, path = http.MethodPost, "/v1/cron/"+url.PathEscape(taskID)+"/cancel"
		if obj, ok := input.(map[string]any); ok {
			if executionID, ok := obj["executionId"].(string); ok && strings.TrimSpace(executionID) != "" {
				path = "/v1/cron/" + url.PathEscape(taskID) + "/runs/" + url.PathEscape(executionID) + "/cancel"
			}
		}
	case "validate":
		method, path, body = http.MethodPost, "/v1/cron/validate", input
	default:
		return nil, fmt.Errorf("unsupported cron action %q", action)
	}
	return c.cronRequest(ctx, method, path, body)
}

func (c *Client) cronRequest(ctx context.Context, method, path string, input any) (json.RawMessage, error) {
	var raw json.RawMessage
	resp, err := c.request(ctx, method, path, input, &raw)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		message := strings.TrimSpace(string(raw))
		if message == "" {
			message = resp.Status
		}
		return nil, fmt.Errorf("kbrain cron request: %s", message)
	}
	return raw, nil
}

// Events consumes the canonical SSE journal from afterSeq. The callback runs
// in order and the response remains open until a terminal event is observed or
// the caller cancels the context.
func (c *Client) Events(ctx context.Context, sessionID string, afterSeq int64, onEvent func(Event) error) error {
	return c.events(ctx, sessionID, afterSeq, "", onEvent)
}

// EventsForRun keeps a session SSE subscription open across terminal events
// belonging to other runs in the same session. K-brain sessions may publish
// subagent/background lifecycle events on the shared journal.
func (c *Client) EventsForRun(ctx context.Context, sessionID string, afterSeq int64, runID string, onEvent func(Event) error) error {
	return c.events(ctx, sessionID, afterSeq, strings.TrimSpace(runID), onEvent)
}

func (c *Client) events(ctx context.Context, sessionID string, afterSeq int64, targetRunID string, onEvent func(Event) error) error {
	path := "/v1/sessions/" + url.PathEscape(sessionID) + "/events?after_seq=" + url.QueryEscape(strconv.FormatInt(afterSeq, 10))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("kbrain events: %s", resp.Status)
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 4096), 8<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var event Event
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
			return err
		}
		if event.Version != "" && event.Version != protocolVersion {
			return fmt.Errorf("unsupported kbrain event protocol %q", event.Version)
		}
		if err := onEvent(event); err != nil {
			return err
		}
		if (targetRunID == "" || event.RunID == targetRunID) && (event.Type == "run.completed" || event.Type == "run.failed" || event.Type == "run.cancelled") {
			return nil
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return io.EOF
}
