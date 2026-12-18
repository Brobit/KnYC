// Package config reads the settings from the environment.
package config

import (
	"os"
	"strconv"
)

// Config holds what the server needs to start.
type Config struct {
	Host     string
	Port     int
	MaxTitle int
}

// FromEnv reads PORT, KNYC_HOST and NOTES_MAX_TITLE, with defaults for what isn't set.
func FromEnv() Config {
	return Config{
		Host:     os.Getenv("KNYC_HOST"),
		Port:     intOr(os.Getenv("PORT"), 8080),
		MaxTitle: intOr(os.Getenv("NOTES_MAX_TITLE"), 100),
	}
}

// Addr is the address to listen on ("127.0.0.1:8080", ":8080" when no host is given).
func (c Config) Addr() string {
	return c.Host + ":" + strconv.Itoa(c.Port)
}

func intOr(value string, fallback int) int {
	n, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return n
}
