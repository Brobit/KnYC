// Package config reads the settings from the environment.
package config

import (
	"os"
	"strconv"
)

// Config holds what the server needs to start.
type Config struct {
	Port       int
	TaxPercent int
}

// FromEnv reads PORT and SHOP_TAX_PERCENT, with defaults for what isn't set.
func FromEnv() Config {
	return Config{
		Port:       intOr(os.Getenv("PORT"), 8080),
		TaxPercent: intOr(os.Getenv("SHOP_TAX_PERCENT"), 20),
	}
}

// Addr is the address the server listens on.
func (c Config) Addr() string {
	return ":" + strconv.Itoa(c.Port)
}

func intOr(value string, fallback int) int {
	n, err := strconv.Atoi(value)
	if err != nil || n < 0 {
		return fallback
	}
	return n
}
