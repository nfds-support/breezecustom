package wayland

import "github.com/breeze-rmm/agent/internal/remote/desktop/x11"

// Linux button codes from linux/input-event-codes.h. The RemoteDesktop
// portal takes these, not X11 button numbers.
const (
	btnLeft   = 0x110
	btnRight  = 0x111
	btnMiddle = 0x112
	btnSide   = 0x113
	btnExtra  = 0x114
)

func portalButton(name string) (int32, bool) {
	switch name {
	case "", "left":
		return btnLeft, true
	case "right":
		return btnRight, true
	case "middle":
		return btnMiddle, true
	case "back":
		return btnSide, true
	case "forward":
		return btnExtra, true
	default:
		return 0, false
	}
}

// keysymForViewerKey maps a viewer key name onto the X11 keysym the
// RemoteDesktop portal expects. The portal uses the same keysym values as X11.
func keysymForViewerKey(name string) (int32, bool) {
	name = canonicalModifier(name)
	ks, ok := x11.KeysymForName(name)
	if !ok || ks == 0 {
		return 0, false
	}
	return int32(ks), true
}

func canonicalModifier(name string) string {
	switch name {
	case "win", "lwin", "rwin", "Win", "LWin", "RWin":
		return "super"
	default:
		return name
	}
}

// scrollAxis converts a viewer scroll step count into a portal axis delta.
// The viewer sends a positive vertical delta for scroll up. The portal's
// positive Y axis is scroll down, matching libinput.
func scrollAxis(delta, deltaX int) (dx, dy float64) {
	return float64(deltaX), float64(-delta)
}
