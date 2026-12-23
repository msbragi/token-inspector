package config

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
)

// Config represents the top-level configuration structure.
type Config struct {
	ActiveProfile string             `json:"active_profile"`
	Defaults      Defaults           `json:"defaults"`
	Profiles      map[string]Profile `json:"profiles"`
}

// Defaults holds default sampling and generation parameters.
type Defaults struct {
	TopLogprobs   int     `json:"top_logprobs"`
	Temperature   float64 `json:"temperature"`
	MinPA         float64 `json:"min_p_a"`
	MinPB         float64 `json:"min_p_b"`
	Continuations int     `json:"continuations"`
	MaxNewTokens  int     `json:"max_new_tokens"`
}

// Profile represents a named connection configuration.
type Profile struct {
	Label            string         `json:"label"`
	BaseURL          string         `json:"base_url"`
	DefaultModel     string         `json:"default_model"`
	UseProxy         *bool          `json:"use_proxy,omitempty"`
	AssistantPrefill bool           `json:"assistant_prefill"`
	RawCompletions   bool           `json:"raw_completions"`
	ExtraBody        map[string]any `json:"extra_body,omitempty"`
}

// StripJSONComments removes // line comments and /* */ block comments from JSON input,
// but only when they appear outside of double-quoted strings.
func StripJSONComments(input []byte) []byte {
	var result []byte
	inString := false
	escaped := false

	for i := 0; i < len(input); i++ {
		c := input[i]

		if inString {
			result = append(result, c)
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inString = false
			}
			continue
		}

		// Outside string
		if c == '"' {
			inString = true
			result = append(result, c)
			continue
		}

		// Check for line comment
		if c == '/' && i+1 < len(input) && input[i+1] == '/' {
			// Skip until newline or end
			for i < len(input) && input[i] != '\n' {
				i++
			}
			i-- // Adjust for loop increment
			continue
		}

		// Check for block comment
		if c == '/' && i+1 < len(input) && input[i+1] == '*' {
			i += 2
			for i+1 < len(input) && !(input[i] == '*' && input[i+1] == '/') {
				i++
			}
			i++ // Adjust for loop increment to skip past the closing '/'
			continue
		}

		result = append(result, c)
	}

	return result
}

// DefaultConfig returns a configuration with sensible defaults.
func DefaultConfig() Config {
	useProxy := true
	return Config{
		ActiveProfile: "llamacpp-local",
		Defaults: Defaults{
			TopLogprobs:   20,
			Temperature:   1.0,
			MinPA:         0.05,
			MinPB:         0.005,
			Continuations: 4,
			MaxNewTokens:  64,
		},
		Profiles: map[string]Profile{
			"llamacpp-local": {
				Label:            "llama.cpp (Local)",
				BaseURL:          "http://127.0.0.1:8080/v1",
				DefaultModel:     "",
				UseProxy:         &useProxy,
				AssistantPrefill: true,
				RawCompletions:   true,
				ExtraBody: map[string]any{
					"continue_final_message": true,
					"add_generation_prompt":  false,
					"top_k":                  0,
					"samplers":               []string{"temperature", "top_p", "min_p"},
				},
			},
			"vllm-local": {
				Label:            "vLLM (Local)",
				BaseURL:          "http://127.0.0.1:8000/v1",
				DefaultModel:     "",
				UseProxy:         &useProxy,
				AssistantPrefill: true,
				RawCompletions:   true,
				ExtraBody: map[string]any{
					"continue_final_message": true,
					"add_generation_prompt":  false,
				},
			},
			"openai-compat": {
				Label:            "OpenAI-Compatible (No Prefill)",
				BaseURL:          "http://127.0.0.1:8082/v1",
				DefaultModel:     "",
				UseProxy:         &useProxy,
				AssistantPrefill: false,
				RawCompletions:   false,
			},
		},
	}
}

// Load reads and parses a JSON configuration file from the given path.
// If path is empty, it attempts to read "config.json"; if that file does not exist,
// it returns DefaultConfig() without error. If path is specified and the file is missing,
// an error is returned.
func Load(path string) (Config, error) {
	if path == "" {
		path = "config.json"
		_, err := os.Stat(path)
		if os.IsNotExist(err) {
			return DefaultConfig(), nil
		}
		if err != nil {
			return Config{}, fmt.Errorf("failed to stat config file: %w", err)
		}
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("failed to read config file: %w", err)
	}

	cleaned := StripJSONComments(data)

	var cfg Config
	if err := json.Unmarshal(cleaned, &cfg); err != nil {
		return Config{}, fmt.Errorf("failed to parse config JSON: %w", err)
	}

	// Fill in missing defaults
	defaults := DefaultConfig()
	if cfg.ActiveProfile == "" {
		cfg.ActiveProfile = defaults.ActiveProfile
	}
	if cfg.Defaults.TopLogprobs == 0 {
		cfg.Defaults.TopLogprobs = defaults.Defaults.TopLogprobs
	}
	if cfg.Defaults.Temperature == 0 {
		cfg.Defaults.Temperature = defaults.Defaults.Temperature
	}
	if cfg.Defaults.MinPA == 0 {
		cfg.Defaults.MinPA = defaults.Defaults.MinPA
	}
	if cfg.Defaults.MinPB == 0 {
		cfg.Defaults.MinPB = defaults.Defaults.MinPB
	}
	if cfg.Defaults.Continuations == 0 {
		cfg.Defaults.Continuations = defaults.Defaults.Continuations
	}
	if cfg.Defaults.MaxNewTokens == 0 {
		cfg.Defaults.MaxNewTokens = defaults.Defaults.MaxNewTokens
	}
	if cfg.Profiles == nil {
		cfg.Profiles = make(map[string]Profile)
	}

	return cfg, nil
}

var activeProfileRe = regexp.MustCompile(`("active_profile"\s*:\s*)"[^"]*"`)

// SetActiveProfile updates the "active_profile" value in the given JSON/JSONC file
// while preserving comments and formatting.
func SetActiveProfile(path, profileID string) error {
	if path == "" {
		path = "config.json"
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !activeProfileRe.Match(data) {
		return fmt.Errorf("active_profile field not found in %s", path)
	}
	quoted, err := json.Marshal(profileID)
	if err != nil {
		return err
	}
	updated := activeProfileRe.ReplaceAll(data, []byte(`${1}`+string(quoted)))
	return os.WriteFile(path, updated, 0644)
}