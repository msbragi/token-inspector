package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStripJSONComments(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{
			name:     "no comments",
			input:    `{"key": "value"}`,
			expected: `{"key": "value"}`,
		},
		{
			name:     "single line comment",
			input:    `{"key": "value"} // comment`,
			expected: `{"key": "value"} `,
		},
		{
			name:     "multi line comment",
			input:    `{"key": /* inline */ "value"}`,
			expected: `{"key":  "value"}`,
		},
		{
			name:     "comment with url slashes",
			input:    `{"url": "https://example.com"} // comment`,
			expected: `{"url": "https://example.com"} `,
		},
		{
			name:     "escaped quotes in string",
			input:    `{"key": "value with \" quote"}`,
			expected: `{"key": "value with \" quote"}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := string(StripJSONComments([]byte(tt.input)))
			if got != tt.expected {
				t.Errorf("StripJSONComments() = %q, want %q", got, tt.expected)
			}
		})
	}
}

func TestDefaultConfig(t *testing.T) {
	cfg := DefaultConfig()

	if len(cfg.Profiles) != 3 {
		t.Errorf("Expected 3 default profiles, got %d", len(cfg.Profiles))
	}

	foundLlama := false
	foundVllm := false
	foundOpenAI := false
	for name, p := range cfg.Profiles {
		if name == "llamacpp-local" {
			foundLlama = true
			if p.BaseURL != "http://127.0.0.1:8080/v1" {
				t.Errorf("Expected llamacpp-local BaseURL to be 'http://127.0.0.1:8080/v1', got '%s'", p.BaseURL)
			}
			if !p.AssistantPrefill || !p.RawCompletions {
				t.Error("Expected llamacpp-local AssistantPrefill and RawCompletions to be true")
			}
		}
		if name == "vllm-local" {
			foundVllm = true
			if p.BaseURL != "http://127.0.0.1:8000/v1" {
				t.Errorf("Expected vllm-local BaseURL to be 'http://127.0.0.1:8000/v1', got '%s'", p.BaseURL)
			}
			if !p.AssistantPrefill || !p.RawCompletions {
				t.Error("Expected vllm-local AssistantPrefill and RawCompletions to be true")
			}
		}
		if name == "openai-compat" {
			foundOpenAI = true
			if p.BaseURL != "http://127.0.0.1:8082/v1" {
				t.Errorf("Expected openai-compat BaseURL to be 'http://127.0.0.1:8082/v1', got '%s'", p.BaseURL)
			}
			if p.AssistantPrefill {
				t.Error("Expected openai-compat AssistantPrefill to be false")
			}
		}
	}

	if !foundLlama || !foundVllm || !foundOpenAI {
		t.Error("Default profiles not found correctly")
	}

	if cfg.Defaults.Temperature != 1.0 {
		t.Errorf("Expected default temperature 1.0, got %f", cfg.Defaults.Temperature)
	}
	if cfg.Defaults.MaxNewTokens != 64 {
		t.Errorf("Expected default max_new_tokens 64, got %d", cfg.Defaults.MaxNewTokens)
	}
}

func TestLoad_EmptyPath(t *testing.T) {
	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load(\"\") returned error: %v", err)
	}
	if len(cfg.Profiles) == 0 {
		t.Error("Expected profiles to be populated from defaults")
	}
}

func TestLoad_MissingExplicitPath(t *testing.T) {
	_, err := Load("/does/not/exist/config.json")
	if err == nil {
		t.Error("Expected error for missing explicit path, got nil")
	}
}

func TestLoad_FallbackToDefault(t *testing.T) {
	tmpDir := t.TempDir()
	oldWd, _ := os.Getwd()
	defer func() {
		if err := os.Chdir(oldWd); err != nil {
			t.Fatalf("failed to restore working directory: %v", err)
		}
	}()

	if err := os.Chdir(tmpDir); err != nil {
		t.Fatalf("failed to change directory: %v", err)
	}

	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load(\"\") in empty dir returned error: %v", err)
	}

	if len(cfg.Profiles) != 3 {
		t.Errorf("Expected 3 default profiles, got %d", len(cfg.Profiles))
	}
}

func TestLoad_ExplicitFile(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.json")

	content := `{
		"active_profile": "custom",
		"profiles": {
			"custom": {
				"label": "Custom Profile",
				"base_url": "http://localhost:1234/v1",
				"default_model": "test-model"
			}
		},
		"defaults": {
			"temperature": 0.5,
			"max_new_tokens": 512
		}
	}`

	if err := os.WriteFile(configPath, []byte(content), 0644); err != nil {
		t.Fatalf("failed to write test config: %v", err)
	}

	cfg, err := Load(configPath)
	if err != nil {
		t.Fatalf("Load(%s) returned error: %v", configPath, err)
	}

	if cfg.ActiveProfile != "custom" {
		t.Errorf("Expected active profile 'custom', got '%s'", cfg.ActiveProfile)
	}

	if len(cfg.Profiles) != 1 {
		t.Fatalf("Expected 1 profile, got %d", len(cfg.Profiles))
	}

	customProfile, ok := cfg.Profiles["custom"]
	if !ok {
		t.Fatal("Custom profile not found in map")
	}
	if customProfile.Label != "Custom Profile" {
		t.Errorf("Expected label 'Custom Profile', got '%s'", customProfile.Label)
	}

	if cfg.Defaults.Temperature != 0.5 {
		t.Errorf("Expected temperature 0.5, got %f", cfg.Defaults.Temperature)
	}
	if cfg.Defaults.MaxNewTokens != 512 {
		t.Errorf("Expected max_new_tokens 512, got %d", cfg.Defaults.MaxNewTokens)
	}
}

func TestLoad_WithComments(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.jsonc")

	content := `{
		// Active profile selection
		"active_profile": "commented", /* Inline comment */
		"profiles": {
			"commented": {
				"label": "Commented Profile",
				"base_url": "http://example.com/v1" // URL with slashes
			}
		}
	}`

	if err := os.WriteFile(configPath, []byte(content), 0644); err != nil {
		t.Fatalf("failed to write test config: %v", err)
	}

	cfg, err := Load(configPath)
	if err != nil {
		t.Fatalf("Load(%s) returned error: %v", configPath, err)
	}

	if cfg.ActiveProfile != "commented" {
		t.Errorf("Expected active profile 'commented', got '%s'", cfg.ActiveProfile)
	}
	if len(cfg.Profiles) != 1 {
		t.Error("Profiles not parsed correctly with comments")
	}
}

func TestLoad_DefaultsFilled(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.json")

	content := `{
		"profiles": {
			"minimal": {
				"label": "Minimal",
				"base_url": "http://localhost/v1"
			}
		}
	}`

	if err := os.WriteFile(configPath, []byte(content), 0644); err != nil {
		t.Fatalf("failed to write test config: %v", err)
	}

	cfg, err := Load(configPath)
	if err != nil {
		t.Fatalf("Load(%s) returned error: %v", configPath, err)
	}

	if cfg.Defaults.TopLogprobs != 20 {
		t.Errorf("Expected default top_logprobs 20, got %d", cfg.Defaults.TopLogprobs)
	}
	if cfg.Defaults.Temperature != 1.0 {
		t.Errorf("Expected default temperature 1.0, got %f", cfg.Defaults.Temperature)
	}
	if cfg.ActiveProfile != "llamacpp-local" {
		t.Errorf("Expected default active profile 'llamacpp-local', got '%s'", cfg.ActiveProfile)
	}
}

func TestLoad_ExampleConfig(t *testing.T) {
	cfg, err := Load(filepath.Join("..", "..", "config.example.json"))
	if err != nil {
		t.Fatalf("failed to load config.example.json: %v", err)
	}
	if cfg.ActiveProfile != "llamacpp-local" {
		t.Errorf("expected active_profile llamacpp-local, got %q", cfg.ActiveProfile)
	}
	if _, ok := cfg.Profiles["llamacpp-local"]; !ok {
		t.Error("expected llamacpp-local profile in config.example.json")
	}
	if _, ok := cfg.Profiles["vllm-local"]; !ok {
		t.Error("expected vllm-local profile in config.example.json")
	}
}

func TestSetActiveProfile_PreservesComments(t *testing.T) {
	tmpDir := t.TempDir()
	path := filepath.Join(tmpDir, "config.json")
	original := "{\n  // keep this comment\n  \"active_profile\": \"llamacpp-local\",\n  \"profiles\": {}\n}\n"
	if err := os.WriteFile(path, []byte(original), 0644); err != nil {
		t.Fatalf("failed to write temp config: %v", err)
	}
	if err := SetActiveProfile(path, "vllm-local"); err != nil {
		t.Fatalf("SetActiveProfile failed: %v", err)
	}
	updated, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("failed to read updated config: %v", err)
	}
	content := string(updated)
	if !strings.Contains(content, "// keep this comment") {
		t.Error("expected comment to be preserved")
	}
	if !strings.Contains(content, `"active_profile": "vllm-local"`) {
		t.Errorf("expected updated active_profile, got: %s", content)
	}
}
