package server

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"token-inspector/internal/config"
)

var proxyClient = &http.Client{}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(`{"error":{"message":"` + msg + `"}}`))
}

// NewHandler creates an HTTP handler with default configuration.
func NewHandler(staticFS fs.FS) http.Handler {
	return NewHandlerWithConfig(staticFS, config.DefaultConfig())
}

// NewHandlerWithConfig creates an HTTP handler that serves static files,
// exposes /api/config, and proxies API requests.
func NewHandlerWithConfig(staticFS fs.FS, cfg config.Config) http.Handler {
	return NewHandlerWithConfigPath(staticFS, cfg, "")
}

// NewHandlerWithConfigPath creates an HTTP handler backed by a specific config file path
// so profile switches can persist active_profile while preserving JSONC comments.
func NewHandlerWithConfigPath(staticFS fs.FS, cfg config.Config, configPath string) http.Handler {
	mux := http.NewServeMux()
	fileServer := http.FileServer(http.FS(staticFS))
	assetVersion := fmt.Sprintf("%d", time.Now().Unix())
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			if data, err := fs.ReadFile(staticFS, "index.html"); err == nil {
				html := strings.ReplaceAll(string(data), `"./style.css"`, `"./style.css?v=`+assetVersion+`"`)
				html = strings.ReplaceAll(html, `"./js/ui.js"`, `"./js/ui.js?v=`+assetVersion+`"`)
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				_, _ = w.Write([]byte(html))
				return
			}
		}
		fileServer.ServeHTTP(w, r)
	}))
	mux.HandleFunc("/api/config", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(cfg)
	})
	mux.HandleFunc("/api/config/active-profile", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		var req struct {
			ActiveProfile string `json:"active_profile"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ActiveProfile == "" {
			writeJSONError(w, http.StatusBadRequest, "invalid active_profile payload")
			return
		}
		if _, ok := cfg.Profiles[req.ActiveProfile]; !ok {
			writeJSONError(w, http.StatusBadRequest, "unknown profile")
			return
		}
		cfg.ActiveProfile = req.ActiveProfile
		if configPath != "" {
			if err := config.SetActiveProfile(configPath, req.ActiveProfile); err != nil {
				log.Printf("warning: failed to persist active_profile to %s: %v", configPath, err)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"active_profile": cfg.ActiveProfile})
	})
	mux.HandleFunc("/api/proxy", proxyHandler)
	return mux
}

// proxyHandler forwards requests to the target URL specified in X-Target-URL header.
func proxyHandler(w http.ResponseWriter, r *http.Request) {
	targetStr := r.Header.Get("X-Target-URL")
	if targetStr == "" {
		writeJSONError(w, http.StatusBadRequest, "missing X-Target-URL header")
		return
	}

	targetURL, err := url.Parse(targetStr)
	if err != nil || (targetURL.Scheme != "http" && targetURL.Scheme != "https") || targetURL.Host == "" {
		writeJSONError(w, http.StatusBadRequest, "invalid X-Target-URL")
		return
	}

	outReq, err := http.NewRequestWithContext(r.Context(), r.Method, targetURL.String(), r.Body)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to create upstream request")
		return
	}

	for _, h := range []string{"Content-Type", "Accept", "Authorization"} {
		if v := r.Header.Get(h); v != "" {
			outReq.Header.Set(h, v)
		}
	}

	resp, err := proxyClient.Do(outReq)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "upstream connection failed")
		return
	}
	defer resp.Body.Close()

	for k, vv := range resp.Header {
		lk := lowerHeader(k)
		if lk == "connection" || lk == "transfer-encoding" || lk == "keep-alive" {
			continue
		}
		for _, v := range vv {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)

	flusher, canFlush := w.(http.Flusher)
	buf := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if canFlush {
				flusher.Flush()
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			log.Printf("upstream read error: %v", err)
			break
		}
	}
}

func lowerHeader(h string) string {
	b := []byte(h)
	for i := range b {
		if b[i] >= 'A' && b[i] <= 'Z' {
			b[i] += 32
		}
	}
	return string(b)
}
