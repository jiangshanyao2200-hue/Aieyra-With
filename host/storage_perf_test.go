package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const sampleID = "3843cd99-381f-4d0c-b945-f9ce482fa584"

func TestUpgradeHistoryIndex(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite", dir+"/workbench.sqlite3")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE records (owner INTEGER NOT NULL, id TEXT NOT NULL,
		revision INTEGER NOT NULL, summary BLOB, content BLOB NOT NULL,
		PRIMARY KEY(owner,id)) WITHOUT ROWID;
		INSERT INTO records VALUES (7,'a',1,'{"title":"old"}','{}'),
			(7,'b',2,'{"title":"new"}','{}'),(8,'c',3,'{"title":"other"}','{}'),
			(7,'companion',4,NULL,'{}');`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		db = testDB(t, dir)
		entries, err := queryStore(t.Context(), db, "list", recordRequest{User: 7})
		b, _ := json.Marshal(entries)
		if err != nil || string(b) != `[{"title":"new"},{"title":"old"}]` {
			t.Fatal(string(b), err)
		}
		db.Close()
	}
}

type switchOnRead struct {
	io.Reader
	client *client
}

func (r switchOnRead) Read(p []byte) (int, error) {
	r.client.assign(8, 0, 0)
	return r.Reader.Read(p)
}

func TestStorageAccountChangeAndBodyBoundary(t *testing.T) {
	s := newService("", "", testDB(t, t.TempDir()), nil)
	c := new(client)
	body := `{"user":7,"key":"last","value":"old"}`
	for _, tc := range []struct {
		reader io.Reader
		want   int
	}{
		{switchOnRead{strings.NewReader(body), c}, 403},
		{strings.NewReader(body + "{}"), 400},
		{strings.NewReader(body + "x"), 400},
	} {
		c.assign(7, 0, 0)
		out := httptest.NewRecorder()
		s.storage(out, httptest.NewRequest("POST", "/local/v1/preference", tc.reader), c)
		if out.Code != tc.want {
			t.Errorf("got %d, want %d", out.Code, tc.want)
		}
	}
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM preferences").Scan(&n); err != nil || n != 0 {
		t.Fatalf("unexpected write %v %d", err, n)
	}
}

func TestStoreReadResponse(t *testing.T) {
	s := newService("", "", testDB(t, t.TempDir()), nil)
	c := new(client)
	c.assign(7, 0, 0)
	body := `{"user":7,"id":"` + sampleID + `"}`
	get := func(want string) {
		t.Helper()
		out := httptest.NewRecorder()
		s.storage(out, httptest.NewRequest("POST", "/local/v1/get", strings.NewReader(body)), c)
		if out.Code != 200 || !bytes.Equal(bytes.TrimSpace(out.Body.Bytes()), []byte(want)) {
			t.Fatal(out.Code, out.Body.String())
		}
	}
	get("null")
	head := `{"id":"` + sampleID + `","updated":1}`
	content := `{"thread":` + head + `,"blobs":["data:text/plain;base64,YQ=="]}`
	if _, err := queryStore(t.Context(), s.db, "save", recordRequest{User: 7, ID: sampleID, Summary: json.RawMessage(head), Content: json.RawMessage(content)}); err != nil {
		t.Fatal(err)
	}
	get(content)
}

type emptyResponse struct{ headers http.Header }

func (w emptyResponse) Header() http.Header         { return w.headers }
func (w emptyResponse) Write(p []byte) (int, error) { return io.Discard.Write(p) }
func (w emptyResponse) WriteHeader(n int) {
	if n != 200 {
		panic(n)
	}
}

// Include SQLite, object decoding and HTTP serialization. Exclude fixture creation.
func BenchmarkLoadThread(b *testing.B) {
	db, err := openStore(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	s := newService("", "", db, nil)
	c := new(client)
	c.assign(7, 0, 0)
	q := recordRequest{User: 7, ID: sampleID, Summary: json.RawMessage(`{"id":"` + sampleID + `","updated":1}`)}
	q.Content = json.RawMessage(`{"thread":` + string(q.Summary) + `,"blobs":["data:image/png;base64,` + strings.Repeat("YQAB", 1<<20) + `"]}`)
	if _, err := queryStore(b.Context(), db, "save", q); err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(len(q.Content)))
	b.ReportAllocs()
	for b.Loop() {
		r := httptest.NewRequest("POST", "/local/v1/get", strings.NewReader(`{"user":7,"id":"`+sampleID+`"}`))
		s.storage(emptyResponse{http.Header{}}, r, c)
	}
}

func BenchmarkHistoryList(b *testing.B) {
	db, err := openStore(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		b.Fatal(err)
	}
	defer tx.Rollback()
	for i := 0; i < 2000; i++ {
		id := fmt.Sprintf("%08x-381f-4d0c-b945-f9ce482fa584", i)
		_, err = tx.Exec("INSERT INTO records VALUES(?,?,?,?,zeroblob(8192))", 7, id, i+1, []byte(fmt.Sprintf(`{"id":"%s","updated":%d,"title":"聊天内容"}`, id, i+1)))
		if err != nil {
			b.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		rows, err := queryStore(b.Context(), db, "list", recordRequest{User: 7})
		if err != nil || len(rows.([]json.RawMessage)) != 2000 {
			b.Fatal(err)
		}
	}
}
