// Brainboard Browser. The only idle resource is a blocking loopback listener.
// The standalone app has no login item, update loop, Node runtime or bundled browser.
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"runtime/debug"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Set at build time for self-hosted releases. Never take an origin from a web request.
var origin = "https://brainboard.ink"

// The site admin service uses 5318. Version the locally issued tickets and keys
// so the site can still reach older companions without trying a key on both ports.
const address = "127.0.0.1:45318"

func token() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return "v2-" + hex.EncodeToString(b[:])
}

func openURL(url string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("/usr/bin/open", url)
	case "windows":
		cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	return cmd.Run()
}

func main() {
	ln, err := net.Listen("tcp4", address)
	if err != nil {
		_ = openURL(origin + "/browser/#running")
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	app := &companion{ctx: ctx, stop: stop, claim: token(), key: token(), address: address}
	// If the setup page was closed or the site was unavailable, do not leave
	// an unreachable listener on the machine. Relaunching starts setup again.
	expiry := time.AfterFunc(3*time.Minute, func() {
		if app.claimTicket() != "" {
			stop()
		}
	})
	defer expiry.Stop()
	srv := &http.Server{Handler: app, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8192}
	go func() { <-ctx.Done(); srv.Close() }()
	go func() {
		// Only this single-use setup ticket goes into the URL, never the connection key.
		if openURL(origin+"/browser/#connect="+app.claimTicket()) != nil {
			stop()
		}
	}()
	_ = srv.Serve(ln)
	app.mu.Lock()
	app.closing = true
	app.mu.Unlock()
	app.wg.Wait()
}

type companion struct {
	ctx                 context.Context
	stop                context.CancelFunc
	address, claim, key string
	mu                  sync.Mutex
	active, closing     bool
	wg                  sync.WaitGroup
}

func (c *companion) claimTicket() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.claim
}

func same(a, b string) bool { return a != "" && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func (c *companion) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != c.address || r.URL.Path != "/" || r.Header.Get("Origin") != origin {
		http.Error(w, "Forbidden", 403)
		return
	}
	upgrade := websocket.Upgrader{CheckOrigin: func(req *http.Request) bool { return req.Header.Get("Origin") == origin }}
	socket, err := upgrade.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer socket.Close()
	socket.SetReadLimit(65536)
	socket.SetReadDeadline(time.Now().Add(8 * time.Second))
	socket.SetWriteDeadline(time.Now().Add(10 * time.Second))
	var hello struct{ A, Code string }
	if socket.ReadJSON(&hello) != nil {
		return
	}
	if hello.A == "claim" {
		c.mu.Lock()
		ok := same(c.claim, hello.Code)
		if ok {
			c.claim = ""
		}
		c.mu.Unlock()
		if ok {
			socket.WriteJSON(map[string]string{"t": "installed", "code": c.key})
		}
		return
	}
	if !same(c.key, hello.Code) {
		socket.WriteJSON(problem("Pairing code didn’t match. Open Brainboard Browser on this device to reconnect."))
		return
	}
	if hello.A == "status" {
		socket.WriteJSON(map[string]string{"t": "installed"})
		return
	}
	if hello.A == "quit" {
		socket.WriteJSON(map[string]string{"t": "bye"})
		c.stop()
		return
	}
	if hello.A != "pair" {
		return
	}
	c.mu.Lock()
	if c.active || c.closing {
		c.mu.Unlock()
		socket.WriteJSON(problem("Full browser is in use on another board."))
		return
	}
	c.active = true
	c.wg.Add(1)
	c.mu.Unlock()
	defer func() { c.mu.Lock(); c.active = false; c.mu.Unlock(); c.wg.Done() }()
	serveBoard(c.ctx, socket)
	// Return frame buffers to the OS when the board sleeps.
	debug.FreeOSMemory()
}

func problem(msg string) map[string]string { return map[string]string{"t": "error", "message": msg} }

type command struct {
	A, URL, Type, Key, Text string
	X, Y, Dx, Dy, Fraction  float64
	W, H, Button, Count     int64
	Ctrl, Meta, Alt, Shift  bool
}

// No tab exists until the driver navigates. A dead or frozen board cannot leave Chrome running.
func serveBoard(parent context.Context, socket *websocket.Conn) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	commands := make(chan command, 128)
	go func() {
		defer cancel()
		for {
			socket.SetReadDeadline(time.Now().Add(75 * time.Second))
			var msg command
			if socket.ReadJSON(&msg) != nil {
				return
			}
			if msg.A == "awake" {
				continue
			}
			select {
			case commands <- msg:
			case <-ctx.Done():
				return
			default:
				if msg.A != "pointer" || msg.Type != "move" {
					return
				}
			}
		}
	}()
	if socket.WriteJSON(map[string]string{"t": "ready", "native": "1"}) != nil {
		return
	}
	tab := newTab(ctx)
	defer tab.close()
	for {
		select {
		case <-ctx.Done():
			return
		case msg := <-commands:
			if err := tab.apply(msg); err != nil {
				socket.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if socket.WriteJSON(problem(err.Error())) != nil {
					return
				}
			}
		case frame := <-tab.frames:
			socket.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if socket.WriteMessage(websocket.BinaryMessage, frame) != nil {
				return
			}
		case <-tab.refresh:
			if status := tab.status(); status != nil {
				socket.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if socket.WriteJSON(status) != nil {
					return
				}
			}
		case url := <-tab.popup:
			if validURL(url) {
				_ = tab.apply(command{A: "nav", URL: url})
			}
		case <-tab.failed:
			return
		}
	}
}
