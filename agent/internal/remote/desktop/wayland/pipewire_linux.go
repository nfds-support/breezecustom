//go:build linux

package wayland

import (
	"errors"
	"fmt"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

var errPipeWireUnavailable = errors.New("PipeWire is not available in this session")

type pwAPI struct {
	init              func(argc unsafe.Pointer, argv unsafe.Pointer)
	threadLoopNew     func(name *byte, props unsafe.Pointer) unsafe.Pointer
	threadLoopDestroy func(loop unsafe.Pointer)
	threadLoopStart   func(loop unsafe.Pointer) int32
	threadLoopStop    func(loop unsafe.Pointer)
	threadLoopLock    func(loop unsafe.Pointer)
	threadLoopUnlock  func(loop unsafe.Pointer)
	threadLoopGetLoop func(loop unsafe.Pointer) unsafe.Pointer
	contextNew        func(loop unsafe.Pointer, props unsafe.Pointer, size uintptr) unsafe.Pointer
	contextDestroy    func(ctx unsafe.Pointer)
	contextConnectFd  func(ctx unsafe.Pointer, fd int32, props unsafe.Pointer, size uintptr) unsafe.Pointer
	coreDisconnect    func(core unsafe.Pointer) int32
	streamNew         func(core unsafe.Pointer, name *byte, props unsafe.Pointer) unsafe.Pointer
	streamDestroy     func(stream unsafe.Pointer)
	streamAddListener func(stream unsafe.Pointer, listener unsafe.Pointer, events unsafe.Pointer, data unsafe.Pointer)
	streamConnect     func(stream unsafe.Pointer, direction uint32, target uint32, flags uint32, params unsafe.Pointer, nparams uint32) int32
	streamDequeue     func(stream unsafe.Pointer) unsafe.Pointer
	streamQueue       func(stream unsafe.Pointer, buf unsafe.Pointer) int32
	streamDisconnect  func(stream unsafe.Pointer) int32
}

var (
	pwOnce sync.Once
	pw     pwAPI
	pwErr  error
)

func loadPipeWire() error {
	pwOnce.Do(func() {
		handle, err := purego.Dlopen("libpipewire-0.3.so.0", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			handle, err = purego.Dlopen("libpipewire-0.3.so", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		}
		if err != nil {
			pwErr = fmt.Errorf("%w: %v", errPipeWireUnavailable, err)
			return
		}
		purego.RegisterLibFunc(&pw.init, handle, "pw_init")
		purego.RegisterLibFunc(&pw.threadLoopNew, handle, "pw_thread_loop_new")
		purego.RegisterLibFunc(&pw.threadLoopDestroy, handle, "pw_thread_loop_destroy")
		purego.RegisterLibFunc(&pw.threadLoopStart, handle, "pw_thread_loop_start")
		purego.RegisterLibFunc(&pw.threadLoopStop, handle, "pw_thread_loop_stop")
		purego.RegisterLibFunc(&pw.threadLoopLock, handle, "pw_thread_loop_lock")
		purego.RegisterLibFunc(&pw.threadLoopUnlock, handle, "pw_thread_loop_unlock")
		purego.RegisterLibFunc(&pw.threadLoopGetLoop, handle, "pw_thread_loop_get_loop")
		purego.RegisterLibFunc(&pw.contextNew, handle, "pw_context_new")
		purego.RegisterLibFunc(&pw.contextDestroy, handle, "pw_context_destroy")
		purego.RegisterLibFunc(&pw.contextConnectFd, handle, "pw_context_connect_fd")
		purego.RegisterLibFunc(&pw.coreDisconnect, handle, "pw_core_disconnect")
		purego.RegisterLibFunc(&pw.streamNew, handle, "pw_stream_new_simple")
		purego.RegisterLibFunc(&pw.streamDestroy, handle, "pw_stream_destroy")
		purego.RegisterLibFunc(&pw.streamAddListener, handle, "pw_stream_add_listener")
		purego.RegisterLibFunc(&pw.streamConnect, handle, "pw_stream_connect")
		purego.RegisterLibFunc(&pw.streamDequeue, handle, "pw_stream_dequeue_buffer")
		purego.RegisterLibFunc(&pw.streamQueue, handle, "pw_stream_queue_buffer")
		purego.RegisterLibFunc(&pw.streamDisconnect, handle, "pw_stream_disconnect")
		pw.init(nil, nil)
	})
	return pwErr
}

const (
	pwDirectionInput    = 0
	pwStreamAutoconnect = 1 << 0
	pwStreamMapBuffers  = 1 << 2
)
