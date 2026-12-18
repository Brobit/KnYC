package config

import "testing"

func TestFromEnvReadsTheSettingsAndFallsBack(t *testing.T) {
	t.Setenv("PORT", "9191")
	t.Setenv("SHOP_TAX_PERCENT", "-5")
	cfg := FromEnv()
	if cfg.Port != 9191 || cfg.TaxPercent != 20 || cfg.Addr() != ":9191" {
		t.Fatalf("got %+v", cfg)
	}
}
