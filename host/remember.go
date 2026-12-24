package main

import (
	"bufio"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

// Only the desktop parent can initialize this store. Its process pipe carries
// a per-launch binding and an OS-protected random key, never a user password.
type desktopState struct {
	sitePort int
	binding  string
	seal     cipher.AEAD
	path     string
	scope    string
	used     bool
}
type rememberedLogin struct {
	Value string
	Until int64
}

func (s *service) configureDesktop(dir string, reader io.Reader) error {
	var init struct {
		SitePort int
		Binding  string
		Key      []byte
	}
	if err := json.NewDecoder(io.LimitReader(bufio.NewReader(reader), 1024)).Decode(&init); err != nil || len(init.Binding) != 64 {
		return errors.New("desktop startup unavailable")
	}
	d := &desktopState{binding: init.Binding, path: filepath.Join(dir, "signin.v1"), scope: "Aieyra with 1\n" + s.upstream}
	if init.SitePort != 0 {
		if init.SitePort < 1024 || init.SitePort > 65535 || len(init.Key) > 0 {
			return errors.New("invalid site transport")
		}
		d.sitePort = init.SitePort
	}
	if len(init.Key) > 0 {
		defer clear(init.Key)
		if len(init.Key) != 32 {
			return errors.New("invalid desktop storage")
		}
		block, err := aes.NewCipher(init.Key)
		if err != nil {
			return err
		}
		d.seal, err = cipher.NewGCMWithRandomNonce(block)
		if err != nil {
			return err
		}
	}
	s.desktop = d
	return nil
}

func (s *service) resume(c *client) {
	d := s.desktop
	if d == nil {
		return
	}
	c.desktop = d
	if d.used {
		return
	}
	d.used = true
	if d.seal == nil {
		return
	}
	f, err := os.Open(d.path)
	if err != nil {
		return
	}
	data, err := io.ReadAll(io.LimitReader(f, 16384))
	_ = f.Close()
	if err != nil || len(data) >= 16384 {
		return
	}
	plain, err := d.seal.Open(nil, nil, data, []byte(d.scope))
	if err != nil {
		return
	}
	defer clear(plain)
	var state rememberedLogin
	if json.Unmarshal(plain, &state) != nil || state.Until <= time.Now().Unix() || state.Value == "" {
		d.discard()
		return
	}
	base, err := url.Parse(s.upstream)
	if err != nil {
		return
	}
	// A restored login does not open any account data until the server validates it.
	cookie := &http.Cookie{Name: "session", Value: state.Value, Path: "/", Secure: base.Scheme == "https", HttpOnly: true, Expires: time.Unix(state.Until, 0)}
	if cookie.Valid() != nil {
		d.discard()
		return
	}
	c.http.Jar.SetCookies(base, []*http.Cookie{cookie})
	c.saved = true
}

func (d *desktopState) discard() bool {
	if d == nil {
		return true
	}
	err := os.Remove(d.path)
	return err == nil || errors.Is(err, os.ErrNotExist)
}

func (c *client) forget() bool {
	c.pending = nil
	c.saved = false
	return c.desktop.discard()
}

func (c *client) stageLogin(resp *http.Response, remember bool) {
	if !remember || c.desktop == nil || c.desktop.seal == nil || resp.StatusCode != http.StatusOK {
		return
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name != "session" || cookie.Value == "" || cookie.MaxAge < 0 || !cookie.HttpOnly {
			continue
		}
		now := time.Now()
		until := cookie.Expires
		if cookie.MaxAge > 0 {
			until = now.Add(time.Duration(cookie.MaxAge) * time.Second)
		}
		if !until.After(now) {
			continue
		}
		if cap := now.Add(30 * 24 * time.Hour); until.After(cap) {
			until = cap
		}
		c.pending = &rememberedLogin{Value: cookie.Value, Until: until.Unix()}
	}
}

// Called under identity lock only after a successful /api/aieyra/session response.
func (c *client) confirmLogin() bool {
	if c.pending == nil {
		return c.saved
	}
	pending := c.pending
	c.pending = nil
	d := c.desktop
	if d == nil || d.seal == nil || pending.Until <= time.Now().Unix() {
		return false
	}
	plain, err := json.Marshal(pending)
	if err != nil {
		return false
	}
	defer clear(plain)
	data := d.seal.Seal(nil, nil, plain, []byte(d.scope))
	tmp, err := os.CreateTemp(filepath.Dir(d.path), ".signin-*")
	if err != nil {
		return false
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil || closeErr != nil || os.Rename(tmp.Name(), d.path) != nil {
		return false
	}
	c.saved = true
	return true
}
