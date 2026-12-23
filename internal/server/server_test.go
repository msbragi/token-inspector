package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestStaticServing(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte(`<link href="./style.css"><script src="./js/ui.js"></script><h1>Hello</h1>`)},
	}
	handler := NewHandler(fsys)

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", w.Code)
	}
	if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
		t.Errorf("expected Cache-Control to include no-store, got %q", w.Header().Get("Cache-Control"))
	}
	body := w.Body.String()
	if !strings.Contains(body, "<h1>Hello</h1>") || !strings.Contains(body, "./style.css?v=") || !strings.Contains(body, "./js/ui.js?v=") {
		t.Errorf("expected cache-busted asset URLs in body, got: %s", body)
	}
}

func TestProxyJSONForwarding(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Errorf("missing or wrong Authorization header: %s", r.Header.Get("Authorization"))
		}
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		_ = json.Unmarshal(body, &payload)
		if payload["model"] != "test-model" {
			t.Errorf("expected model 'test-model', got %v", payload["model"])
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, `{"status":"ok","data":[1,2,3]}`)
	}))
	defer upstream.Close()

	handler := NewHandler(fstest.MapFS{})
	req := httptest.NewRequest(http.MethodPost, "/api/proxy", strings.NewReader(`{"model":"test-model","messages":[]}`))
	req.Header.Set("X-Target-URL", upstream.URL+"/v1/chat/completions")
	req.Header.Set("Authorization", "Bearer test-token")
	req.Header.Set("Content-Type", "application/json")

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", w.Code)
	}
	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response JSON: %v", err)
	}
	if resp["status"] != "ok" {
		t.Errorf("expected status 'ok', got %v", resp["status"])
	}
}

func TestProxySSEStreaming(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		flusher := w.(http.Flusher)

		fmt.Fprint(w, ": keep-alive\n\n")
		flusher.Flush()
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"Hello"}}]}`+"\n\n")
		flusher.Flush()
		fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer upstream.Close()

	handler := NewHandler(fstest.MapFS{})
	req := httptest.NewRequest(http.MethodPost, "/api/proxy", strings.NewReader(`{}`))
	req.Header.Set("X-Target-URL", upstream.URL+"/v1/chat/completions")

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", w.Code)
	}
	body := w.Body.String()
	if !strings.Contains(body, ": keep-alive") || !strings.Contains(body, "data: [DONE]") {
		t.Errorf("unexpected SSE body: %s", body)
	}
}

func TestProxyInvalidTargetURL(t *testing.T) {
	handler := NewHandler(fstest.MapFS{})
	tests := []struct {
		name    string
		headers map[string]string
	}{
		{name: "missing header", headers: map[string]string{}},
		{name: "empty header", headers: map[string]string{"X-Target-URL": ""}},
		{name: "invalid scheme", headers: map[string]string{"X-Target-URL": "ftp://example.com"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/proxy", strings.NewReader(`{}`))
			for k, v := range tt.headers {
				req.Header.Set(k, v)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)

			if w.Code != http.StatusBadRequest {
				t.Errorf("expected status 400, got %d", w.Code)
			}
			if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
				t.Errorf("expected application/json Content-Type, got %q", ct)
			}
			var resp map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("failed to parse error JSON: %v", err)
			}
			errObj, ok := resp["error"].(map[string]any)
			if !ok || errObj["message"] == nil {
				t.Errorf("expected error.message in response, got: %v", resp)
			}
		})
	}
}

func TestProxyUnreachableUpstream(t *testing.T) {
	closed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	closedURL := closed.URL
	closed.Close()

	handler := NewHandler(fstest.MapFS{})
	req := httptest.NewRequest(http.MethodPost, "/api/proxy", strings.NewReader(`{}`))
	req.Header.Set("X-Target-URL", closedURL+"/nonexistent")

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusBadGateway {
		t.Errorf("expected status 502, got %d", w.Code)
	}
	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse error JSON: %v", err)
	}
	errObj, ok := resp["error"].(map[string]any)
	if !ok || errObj["message"] == nil {
		t.Errorf("expected error.message in response, got: %v", resp)
	}
}

func TestConfigEndpoint(t *testing.T) {
	handler := NewHandler(fstest.MapFS{})
	req := httptest.NewRequest(http.MethodGet, "/api/config", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse /api/config JSON: %v", err)
	}
	if resp["active_profile"] != "llamacpp-local" {
		t.Errorf("expected active_profile llamacpp-local, got %v", resp["active_profile"])
	}
}
