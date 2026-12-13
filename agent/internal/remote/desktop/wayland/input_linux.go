//go:build linux

package wayland

import (
	"fmt"
	"slices"
	"sync"

	"github.com/breeze-rmm/agent/internal/remote/desktop"
	"github.com/godbus/dbus/v5"
)

// portalInput injects through the RemoteDesktop session that also owns the
// screen stream. Coordinates are relative to that stream.
type portalInput struct {
	mu      sync.Mutex
	portal  *portalClient
	session dbus.ObjectPath
	stream  uint32
	offX    int
	offY    int
	closed  bool
}

var _ desktop.InputHandler = (*portalInput)(nil)

func (h *portalInput) SetDisplayOffset(x, y int) {
	h.mu.Lock()
	h.offX, h.offY = x, y
	h.mu.Unlock()
}

func (h *portalInput) InputAvailable() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return !h.closed && h.portal != nil
}

func (h *portalInput) SetAtLoginWindow(bool) {}

func (h *portalInput) SendMouseMove(x, y int) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ready(); err != nil {
		return err
	}
	return h.portal.notify(h.session, "NotifyPointerMotionAbsolute", h.stream, float64(x+h.offX), float64(y+h.offY))
}

func (h *portalInput) SendMouseDown(x, y int, button string) error {
	if err := h.SendMouseMove(x, y); err != nil {
		return err
	}
	return h.button(button, 1)
}

func (h *portalInput) SendMouseUp(x, y int, button string) error {
	if err := h.SendMouseMove(x, y); err != nil {
		return err
	}
	return h.button(button, 0)
}

func (h *portalInput) SendMouseClick(x, y int, button string) error {
	if err := h.SendMouseDown(x, y, button); err != nil {
		return err
	}
	return h.SendMouseUp(x, y, button)
}

func (h *portalInput) SendMouseScroll(x, y int, delta int) error {
	return h.scroll(x, y, delta, 0)
}

func (h *portalInput) scroll(x, y, delta, deltaX int) error {
	if err := h.SendMouseMove(x, y); err != nil {
		return err
	}
	dx, dy := scrollAxis(delta, deltaX)
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ready(); err != nil {
		return err
	}
	return h.portal.notify(h.session, "NotifyPointerAxis", dx, dy)
}

func (h *portalInput) button(name string, state uint32) error {
	code, ok := portalButton(name)
	if !ok {
		return fmt.Errorf("unsupported mouse button %q", name)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ready(); err != nil {
		return err
	}
	return h.portal.notify(h.session, "NotifyPointerButton", code, state)
}

func (h *portalInput) SendKeyPress(key string, modifiers []string) error {
	for _, m := range modifiers {
		if err := h.SendKeyDown(m); err != nil {
			return err
		}
	}
	err := h.tap(key)
	for _, modifier := range slices.Backward(modifiers) {
		_ = h.SendKeyUp(modifier)
	}
	return err
}

func (h *portalInput) tap(key string) error {
	if err := h.SendKeyDown(key); err != nil {
		return err
	}
	return h.SendKeyUp(key)
}

func (h *portalInput) SendKeyDown(key string) error { return h.key(key, 1) }
func (h *portalInput) SendKeyUp(key string) error   { return h.key(key, 0) }

func (h *portalInput) key(name string, state uint32) error {
	ks, ok := keysymForViewerKey(name)
	if !ok {
		return fmt.Errorf("unsupported key %q", name)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.ready(); err != nil {
		return err
	}
	return h.portal.notify(h.session, "NotifyKeyboardKeysym", ks, state)
}

func (h *portalInput) HandleEvent(event desktop.InputEvent) error {
	switch event.Type {
	case "mouse_move":
		return h.SendMouseMove(event.X, event.Y)
	case "mouse_click":
		return h.SendMouseClick(event.X, event.Y, event.Button)
	case "mouse_down":
		return h.SendMouseDown(event.X, event.Y, event.Button)
	case "mouse_up":
		return h.SendMouseUp(event.X, event.Y, event.Button)
	case "mouse_scroll":
		return h.scroll(event.X, event.Y, event.Delta, event.DeltaX)
	case "key_press":
		return h.SendKeyPress(event.Key, event.Modifiers)
	case "key_down":
		return h.SendKeyDown(event.Key)
	case "key_up":
		return h.SendKeyUp(event.Key)
	default:
		return fmt.Errorf("unknown event type: %s", event.Type)
	}
}

func (h *portalInput) ready() error {
	if h.closed || h.portal == nil {
		return desktop.ErrNoActiveSession
	}
	return nil
}

func (h *portalInput) Close() {
	h.mu.Lock()
	h.closed = true
	h.mu.Unlock()
}
