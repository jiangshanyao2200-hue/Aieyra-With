package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestShortStreamIsNotCleanEOF(t *testing.T) {
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Content-Length", "120")
		io.WriteString(w, "data: partial\n\n")
		w.(http.Flusher).Flush()
	}))
	defer up.Close()
	s := newService("", up.URL, nil, nil)
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.forward(w, r, &client{http: up.Client()})
	}))
	defer local.Close()
	resp, err := local.Client().Post(local.URL+"/pg/workbench", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != io.ErrUnexpectedEOF || string(data) != "data: partial\n\n" || calls.Load() != 1 {
		t.Fatalf("truncated stream: %q, %v, calls=%d", data, err, calls.Load())
	}
}

func TestRejectLargePostLocally(t *testing.T) {
	s := newService("", "", nil, nil)
	out := httptest.NewRecorder()
	s.forward(out, httptest.NewRequest("POST", "/pg/workbench", strings.NewReader(strings.Repeat(" ", (2<<20)+1))), &client{})
	if out.Code != http.StatusRequestEntityTooLarge {
		t.Fatal(out.Code)
	}
}

func TestDesktopRefreshSeparatesFailureFromLogout(t *testing.T) {
	const valid = `{"success":true,"data":{"id":37,"status":1,"role":1}}`
	for _, tc := range []struct {
		name     string
		upstream int
		body     string
		code     int
		owner    int64
	}{
		{"temporary", 503, "", 503, 37},
		{"throttled", 429, "", 429, 37},
		{"timeout", 504, "", 504, 37},
		{"truncated", 200, `{"success":true`, 502, 37},
		{"empty", 200, `{}`, 502, 37},
		{"denied", 401, "", 401, 0},
		{"forbidden", 403, "", 403, 0},
		{"disabled", 200, `{"success":true,"data":{"id":37,"status":2}}`, 403, 0},
		{"rejected", 200, `{"success":false}`, 401, 0},
		{"changed", 200, `{"success":true,"data":{"id":38,"status":1}}`, 200, 38},
		{"disconnected", 0, "", 502, 37},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 {
					io.WriteString(w, valid)
					return
				}
				w.WriteHeader(tc.upstream)
				io.WriteString(w, tc.body)
			}))
			defer up.Close()
			c := &client{http: up.Client(), desktop: &desktopState{sitePort: up.Listener.Addr().(*net.TCPAddr).Port}}
			service := newService("", up.URL, nil, nil)
			refresh := func() int {
				dst := httptest.NewRecorder()
				service.forward(dst, httptest.NewRequest(http.MethodGet, sessionPath, nil), c)
				return dst.Code
			}
			if refresh() != 200 || c.owner.Load() != 37 {
				t.Fatal("valid session rejected")
			}
			if tc.upstream == 0 {
				up.Close()
			}
			if code := refresh(); code != tc.code || c.owner.Load() != tc.owner {
				t.Fatalf("status %d, owner %d", code, c.owner.Load())
			}
		})
	}
}

func TestStreamHeadersReachDesktopBeforeFirstToken(t *testing.T) {
	firstToken := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.(http.Flusher).Flush()
		<-firstToken
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer up.Close()
	s := newService("", up.URL, nil, nil)
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.forward(w, r, &client{http: up.Client()})
	}))
	defer local.Close()
	httpClient := local.Client()
	httpClient.Timeout = 2 * time.Second
	res, err := httpClient.Post(local.URL+"/pg/workbench", "application/json", strings.NewReader("{}"))
	close(firstToken)
	if err != nil {
		t.Fatalf("headers delayed until first token: %v", err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil || string(b) != "data: [DONE]\n\n" {
		t.Fatalf("reply %q: %v", b, err)
	}
}

func TestStale401DoesNotClearNewOwner(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/user/workbench-models" {
			close(started)
			<-release
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer up.Close()
	c := &client{http: up.Client()}
	c.assign(11, 1, 1)
	s := newService("", up.URL, nil, nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		out := httptest.NewRecorder()
		s.forward(out, httptest.NewRequest(http.MethodGet, "/api/user/workbench-models", nil), c)
	}()
	<-started
	// New login verified while the old request was in flight.
	c.identity.Lock()
	c.assign(22, 1, 1)
	c.identity.Unlock()
	close(release)
	<-done
	if got := c.owner.Load(); got != 22 {
		t.Fatalf("stale 401 wiped new owner: got %d, want 22", got)
	}
}

func TestBrowserEvictsOldestWebClient(t *testing.T) {
	s := newService("http://127.0.0.1:0", "", nil, nil)
	var firstKey string
	for i := 0; i < 65; i++ {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/workbench", nil)
		c := s.browser(rec, req, true)
		if c == nil {
			t.Fatalf("client %d returned nil", i)
		}
		c.lastUsed.Store(int64(i + 1))
		if i == 0 {
			for _, cookie := range rec.Result().Cookies() {
				if cookie.Name == s.localName {
					firstKey = cookie.Value
				}
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.clients) != 64 {
		t.Fatalf("expected 64 clients, got %d", len(s.clients))
	}
	if _, stillThere := s.clients[firstKey]; stillThere {
		t.Fatal("oldest web client was not evicted")
	}
}

func TestEvictionPrefersUnauthenticatedWebClient(t *testing.T) {
	s := newService("http://127.0.0.1:0", "", nil, nil)
	authed := &client{}
	authed.owner.Store(42)
	authed.lastUsed.Store(1)
	guest := &client{}
	guest.lastUsed.Store(100)
	s.clients["authed"] = authed
	s.clients["guest"] = guest
	s.mu.Lock()
	evicted := s.evictOldestWebClientLocked()
	s.mu.Unlock()
	if !evicted {
		t.Fatal("expected eviction")
	}
	if _, ok := s.clients["guest"]; ok {
		t.Fatal("expected unauthenticated client to be evicted first")
	}
	if _, ok := s.clients["authed"]; !ok {
		t.Fatal("authenticated client should be preserved")
	}
}

func TestDesktopBindingAndCrossSiteRejected(t *testing.T) {
	s := newService("http://127.0.0.1:9999", "", nil, nil)
	s.desktop = &desktopState{binding: strings.Repeat("a", 64)}
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:9999/api/status", nil)
	req.Host = "127.0.0.1:9999"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("missing X-With-Window should 403, got %d", rec.Code)
	}
	req.Header.Set("X-With-Window", strings.Repeat("a", 64))
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site Sec-Fetch-Site should 403, got %d", rec.Code)
	}
}

func TestRouteLimitErrorMessageMatchesMaxPost(t *testing.T) {
	rec := httptest.NewRecorder()
	writeUpstreamError(t.Context(), rec, &http.MaxBytesError{Limit: 6 << 20}, 6<<20)
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "6 MiB") {
		t.Fatalf("expected 6 MiB 413 message, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestSaveRunLogClampsFutureTimestamp(t *testing.T) {
	db, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	future := time.Now().Add(365 * 24 * time.Hour).UnixMilli()
	if _, err := saveRunLog(t.Context(), db, recordRequest{
		User: 7, ID: "run_future_1", Key: "thread_1", Previous: future, Value: "done", Summary: []byte(`{"ok":true}`),
	}); err != nil {
		t.Fatal(err)
	}
	res, err := listRunLogs(t.Context(), db, recordRequest{User: 7, ID: "run_future_1"})
	if err != nil {
		t.Fatal(err)
	}
	items := res.([]runLogEntry)
	if len(items) != 1 || items[0].Updated >= future {
		t.Fatalf("future updated timestamp was not clamped: %+v", items)
	}
}
