package control

import (
	"encoding/json"
	"net"
	"sync"
	"time"

	"github.com/teamflytower/flytower/go/protocol"
	"github.com/teamflytower/flytower/go/router"
)

// A session is one connection to the control socket. Besides requests, it can carry
// subscriptions in the agent's protocol 2 shape (packages/protocol/src/envelope.ts): a
// `subscribe` is answered like a request, then sends `event` frames for its id until a
// `cancel`, with a `ping` frame every so often while any is live.
type session struct {
	c         net.Conn
	router    *router.Router
	pingEvery time.Duration

	wmu sync.Mutex // one writer at a time: responses, events and pings share the connection

	mu   sync.Mutex
	subs map[string]chan struct{}
	ping chan struct{}
	wg   sync.WaitGroup
}

func newSession(c net.Conn, r *router.Router, pingEvery time.Duration) *session {
	if pingEvery <= 0 {
		pingEvery = 30 * time.Second
	}
	return &session{c: c, router: r, pingEvery: pingEvery, subs: map[string]chan struct{}{}}
}

func (s *session) write(line []byte) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_ = s.c.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_, err := s.c.Write(line)
	return err
}

func (s *session) frame(v any) error {
	line, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.write(append(line, '\n'))
}

// handle takes a subscribe or cancel line. It returns false for anything else, which is left
// to be answered as a request.
func (s *session) handle(line []byte) (bool, error) {
	var obj map[string]json.RawMessage
	if json.Unmarshal(line, &obj) != nil || obj == nil {
		return false, nil
	}
	if _, ok := obj["subscribe"]; ok {
		return true, s.subscribe(obj)
	}
	if _, ok := obj["cancel"]; ok {
		return true, s.cancel(obj)
	}
	return false, nil
}

func stringField(obj map[string]json.RawMessage, key string) (string, bool) {
	var v string
	raw := obj[key]
	if len(raw) == 0 || raw[0] != '"' || json.Unmarshal(raw, &v) != nil || v == "" || len(v) > 64 {
		return "", false
	}
	return v, true
}

func (s *session) subscribe(obj map[string]json.RawMessage) error {
	id, okID := stringField(obj, "id")
	verb, okVerb := stringField(obj, "subscribe")
	params, okParams := obj["params"]
	if !okID || !okVerb || !okParams || len(obj) != 3 {
		return s.write(protocol.Fail("unknown", protocol.NewError(protocol.BadRequest, "not a valid subscribe")).Encode())
	}
	if verb != "wakes.follow" {
		return s.write(protocol.Fail(id, protocol.NewError(protocol.UnknownVerb, "unknown subscription "+verb)).Encode())
	}
	if !isEmptyObject(params) {
		return s.write(protocol.Fail(id, protocol.NewError(protocol.InvalidParams, "wakes.follow takes no params")).Encode())
	}
	s.mu.Lock()
	if _, dup := s.subs[id]; dup {
		s.mu.Unlock()
		return s.write(protocol.Fail(id, protocol.NewError(protocol.Conflict, "that id is in use")).Encode())
	}
	done := make(chan struct{})
	s.subs[id] = done
	s.startPingLocked()
	s.mu.Unlock()

	// Follow before answering, so no wake falls between the answer's list and the first event.
	f := s.router.Wakes().Follow()
	recent := []wakeEvent{}
	for _, w := range s.router.Wakes().Recent() {
		recent = append(recent, toEvent(w))
	}
	if err := s.write(protocol.OK(id, map[string]any{"recent": recent}).Encode()); err != nil {
		f.Close()
		return err
	}
	s.wg.Go(func() {
		defer f.Close()
		for {
			select {
			case <-done:
				_ = s.frame(map[string]any{"id": id, "end": true, "reason": "cancelled"})
				return
			case w := <-f.C:
				if n := f.Skipped(); n > 0 {
					_ = s.frame(map[string]any{"id": id, "skipped": n})
				}
				if s.frame(map[string]any{"id": id, "event": toEvent(w)}) != nil {
					return
				}
			}
		}
	})
	return nil
}

type wakeEvent struct {
	Server string `json:"server"`
	At     string `json:"at"`
}

func toEvent(w router.Wake) wakeEvent {
	return wakeEvent{Server: w.Server, At: w.At.UTC().Format(time.RFC3339Nano)}
}

func (s *session) cancel(obj map[string]json.RawMessage) error {
	id, ok := stringField(obj, "id")
	if !ok || string(obj["cancel"]) != "true" || len(obj) != 2 {
		return s.write(protocol.Fail("unknown", protocol.NewError(protocol.BadRequest, "not a valid cancel")).Encode())
	}
	s.mu.Lock()
	done, live := s.subs[id]
	delete(s.subs, id)
	s.mu.Unlock()
	if live {
		close(done)
	}
	return nil
}

// startPingLocked sends a ping frame every so often until the connection closes.
func (s *session) startPingLocked() {
	if s.ping != nil {
		return
	}
	s.ping = make(chan struct{})
	stop := s.ping
	s.wg.Go(func() {
		t := time.NewTicker(s.pingEvery)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-t.C:
				if s.write([]byte("{\"ping\":true}\n")) != nil {
					return
				}
			}
		}
	})
}

// close ends every subscription. The connection is going, so nothing more is sent.
func (s *session) close() {
	_ = s.c.Close()
	s.mu.Lock()
	for id, done := range s.subs {
		close(done)
		delete(s.subs, id)
	}
	if s.ping != nil {
		close(s.ping)
	}
	s.mu.Unlock()
	s.wg.Wait()
}
