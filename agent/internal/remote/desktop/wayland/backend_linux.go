//go:build linux

package wayland

import (
	"context"
	"errors"
	"fmt"
	"image"
	"sync"
	"time"

	"github.com/breeze-rmm/agent/internal/remote/desktop"
)

// Backend captures a Wayland session through xdg-desktop-portal and injects
// keyboard and pointer through the same RemoteDesktop session. It runs in
// the unprivileged Linux desktop helper, never in the root agent.
type Backend struct{}

func NewBackend() *Backend { return &Backend{} }

func (b *Backend) Probe(ctx context.Context) error {
	if err := loadPipeWire(); err != nil {
		return err
	}
	p, err := connectPortal()
	if err != nil {
		return err
	}
	defer p.Close()
	return p.probe(ctx)
}

func (b *Backend) Open(ctx context.Context, cfg desktop.CaptureConfig) (desktop.BackendSession, error) {
	if err := b.Probe(ctx); err != nil {
		return nil, err
	}
	p, err := connectPortal()
	if err != nil {
		return nil, err
	}
	grant, err := p.open(ctx)
	if err != nil {
		p.Close()
		if errors.Is(err, errPortalCancelled) {
			return nil, fmt.Errorf("%w: %v", desktop.ErrShareStopped, err)
		}
		return nil, err
	}
	stream, err := openPipeWireStream(grant.fd, grant.nodeID)
	if err != nil {
		p.closeSession(grant.session)
		_ = closeFD(grant.fd)
		p.Close()
		return nil, err
	}
	s := &session{
		portal: p,
		grant:  grant,
		stream: stream,
		input:  &portalInput{portal: p, session: grant.session, stream: grant.nodeID},
		done:   make(chan struct{}),
	}
	s.capturer = &portalCapturer{session: s}
	stopWatch, err := p.watchSessionClosed(grant.session, func() {
		s.finish(desktop.ErrShareStopped)
	})
	if err != nil {
		_ = s.Close()
		return nil, err
	}
	s.stopWatch = stopWatch
	if err := s.waitForFrame(ctx); err != nil {
		_ = s.Close()
		return nil, err
	}
	return s, nil
}

type session struct {
	mu        sync.Mutex
	portal    *portalClient
	grant     *portalGrant
	stream    *pipewireStream
	capturer  *portalCapturer
	input     *portalInput
	done      chan struct{}
	err       error
	closed    bool
	stopWatch func()
}

func (s *session) Capturer() desktop.ScreenCapturer { return s.capturer }
func (s *session) Input() desktop.InputHandler      { return s.input }
func (s *session) Done() <-chan struct{}            { return s.done }

func (s *session) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

func (s *session) finish(err error) {
	s.mu.Lock()
	if s.err == nil {
		s.err = err
	}
	select {
	case <-s.done:
	default:
		close(s.done)
	}
	s.mu.Unlock()
}

func (s *session) waitForFrame(ctx context.Context) error {
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, _, ok := s.stream.Bounds(); ok {
			if _, err := s.stream.Capture(); err == nil {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-s.done:
			if err := s.Err(); err != nil {
				return err
			}
			return desktop.ErrShareStopped
		case <-time.After(50 * time.Millisecond):
		}
	}
	return errors.New("the Wayland desktop did not produce a screen frame")
}

func (s *session) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	stop := s.stopWatch
	s.mu.Unlock()
	if stop != nil {
		stop()
	}
	if s.stream != nil {
		_ = s.stream.Close()
	}
	if s.grant != nil {
		s.portal.closeSession(s.grant.session)
		_ = closeFD(s.grant.fd)
	}
	if s.portal != nil {
		s.portal.Close()
	}
	s.finish(nil)
	return nil
}

type portalCapturer struct {
	session *session
	closed  bool
	mu      sync.Mutex
}

func (c *portalCapturer) Capture() (*image.RGBA, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.session.stream == nil {
		return nil, desktop.ErrNoActiveSession
	}
	return c.session.stream.Capture()
}

func (c *portalCapturer) CaptureRegion(x, y, width, height int) (*image.RGBA, error) {
	img, err := c.Capture()
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	if x < 0 || y < 0 || width <= 0 || height <= 0 || x+width > b.Dx() || y+height > b.Dy() {
		return nil, fmt.Errorf("capture region %d,%d %dx%d is outside the shared screen", x, y, width, height)
	}
	out := image.NewRGBA(image.Rect(0, 0, width, height))
	for row := 0; row < height; row++ {
		src := img.Pix[(y+row)*img.Stride+x*4 : (y+row)*img.Stride+(x+width)*4]
		copy(out.Pix[row*out.Stride:], src)
	}
	return out, nil
}

func (c *portalCapturer) GetScreenBounds() (int, int, error) {
	if w, h, ok := c.session.stream.Bounds(); ok {
		return w, h, nil
	}
	return 0, 0, errors.New("wayland screen size is not known yet")
}

func (c *portalCapturer) Close() error {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	return nil
}

func (c *portalCapturer) IsBGRA() bool { return true }

var _ desktop.BGRAProvider = (*portalCapturer)(nil)
