package wayland

import "testing"

func TestPortalButton(t *testing.T) {
	cases := map[string]int32{
		"": btnLeft, "left": btnLeft, "right": btnRight, "middle": btnMiddle,
		"back": btnSide, "forward": btnExtra,
	}
	for name, want := range cases {
		got, ok := portalButton(name)
		if !ok || got != want {
			t.Errorf("portalButton(%q) = %d, %v, want %d", name, got, ok, want)
		}
	}
	if _, ok := portalButton("wheel"); ok {
		t.Fatal("unknown button must be rejected")
	}
}

func TestKeysymForViewerKey(t *testing.T) {
	enter, ok := keysymForViewerKey("enter")
	if !ok || enter != 0xFF0D {
		t.Fatalf("enter = %#x, %v", enter, ok)
	}
	super, ok := keysymForViewerKey("win")
	if !ok || super != 0xFFEB {
		t.Fatalf("win = %#x, %v, want Super_L", super, ok)
	}
	a, ok := keysymForViewerKey("a")
	if !ok || a != 'a' {
		t.Fatalf("a = %#x, %v", a, ok)
	}
	if _, ok := keysymForViewerKey(""); ok {
		t.Fatal("empty key must be rejected")
	}
}

func TestScrollAxis(t *testing.T) {
	dx, dy := scrollAxis(2, -1)
	if dx != -1 || dy != -2 {
		t.Fatalf("scrollAxis(2,-1) = %v,%v, want -1,-2 (viewer up is portal negative Y)", dx, dy)
	}
}
