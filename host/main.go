package main

import (
	"context"
	"embed"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"
)

//go:embed all:public
var packaged embed.FS

var version = "dev"

func (s *service) static(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	switch name {
	case "", "workbench":
		if s.browser(w, r, true) == nil {
			http.Error(w, "Too many windows", 429)
			return
		}
		name = "studio.html"
		w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:; script-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; connect-src 'self' blob: data: https:")
	case "canvas":
		// Only the existing workbench can embed the editor. Reuse its session.
		if r.Header.Get("Sec-Fetch-Dest") != "iframe" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
			http.NotFound(w, r)
			return
		}
		name = "studio.html"
		w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'; frame-src 'self'; form-action 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob: data: https:")
	case "home":
		if r.Header.Get("Sec-Fetch-Dest") != "iframe" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
			http.NotFound(w, r)
			return
		}
		name = "home.html"
		w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'; frame-src 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'")
	case "workbench-media":
		if r.Header.Get("Sec-Fetch-Dest") != "iframe" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
			http.NotFound(w, r)
			return
		}
		name = "preview.html"
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox allow-scripts; base-uri 'none'; frame-ancestors 'self'; form-action 'none'; connect-src https:; img-src blob:; media-src blob:; style-src 'unsafe-inline'; script-src 'self'")
	default:
		if !fs.ValidPath(name) || strings.Contains(name, "\\") {
			http.NotFound(w, r)
			return
		}
		lower := strings.ToLower(name)
		if strings.HasSuffix(lower, ".html") || strings.HasSuffix(lower, ".htm") || strings.HasSuffix(lower, ".svg") {
			w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "private, max-age=604800, immutable")
	}
	http.ServeFileFS(w, r, s.assets, name)
}
func openBrowser(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		return exec.Command("open", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}
func init() {
	_ = mime.AddExtensionType(".js", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".mjs", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".css", "text/css; charset=utf-8")
}
func run() error {
	mode := "--web"
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	if mode == "--version" {
		fmt.Printf("Aieyra with %s (%s/%s)\n", version, runtime.GOOS, runtime.GOARCH)
		return nil
	}
	if mode != "--desktop" && mode != "--web" && mode != "--no-open" {
		return fmt.Errorf("use --web, --no-open, --desktop or --version")
	}
	dir, err := dataFolder()
	if err != nil {
		return err
	}
	db, err := openStore(dir)
	if err != nil {
		return err
	}
	defer db.Close()
	assets, err := fs.Sub(packaged, "public")
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	origin := "http://" + listener.Addr().String()
	handler := newService(origin, publicAPI, db, assets)
	if mode == "--desktop" && os.Getenv("WITH_NATIVE_PIPE") == "1" {
		if err := handler.configureDesktop(dir, os.Stdin); err != nil {
			return err
		}
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 75 * time.Second, MaxHeaderBytes: 32 << 10}
	ctx, done := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer done()
	if mode == "--desktop" {
		go func() { _, _ = io.Copy(io.Discard, os.Stdin); done() }()
	}
	finish := make(chan struct{})
	go func() {
		<-ctx.Done()
		drain, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_ = server.Shutdown(drain)
		close(finish)
	}()
	page := origin + "/workbench"
	fmt.Println(page)
	if mode == "--web" {
		fmt.Println("Aieyra with  |  Ctrl+C to stop WebUI")
		if err := openBrowser(page); err != nil {
			fmt.Println("Open the URL above in your browser.")
		}
	}
	if err := server.Serve(listener); err != http.ErrServerClosed {
		return err
	}
	<-finish
	return nil
}
func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
