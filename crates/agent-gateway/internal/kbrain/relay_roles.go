package kbrain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

// Session roles (K-brain session_roles) on the WebUI's settings channel when the
// Gateway relays straight to K-brain. The snapshot carries K-brain's role table
// in its wire shape and the revision it was read at; an update that carries
// roles replaces the table against the revision the WebUI read, so a stale edit
// is refused (409) instead of overwriting one made elsewhere.

// errRolesChanged starts with the code the WebUI recognizes.
var errRolesChanged = errors.New("roles_changed: the roles were changed elsewhere")

// settingsRoles returns the snapshot's roles and rolesRevision. A backend
// without a role table, or one that cannot answer, reports a null revision,
// which hides roles in the WebUI instead of failing the whole snapshot.
func (r *Relay) settingsRoles(ctx context.Context) (json.RawMessage, json.RawMessage) {
	var table struct {
		Revision uint64          `json:"revision"`
		Roles    json.RawMessage `json:"roles"`
	}
	response, err := r.client.request(ctx, http.MethodGet, "/v1/roles", nil, &table)
	roles := strings.TrimSpace(string(table.Roles))
	if err != nil || response.StatusCode != http.StatusOK || !strings.HasPrefix(roles, "[") || !json.Valid(table.Roles) {
		return json.RawMessage(`[]`), json.RawMessage(`null`)
	}
	return table.Roles, json.RawMessage(strconv.FormatUint(table.Revision, 10))
}

// updateRoles writes the WebUI's role table (wire shape, validated by K-brain)
// with the revision the edit was made on, when the WebUI sent one.
func (r *Relay) updateRoles(ctx context.Context, roles, revision json.RawMessage) error {
	var list []json.RawMessage
	if err := json.Unmarshal(roles, &list); err != nil || list == nil {
		return errors.New("roles must be an array")
	}
	body := map[string]any{"roles": list}
	if text := strings.TrimSpace(string(revision)); text != "" && text != "null" {
		base, err := strconv.ParseUint(text, 10, 64)
		if err != nil {
			return errors.New("rolesRevision must be a non-negative integer")
		}
		body["baseRevision"] = base
	}
	var out json.RawMessage
	response, err := r.client.request(ctx, http.MethodPut, "/v1/roles", body, &out)
	switch {
	case response != nil && response.StatusCode == http.StatusConflict:
		return errRolesChanged
	case err != nil:
		return err
	case response.StatusCode < 200 || response.StatusCode >= 300:
		return fmt.Errorf("kbrain roles: %s: %s", response.Status, strings.TrimSpace(string(out)))
	}
	return nil
}
