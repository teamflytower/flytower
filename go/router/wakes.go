package router

import (
	"slices"
	"sync"
	"time"
)

// Wake is a player trying to join a sleeping server (#385). The panel follows wakes over the
// control socket and starts the server.
type Wake struct {
	Server string    `json:"server"`
	At     time.Time `json:"-"`
}

const (
	// wakeEvery is the most often one server's wakes are passed on. A player who retries,
	// or a few friends joining together, still wake the server once.
	wakeEvery = 5 * time.Second
	// wakeRecent is how long a wake is remembered, for a panel that wasn't listening when it
	// came (it was restarting, say).
	wakeRecent = 2 * time.Minute
	// wakeQueue is how many wakes a slow follower may fall behind by before some are dropped.
	wakeQueue = 32
)

// Wakes passes wakes on to whoever follows them.
type Wakes struct {
	now func() time.Time

	mu        sync.Mutex
	last      map[string]time.Time
	followers map[*WakeFollower]struct{}
}

// WakeFollower receives wakes until it's closed.
type WakeFollower struct {
	C <-chan Wake
	c chan Wake
	w *Wakes

	mu      sync.Mutex
	skipped int
}

func newWakes(now func() time.Time) *Wakes {
	return &Wakes{now: now, last: map[string]time.Time{}, followers: map[*WakeFollower]struct{}{}}
}

// Add records a join attempt on a sleeping server, passing it on unless the same server woke
// moments ago.
func (w *Wakes) Add(server string) {
	now := w.now()
	w.mu.Lock()
	defer w.mu.Unlock()
	if last, ok := w.last[server]; ok && now.Sub(last) < wakeEvery {
		return
	}
	w.last[server] = now
	for name, at := range w.last {
		if now.Sub(at) > wakeRecent {
			delete(w.last, name)
		}
	}
	wake := Wake{Server: server, At: now}
	for f := range w.followers {
		select {
		case f.c <- wake:
		default:
			f.mu.Lock()
			f.skipped++
			f.mu.Unlock()
		}
	}
}

// Recent lists the servers woken in the last two minutes, oldest first.
func (w *Wakes) Recent() []Wake {
	now := w.now()
	w.mu.Lock()
	defer w.mu.Unlock()
	out := []Wake{}
	for server, at := range w.last {
		if now.Sub(at) <= wakeRecent {
			out = append(out, Wake{Server: server, At: at})
		}
	}
	slices.SortFunc(out, func(a, b Wake) int { return a.At.Compare(b.At) })
	return out
}

// Follow starts passing wakes to a new follower.
func (w *Wakes) Follow() *WakeFollower {
	c := make(chan Wake, wakeQueue)
	f := &WakeFollower{C: c, c: c, w: w}
	w.mu.Lock()
	w.followers[f] = struct{}{}
	w.mu.Unlock()
	return f
}

// Skipped returns how many wakes were dropped since it was last asked, and resets the count.
func (f *WakeFollower) Skipped() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := f.skipped
	f.skipped = 0
	return n
}

// Close stops the follower. Its channel isn't closed, so a reader must stop by itself.
func (f *WakeFollower) Close() {
	f.w.mu.Lock()
	delete(f.w.followers, f)
	f.w.mu.Unlock()
}
