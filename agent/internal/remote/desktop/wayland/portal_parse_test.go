//go:build linux

package wayland

import (
	"testing"

	"github.com/godbus/dbus/v5"
)

func TestRequireInputDevices(t *testing.T) {
	if err := requireInputDevices(nil); err != nil {
		t.Fatalf("missing devices mask should not fail closed before the portal answers: %v", err)
	}
	err := requireInputDevices(map[string]dbus.Variant{"devices": dbus.MakeVariant(uint32(deviceKeyboard))})
	if err == nil {
		t.Fatal("keyboard without pointer must be refused")
	}
	if err := requireInputDevices(map[string]dbus.Variant{"devices": dbus.MakeVariant(uint32(deviceKeyboard | devicePointer))}); err != nil {
		t.Fatal(err)
	}
}

func TestFirstStream(t *testing.T) {
	results := map[string]dbus.Variant{
		"streams": dbus.MakeVariant([]any{
			[]any{uint32(42), map[string]dbus.Variant{
				"size": dbus.MakeVariant([]any{int32(1920), int32(1080)}),
			}},
		}),
	}
	node, w, h, err := firstStream(results)
	if err != nil || node != 42 || w != 1920 || h != 1080 {
		t.Fatalf("stream = %d %dx%d err %v", node, w, h, err)
	}
	if _, _, _, err := firstStream(map[string]dbus.Variant{}); err == nil {
		t.Fatal("missing streams must be refused")
	}
}

func TestSessionPath(t *testing.T) {
	got, err := sessionPath(map[string]dbus.Variant{"session_handle": dbus.MakeVariant("/org/freedesktop/portal/desktop/session/1_2/breeze")})
	if err != nil || got != "/org/freedesktop/portal/desktop/session/1_2/breeze" {
		t.Fatalf("session = %q err %v", got, err)
	}
}
