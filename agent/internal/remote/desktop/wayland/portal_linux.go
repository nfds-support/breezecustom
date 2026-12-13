//go:build linux

package wayland

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"

	"github.com/godbus/dbus/v5"
)

const (
	portalBus       = "org.freedesktop.portal.Desktop"
	portalPath      = "/org/freedesktop/portal/desktop"
	ifaceRemote     = "org.freedesktop.portal.RemoteDesktop"
	ifaceScreenCast = "org.freedesktop.portal.ScreenCast"
	ifaceRequest    = "org.freedesktop.portal.Request"
	ifaceSession    = "org.freedesktop.portal.Session"

	deviceKeyboard = 1
	devicePointer  = 2
	sourceMonitor  = 1
	persistSession = 2

	portalOK        = 0
	portalCancelled = 1
)

var (
	errPortalUnavailable = errors.New("the desktop portal is not available in this session")
	errPortalCancelled   = errors.New("desktop share stopped by the user")
	errPortalDenied      = errors.New("the desktop did not grant screen capture and input")
)

type portalGrant struct {
	session dbus.ObjectPath
	nodeID  uint32
	width   int
	height  int
	fd      int
}

type portalClient struct {
	conn *dbus.Conn
	seq  atomic.Uint64
}

func connectPortal() (*portalClient, error) {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errPortalUnavailable, err)
	}
	return &portalClient{conn: conn}, nil
}

func (p *portalClient) Close() {
	if p != nil && p.conn != nil {
		_ = p.conn.Close()
	}
}

func (p *portalClient) probe(ctx context.Context) error {
	if p == nil || p.conn == nil {
		return errPortalUnavailable
	}
	obj := p.conn.Object(portalBus, portalPath)
	for _, iface := range []string{ifaceRemote, ifaceScreenCast} {
		var version uint32
		call := obj.CallWithContext(ctx, "org.freedesktop.DBus.Properties.Get", 0, iface, "version")
		if call.Err != nil {
			return fmt.Errorf("%w: %s: %v", errPortalUnavailable, iface, call.Err)
		}
		if err := call.Store(&version); err != nil || version == 0 {
			return fmt.Errorf("%w: %s has no version", errPortalUnavailable, iface)
		}
	}
	return nil
}

func (p *portalClient) open(ctx context.Context) (*portalGrant, error) {
	if err := p.probe(ctx); err != nil {
		return nil, err
	}
	token := fmt.Sprintf("breeze%d", p.seq.Add(1))
	sessionToken := token + "s"
	results, err := p.request(ctx, ifaceRemote, "CreateSession", "", map[string]dbus.Variant{
		"handle_token":         dbus.MakeVariant(token + "c"),
		"session_handle_token": dbus.MakeVariant(sessionToken),
	})
	if err != nil {
		return nil, err
	}
	session, err := sessionPath(results)
	if err != nil {
		return nil, err
	}
	grant := &portalGrant{session: session, fd: -1}
	ok := false
	defer func() {
		if !ok {
			p.closeSession(session)
			if grant.fd >= 0 {
				_ = closeFD(grant.fd)
			}
		}
	}()

	if _, err := p.request(ctx, ifaceRemote, "SelectDevices", session, map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token + "d"),
		"types":        dbus.MakeVariant(uint32(deviceKeyboard | devicePointer)),
		"persist_mode": dbus.MakeVariant(uint32(persistSession)),
	}); err != nil {
		return nil, err
	}

	srcOpts := map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token + "m"),
		"types":        dbus.MakeVariant(uint32(sourceMonitor)),
		"multiple":     dbus.MakeVariant(false),
		"cursor_mode":  dbus.MakeVariant(uint32(2)), // embedded
		"persist_mode": dbus.MakeVariant(uint32(persistSession)),
	}
	if restore := readRestoreToken(); restore != "" {
		srcOpts["restore_token"] = dbus.MakeVariant(restore)
	}
	if _, err := p.request(ctx, ifaceRemote, "SelectSources", session, srcOpts); err != nil {
		// A stale restore token makes some portals fail the call itself.
		// Retry once without it so the user can grant a fresh share.
		if srcOpts["restore_token"].Value() != nil {
			delete(srcOpts, "restore_token")
			srcOpts["handle_token"] = dbus.MakeVariant(token + "n")
			if _, err = p.request(ctx, ifaceRemote, "SelectSources", session, srcOpts); err != nil {
				return nil, err
			}
		} else {
			return nil, err
		}
	}

	started, err := p.request(ctx, ifaceRemote, "Start", session, "", map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token + "t"),
	})
	if err != nil {
		return nil, err
	}
	if err := requireInputDevices(started); err != nil {
		return nil, err
	}
	node, w, h, err := firstStream(started)
	if err != nil {
		return nil, err
	}
	grant.nodeID, grant.width, grant.height = node, w, h
	if tok := variantString(started["restore_token"]); tok != "" {
		_ = writeRestoreToken(tok)
	}

	fd, err := p.openPipeWire(session)
	if err != nil {
		return nil, err
	}
	grant.fd = fd
	ok = true
	return grant, nil
}

func (p *portalClient) openPipeWire(session dbus.ObjectPath) (int, error) {
	obj := p.conn.Object(portalBus, portalPath)
	var fd dbus.UnixFD
	call := obj.Call(ifaceScreenCast+".OpenPipeWireRemote", 0, session, map[string]dbus.Variant{})
	if call.Err != nil {
		return -1, fmt.Errorf("open PipeWire remote: %w", call.Err)
	}
	if err := call.Store(&fd); err != nil {
		return -1, fmt.Errorf("open PipeWire remote: %w", err)
	}
	return int(fd), nil
}

func (p *portalClient) closeSession(session dbus.ObjectPath) {
	if session == "" {
		return
	}
	_ = p.conn.Object(portalBus, session).Call(ifaceSession+".Close", 0).Err
}

func (p *portalClient) notify(session dbus.ObjectPath, method string, args ...any) error {
	callArgs := append([]any{session, map[string]dbus.Variant{}}, args...)
	call := p.conn.Object(portalBus, portalPath).Call(ifaceRemote+"."+method, 0, callArgs...)
	if call.Err != nil {
		return call.Err
	}
	return nil
}

func (p *portalClient) request(ctx context.Context, iface, method string, args ...any) (map[string]dbus.Variant, error) {
	token := requestToken(args)
	path := requestPath(p.conn, token)
	ch := make(chan *dbus.Signal, 4)
	p.conn.Signal(ch)
	defer p.conn.RemoveSignal(ch)
	if err := p.conn.AddMatchSignal(
		dbus.WithMatchInterface(ifaceRequest),
		dbus.WithMatchMember("Response"),
		dbus.WithMatchObjectPath(path),
	); err != nil {
		return nil, err
	}
	defer func() {
		_ = p.conn.RemoveMatchSignal(
			dbus.WithMatchInterface(ifaceRequest),
			dbus.WithMatchMember("Response"),
			dbus.WithMatchObjectPath(path),
		)
	}()

	obj := p.conn.Object(portalBus, portalPath)
	call := obj.CallWithContext(ctx, iface+"."+method, 0, args...)
	if call.Err != nil {
		return nil, fmt.Errorf("%s.%s: %w", iface, method, call.Err)
	}
	var handle dbus.ObjectPath
	if err := call.Store(&handle); err != nil {
		return nil, err
	}
	if handle != path {
		// The portal may rewrite the request path. Follow the one it returned.
		path = handle
	}

	for {
		select {
		case <-ctx.Done():
			_ = p.conn.Object(portalBus, path).Call(ifaceRequest+".Close", 0)
			return nil, fmt.Errorf("desktop portal %s: %w", method, ctx.Err())
		case sig := <-ch:
			if sig == nil || sig.Path != path || sig.Name != ifaceRequest+".Response" || len(sig.Body) < 2 {
				continue
			}
			code, _ := sig.Body[0].(uint32)
			results, _ := sig.Body[1].(map[string]dbus.Variant)
			switch code {
			case portalOK:
				return results, nil
			case portalCancelled:
				return nil, errPortalCancelled
			default:
				return nil, fmt.Errorf("%w: portal response %d", errPortalDenied, code)
			}
		}
	}
}

func requestToken(args []any) string {
	for _, arg := range slices.Backward(args) {
		opts, ok := arg.(map[string]dbus.Variant)
		if !ok {
			continue
		}
		if v, ok := opts["handle_token"]; ok {
			if s, ok := v.Value().(string); ok {
				return s
			}
		}
	}
	return "breeze"
}

func requestPath(conn *dbus.Conn, token string) dbus.ObjectPath {
	sender := conn.Names()[0]
	// Unique names look like :1.42. The portal path uses the name without the
	// leading colon and with dots replaced by underscores.
	clean := sender
	if len(clean) > 0 && clean[0] == ':' {
		clean = clean[1:]
	}
	out := make([]byte, 0, len(clean))
	for i := 0; i < len(clean); i++ {
		if clean[i] == '.' {
			out = append(out, '_')
		} else {
			out = append(out, clean[i])
		}
	}
	return dbus.ObjectPath("/org/freedesktop/portal/desktop/request/" + string(out) + "/" + token)
}

func sessionPath(results map[string]dbus.Variant) (dbus.ObjectPath, error) {
	v, ok := results["session_handle"]
	if !ok {
		return "", fmt.Errorf("%w: portal returned no session", errPortalDenied)
	}
	switch s := v.Value().(type) {
	case string:
		return dbus.ObjectPath(s), nil
	case dbus.ObjectPath:
		return s, nil
	default:
		return "", fmt.Errorf("%w: session handle has type %T", errPortalDenied, v.Value())
	}
}

func requireInputDevices(results map[string]dbus.Variant) error {
	v, ok := results["devices"]
	if !ok {
		// Older portals omit the bitmask. Input calls then fail closed later
		// if the compositor did not grant them; the session still requires
		// the RemoteDesktop interface, which was probed.
		return nil
	}
	var mask uint32
	switch n := v.Value().(type) {
	case uint32:
		mask = n
	case int32:
		mask = uint32(n)
	default:
		return nil
	}
	if mask&deviceKeyboard == 0 || mask&devicePointer == 0 {
		return fmt.Errorf("%w: keyboard and pointer were not both granted", errPortalDenied)
	}
	return nil
}

func firstStream(results map[string]dbus.Variant) (uint32, int, int, error) {
	v, ok := results["streams"]
	if !ok {
		return 0, 0, 0, fmt.Errorf("%w: portal returned no screen stream", errPortalDenied)
	}
	streams, ok := v.Value().([][]any)
	if !ok {
		// godbus may decode the array of structs as []any.
		raw, ok := v.Value().([]any)
		if !ok || len(raw) == 0 {
			return 0, 0, 0, fmt.Errorf("%w: screen stream list is empty", errPortalDenied)
		}
		return streamFromAny(raw[0])
	}
	if len(streams) == 0 || len(streams[0]) < 1 {
		return 0, 0, 0, fmt.Errorf("%w: screen stream list is empty", errPortalDenied)
	}
	node, ok := streams[0][0].(uint32)
	if !ok {
		return 0, 0, 0, fmt.Errorf("%w: screen stream has no node", errPortalDenied)
	}
	w, h := 0, 0
	if len(streams[0]) > 1 {
		w, h = streamSize(streams[0][1])
	}
	return node, w, h, nil
}

func streamFromAny(v any) (uint32, int, int, error) {
	pair, ok := v.([]any)
	if !ok || len(pair) < 1 {
		return 0, 0, 0, fmt.Errorf("%w: screen stream is malformed", errPortalDenied)
	}
	node, ok := pair[0].(uint32)
	if !ok {
		return 0, 0, 0, fmt.Errorf("%w: screen stream has no node", errPortalDenied)
	}
	w, h := 0, 0
	if len(pair) > 1 {
		w, h = streamSize(pair[1])
	}
	return node, w, h, nil
}

func streamSize(v any) (int, int) {
	switch s := v.(type) {
	case map[string]dbus.Variant:
		return variantSize(s["size"])
	case []any:
		if len(s) >= 2 {
			return anyInt(s[0]), anyInt(s[1])
		}
	}
	return 0, 0
}

func variantSize(v dbus.Variant) (int, int) {
	if !v.Signature().Empty() {
		return streamSize(v.Value())
	}
	return 0, 0
}

func anyInt(v any) int {
	switch n := v.(type) {
	case int32:
		return int(n)
	case uint32:
		return int(n)
	case int:
		return n
	default:
		return 0
	}
}

func variantString(v dbus.Variant) string {
	s, _ := v.Value().(string)
	return s
}

func restoreTokenPath() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return ""
	}
	return filepath.Join(dir, "breeze", "wayland-restore-token")
}

func readRestoreToken() string {
	path := restoreTokenPath()
	if path == "" {
		return ""
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(b)
}

func writeRestoreToken(token string) error {
	path := restoreTokenPath()
	if path == "" || token == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(token), 0o600)
}

func closeFD(fd int) error {
	if fd < 0 {
		return nil
	}
	return os.NewFile(uintptr(fd), "pipewire").Close()
}

// watchSessionClosed calls stop when the portal session ends.
func (p *portalClient) watchSessionClosed(session dbus.ObjectPath, stop func()) (func(), error) {
	ch := make(chan *dbus.Signal, 4)
	p.conn.Signal(ch)
	if err := p.conn.AddMatchSignal(
		dbus.WithMatchInterface(ifaceSession),
		dbus.WithMatchMember("Closed"),
		dbus.WithMatchObjectPath(session),
	); err != nil {
		p.conn.RemoveSignal(ch)
		return nil, err
	}
	var once sync.Once
	done := make(chan struct{})
	go func() {
		defer close(done)
		for sig := range ch {
			if sig != nil && sig.Path == session && sig.Name == ifaceSession+".Closed" {
				stop()
				return
			}
		}
	}()
	return func() {
		once.Do(func() {
			p.conn.RemoveSignal(ch)
			_ = p.conn.RemoveMatchSignal(
				dbus.WithMatchInterface(ifaceSession),
				dbus.WithMatchMember("Closed"),
				dbus.WithMatchObjectPath(session),
			)
		})
		<-done
	}, nil
}
