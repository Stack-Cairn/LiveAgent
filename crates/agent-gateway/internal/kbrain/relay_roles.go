package kbrain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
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

// settingsRoleAvatarIcons returns the snapshot's roleAvatarIcons: whether
// K-brain stores an icon on a role's avatar (role_avatar_icons). Without it the
// WebUI offers no icons and leaves the field out of its role writes, which such
// a backend would refuse.
func (r *Relay) settingsRoleAvatarIcons(ctx context.Context) json.RawMessage {
	health, err := r.client.verifiedHealth(ctx, handshakeCapabilityMaxAge)
	return json.RawMessage(strconv.FormatBool(err == nil && health.FrozenCapability(roleAvatarIconsCapability)))
}

// maxRoleWritesPerWriter bounds what roleWriteLog remembers of one tab.
const maxRoleWritesPerWriter = 32

// roleWriteLog runs role writes one at a time and remembers, per WebUI tab
// (rolesWriter), the revision each of its writes produced. The relay sends no
// snapshot back after a write, so a tab's next edit may still carry the
// revision its previous write was based on; that base is moved past the tab's
// own writes. A write still refused after that was changed elsewhere.
type roleWriteLog struct {
	mu     sync.Mutex
	writes map[string]map[uint64]uint64
	order  map[string][]uint64
}

func (l *roleWriteLog) latest(writer string, base uint64) uint64 {
	chain := l.writes[writer]
	for step := 0; step < maxRoleWritesPerWriter; step++ {
		next, ok := chain[base]
		if !ok {
			break
		}
		base = next
	}
	return base
}

func (l *roleWriteLog) record(writer string, base, revision uint64) {
	if l.writes == nil {
		l.writes = map[string]map[uint64]uint64{}
		l.order = map[string][]uint64{}
	}
	if l.writes[writer] == nil {
		l.writes[writer] = map[uint64]uint64{}
	}
	l.writes[writer][base] = revision
	l.order[writer] = append(l.order[writer], base)
	for len(l.order[writer]) > maxRoleWritesPerWriter {
		delete(l.writes[writer], l.order[writer][0])
		l.order[writer] = l.order[writer][1:]
	}
}

// updateRoles writes the WebUI's role table (wire shape, validated by K-brain)
// with the revision the edit was made on, when the WebUI sent one, moved past
// the sending tab's own earlier writes.
func (r *Relay) updateRoles(ctx context.Context, roles, revision, writer json.RawMessage) error {
	var list []json.RawMessage
	if err := json.Unmarshal(roles, &list); err != nil || list == nil {
		return errors.New("roles must be an array")
	}
	var tab string
	if text := strings.TrimSpace(string(writer)); text != "" && text != "null" {
		if err := json.Unmarshal(writer, &tab); err != nil {
			return errors.New("rolesWriter must be a string")
		}
		tab = strings.TrimSpace(tab)
	}
	log := &r.roleWrites
	log.mu.Lock()
	defer log.mu.Unlock()
	body := map[string]any{"roles": list}
	var base uint64
	hasBase := false
	if text := strings.TrimSpace(string(revision)); text != "" && text != "null" {
		parsed, err := strconv.ParseUint(text, 10, 64)
		if err != nil {
			return errors.New("rolesRevision must be a non-negative integer")
		}
		base, hasBase = parsed, true
		if tab != "" {
			base = log.latest(tab, base)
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
	var table struct {
		Revision *uint64 `json:"revision"`
	}
	if tab != "" && hasBase && json.Unmarshal(out, &table) == nil && table.Revision != nil {
		log.record(tab, base, *table.Revision)
	}
	return nil
}
