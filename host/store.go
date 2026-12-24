package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	_ "modernc.org/sqlite"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

func openSQLiteOnce(fsPath string) (*sql.DB, error) {
	slashPath := filepath.ToSlash(fsPath)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	uri := url.URL{Scheme: "file", Path: slashPath}
	db, err := sql.Open("sqlite", uri.String()+"?_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=synchronous(FULL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	var check string
	if err := db.QueryRow(`PRAGMA quick_check(1);`).Scan(&check); err != nil || check != "ok" {
		db.Close()
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("sqlite integrity check failed: %s", check)
	}
	_, err = db.Exec(`PRAGMA journal_mode=WAL;
 PRAGMA wal_autocheckpoint=1000;
 CREATE TABLE IF NOT EXISTS records (
   owner INTEGER NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
   summary BLOB, content BLOB NOT NULL, PRIMARY KEY(owner,id)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS history_by_owner ON records(owner, revision DESC, id, summary)
 WHERE id <> 'companion';
 CREATE TABLE IF NOT EXISTS canvases (
   owner INTEGER PRIMARY KEY, revision INTEGER NOT NULL, content BLOB NOT NULL
 );
 CREATE TABLE IF NOT EXISTS preferences (
   owner INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
   PRIMARY KEY(owner,key)
 ) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS agent_runs (
   owner INTEGER NOT NULL, id TEXT NOT NULL, thread_id TEXT NOT NULL,
   updated INTEGER NOT NULL, state TEXT NOT NULL, summary BLOB NOT NULL,
   PRIMARY KEY(owner,id)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS agent_runs_by_owner ON agent_runs(owner, updated DESC, id);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func quarantineCorruptStore(fsPath string) {
	stamp := time.Now().Unix()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		src := fsPath + suffix
		if _, err := os.Stat(src); err == nil {
			_ = os.Rename(src, fmt.Sprintf("%s.corrupt-%d%s", fsPath, stamp, suffix))
		}
	}
}

func isCorruptionError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "malformed") ||
		strings.Contains(msg, "not a database") ||
		strings.Contains(msg, "integrity check failed") ||
		strings.Contains(msg, "corrupt")
}

func openStore(dir string) (*sql.DB, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	fsPath, err := filepath.Abs(filepath.Join(dir, "workbench.sqlite3"))
	if err != nil {
		return nil, err
	}
	db, err := openSQLiteOnce(fsPath)
	if err == nil {
		return db, nil
	}
	if isCorruptionError(err) {
		quarantineCorruptStore(fsPath)
		return openSQLiteOnce(fsPath)
	}
	return nil, err
}

type recordRequest struct {
	User     int64
	Key      string
	Value    string
	ID       string
	Previous int64
	Summary  json.RawMessage
	Content  json.RawMessage
}

type runLogEntry struct {
	ID       string          `json:"id"`
	ThreadID string          `json:"threadId"`
	Updated  int64           `json:"updated"`
	State    string          `json:"state"`
	Summary  json.RawMessage `json:"summary"`
}

var threadID = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
var runID = regexp.MustCompile("^[A-Za-z0-9_-]{4,80}$")
var conflict = errors.New("revision conflict")
var malformed = errors.New("invalid record")

const persona = "companion"
const maxSavedRunsPerOwner = 120

func writeRecord(ctx context.Context, db *sql.DB, q recordRequest, rev int64) error {
	// SQLite publishes the title, references, attachments and text together.
	// Compare the version the editor actually loaded, even across two hosts.
	var result sql.Result
	var err error
	if rev == 0 {
		result, err = db.ExecContext(ctx, "DELETE FROM records WHERE owner=? AND id=? AND revision=?", q.User, q.ID, q.Previous)
	} else if q.Previous == 0 {
		result, err = db.ExecContext(ctx, "INSERT INTO records(owner,id,revision,summary,content) VALUES(?,?,?,?,?) ON CONFLICT(owner,id) DO NOTHING", q.User, q.ID, rev, []byte(q.Summary), []byte(q.Content))
	} else {
		result, err = db.ExecContext(ctx, "UPDATE records SET revision=?, summary=?, content=? WHERE owner=? AND id=? AND revision=?", rev, []byte(q.Summary), []byte(q.Content), q.User, q.ID, q.Previous)
	}
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return conflict
	}
	return nil
}

func queryCanvasStore(ctx context.Context, db *sql.DB, op string, q recordRequest) (any, error) {
	if op == "canvas" {
		var rev int64
		var project json.RawMessage
		err := db.QueryRowContext(ctx, "SELECT revision,content FROM canvases WHERE owner=?", q.User).Scan(&rev, &project)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		return map[string]any{"rev": rev, "data": project}, nil
	}
	if len(q.Content) > 96<<20 || !bytes.HasPrefix(q.Content, []byte("{")) || !json.Valid(q.Content) {
		return nil, malformed
	}
	r, err := db.ExecContext(ctx, "INSERT INTO canvases(owner, revision, content) SELECT ?,1,? WHERE ?=0 OR EXISTS(SELECT 1 FROM canvases WHERE owner=?) ON CONFLICT(owner) DO UPDATE SET content=excluded.content,revision=canvases.revision+1 WHERE canvases.revision=?", q.User, q.Content, q.Previous, q.User, q.Previous)
	if err != nil {
		return nil, err
	}
	if n, err := r.RowsAffected(); err != nil || n != 1 {
		return nil, conflict
	}
	return q.Previous + 1, nil
}

func saveRunLog(ctx context.Context, db *sql.DB, q recordRequest) (any, error) {
	if !runID.MatchString(q.ID) || (q.Key != "" && !runID.MatchString(q.Key)) {
		return nil, malformed
	}
	if q.Value != "running" && q.Value != "paused" && q.Value != "done" {
		return nil, malformed
	}
	if len(q.Summary) == 0 || len(q.Summary) > 256*1024 || !bytes.HasPrefix(q.Summary, []byte("{")) || !json.Valid(q.Summary) {
		return nil, malformed
	}
	nowMs := time.Now().UnixMilli()
	updated := q.Previous
	if updated <= 0 || updated > nowMs+60_000 {
		updated = nowMs
	}
	_, err := db.ExecContext(
		ctx,
		`INSERT INTO agent_runs(owner,id,thread_id,updated,state,summary)
		 VALUES(?,?,?,?,?,?)
		 ON CONFLICT(owner,id) DO UPDATE SET
		   thread_id=excluded.thread_id,
		   updated=excluded.updated,
		   state=excluded.state,
		   summary=excluded.summary`,
		q.User, q.ID, q.Key, updated, q.Value, []byte(q.Summary),
	)
	if err != nil {
		return nil, err
	}
	if _, err := db.ExecContext(
		ctx,
		`DELETE FROM agent_runs WHERE owner=? AND id NOT IN (
		   SELECT id FROM agent_runs WHERE owner=? ORDER BY updated DESC, id LIMIT ?
		 )`,
		q.User, q.User, maxSavedRunsPerOwner,
	); err != nil {
		return nil, err
	}
	return true, nil
}

func listRunLogs(ctx context.Context, db *sql.DB, q recordRequest) (any, error) {
	if (q.ID != "" && !runID.MatchString(q.ID)) || (q.Key != "" && !runID.MatchString(q.Key)) {
		return nil, malformed
	}
	var (
		rows *sql.Rows
		err  error
	)
	switch {
	case q.ID != "":
		rows, err = db.QueryContext(ctx, "SELECT id,thread_id,updated,state,summary FROM agent_runs WHERE owner=? AND id=?", q.User, q.ID)
	case q.Key != "":
		rows, err = db.QueryContext(ctx, "SELECT id,thread_id,updated,state,summary FROM agent_runs WHERE owner=? AND thread_id=? ORDER BY updated DESC, id LIMIT 30", q.User, q.Key)
	default:
		rows, err = db.QueryContext(ctx, "SELECT id,thread_id,updated,state,summary FROM agent_runs WHERE owner=? ORDER BY updated DESC, id LIMIT 30", q.User)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []runLogEntry{}
	for rows.Next() {
		var row runLogEntry
		var raw []byte
		if err = rows.Scan(&row.ID, &row.ThreadID, &row.Updated, &row.State, &raw); err != nil {
			return nil, err
		}
		row.Summary = json.RawMessage(raw)
		items = append(items, row)
	}
	return items, rows.Err()
}

func queryStartState(ctx context.Context, db *sql.DB, user int64) (any, error) {
	var rev int64
	var p json.RawMessage
	err := db.QueryRowContext(ctx, "SELECT revision,content FROM records WHERE owner=? AND id=?", user, persona).Scan(&rev, &p)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	prefs := map[string]string{}
	rows, err := db.QueryContext(ctx, "SELECT key,value FROM preferences WHERE owner=?", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, v string
		if err = rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		prefs[k] = v
	}
	return map[string]any{"version": rev, "companion": p, "prefs": prefs}, rows.Err()
}

func queryThreadList(ctx context.Context, db *sql.DB, user int64) (any, error) {
	// Keep this predicate identical to the partial index. Opening the sidebar
	// should read only summaries, never the pages containing attachments.
	rows, err := db.QueryContext(ctx, "SELECT summary FROM records WHERE owner=? AND id<>'companion' ORDER BY revision DESC, id", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []json.RawMessage{}
	for rows.Next() {
		var entry []byte
		if err = rows.Scan(&entry); err != nil {
			return nil, err
		}
		entries = append(entries, json.RawMessage(entry))
	}
	return entries, rows.Err()
}

func queryStore(ctx context.Context, db *sql.DB, op string, q recordRequest) (any, error) {
	if q.User <= 0 || q.Previous < 0 {
		return nil, malformed
	}
	switch op {
	case "canvas", "canvas-save":
		return queryCanvasStore(ctx, db, op, q)
	case "run-log":
		return saveRunLog(ctx, db, q)
	case "run-logs":
		return listRunLogs(ctx, db, q)
	case "start":
		return queryStartState(ctx, db, q.User)
	case "preference":
		if (q.Key != "last" && q.Key != "prefs") || len(q.Value) > 512*1024 {
			return nil, malformed
		}
		_, err := db.ExecContext(ctx, "INSERT INTO preferences(owner,key,value) VALUES(?,?,?) ON CONFLICT(owner,key) DO UPDATE SET value=excluded.value", q.User, q.Key, q.Value)
		return true, err
	case "companion":
		if len(q.Content) > 1024*1024 || !bytes.HasPrefix(q.Content, []byte("{")) || !json.Valid(q.Content) {
			return nil, malformed
		}
		q.ID = persona
		q.Summary = nil
		return q.Previous + 1, writeRecord(ctx, db, q, q.Previous+1)
	case "list":
		return queryThreadList(ctx, db, q.User)
	}
	if !threadID.MatchString(q.ID) {
		return nil, malformed
	}
	switch op {
	case "get":
		var data []byte
		err := db.QueryRowContext(ctx, "SELECT content FROM records WHERE owner=? AND id=?", q.User, q.ID).Scan(&data)
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return json.RawMessage(data), err
	case "delete":
		return true, writeRecord(ctx, db, q, 0)
	case "save":
		if len(q.Summary) > 512*1024 || len(q.Content) > 96<<20 {
			return nil, malformed
		}
		type ref struct {
			ID      string
			Updated int64
		}
		var row ref
		var payload struct{ Thread ref }
		if json.Unmarshal(q.Summary, &row) != nil || json.Unmarshal(q.Content, &payload) != nil || row.ID != q.ID || row != payload.Thread || row.Updated <= q.Previous {
			return nil, malformed
		}
		return true, writeRecord(ctx, db, q, row.Updated)
	}
	return nil, malformed
}

func (s *service) storage(w http.ResponseWriter, r *http.Request, c *client) {
	id := c.owner.Load()
	if id <= 0 {
		problem(w, 401, "请重新登录。")
		return
	}
	var q recordRequest
	limit := int64(2 << 20)
	if r.URL.Path == "/local/v1/save" || r.URL.Path == "/local/v1/canvas-save" {
		limit = 128 << 20
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	if err := decoder.Decode(&q); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		problem(w, 400, "本机记录格式或大小不适用。")
		return
	}
	// Large uploads may span a sign-out or a change of account.
	if id != q.User || id != c.owner.Load() {
		problem(w, 403, "账户已切换，请重新打开工作台。")
		return
	}
	data, err := queryStore(r.Context(), s.db, strings.TrimPrefix(r.URL.Path, "/local/v1/"), q)
	switch {
	case errors.Is(err, conflict):
		problem(w, 409, "另一标签页已更改这段记录。")
	case errors.Is(err, malformed):
		problem(w, 400, "记录无效。")
	case err != nil:
		problem(w, 500, "本机保存失败，请检查可用空间。")
	default:
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		// get already returns the JSON document validated by save. Don't
		// marshal another escaped copy of an entire attachment into memory.
		if raw, ok := data.(json.RawMessage); ok {
			_, _ = w.Write(raw)
			return
		}
		_ = json.NewEncoder(w).Encode(data)
	}
}

func portableStoreDir() string {
	exe, err := os.Executable()
	if err != nil || exe == "" {
		return ""
	}
	exeDir := filepath.Dir(exe)
	if !strings.EqualFold(filepath.Base(exeDir), "resources") {
		return ""
	}
	installDir := filepath.Dir(exeDir)
	ptrPath := filepath.Join(installDir, "data-location.json")
	if raw, err := os.ReadFile(ptrPath); err == nil && len(raw) <= 32768 {
		var ptr struct {
			Dir string `json:"dir"`
		}
		if json.Unmarshal(raw, &ptr) == nil {
			custom := strings.TrimSpace(ptr.Dir)
			if custom != "" && filepath.IsAbs(custom) {
				return filepath.Join(filepath.Clean(custom), "store")
			}
		}
	}
	if _, err := os.Stat(filepath.Join(installDir, "Aieyra with.exe")); err == nil {
		return filepath.Join(installDir, "data", "store")
	}
	if st, err := os.Stat(filepath.Join(installDir, "data")); err == nil && st.IsDir() {
		return filepath.Join(installDir, "data", "store")
	}
	return ""
}

func dataFolder() (string, error) {
	if custom := strings.TrimSpace(os.Getenv("WITH_DATA_DIR")); custom != "" && filepath.IsAbs(custom) {
		return filepath.Clean(custom), nil
	}
	if portable := portableStoreDir(); portable != "" {
		return portable, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("无法确定当前用户的数据目录: %w", err)
	}
	return filepath.Join(dir, "Aieyra with", "Library"), nil
}
