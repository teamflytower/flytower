package control

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"path/filepath"
	"testing"
	"time"
)

func dialSocket(t *testing.T, s *Server) (net.Conn, *bufio.Reader) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "router.sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() { _ = s.Serve(ctx, ln) }()
	c, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	return c, bufio.NewReader(c)
}

func readFrame(t *testing.T, r *bufio.Reader) map[string]json.RawMessage {
	t.Helper()
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var f map[string]json.RawMessage
	if err := json.Unmarshal(line, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestWakesFollow(t *testing.T) {
	s := newServer(t)
	s.PingEvery = 50 * time.Millisecond
	s.Router.Wakes().Add("creative") // came while nobody listened
	c, r := dialSocket(t, s)

	_, _ = c.Write([]byte(`{"id":"w","subscribe":"wakes.follow","params":{}}` + "\n"))
	f := readFrame(t, r)
	var result struct {
		Recent []struct{ Server, At string }
	}
	if string(f["ok"]) != "true" || json.Unmarshal(f["result"], &result) != nil ||
		len(result.Recent) != 1 || result.Recent[0].Server != "creative" {
		t.Fatalf("answer %s", f["result"])
	}

	s.Router.Wakes().Add("survival")
	for {
		f = readFrame(t, r)
		if _, ping := f["ping"]; !ping {
			break
		}
	}
	if string(f["id"]) != `"w"` || string(f["event"]) == "" {
		t.Fatalf("event %v", f)
	}
	var ev struct{ Server, At string }
	if json.Unmarshal(f["event"], &ev) != nil || ev.Server != "survival" || ev.At == "" {
		t.Errorf("event %s", f["event"])
	}

	// Requests still work on the same connection.
	_, _ = c.Write(request("p", "ping", `{}`))
	for {
		f = readFrame(t, r)
		if _, ping := f["ping"]; !ping {
			break
		}
	}
	if string(f["id"]) != `"p"` || string(f["ok"]) != "true" {
		t.Errorf("ping %v", f)
	}

	_, _ = c.Write([]byte(`{"id":"w","cancel":true}` + "\n"))
	for {
		f = readFrame(t, r)
		if _, ping := f["ping"]; !ping {
			break
		}
	}
	if string(f["end"]) != "true" || string(f["reason"]) != `"cancelled"` {
		t.Errorf("end %v", f)
	}
}

func TestWakesFollowRefused(t *testing.T) {
	s := newServer(t)
	c, r := dialSocket(t, s)
	for _, tc := range []struct{ line, code string }{
		{`{"id":"a","subscribe":"routes.follow","params":{}}`, "unknown_verb"},
		{`{"id":"b","subscribe":"wakes.follow","params":{"x":1}}`, "invalid_params"},
		{`{"id":"c","subscribe":"wakes.follow"}`, "bad_request"},
	} {
		_, _ = c.Write([]byte(tc.line + "\n"))
		var e struct{ Error struct{ Code string } }
		f := readFrame(t, r)
		b, _ := json.Marshal(f)
		if json.Unmarshal(b, &e) != nil || e.Error.Code != tc.code {
			t.Errorf("%s: %s", tc.line, b)
		}
	}
	_, _ = c.Write([]byte(`{"id":"d","subscribe":"wakes.follow","params":{}}` + "\n"))
	readFrame(t, r)
	_, _ = c.Write([]byte(`{"id":"d","subscribe":"wakes.follow","params":{}}` + "\n"))
	if f := readFrame(t, r); string(f["ok"]) != "false" {
		t.Errorf("a second subscription with the same id: %v", f)
	}
}
