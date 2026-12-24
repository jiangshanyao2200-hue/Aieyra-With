package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const sessionPath = "/api/aieyra/session"
const publicAPI = "https://api.aieyra.cn"

type safeJar struct {
	mu  sync.RWMutex
	jar *cookiejar.Jar
}

func newSafeJar() *safeJar {
	j, _ := cookiejar.New(nil)
	return &safeJar{jar: j}
}

func (s *safeJar) SetCookies(u *url.URL, cookies []*http.Cookie) {
	s.mu.RLock()
	j := s.jar
	s.mu.RUnlock()
	if j != nil {
		j.SetCookies(u, cookies)
	}
}

func (s *safeJar) Cookies(u *url.URL) []*http.Cookie {
	s.mu.RLock()
	j := s.jar
	s.mu.RUnlock()
	if j == nil {
		return nil
	}
	return j.Cookies(u)
}

func (s *safeJar) Reset() {
	if fresh, err := cookiejar.New(nil); err == nil {
		s.mu.Lock()
		s.jar = fresh
		s.mu.Unlock()
	}
}

type client struct {
	http     *http.Client
	jar      *safeJar
	owner    atomic.Int64
	lastUsed atomic.Int64
	epoch    atomic.Uint64
	identity sync.Mutex
	desktop  *desktopState
	pending  *rememberedLogin
	saved    bool
}

type service struct {
	origin, upstream, localName string
	db                          *sql.DB
	assets                      fs.FS
	mu                          sync.Mutex
	clients                     map[string]*client
	desktop                     *desktopState
}

func newService(origin, upstream string, db *sql.DB, assets fs.FS) *service {
	return &service{
		origin:    origin,
		upstream:  upstream,
		localName: "with_" + rand.Text(),
		db:        db,
		assets:    assets,
		clients:   make(map[string]*client),
	}
}

func (s *service) evictOldestWebClientLocked() bool {
	var oldestKey string
	var oldestTime int64
	oldestAuthed := true
	for k, existing := range s.clients {
		if existing.desktop != nil {
			continue
		}
		authed := existing.owner.Load() > 0
		ts := existing.lastUsed.Load()
		if oldestKey == "" || (oldestAuthed && !authed) || (authed == oldestAuthed && ts < oldestTime) {
			oldestKey, oldestTime, oldestAuthed = k, ts, authed
		}
	}
	if oldestKey == "" {
		return false
	}
	delete(s.clients, oldestKey)
	return true
}

func (s *service) browser(w http.ResponseWriter, r *http.Request, create bool) *client {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cookie, err := r.Cookie(s.localName); err == nil {
		if c := s.clients[cookie.Value]; c != nil {
			c.lastUsed.Store(time.Now().UnixNano())
			return c
		}
	}
	if !create {
		return nil
	}
	if len(s.clients) >= 64 && !s.evictOldestWebClientLocked() {
		return nil
	}
	// A private jar speaks the site's login protocol. Website cookies never reach page scripts.
	jar := newSafeJar()
	c := &client{
		jar: jar,
		http: &http.Client{
			Jar:           jar,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	c.lastUsed.Store(time.Now().UnixNano())
	s.resume(c)
	key := rand.Text()
	s.clients[key] = c
	http.SetCookie(w, &http.Cookie{
		Name:     s.localName,
		Value:    key,
		Path:     "/",
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
	})
	return c
}

var routes = map[string]string{
	"/api/status": "GET", sessionPath: "GET", "/api/privacy-policy": "GET", "/api/user-agreement": "GET",
	"/api/user/login": "POST", "/api/user/login/2fa": "POST", "/api/user/logout": "GET",
	"/api/user/register": "POST", "/api/user/register/captcha": "GET", "/api/user/register/legal": "GET",
	"/api/verification": "GET", "/api/reset_password": "GET", "/api/user/reset": "POST",
	"/api/user/workbench-models": "GET", "/api/user/workbench-profile": "GET", "/api/user/workbench-balance": "GET",
	"/api/user/workbench-account": "POST", "/pg/workbench": "POST",
	"/pg/workbench/responses": "POST", "/pg/workbench/chat-tools": "POST",
}

var forwardedRequestHeaders = []string{
	"Content-Type", "Accept", "Accept-Language", "Idempotency-Key",
	"New-Api-User", "X-Workbench-Max-Ratio", "X-Workbench-Cache-Key",
}

var forwardedResponseHeaders = []string{
	"Content-Type", "Retry-After", "X-Workbench-Fallback",
	"X-Workbench-Retryable", "X-Oneapi-Request-Id",
}

func problem(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "message": msg})
}

// Optional native integrations are linked at compile time. The public web and
// desktop hosts ship with no handler, filesystem lookup or plugin loader.
var nativeRequest func(*service, http.ResponseWriter, *http.Request) bool
var nativeIdentity func(*client, int64, int, int)

// Use the same authenticated Home transport for session verification and
// workbench traffic. Only call for an already validated, fixed route.
func (c *client) useHomeSession(req *http.Request) {
	if c.desktop == nil || c.desktop.sitePort == 0 {
		return
	}
	req.URL.Scheme = "http"
	req.URL.Host = "127.0.0.1:" + strconv.Itoa(c.desktop.sitePort)
	req.Host = req.URL.Host
	req.Header.Del("Origin")
	req.Header.Del("Sec-Fetch-Site")
	req.Header.Set("X-With-Transport", c.desktop.binding)
}

func (c *client) assign(id int64, role, status int) {
	c.owner.Store(id)
	if c.desktop != nil && nativeIdentity != nil {
		nativeIdentity(c, id, role, status)
	}
}

func isStaticRoute(path string) bool {
	return path == "/" || path == "/workbench" || path == "/home" || path == "/canvas" ||
		strings.HasPrefix(path, "/static/") || path == "/workbench-media"
}

func (s *service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if s.desktop != nil && subtle.ConstantTimeCompare([]byte(r.Header.Get("X-With-Window")), []byte(s.desktop.binding)) != 1 {
		http.Error(w, "Open the desktop app", http.StatusForbidden)
		return
	}
	if "http://"+r.Host != s.origin || r.URL.IsAbs() || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != s.origin) {
		http.Error(w, "Local use only", 403)
		return
	}
	if s.desktop != nil && nativeRequest != nil && nativeRequest(s, w, r) {
		return
	}
	path := r.URL.Path
	if isStaticRoute(path) {
		if r.Method != "GET" && r.Method != "HEAD" {
			w.WriteHeader(405)
			return
		}
		s.static(w, r)
		return
	}
	if r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("Sec-Fetch-Mode") == "navigate" || (r.Method == http.MethodPost && r.Header.Get("Origin") != s.origin) {
		problem(w, 403, "请在工作台内操作。")
		return
	}
	// The website's public homepage polls without cookies. Never attach a user session.
	if r.Method == http.MethodGet && (path == "/api/aieyra/home-metrics" || path == "/api/aieyra/awareness") {
		public := &client{http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
		s.forward(w, r, public)
		return
	}
	local := strings.HasPrefix(path, "/local/v1/")
	if (local && r.Method != "POST") || (!local && routes[path] != r.Method) {
		http.NotFound(w, r)
		return
	}
	c := s.browser(w, r, false)
	if c == nil {
		problem(w, 401, "请重新打开应用。")
		return
	}
	if local {
		s.storage(w, r, c)
		return
	}
	s.forward(w, r, c)
}

func workbenchRouteLimits(path string) (isStream bool, maxPost int64, timeout time.Duration) {
	isStream = path == "/pg/workbench" || path == "/pg/workbench/responses" || path == "/pg/workbench/chat-tools"
	maxPost = 2 << 20
	if path == "/pg/workbench/responses" || path == "/pg/workbench/chat-tools" {
		maxPost = 6 << 20
	}
	timeout = 25 * time.Second
	if isStream {
		timeout = 605 * time.Second
	}
	return isStream, maxPost, timeout
}

func verifyDesktopOwner(w http.ResponseWriter, r *http.Request, c *client, path string, isStream bool) bool {
	if c.desktop == nil || c.desktop.sitePort <= 0 {
		return true
	}
	if isStream || strings.HasPrefix(path, "/api/user/workbench-") {
		owner := c.owner.Load()
		if id := r.Header.Get("New-Api-User"); owner <= 0 || (id != "" && id != strconv.FormatInt(owner, 10)) {
			problem(w, 401, "请先在官网登录。")
			return false
		}
	}
	return true
}

func (s *service) dropClientCookie(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	if cookie, err := r.Cookie(s.localName); err == nil {
		delete(s.clients, cookie.Value)
	}
	s.mu.Unlock()
	http.SetCookie(w, &http.Cookie{
		Name:     s.localName,
		Value:    "",
		MaxAge:   -1,
		Path:     "/",
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
	})
}

func (s *service) buildUpstreamRequest(
	ctx context.Context,
	w http.ResponseWriter,
	r *http.Request,
	c *client,
	maxPost int64,
	isStream bool,
	login bool,
	logout bool,
) (*http.Request, bool) {
	path := r.URL.Path
	var body io.Reader
	if r.Method == "POST" {
		body = http.MaxBytesReader(w, r.Body, maxPost)
	}
	req, err := http.NewRequestWithContext(ctx, r.Method, s.upstream+path, body)
	if err != nil {
		problem(w, 400, "请求不可用。")
		return nil, false
	}
	if r.Method == "POST" {
		req.ContentLength = r.ContentLength
	}
	req.URL.RawQuery = r.URL.RawQuery
	// Both hosts form a single first-party application. Translate the
	// validated local origin with the destination, for these fixed routes only.
	if r.Method == http.MethodPost && r.Header.Get("Origin") == s.origin {
		req.Header.Set("Origin", s.upstream)
		req.Header.Set("Sec-Fetch-Site", r.Header.Get("Sec-Fetch-Site"))
	}
	for _, h := range forwardedRequestHeaders {
		if v := r.Header.Get(h); v != "" {
			req.Header.Set(h, v)
		}
	}
	if c.desktop != nil && c.desktop.sitePort > 0 {
		// In a desktop window only Home may perform sign-in. The server
		// response from the same browser session is the authority for storage.
		if login || strings.HasPrefix(path, "/api/user/register") {
			problem(w, 403, "请在官网完成登录。")
			return nil, false
		}
		if path == sessionPath || logout || strings.HasPrefix(path, "/api/user/workbench-") || isStream {
			c.useHomeSession(req)
		}
	}
	return req, true
}

func writeUpstreamError(ctx context.Context, w http.ResponseWriter, err error, maxPost int64) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		mb := maxPost >> 20
		if mb < 1 {
			mb = 1
		}
		problem(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("请求超过 %d MiB，请减少附件或对话内容。", mb))
	} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		problem(w, 504, "等待服务响应超时。")
	} else {
		problem(w, 502, "暂时无法连接艾拉服务，请检查网络。")
	}
}

func writeVerifiedSession(w http.ResponseWriter, resp *http.Response, c *client, webAccount bool, startEpoch uint64) {
	var info struct {
		Success *bool
		Data    struct {
			ID           int64
			Role, Status int
		}
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	// A failed refresh is not a logout. Only an explicit denial can
	// revoke a validated owner. A new window still starts without one.
	if err != nil || json.Unmarshal(b, &info) != nil || info.Success == nil || (*info.Success && info.Data.ID <= 0) {
		problem(w, 502, "无法确认当前账户。")
		return
	}
	c.identity.Lock()
	stale := c.epoch.Load() != startEpoch
	if !stale {
		if !*info.Success {
			c.assign(0, 0, 0)
			c.forget()
		} else if webAccount && info.Data.Status != 1 {
			c.assign(0, 0, 0)
		} else {
			c.assign(info.Data.ID, info.Data.Role, info.Data.Status)
			if c.confirmLogin() {
				w.Header().Set("X-With-Kept", "yes")
			}
		}
	}
	c.identity.Unlock()
	if stale {
		problem(w, 409, "登录状态已变更，请重试。")
		return
	}
	if !*info.Success {
		problem(w, 401, "请先在官网登录。")
		return
	}
	if webAccount && info.Data.Status != 1 {
		problem(w, 403, "账号当前不可用。")
		return
	}
	_, _ = w.Write(b)
}

func streamWorkbenchBody(w http.ResponseWriter, r *http.Request, resp *http.Response) {
	buf := make([]byte, 32768)
	out := http.NewResponseController(w)
	// Acknowledge the upstream headers even when the model's first token is slow.
	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") && out.Flush() != nil {
		return
	}
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return
			}
			if out.Flush() != nil {
				return
			}
		}
		if readErr != nil {
			// Once headers have gone out, a short upstream body must
			// interrupt the response, not look like a successful EOF.
			if readErr != io.EOF && r.Context().Err() == nil {
				panic(http.ErrAbortHandler)
			}
			return
		}
	}
}

func (s *service) forward(w http.ResponseWriter, r *http.Request, c *client) {
	path := r.URL.Path
	isWorkbenchStream, maxPost, timeout := workbenchRouteLimits(path)
	if r.Method == http.MethodPost && r.ContentLength > maxPost {
		problem(w, http.StatusRequestEntityTooLarge, "请求过大，请减少附件或压缩对话内容。")
		return
	}
	if !verifyDesktopOwner(w, r, c, path, isWorkbenchStream) {
		return
	}
	who := path == sessionPath
	webAccount := c.desktop != nil && c.desktop.sitePort > 0
	logout := path == "/api/user/logout"
	login := path == "/api/user/login" || path == "/api/user/login/2fa"
	var startEpoch uint64
	if who || logout || login {
		c.identity.Lock()
		if !who {
			if !c.forget() {
				c.identity.Unlock()
				problem(w, 500, "无法清除本机登录状态，请检查文件权限。")
				return
			}
			c.assign(0, 0, 0)
			startEpoch = c.epoch.Add(1)
		} else {
			startEpoch = c.epoch.Load()
		}
		c.identity.Unlock()
	}
	if logout {
		s.dropClientCookie(w, r)
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	req, ok := s.buildUpstreamRequest(ctx, w, r, c, maxPost, isWorkbenchStream, login, logout)
	if !ok {
		return
	}
	ownerBefore := c.owner.Load()
	resp, err := c.http.Do(req)
	if logout && c.jar != nil {
		c.jar.Reset()
	}
	if err != nil {
		writeUpstreamError(ctx, w, err, maxPost)
		return
	}
	defer resp.Body.Close()
	if login {
		c.identity.Lock()
		if c.epoch.Load() == startEpoch {
			c.stageLogin(resp, r.Header.Get("X-With-Remember") == "yes")
		}
		c.identity.Unlock()
	}
	if who && (resp.StatusCode == 401 || resp.StatusCode == 403) {
		c.identity.Lock()
		if c.epoch.Load() == startEpoch {
			c.assign(0, 0, 0)
			c.forget()
		}
		c.identity.Unlock()
	}
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		problem(w, 502, "服务地址发生变化。")
		return
	}
	if !who && resp.StatusCode == 401 {
		c.identity.Lock()
		if ownerBefore > 0 && c.owner.Load() == ownerBefore {
			c.assign(0, 0, 0)
		}
		c.identity.Unlock()
	}
	for _, h := range forwardedResponseHeaders {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	if who && resp.StatusCode == 200 {
		writeVerifiedSession(w, resp, c, webAccount, startEpoch)
		return
	}
	w.WriteHeader(resp.StatusCode)
	// Forward each upstream read, including the first SSE event. Closing the
	// window cancels the request through ctx. The host never resubmits a prompt.
	if isWorkbenchStream {
		streamWorkbenchBody(w, r, resp)
		return
	}
	_, _ = io.Copy(w, resp.Body)
}
