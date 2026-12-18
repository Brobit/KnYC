package config

import "testing"

func TestFromEnvReadsThePortAndFallsBack(t *testing.T) {
	t.Setenv("PORT", "9090")
	t.Setenv("NOTES_MAX_TITLE", "not a number")
	t.Setenv("KNYC_HOST", "")
	cfg := FromEnv()
	if cfg.Port != 9090 || cfg.MaxTitle != 100 || cfg.Addr() != ":9090" {
		t.Fatalf("got %+v", cfg)
	}
}
