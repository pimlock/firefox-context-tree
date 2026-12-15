package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const unavailableHint = "Check that Firefox is running with Context Tree, then click Connect local clients " +
	"in Context Tree Settings → Security → Local connection. " +
	"If the host is not installed, run `context-tree install` and reload the extension."

type unavailableError struct{ message string }

func (e *unavailableError) Error() string { return e.message }

func home() string {
	if dir, err := os.UserHomeDir(); err == nil {
		return dir
	}
	return "."
}

func rootDir() string { return filepath.Join(home(), ".context-tree") }

func socketPath() string {
	if path := os.Getenv("CONTEXT_TREE_SOCKET"); path != "" {
		return path
	}
	return filepath.Join(rootDir(), "api.sock")
}

func dirOf(path string) string { return filepath.Dir(path) }

func siblingPath(name string) string { return filepath.Join(dirOf(socketPath()), name) }

func lockPath() string {
	path := socketPath()
	return strings.TrimSuffix(path, filepath.Ext(path)) + ".lock"
}

func reviewTokenPath() string { return siblingPath("review.token") }

func privateDirectory(path string) error {
	if err := os.MkdirAll(path, 0o700); err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || !ok || int(stat.Uid) != os.Getuid() || info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s must be a private directory owned by this user", path)
	}
	return nil
}

// request sends one validated envelope to the host and returns its raw reply line and decoded object.
func request(envelope map[string]any) ([]byte, object, error) {
	encoded, err := json.Marshal(envelope)
	if err != nil {
		return nil, nil, err
	}
	decoded, err := decodeObject(encoded)
	if err != nil {
		return nil, nil, err
	}
	if err := validateRequest(decoded); err != nil {
		return nil, nil, err
	}
	path := socketPath()
	conn, err := net.DialTimeout("unix", path, timeout)
	if err != nil {
		if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED) {
			return nil, nil, &unavailableError{fmt.Sprintf("Context Tree socket is unavailable at %s. %s", path, unavailableHint)}
		}
		return nil, nil, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout + 2*time.Second))
	if _, err := conn.Write(append(encoded, '\n')); err != nil {
		return nil, nil, &unavailableError{"The Context Tree host closed the connection. " + unavailableHint}
	}
	line, err := readLine(bufio.NewReader(conn))
	if err != nil {
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return nil, nil, &unavailableError{"Timed out waiting for the Context Tree host. Check that Firefox is responsive."}
		}
		return nil, nil, err
	}
	reply, err := decodeObject(line)
	var ok bool
	if err != nil || reply == nil || json.Unmarshal(reply["ok"], &ok) != nil {
		return nil, nil, errors.New("Unexpected reply from the Context Tree host.")
	}
	return line, reply, nil
}

func isOK(reply object) bool {
	var ok bool
	_ = json.Unmarshal(reply["ok"], &ok)
	return ok
}

func replyError(reply object, fallback string) error {
	if message, ok := stringField(reply, "error"); ok && message != "" {
		return errors.New(message)
	}
	return errors.New(fallback)
}

func replyResult(reply object) (object, error) {
	if !isOK(reply) {
		return nil, replyError(reply, "Firefox rejected the request.")
	}
	result, err := decodeObject(reply["result"])
	if err != nil || result == nil {
		return nil, errors.New("Unexpected reply from the Context Tree host.")
	}
	return result, nil
}

func printJSON(w io.Writer, line []byte) {
	var out bytes.Buffer
	if json.Indent(&out, bytes.TrimSpace(line), "", "  ") != nil {
		out.Write(line)
	}
	fmt.Fprintln(w, out.String())
}

func digestOf(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// writeSecret writes a token to a private temporary file in the socket directory and returns its path.
func writeSecret(prefix, token string) (string, error) {
	if err := privateDirectory(dirOf(socketPath())); err != nil {
		return "", err
	}
	file, err := os.CreateTemp(dirOf(socketPath()), prefix)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if _, err := file.WriteString(token + "\n"); err != nil {
		_ = os.Remove(file.Name())
		return "", err
	}
	return file.Name(), nil
}

func loadToken(path string, explicit bool) (string, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, syscall.ENOENT) {
			if explicit {
				return "", errors.New("Action credential not found. Propose a request first.")
			}
			return "", errors.New("Run pair-review and approve access in Context Tree settings.")
		}
		return "", err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !info.Mode().IsRegular() || !ok || int(stat.Uid) != os.Getuid() || info.Mode().Perm()&0o077 != 0 {
		return "", errors.New("The credential must be an owner-only regular file.")
	}
	buf := make([]byte, 66)
	n, _ := io.ReadFull(file, buf)
	token := strings.TrimSuffix(string(buf[:n]), "\n")
	if !hexSecret.MatchString(token) {
		return "", errors.New("Invalid credential. Request access again in Context Tree settings.")
	}
	return token, nil
}

func actionCredentialPath(id string) (string, error) {
	if !requestID.MatchString(id) {
		return "", errors.New("Invalid action request ID.")
	}
	return siblingPath("action-" + id + ".token"), nil
}

func pairReview(stdout io.Writer) error {
	token := randomHex(32)
	digest := digestOf(token)
	temporary, err := writeSecret("review-pair-", token)
	if err != nil {
		return err
	}
	defer os.Remove(temporary)
	_, reply, err := request(map[string]any{"v": reviewProtocol, "method": "review.pair", "digest": digest})
	if err != nil {
		return err
	}
	if !isOK(reply) {
		return replyError(reply, "Firefox rejected the pairing request.")
	}
	if err := os.Rename(temporary, reviewTokenPath()); err != nil {
		return err
	}
	parts := []string{digest[0:4], digest[4:8], digest[8:12], digest[12:16]}
	fmt.Fprintf(stdout, "Pairing code: %s\n", strings.Join(parts, "-"))
	fmt.Fprintln(stdout, "In Firefox, open Context Tree Settings and compare the code before approving access.")
	return nil
}

func review(stdout io.Writer) (int, error) {
	token, err := loadToken(reviewTokenPath(), false)
	if err != nil {
		return 0, err
	}
	line, reply, err := request(map[string]any{"v": reviewProtocol, "method": "review.tabs", "token": token})
	if err != nil {
		return 0, err
	}
	printJSON(stdout, line)
	if isOK(reply) {
		return 0, nil
	}
	return exitFailure, nil
}

func loadPlan(path string) ([]json.RawMessage, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("Plan file not found: %s", path)
	}
	if err != nil {
		return nil, err
	}
	var operations []json.RawMessage
	if err := json.Unmarshal(data, &operations); err != nil {
		var probe any
		if json.Unmarshal(data, &probe) != nil {
			return nil, fmt.Errorf("Plan file %s is not valid JSON: %v", path, err)
		}
		return nil, errors.New("The plan must be a JSON array of 1 to 100 operations.")
	}
	if operations == nil || len(operations) < 1 || len(operations) > 100 {
		return nil, errors.New("The plan must be a JSON array of 1 to 100 operations.")
	}
	return operations, nil
}

func propose(stdout, stderr io.Writer, planPath string) error {
	operations, err := loadPlan(planPath)
	if err != nil {
		return err
	}
	token := randomHex(32)
	temporary, err := writeSecret("action-pending-", token)
	if err != nil {
		return err
	}
	defer os.Remove(temporary)
	envelope := map[string]any{
		"v": reviewProtocol, "method": "action.prepare", "digest": digestOf(token), "operations": operations,
	}
	windowPath := siblingPath("action-window.token")
	if _, err := os.Lstat(windowPath); err == nil {
		windowToken, err := loadToken(windowPath, true)
		if err != nil {
			return err
		}
		envelope["windowToken"] = windowToken
	}
	line, reply, err := request(envelope)
	if err != nil {
		return err
	}
	proposal, err := replyResult(reply)
	if err != nil {
		return err
	}
	id, ok := stringField(proposal, "id")
	if !ok {
		return errors.New("Unexpected reply from the Context Tree host.")
	}
	credential, err := actionCredentialPath(id)
	if err != nil {
		return err
	}
	if err := os.Rename(temporary, credential); err != nil {
		return err
	}
	printJSON(stdout, line)
	state, _ := stringField(proposal, "state")
	mode, _ := stringField(proposal, "approvalMode")
	switch {
	case state == "approved" && mode == "unrestricted":
		fmt.Fprintln(stderr, "Approval prompts are disabled. Execute this request before it expires.")
	case state == "approved":
		fmt.Fprintln(stderr, "Approved by the active five-minute window. Execute this request before it expires.")
	default:
		fmt.Fprintln(stderr, "In Context Tree Settings, compare the code and inspect the exact changes before approving.")
	}
	return nil
}

func actionCommand(stdout, stderr io.Writer, method, id string) (int, error) {
	path, err := actionCredentialPath(id)
	if err != nil {
		return 0, err
	}
	token, err := loadToken(path, true)
	if err != nil {
		return 0, err
	}
	line, reply, err := request(map[string]any{"v": reviewProtocol, "method": method, "id": id, "token": token})
	if err != nil {
		return 0, err
	}
	printJSON(stdout, line)
	if !isOK(reply) {
		return exitFailure, nil
	}
	receipt, err := decodeObject(reply["result"])
	if err != nil || receipt == nil {
		return exitFailure, nil
	}
	if window, err := decodeObject(receipt["approvalWindow"]); err == nil && window != nil {
		if scope, _ := stringField(window, "scope"); scope != "all-clients" {
			if err := cacheWindowToken(token); err != nil {
				fmt.Fprintf(stderr, "Receipt received, but the automatic approval credential could not be cached: %v\n", err)
			}
		}
	}
	switch state, _ := stringField(receipt, "state"); state {
	case "failed", "interrupted", "expired", "rejected":
		return exitFailure, nil
	}
	return 0, nil
}

func cacheWindowToken(token string) error {
	temporary, err := writeSecret("action-window-", token)
	if err != nil {
		return err
	}
	defer os.Remove(temporary)
	return os.Rename(temporary, siblingPath("action-window.token"))
}
