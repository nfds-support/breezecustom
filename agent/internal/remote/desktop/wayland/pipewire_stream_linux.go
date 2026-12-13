//go:build linux

package wayland

import (
	"fmt"
	"image"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

type spaData struct {
	typ       uint32
	flags     uint32
	fd        int64
	mapoffset uint32
	maxsize   uint32
	data      unsafe.Pointer
	chunk     unsafe.Pointer
}

type spaChunk struct {
	offset uint32
	size   uint32
	stride int32
	flags  int32
}

type spaBuffer struct {
	nMetas uint32
	nDatas uint32
	metas  unsafe.Pointer
	datas  unsafe.Pointer
}

type pwBuffer struct {
	buffer    unsafe.Pointer
	userData  unsafe.Pointer
	size      uint64
	requested uint64
	time      uint64
}

type pipewireStream struct {
	mu     sync.Mutex
	loop   unsafe.Pointer
	ctx    unsafe.Pointer
	core   unsafe.Pointer
	stream unsafe.Pointer
	fd     int

	listener [8]uintptr // spa_hook storage; kept alive with the stream
	events   pwStreamEvents

	params videoParams
	latest *image.RGBA
	fresh  bool
	closed bool
}

// pwStreamEvents is the PipeWire 0.3 stream event table. Version 2 is what
// current libpipewire publishes. Unused callbacks stay nil.
type pwStreamEvents struct {
	version      uint32
	destroy      uintptr
	stateChanged uintptr
	controlInfo  uintptr
	ioChanged    uintptr
	paramChanged uintptr
	addBuffer    uintptr
	removeBuffer uintptr
	process      uintptr
	drained      uintptr
}

func openPipeWireStream(fd int, nodeID uint32) (*pipewireStream, error) {
	if err := loadPipeWire(); err != nil {
		return nil, err
	}
	s := &pipewireStream{fd: fd}
	name := append([]byte("breeze-wayland"), 0)
	s.loop = pw.threadLoopNew(&name[0], nil)
	if s.loop == nil {
		return nil, fmt.Errorf("%w: could not create the PipeWire loop", errPipeWireUnavailable)
	}
	loop := pw.threadLoopGetLoop(s.loop)
	s.ctx = pw.contextNew(loop, nil, 0)
	if s.ctx == nil {
		_ = s.Close()
		return nil, fmt.Errorf("%w: could not create the PipeWire context", errPipeWireUnavailable)
	}
	if rc := pw.threadLoopStart(s.loop); rc < 0 {
		_ = s.Close()
		return nil, fmt.Errorf("%w: could not start the PipeWire loop", errPipeWireUnavailable)
	}
	pw.threadLoopLock(s.loop)
	s.core = pw.contextConnectFd(s.ctx, int32(fd), nil, 0)
	if s.core == nil {
		pw.threadLoopUnlock(s.loop)
		_ = s.Close()
		return nil, fmt.Errorf("%w: could not connect to the portal PipeWire remote", errPipeWireUnavailable)
	}
	s.stream = pw.streamNew(s.core, &name[0], nil)
	if s.stream == nil {
		pw.threadLoopUnlock(s.loop)
		_ = s.Close()
		return nil, fmt.Errorf("%w: could not create the capture stream", errPipeWireUnavailable)
	}
	s.events = pwStreamEvents{
		version:      2,
		paramChanged: purego.NewCallback(s.onParamChanged),
		process:      purego.NewCallback(s.onProcess),
	}
	pw.streamAddListener(s.stream, unsafe.Pointer(&s.listener[0]), unsafe.Pointer(&s.events), unsafe.Pointer(s))
	pod := captureFormatPod()
	params := []unsafe.Pointer{unsafe.Pointer(&pod[0])}
	rc := pw.streamConnect(s.stream, pwDirectionInput, nodeID, pwStreamAutoconnect|pwStreamMapBuffers, unsafe.Pointer(&params[0]), 1)
	pw.threadLoopUnlock(s.loop)
	if rc < 0 {
		_ = s.Close()
		return nil, fmt.Errorf("connect capture stream: PipeWire error %d", rc)
	}
	return s, nil
}

func (s *pipewireStream) onParamChanged(data unsafe.Pointer, id uint32, param unsafe.Pointer) uintptr {
	if param == nil || id != 4 { // SPA_PARAM_Format
		return 0
	}
	// The pod header is not included in the pointer PipeWire passes; the
	// callback receives the spa_pod. Copy a bounded prefix.
	pod := unsafe.Slice((*byte)(param), 512)
	parsed, err := parseVideoParams(pod)
	if err != nil {
		return 0
	}
	s.mu.Lock()
	s.params = parsed
	s.mu.Unlock()
	return 0
}

func (s *pipewireStream) onProcess(data unsafe.Pointer) uintptr {
	bufPtr := pw.streamDequeue(s.stream)
	if bufPtr == nil {
		return 0
	}
	defer pw.streamQueue(s.stream, bufPtr)
	buf := (*pwBuffer)(bufPtr)
	if buf.buffer == nil {
		return 0
	}
	spa := (*spaBuffer)(buf.buffer)
	if spa.nDatas == 0 || spa.datas == nil {
		return 0
	}
	d := (*spaData)(spa.datas)
	if d.data == nil || d.chunk == nil {
		return 0
	}
	chunk := (*spaChunk)(d.chunk)
	s.mu.Lock()
	params := s.params
	s.mu.Unlock()
	if params.width == 0 || params.height == 0 {
		return 0
	}
	stride := int(chunk.stride)
	size := int(chunk.size)
	if size <= 0 {
		size = stride * params.height
	}
	off := int(chunk.offset)
	if off < 0 || size <= 0 || off+size > int(d.maxsize) {
		return 0
	}
	src := unsafe.Slice((*byte)(unsafe.Add(d.data, off)), size)
	img, err := copyRawFrame(src, params.width, params.height, stride, params.format)
	if err != nil {
		return 0
	}
	s.mu.Lock()
	s.latest = img
	s.fresh = true
	s.mu.Unlock()
	return 0
}

func (s *pipewireStream) Capture() (*image.RGBA, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errPipeWireUnavailable
	}
	if s.latest == nil {
		return nil, fmt.Errorf("wayland capture has no frame yet")
	}
	out := image.NewRGBA(s.latest.Bounds())
	copy(out.Pix, s.latest.Pix)
	s.fresh = false
	return out, nil
}

func (s *pipewireStream) Bounds() (int, int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.latest != nil {
		b := s.latest.Bounds()
		return b.Dx(), b.Dy(), true
	}
	if s.params.width > 0 {
		return s.params.width, s.params.height, true
	}
	return 0, 0, false
}

func (s *pipewireStream) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	loop, stream, core, ctx := s.loop, s.stream, s.core, s.ctx
	s.mu.Unlock()
	if loop != nil {
		pw.threadLoopLock(loop)
		if stream != nil {
			pw.streamDisconnect(stream)
			pw.streamDestroy(stream)
		}
		if core != nil {
			pw.coreDisconnect(core)
		}
		pw.threadLoopUnlock(loop)
		pw.threadLoopStop(loop)
	}
	if ctx != nil {
		pw.contextDestroy(ctx)
	}
	if loop != nil {
		pw.threadLoopDestroy(loop)
	}
	return nil
}

// captureFormatPod offers raw BGRx. The compositor may negotiate another
// packed 32-bit format; copyRawFrame accepts those.
func captureFormatPod() []byte {
	return buildEnumFormat()
}
