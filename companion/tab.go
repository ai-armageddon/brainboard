package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
)

// Use an isolated temporary profile, never the user's existing tabs or cookies.
func browserPath() string {
	paths := []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"}
	switch runtime.GOOS {
	case "darwin":
		paths = nil
		home, _ := os.UserHomeDir()
		for _, base := range []string{"/Applications", filepath.Join(home, "Applications")} {
			for _, app := range []string{"Google Chrome", "Microsoft Edge", "Chromium"} {
				paths = append(paths, filepath.Join(base, app+".app", "Contents/MacOS", app))
			}
		}
	case "windows":
		paths = nil
		for _, base := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			if dir := os.Getenv(base); dir != "" {
				paths = append(paths, filepath.Join(dir, "Google/Chrome/Application/chrome.exe"), filepath.Join(dir, "Microsoft/Edge/Application/msedge.exe"))
			}
		}
	}
	for _, path := range paths {
		if exe, err := exec.LookPath(path); err == nil {
			return exe
		}
	}
	return ""
}
func validURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && len(raw) <= 2000 && u.Hostname() != "" && u.User == nil && (u.Scheme == "https" || u.Scheme == "http")
}

type tab struct {
	parent, ctx     context.Context
	closeBrowser    func()
	frames          chan []byte
	popup           chan string
	refresh, failed chan struct{}
	w, h            int64
	last            state
	buttons         int64
}
type state struct {
	T      string  `json:"t"`
	URL    string  `json:"url"`
	Title  string  `json:"title"`
	Back   bool    `json:"back"`
	Fwd    bool    `json:"fwd"`
	Scroll float64 `json:"scroll"`
}

func newTab(ctx context.Context) *tab {
	return &tab{parent: ctx, w: 1024, h: 640, frames: make(chan []byte, 1), popup: make(chan string, 1), refresh: make(chan struct{}, 1), failed: make(chan struct{}, 1)}
}
func signalOnce(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}
func (t *tab) close() {
	if t.closeBrowser != nil {
		t.closeBrowser()
		t.closeBrowser = nil
	}
}
func (t *tab) start() error {
	path := browserPath()
	if path == "" {
		return errors.New("Install Chrome, Edge or Chromium, then try again.")
	}
	alloc, stop := chromedp.NewExecAllocator(t.parent, chromedp.ExecPath(path), chromedp.Headless,
		chromedp.NoFirstRun, chromedp.NoDefaultBrowserCheck, chromedp.Flag("no-sandbox", false),
		chromedp.Flag("disable-extensions", true), chromedp.Flag("disable-background-networking", true),
		chromedp.Flag("disable-sync", true), chromedp.Flag("disable-notifications", true), chromedp.Flag("mute-audio", true),
		chromedp.Flag("password-store", "basic"), chromedp.Flag("use-mock-keychain", true))
	ctx, cancel := chromedp.NewContext(alloc, chromedp.WithErrorf(func(string, ...any) {}))
	t.ctx = ctx
	t.closeBrowser = func() { cancel(); stop() }
	chromedp.ListenTarget(ctx, func(ev any) {
		switch e := ev.(type) {
		case *page.EventScreencastFrame:
			data, err := base64.StdEncoding.DecodeString(e.Data)
			if err == nil {
				select {
				case <-t.frames:
				default:
				}
				select {
				case t.frames <- data:
				default:
				}
			}
			// Backpressure is driven by changed frames. Static pages have no capture timer.
			time.AfterFunc(45*time.Millisecond, func() {
				if ctx.Err() == nil {
					_ = chromedp.Run(ctx, page.ScreencastFrameAck(e.SessionID))
				}
			})
		case *page.EventFrameNavigated:
			if e.Frame.ParentID == "" {
				if e.Frame.URL != "about:blank" && !strings.HasPrefix(e.Frame.URL, "chrome-error:") && !validURL(e.Frame.URL) {
					signalOnce(t.failed)
				}
				signalOnce(t.refresh)
			}
		case *page.EventLoadEventFired, *page.EventNavigatedWithinDocument:
			signalOnce(t.refresh)
		case *page.EventWindowOpen:
			if e.UserGesture && validURL(e.URL) {
				select {
				case t.popup <- e.URL:
				default:
				}
			}
		case *page.EventJavascriptDialogOpening:
			go chromedp.Run(ctx, page.HandleJavaScriptDialog(false))
		}
	})
	chromedp.ListenBrowser(ctx, func(ev any) {
		if e, ok := ev.(*target.EventTargetCreated); ok && e.TargetInfo.Type == "page" && e.TargetInfo.OpenerID != "" {
			go func() {
				_ = target.CloseTarget(e.TargetInfo.TargetID).Do(cdp.WithExecutor(ctx, chromedp.FromContext(ctx).Browser))
			}()
		}
	})
	err := chromedp.Run(ctx, chromedp.EmulateViewport(t.w, t.h),
		browser.SetDownloadBehavior(browser.SetDownloadBehaviorBehaviorDeny),
		page.SetInterceptFileChooserDialog(true),
		page.StartScreencast().WithFormat(page.ScreencastFormatJpeg).WithQuality(78).WithMaxWidth(1920).WithMaxHeight(1200))
	if err != nil {
		signalOnce(t.failed)
		return errors.New("Couldn’t open the browser. Reopen Brainboard Browser and try again.")
	}
	go func() { <-ctx.Done(); signalOnce(t.failed) }()
	return nil
}
func (t *tab) status() *state {
	if t.ctx == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(t.ctx, 3*time.Second)
	defer cancel()
	ctx = cdp.WithExecutor(ctx, chromedp.FromContext(ctx).Target)
	index, entries, err := page.GetNavigationHistory().Do(ctx)
	if err != nil || index < 0 || int(index) >= len(entries) || !validURL(entries[index].URL) {
		return nil
	}
	entry := entries[index]
	s := state{"page", entry.URL, entry.Title, index > 0 && validURL(entries[index-1].URL), int(index+1) < len(entries), 0}
	if _, _, _, vp, _, size, err := page.GetLayoutMetrics().Do(ctx); err == nil && vp != nil && size != nil {
		extent := size.Height - float64(vp.ClientHeight)
		if extent > 0 {
			s.Scroll = min(1, max(0, float64(vp.PageY)/extent))
		}
	}
	if t.last == s {
		return nil
	}
	t.last = s
	return &s
}

var special = map[string]string{"Enter": kb.Enter, "Tab": kb.Tab, "Escape": kb.Escape, "Backspace": kb.Backspace,
	"Home": kb.Home, "End": kb.End, "Insert": kb.Insert, "Delete": kb.Delete, "PageUp": kb.PageUp, "PageDown": kb.PageDown,
	"ArrowUp": kb.ArrowUp, "ArrowDown": kb.ArrowDown, "ArrowLeft": kb.ArrowLeft, "ArrowRight": kb.ArrowRight, "Space": " "}

func (t *tab) apply(m command) error {
	if m.A == "resize" {
		t.w = min(1920, max(320, m.W))
		t.h = min(1200, max(160, m.H))
	}
	if m.A == "nav" && !validURL(m.URL) {
		return errors.New("Enter a valid website address.")
	}
	if t.ctx == nil {
		if m.A != "nav" {
			return nil
		}
		if err := t.start(); err != nil {
			return err
		}
	}
	ctx, stop := context.WithTimeout(t.ctx, 15*time.Second)
	defer stop()
	ctx = cdp.WithExecutor(ctx, chromedp.FromContext(t.ctx).Target)
	x, y := m.X*float64(t.w-1), m.Y*float64(t.h-1)
	var err error
	switch m.A {
	case "resize":
		err = chromedp.EmulateViewport(t.w, t.h).Do(ctx)
	case "nav":
		t.last = state{}
		var why string
		_, _, why, _, err = page.Navigate(m.URL).Do(ctx)
		if why != "" {
			return errors.New("Couldn’t open this address. Check the site and try again.")
		}
	case "back", "fwd":
		i, entries, e := page.GetNavigationHistory().Do(ctx)
		if m.A == "back" {
			i--
		} else {
			i++
		}
		if e == nil && i >= 0 && i < int64(len(entries)) && validURL(entries[i].URL) {
			err = page.NavigateToHistoryEntry(entries[i].ID).Do(ctx)
		}
	case "reload":
		err = page.Reload().Do(ctx)
	case "pointer", "wheel":
		if m.X < 0 || m.Y < 0 || m.X > 1 || m.Y > 1 {
			return nil
		}
		if m.A == "wheel" {
			err = input.DispatchMouseEvent(input.MouseWheel, x, y).WithDeltaX(min(10000, max(-10000, m.Dx))).WithDeltaY(min(10000, max(-10000, m.Dy))).Do(ctx)
			time.AfterFunc(180*time.Millisecond, func() { signalOnce(t.refresh) })
			break
		}
		button := input.Left
		if m.Button == 1 {
			button = input.Middle
		} else if m.Button == 2 {
			button = input.Right
		}
		typ := input.MouseMoved
		switch m.Type {
		case "down":
			typ = input.MousePressed
			t.buttons = []int64{1, 4, 2}[max(0, min(2, m.Button))]
		case "up":
			typ = input.MouseReleased
			t.buttons = 0
		case "move":
			if t.buttons == 0 {
				button = input.None
			}
		default:
			return nil
		}
		action := input.DispatchMouseEvent(typ, x, y).WithButton(button).WithButtons(t.buttons)
		if typ != input.MouseMoved {
			action = action.WithClickCount(min(3, max(1, m.Count)))
		}
		err = action.Do(ctx)
	case "scroll":
		value := math.Max(0, math.Min(1, m.Fraction))
		err = chromedp.Evaluate(fmt.Sprintf("(() => {const restore = () => window.scrollTo(0, (document.documentElement.scrollHeight-innerHeight)*%f); if(document.readyState==='complete')restore(); else window.addEventListener('load',restore,{once:true})})()", value), nil).Do(ctx)
		time.AfterFunc(250*time.Millisecond, func() { signalOnce(t.refresh) })
	case "text":
		err = input.InsertText(m.Text).Do(ctx)
	case "key":
		key := special[m.Key]
		if key == "" && utf8.RuneCountInString(m.Key) == 1 {
			key = m.Key
		}
		if key == "" {
			return nil
		}
		var mod input.Modifier
		if m.Ctrl {
			mod |= input.ModifierCtrl
		}
		if m.Alt {
			mod |= input.ModifierAlt
		}
		if m.Meta {
			mod |= input.ModifierMeta
		}
		if m.Shift {
			mod |= input.ModifierShift
		}
		err = chromedp.KeyEvent(key, chromedp.KeyModifiers(mod)).Do(ctx)
	}
	if err != nil {
		return errors.New("That action didn’t finish. Try again.")
	}
	return nil
}
