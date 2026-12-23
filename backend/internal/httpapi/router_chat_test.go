package httpapi

import (
	"strings"
	"testing"
)

func TestChatRoutesRemoved(t *testing.T) {
	registered := map[string]bool{}
	for _, route := range newTestRouter(t).Routes() {
		for _, prefix := range []string{"/api/chat", "/api/admin/chat"} {
			if route.Path == prefix || strings.HasPrefix(route.Path, prefix+"/") {
				t.Errorf("unexpected chat route %s %s", route.Method, route.Path)
			}
		}
		registered[route.Method+" "+route.Path] = true
	}
	for _, key := range []string{"GET /api/admin/penalties", "POST /api/admin/penalties/:id/revoke"} {
		if !registered[key] {
			t.Errorf("missing tournament penalty route %s", key)
		}
	}
}
