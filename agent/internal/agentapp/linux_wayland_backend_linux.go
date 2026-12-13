//go:build linux

package agentapp

import (
	"github.com/breeze-rmm/agent/internal/remote/desktop"
	"github.com/breeze-rmm/agent/internal/remote/desktop/wayland"
)

// registerLinuxWaylandBackend installs the Wayland capture backend in the
// Linux desktop-helper process. The root agent never calls this.
func registerLinuxWaylandBackend() {
	desktop.RegisterSessionBackend(wayland.NewBackend())
}
