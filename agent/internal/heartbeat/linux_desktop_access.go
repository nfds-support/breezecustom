package heartbeat

// Linux desktop access decision (#12117 W3), untagged so every host tests it.
// The X11 outcomes are exactly what computeDesktopAccess reported before. A
// Wayland session reports user_session only when the flag is on and a helper
// root lets capture is already bound to the active seat session; otherwise
// it keeps wayland_unsupported. The probe never spawns a helper.

import (
	"errors"
	"time"

	"github.com/breeze-rmm/agent/internal/remote/desktop"
	"github.com/breeze-rmm/agent/internal/remote/desktop/x11"
)

// linuxDesktopAccessFromProbe maps x11.ProbeCapture's result to the access
// state. waylandHelperCanCapture is asked only for a Wayland session; nil
// means no helper can answer.
func linuxDesktopAccessFromProbe(err error, now time.Time, waylandHelperCanCapture func() bool) *DesktopAccessState {
	if err == nil {
		return &DesktopAccessState{Mode: "user_session", CheckedAt: now}
	}

	reason := "x11_connect_failed"
	switch {
	case errors.Is(err, x11.ErrWaylandUnsupported):
		if waylandHelperCanCapture != nil && waylandHelperCanCapture() {
			return &DesktopAccessState{Mode: "user_session", CheckedAt: now}
		}
		reason = "wayland_unsupported"
	case errors.Is(err, x11.ErrNoDisplay):
		reason = "no_display_session"
	case errors.Is(err, x11.ErrAuthFailed):
		reason = "x11_auth_failed"
	}
	return &DesktopAccessState{Mode: "unavailable", Reason: reason, CheckedAt: now}
}

// linuxWaylandHelperCanCapture reports whether a Wayland seat can be offered
// for remote desktop. The heartbeat never spawns a helper. An eligible
// Wayland seat is offered before the first helper exists, so Connect Desktop
// can start one. A helper that has already reported it cannot capture keeps
// the session refused. With the flag off or no manager it returns false
// without asking logind.
func (h *Heartbeat) linuxWaylandHelperCanCapture() bool {
	ctrl, on := h.linuxDesktopWaylandHelperOn()
	if !on || !desktop.WaylandBackendCompiled {
		return false
	}
	active, err := h.linuxActiveSeat()
	if err != nil {
		log.Debug("could not read the active seat session for desktop access", "error", err.Error())
		return false
	}
	if linuxDesktopRoute(true, active, true) != routeHelper {
		return false
	}
	bound := ctrl.BoundSession(active.Session)
	if bound == nil {
		return true
	}
	if caps := bound.GetCapabilities(); caps != nil && !caps.CanCapture {
		return false
	}
	if caps := bound.GetCapabilities(); caps == nil {
		return true
	}
	return linuxCapableBoundHelper(ctrl, active.Session) != nil
}
