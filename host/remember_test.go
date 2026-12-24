package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestRetentionLifecycle(t *testing.T) {
	dir := t.TempDir()
	key := make([]byte, 32)
	rand.Read(key)
	start := func(key []byte) *client {
		t.Helper()
		s := newService("http://127.0.0.1:9090", "https://app.invalid", nil, nil)
		init, err := json.Marshal(struct {
			Binding string
			Key     []byte
		}{strings.Repeat("a", 64), key})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.configureDesktop(dir, bytes.NewReader(init)); err != nil {
			t.Fatal(err)
		}
		return s.browser(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), true)
	}
	c := start(key)
	path := c.desktop.path
	assertEmpty := func() {
		t.Helper()
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("expected no remembered account, got %v", err)
		}
	}
	const fixture = "synthetic-only-for-storage-test"
	res := httptest.NewRecorder()
	http.SetCookie(res, &http.Cookie{Name: "session", Value: fixture, HttpOnly: true, MaxAge: 90 * 24 * 3600})
	response := res.Result()
	defer response.Body.Close()
	noKey := start(nil)
	noKey.stageLogin(response, true)
	if noKey.pending != nil || noKey.confirmLogin() {
		t.Fatal("system protection unavailable")
	}
	c.stageLogin(response, false)
	if c.pending != nil || c.confirmLogin() {
		t.Fatal("temporary login persisted")
	}
	assertEmpty()
	c.stageLogin(response, true)
	assertEmpty()
	if c.pending == nil || c.pending.Until > time.Now().Add(30*24*time.Hour).Unix() {
		t.Fatal("expected retention capped at 30 days")
	}
	c.pending.Until = time.Now().Add(-time.Minute).Unix()
	if c.confirmLogin() {
		t.Fatal("expired login persisted")
	}
	assertEmpty()
	c.stageLogin(response, true)
	if !c.confirmLogin() {
		t.Fatal("could not retain confirmed login")
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 || bytes.Contains(data, []byte(fixture)) {
		t.Fatal("expected an encrypted file")
	}
	again := start(key)
	if !again.saved || again.owner.Load() != 0 {
		t.Fatal("must wait for server confirmation on restart")
	}
	if !again.forget() {
		t.Fatal("could not clear persisted state")
	}
	assertEmpty()
	if start(key).saved {
		t.Fatal("signed-out login was restored")
	}
}
