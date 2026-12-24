package main

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestCanvasOwnerAndRevision(t *testing.T) {
	db, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	q := recordRequest{User: 3, Content: json.RawMessage(`{"story":"synthetic"}`)}
	if _, err = queryStore(ctx, db, "canvas-save", q); err != nil {
		t.Fatal(err)
	}
	if _, err = queryStore(ctx, db, "canvas-save", q); !errors.Is(err, conflict) {
		t.Fatal("canvas conflict", err)
	}
	q.User = 4
	row, err := queryStore(ctx, db, "canvas", q)
	if err != nil || row.(map[string]any)["rev"] != int64(0) {
		t.Fatal("owner", err)
	}
	q.Previous = 1
	if _, err = queryStore(ctx, db, "canvas-save", q); !errors.Is(err, conflict) {
		t.Fatal("orphan", err)
	}
	q.User = 3
	if _, err = queryStore(ctx, db, "canvas-save", q); err != nil {
		t.Fatal(err)
	}
	rows, err := queryStore(ctx, db, "list", q)
	if bytes, _ := json.Marshal(rows); err != nil || string(bytes) != "[]" {
		t.Fatal("leaked into chat", string(bytes), err)
	}
}
