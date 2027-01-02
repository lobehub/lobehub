package shutdowntest

import (
	"net"
	"strconv"
	"testing"
)

// The system gives a port of its own range to whoever asks for any port, also between a test that
// found it free and the program that is told to use it.
func TestAnAddressIsNotOneThatTheSystemGivesAway(t *testing.T) {
	seen := map[string]bool{}
	for range 100 {
		address := Address(t)
		_, port, _ := net.SplitHostPort(address)
		if n, err := strconv.Atoi(port); err != nil || n < 1024 || n >= 32_768 || seen[address] {
			t.Fatal(address, seen[address])
		}
		seen[address] = true
		listener, err := net.Listen("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		listener.Close()
	}
}
