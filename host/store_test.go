package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func testDB(t *testing.T, dir string) *sql.DB {
	t.Helper()
	db, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}
func TestLibraryLifecycle(t *testing.T) {
	dir := t.TempDir() + "/测试 空格 # & %"
	first := testDB(t, dir)
	second := testDB(t, dir)
	const id = "bd3661f4-c647-4309-8f6f-799d6582cdeb"
	write := func(db *sql.DB, prior, revision int64) error {
		head := json.RawMessage(fmt.Sprintf(`{"id":"%s","updated":%d,"title":"你好"}`, id, revision))
		content := json.RawMessage(fmt.Sprintf(`{"thread":%s,"blobs":["data:text/plain;base64,YQ=="]}`, head))
		_, err := queryStore(t.Context(), db, "save", recordRequest{User: 5, ID: id, Previous: prior, Summary: head, Content: content})
		return err
	}
	if err := write(first, 0, 10); err != nil {
		t.Fatal(err)
	}
	if err := write(second, 0, 11); !errors.Is(err, conflict) {
		t.Fatal("overwritten thread", err)
	}
	if err := write(first, 10, 11); err != nil {
		t.Fatal(err)
	}
	if err := write(second, 10, 12); !errors.Is(err, conflict) {
		t.Fatal("stale write", err)
	}
	q := recordRequest{User: 5, Content: json.RawMessage(`{"notes":["蓝色"]}`)}
	if _, err := queryStore(t.Context(), second, "companion", q); err != nil {
		t.Fatal(err)
	}
	if _, err := queryStore(t.Context(), first, "companion", q); !errors.Is(err, conflict) {
		t.Fatal("stale prefs", err)
	}
	first.Close()
	second.Close()
	third := testDB(t, dir)
	read := func(user int64, op string) string {
		obj, err := queryStore(t.Context(), third, op, recordRequest{User: user, ID: id})
		if err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(obj)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	if read(7, "list") != "[]" || read(7, "get") != "null" || strings.Contains(read(7, "start"), "蓝色") {
		t.Fatal("account crossover")
	}
	if !strings.Contains(read(5, "start"), "蓝色") || !strings.Contains(read(5, "get"), "base64,YQ==") || strings.Contains(read(5, "list"), "base64") {
		t.Fatal("persistence")
	}
	if _, err := queryStore(t.Context(), third, "delete", recordRequest{User: 5, ID: id, Previous: 10}); !errors.Is(err, conflict) {
		t.Fatal("stale delete")
	}
	if _, err := queryStore(t.Context(), third, "delete", recordRequest{User: 5, ID: id, Previous: 11}); err != nil {
		t.Fatal(err)
	}
	if read(5, "list") != "[]" || read(5, "get") != "null" {
		t.Fatal("delete lost")
	}
}
func TestPreviewAndSession(t *testing.T) {
	assets, _ := fs.Sub(packaged, "public")
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"success":true,"data":{"id":77}}`)
	}))
	defer up.Close()
	origin := "http://127.0.0.1:4444"
	s := newService(origin, up.URL, testDB(t, t.TempDir()), assets)
	var cookie *http.Cookie
	step := func(path, body string, code int) {
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Host = "127.0.0.1:4444"
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		r.Header.Set("Origin", origin)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s = %d, want %d", path, w.Code, code)
		}
		if path == "/workbench" {
			cookie = w.Result().Cookies()[0]
		}
	}
	step("/workbench", "", 200)
	step("/local/v1/start", `{"user":77}`, 401)
	step(sessionPath, "", 200)
	step("/local/v1/start", `{"user":77}`, 200)
	step("/local/v1/start", `{"user":10}`, 403)
	step("/api/user/logout", "", 200)
	step("/local/v1/start", `{"user":77}`, 401)
}
func TestStreamFirstEventAndStop(t *testing.T) {
	stop := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("X-Oneapi-Request-Id", "test-request")
		io.WriteString(w, "data: hello\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(stop)
		case <-time.After(6 * time.Second):
		}
	}))
	defer up.Close()
	s := newService("", up.URL, nil, nil)
	test := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.forward(w, r, &client{http: up.Client()})
	}))
	defer test.Close()
	req, _ := http.NewRequestWithContext(t.Context(), "POST", test.URL+"/pg/workbench", strings.NewReader("{}"))
	start := time.Now()
	resp, err := test.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 13)
	_, err = io.ReadFull(resp.Body, b)
	resp.Body.Close()
	if err != nil || string(b) != "data: hello\n\n" || time.Since(start) > 3*time.Second || resp.Header.Get("X-Oneapi-Request-Id") != "test-request" {
		t.Fatal(err, string(b))
	}
	select {
	case <-stop:
	case <-time.After(3 * time.Second):
		t.Fatal("not cancelled")
	}
}

// Included only in 'go test -c'. Uses the existing offline New API fixture.
func TestMain(m *testing.M) {
	if os.Getenv("WITH_TEST_LOCAL") != "1" {
		os.Exit(m.Run())
	}
	dir := os.Getenv("WITH_TEST_DIR")
	if dir == "" {
		panic("test directory required")
	}
	db, err := openStore(dir)
	if err != nil {
		panic(err)
	}
	defer db.Close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	assets, _ := fs.Sub(packaged, "public")
	origin := "http://" + listener.Addr().String()
	target := "http://127.0.0.1:18912"
	if os.Getenv("WITH_BENCH_MODEL") != "" {
		target = "http://127.0.0.1:18918"
	} else if os.Getenv("WITH_OFFLINE_TEST") == "1" {
		target = "http://127.0.0.1:18917"
	}
	handler := newService(origin, target, db, assets)
	if os.Getenv("WITH_NATIVE_PIPE") == "1" {
		if err := handler.configureDesktop(dir, os.Stdin); err != nil {
			panic(err)
		}
	}
	srv := http.Server{Handler: handler}
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); _ = srv.Shutdown(context.Background()) }()
	fmt.Println(origin + "/workbench")
	if err = srv.Serve(listener); err != http.ErrServerClosed {
		panic(err)
	}
}

func TestDesktopHome(t *testing.T) {
	assets, err := fs.Sub(packaged, "public")
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Cookie") != "" {
			t.Error("Unexpected account or method on public read")
		}
		w.WriteHeader(200)
	}))
	defer upstream.Close()
	const origin = "http://127.0.0.1:12345"
	s := newService(origin, upstream.URL, nil, assets)
	for _, item := range []struct {
		path, dest, method string
		code               int
	}{
		{"/home", "document", "GET", 404},
		{"/canvas", "document", "GET", 404},
		{"/canvas", "iframe", "GET", 200},
		{"/home", "iframe", "GET", 200},
		{"/api/aieyra/home-metrics", "empty", "GET", 200},
		{"/api/aieyra/awareness", "empty", "GET", 200},
		{"/api/aieyra/awareness", "empty", "POST", 404},
	} {
		req := httptest.NewRequest(item.method, item.path, nil)
		req.Host = "127.0.0.1:12345"
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("Origin", origin)
		req.Header.Set("Sec-Fetch-Dest", item.dest)
		out := httptest.NewRecorder()
		s.ServeHTTP(out, req)
		if out.Code != item.code {
			t.Fatalf("%s %s: %d", item.method, item.path, out.Code)
		}
		if item.path == "/home" && item.dest == "iframe" && (!strings.Contains(out.Body.String(), "data-aieyra-home-owner") || strings.Contains(out.Body.String(), "data-admin-link")) {
			t.Error("unexpected homepage entry")
		}
	}
	if len(s.clients) != 0 {
		t.Error("public reads should not start user sessions")
	}
}

func TestRunLogPersistenceAndIsolation(t *testing.T) {
	db := testDB(t, t.TempDir())
	const threadA = "f9f30e68-5bef-4193-b32f-059df99d3b90"
	const threadB = "bd3661f4-c647-4309-8f6f-799d6582cdeb"

	// Upsert running -> done for owner 5
	_, err := queryStore(t.Context(), db, "run-log", recordRequest{
		User:     5,
		ID:       "run-alpha-01",
		Key:      threadA,
		Value:    "running",
		Previous: 1000,
		Summary:  json.RawMessage(`{"protocol":"responses","events":[{"name":"读取 index.html","ok":true}]}`),
	})
	if err != nil {
		t.Fatal("save running log:", err)
	}
	_, err = queryStore(t.Context(), db, "run-log", recordRequest{
		User:     5,
		ID:       "run-alpha-01",
		Key:      threadA,
		Value:    "done",
		Previous: 2500,
		Summary:  json.RawMessage(`{"protocol":"responses","elapsed":1500,"events":[{"name":"创建 Eyra.html","ok":true}]}`),
	})
	if err != nil {
		t.Fatal("update done log:", err)
	}

	// Reject malformed state or invalid JSON summary
	if _, err = queryStore(t.Context(), db, "run-log", recordRequest{
		User: 5, ID: "run-bad", Value: "unknown", Summary: json.RawMessage(`{}`),
	}); !errors.Is(err, malformed) {
		t.Fatalf("expected malformed for invalid state, got %v", err)
	}
	if _, err = queryStore(t.Context(), db, "run-log", recordRequest{
		User: 5, ID: "../escape", Value: "done", Summary: json.RawMessage(`{}`),
	}); !errors.Is(err, malformed) {
		t.Fatalf("expected malformed for invalid run ID, got %v", err)
	}

	// Owner 9 must not see owner 5's run logs
	otherRaw, err := queryStore(t.Context(), db, "run-logs", recordRequest{User: 9})
	if err != nil {
		t.Fatal(err)
	}
	if otherList, ok := otherRaw.([]runLogEntry); !ok || len(otherList) != 0 {
		t.Fatalf("owner isolation violated: %#v", otherRaw)
	}

	// Auto-prune beyond maxSavedRunsPerOwner (120)
	for i := 0; i < 126; i++ {
		_, err = queryStore(t.Context(), db, "run-log", recordRequest{
			User:     5,
			ID:       fmt.Sprintf("run-batch-%03d", i),
			Key:      threadB,
			Value:    "done",
			Previous: int64(3000 + i),
			Summary:  json.RawMessage(fmt.Sprintf(`{"seq":%d}`, i)),
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	var totalCount int
	if err = db.QueryRow("SELECT COUNT(*) FROM agent_runs WHERE owner=5").Scan(&totalCount); err != nil {
		t.Fatal(err)
	}
	if totalCount != maxSavedRunsPerOwner {
		t.Fatalf("expected pruned count %d, got %d", maxSavedRunsPerOwner, totalCount)
	}

	// Filter by thread_id
	filteredRaw, err := queryStore(t.Context(), db, "run-logs", recordRequest{User: 5, Key: threadB})
	if err != nil {
		t.Fatal(err)
	}
	filtered := filteredRaw.([]runLogEntry)
	if len(filtered) != 30 || filtered[0].ID != "run-batch-125" || filtered[0].State != "done" {
		t.Fatalf("unexpected filtered run logs: len=%d first=%+v", len(filtered), filtered[0])
	}
}

func TestStaticCSPAndRunArgs(t *testing.T) {
	origArgs := os.Args
	t.Cleanup(func() { os.Args = origArgs })
	os.Args = []string{"with-host", "--version"}
	if err := run(); err != nil {
		t.Fatalf("expected --version to succeed, got %v", err)
	}
	os.Args = []string{"with-host", "--invalid-flag"}
	if err := run(); err == nil {
		t.Fatal("expected invalid flag to fail")
	}

	db := testDB(t, t.TempDir())
	assets, err := fs.Sub(packaged, "public")
	if err != nil {
		t.Fatal(err)
	}
	const origin = "http://127.0.0.1:43210"
	handler := newService(origin, "https://api.aieyra.cn", db, assets)
	makeReq := func(path, dest string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host = "127.0.0.1:43210"
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("Origin", origin)
		if dest != "" {
			req.Header.Set("Sec-Fetch-Dest", dest)
		}
		return req
	}

	// Non-iframe access to /workbench-media must return 404
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, makeReq("/workbench-media", "document"))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for /workbench-media without iframe dest, got %d", rec.Code)
	}

	// Same-origin iframe access to /workbench-media sets sandbox CSP
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, makeReq("/workbench-media", "iframe"))
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Fatalf("unexpected /workbench-media CSP: %q", csp)
	}

	// Backslash path traversal rejected
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, makeReq("/static%5Cbad.js", "script"))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for backslash path, got %d", rec.Code)
	}

	// Fingerprinted static bundle sets immutable private Cache-Control
	cssFiles, err := fs.ReadDir(assets, "static/css")
	if err != nil {
		t.Fatalf("expected built css assets, err=%v", err)
	}
	var cssName string
	for _, entry := range cssFiles {
		if !entry.IsDir() {
			cssName = entry.Name()
			break
		}
	}
	if cssName == "" {
		t.Fatal("expected at least one css file in static/css")
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, makeReq("/static/css/"+cssName, "style"))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected 200 immutable Cache-Control, got code=%d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}
}

func TestCorruptSQLiteSelfHealing(t *testing.T) {
	dir := t.TempDir()
	dbFile := dir + "/workbench.sqlite3"
	if err := os.WriteFile(dbFile, []byte("THIS IS NOT A VALID SQLITE DATABASE FILE CORRUPT GARBAGE 1234567890"), 0o600); err != nil {
		t.Fatal(err)
	}
	db, err := openStore(dir)
	if err != nil {
		t.Fatalf("expected openStore to quarantine corrupt DB and self-heal, got err=%v", err)
	}
	defer db.Close()

	// Verify corrupt backup was preserved
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	foundQuarantine := false
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "workbench.sqlite3.corrupt-") {
			foundQuarantine = true
			break
		}
	}
	if !foundQuarantine {
		t.Fatalf("expected quarantined corrupt backup file in %s", dir)
	}

	// Verify fresh DB works cleanly for read/write
	if _, err := queryStore(t.Context(), db, "start", recordRequest{User: 42}); err != nil {
		t.Fatalf("expected self-healed DB to serve queries, got err=%v", err)
	}
}

func TestDataFolderEnvOverride(t *testing.T) {
	custom := t.TempDir()
	t.Setenv("WITH_DATA_DIR", custom)
	got, err := dataFolder()
	if err != nil {
		t.Fatal(err)
	}
	if got != custom {
		t.Fatalf("expected %q, got %q", custom, got)
	}
	// Relative path must be ignored safely
	t.Setenv("WITH_DATA_DIR", "relative/dir")
	gotRel, err := dataFolder()
	if err != nil {
		t.Fatal(err)
	}
	if gotRel == "relative/dir" {
		t.Fatalf("relative WITH_DATA_DIR should not be accepted")
	}
}
