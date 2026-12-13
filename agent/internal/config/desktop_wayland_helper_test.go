package config

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/spf13/viper"
)

// The Wayland desktop helper is on by default now that the capture backend ships.
// An explicit false in agent.yaml still turns it off.
func TestDesktopWaylandHelper_DefaultOn(t *testing.T) {
	if !Default().DesktopWaylandHelper {
		t.Fatal("desktop_wayland_helper defaults off")
	}
}

func TestDesktopWaylandHelper_ExplicitOff(t *testing.T) {
	defer viper.Reset()
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(cfgPath, []byte("server_url: https://api.example.test\ndesktop_wayland_helper: false\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "secrets.yaml"), []byte("auth_token: brz_x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(cfgPath)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.DesktopWaylandHelper {
		t.Fatal("desktop_wayland_helper: false did not load")
	}
}

func TestDesktopWaylandHelper_LoadsFromAgentYAML(t *testing.T) {
	defer viper.Reset()
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(cfgPath, []byte("server_url: https://api.example.test\ndesktop_wayland_helper: true\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "secrets.yaml"), []byte("auth_token: brz_x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(cfgPath)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !loaded.DesktopWaylandHelper {
		t.Fatal("desktop_wayland_helper: true did not load")
	}
}
