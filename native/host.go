package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// host relays socket requests to Firefox over stdio. Each connection waits on its own ticket, so clients run concurrently.
type host struct {
	out     io.Writer
	outLock sync.Mutex
	mu      sync.Mutex
	waiting map[string]chan object
}

func (h *host) send(value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	h.outLock.Lock()
	defer h.outLock.Unlock()
	return writeFrame(h.out, payload)
}

func serve(in io.Reader, out io.Writer) error {
	socketPath := socketPath()
	if err := privateDirectory(dirOf(socketPath)); err != nil {
		return err
	}
	h := &host{out: out, waiting: map[string]chan object{}}

	lock, err := os.OpenFile(lockPath(), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		owner := ""
		if pid := readPID(lock); pid != "" {
			owner = fmt.Sprintf(" (PID %s)", pid)
		}
		message := fmt.Sprintf("Another Context Tree host is already running%s. "+
			"Stop it, or run `context-tree doctor` for details, then connect again.", owner)
		_ = h.send(map[string]any{"type": "error", "error": message})
		return errors.New(message)
	}
	_ = lock.Truncate(0)
	_, _ = lock.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0)

	if err := h.send(map[string]any{"type": "hello", "protocol": reviewProtocol}); err != nil {
		return err
	}
	payload, _, err := readFrame(in)
	if err != nil || !isReviewReady(payload) {
		return errors.New("Update Context Tree in Firefox before connecting the review socket.")
	}

	if info, err := os.Lstat(socketPath); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return errors.New("Socket path already exists and is not a socket")
		}
		_ = os.Remove(socketPath)
	}
	previous := syscall.Umask(0o077)
	listener, err := net.Listen("unix", socketPath)
	syscall.Umask(previous)
	if err != nil {
		return err
	}
	listener.(*net.UnixListener).SetUnlinkOnClose(false)
	cleanup := sync.OnceFunc(func() {
		_ = listener.Close()
		_ = os.Remove(socketPath)
	})
	defer cleanup()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		<-signals
		cleanup()
		os.Exit(0)
	}()

	if err := h.send(map[string]any{"type": "ready", "protocol": reviewProtocol}); err != nil {
		return err
	}
	go h.accept(listener)
	return h.receive(in)
}

func isReviewReady(payload []byte) bool {
	message, err := decodeObject(payload)
	if err != nil || len(message) != 2 {
		return false
	}
	kind, _ := stringField(message, "type")
	return kind == "review-ready" && isVersion(message["protocol"])
}

func (h *host) receive(in io.Reader) error {
	for {
		payload, length, err := readFrame(in)
		if err == io.EOF {
			return nil
		}
		if errors.Is(err, errOversized) {
			// The frame was drained, so the stream is still aligned; the waiting client times out.
			fmt.Fprintf(os.Stderr, "context-tree host: Discarded a %d-byte Firefox message larger than 1 MB\n", length)
			continue
		}
		if err != nil {
			return err
		}
		message, err := decodeObject(payload)
		if err != nil {
			return fmt.Errorf("invalid Firefox message: %w", err)
		}
		if message == nil {
			continue
		}
		ticket, _ := stringField(message, "id")
		h.mu.Lock()
		waiter := h.waiting[ticket]
		delete(h.waiting, ticket)
		h.mu.Unlock()
		if waiter != nil {
			delete(message, "id")
			waiter <- message
		}
	}
}

func (h *host) accept(listener net.Listener) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		go h.handle(conn.(*net.UnixConn))
	}
}

func (h *host) handle(conn *net.UnixConn) {
	defer conn.Close()
	if uid, err := peerUID(conn); err != nil || uid != os.Getuid() {
		return
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))
	reply := h.relay(bufio.NewReader(conn))
	encoded, err := json.Marshal(reply)
	if err != nil {
		encoded = []byte(`{"ok":false,"error":"Unexpected reply from Firefox."}`)
	}
	_ = conn.SetWriteDeadline(time.Now().Add(timeout))
	_, _ = conn.Write(append(encoded, '\n'))
}

func (h *host) relay(reader *bufio.Reader) any {
	failure := func(err error) any { return map[string]any{"ok": false, "error": err.Error()} }
	line, err := readLine(reader)
	if err != nil {
		return failure(err)
	}
	request, err := decodeObject(line)
	if err != nil {
		return failure(errors.New(readOnlyError))
	}
	if err := validateRequest(request); err != nil {
		return failure(err)
	}
	raw, err := compact(line)
	if err != nil {
		return failure(err)
	}
	ticket := randomHex(16)
	waiter := make(chan object, 1)
	h.mu.Lock()
	h.waiting[ticket] = waiter
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.waiting, ticket)
		h.mu.Unlock()
	}()
	if err := h.send(map[string]any{"id": ticket, "request": json.RawMessage(raw)}); err != nil {
		return failure(err)
	}
	select {
	case reply := <-waiter:
		return reply
	case <-time.After(timeout):
		return failure(errors.New("Firefox did not respond within 30 seconds"))
	}
}

func readPID(file *os.File) string {
	buf := make([]byte, 32)
	n, _ := file.ReadAt(buf, 0)
	pid := strings.TrimSpace(string(buf[:n]))
	if _, err := strconv.Atoi(pid); err != nil {
		return ""
	}
	return pid
}

// runningHost returns the PID (or "unknown") of the host holding the socket lock, or "" when none is running.
func runningHost() string {
	lock, err := os.OpenFile(lockPath(), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return ""
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_SH|syscall.LOCK_NB); err != nil {
		if pid := readPID(lock); pid != "" {
			return pid
		}
		return "unknown"
	}
	_ = syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	return ""
}

func randomHex(size int) string {
	buf := make([]byte, size)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}
