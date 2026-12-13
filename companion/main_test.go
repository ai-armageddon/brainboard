package main

import (
	"bytes"
	"context"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestConnection(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	app := &companion{ctx: ctx, stop: stop, claim: token(), key: token()}
	server := httptest.NewUnstartedServer(app)
	app.address = server.Listener.Addr().String()
	server.Start()
	defer server.Close()
	dial := func(site string) (*websocket.Conn, error) {
		s, _, err := websocket.DefaultDialer.Dial("ws://"+app.address+"/", http.Header{"Origin": {site}})
		return s, err
	}
	if conn, err := dial("https://invalid.test"); err == nil {
		conn.Close()
		t.Fatal("wrong origin accepted")
	}
	request := func(action, key string) map[string]string {
		s, err := dial(origin)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		s.SetReadDeadline(time.Now().Add(3 * time.Second))
		s.WriteJSON(map[string]string{"a": action, "code": key})
		var reply map[string]string
		s.ReadJSON(&reply)
		return reply
	}
	ticket := app.claimTicket()
	if request("claim", ticket)["code"] != app.key || request("claim", ticket)["code"] != "" {
		t.Fatal("ticket must work only once")
	}
	if request("pair", "wrong")["t"] != "error" {
		t.Fatal("invalid key")
	}
	if request("status", app.key)["t"] != "installed" {
		t.Fatal("status")
	}
	if request("quit", app.key)["t"] != "bye" || ctx.Err() == nil {
		t.Fatal("quit")
	}
}

func TestDesktopBrowser(t *testing.T) {
	if browserPath() == "" {
		t.Skip("requires installed browser")
	}
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		if r.URL.Path == "/next" {
			w.Write([]byte("<body style='background:purple'>next</body>"))
			return
		}
		w.Write([]byte(`<body style="background:green"><button onclick="document.body.style.background='red'">Click</button><input onkeydown="if(event.key==='Enter' && this.value==='hi') document.body.style.background='yellow'"><a style="position:absolute;left:240px;top:8px" href="/next" target="_blank">More</a></body>`))
	}))
	defer site.Close()
	for range 2 {
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		tab := newTab(ctx)
		t.Cleanup(tab.close)
		send := func(m command) {
			t.Helper()
			if err := tab.apply(m); err != nil {
				t.Fatal(err)
			}
		}
		send(command{A: "resize", W: 800, H: 600})
		if tab.ctx != nil {
			t.Fatal("browser launched before navigation")
		}
		send(command{A: "nav", URL: site.URL})
		wait := func(r, g, b uint32) {
			t.Helper()
			timer := time.After(6 * time.Second)
			for {
				select {
				case <-timer:
					t.Fatalf("no matching frame %d %d %d", r, g, b)
				case frame := <-tab.frames:
					img, err := jpeg.Decode(bytes.NewReader(frame))
					if err != nil {
						t.Fatal(err)
					}
					red, green, blue, _ := img.At(400, 300).RGBA()
					near := func(a, b uint32) bool { return a+12 > b && b+12 > a }
					if near(red>>8, r) && near(green>>8, g) && near(blue>>8, b) {
						return
					}
				}
			}
		}
		wait(0, 128, 0)
		if s := tab.status(); s == nil || !strings.HasPrefix(s.URL, site.URL) {
			t.Fatal("no address")
		}
		click := func(x float64) {
			for _, typ := range []string{"down", "up"} {
				send(command{A: "pointer", Type: typ, X: x / 800, Y: 18.0 / 600})
			}
		}
		click(25)
		wait(255, 0, 0)
		click(100)
		for _, k := range []string{"h", "i", "Enter"} {
			send(command{A: "key", Key: k})
		}
		wait(255, 255, 0)
		click(251)
		select {
		case u := <-tab.popup:
			send(command{A: "nav", URL: u})
		case <-time.After(3 * time.Second):
			t.Fatal("new window did not stay inside the panel")
		}
		wait(128, 0, 128)
		cancel()
		tab.close()
		if tab.ctx.Err() == nil {
			t.Fatal("browser session not released")
		}
	}
}
