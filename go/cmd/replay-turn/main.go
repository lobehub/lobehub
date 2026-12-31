// Command replay-turn runs recorded turns through the engine, with the
// recorded answers and tool results in place of models and tools. It reports
// the messages and tools of every model request, and sends the converted
// requests to a capture service when it has one. It connects to no other host.
//
// Exit codes: 0 every recording was used up and every request sent, 1 a turn
// or request failed, is not supported or did not match, 2 some lack inputs.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/lobehub/lobehub/go/internal/parity/replay"
	"github.com/lobehub/lobehub/go/internal/parity/request"
)

func main() { os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("replay-turn", flag.ContinueOnError)
	flags.SetOutput(stderr)
	command := request.NewCommand(flags)
	payloads := flags.String("payloads", "", "file for the requests as input of render-request")
	fresh := flags.Bool("fresh", false, "start every turn like one whose first request LobeHub Server leaves to the engine")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 1
	}
	fail := func(err error) int {
		fmt.Fprintln(stderr, "replay-turn:", errors.Join(err, command.Close()))
		return 1
	}
	shared, err := command.Config()
	if err != nil {
		return fail(err)
	}
	if shared.OwnPictures && shared.Capture == nil {
		return fail(errors.New("-pictures own needs -capture"))
	}
	config := replay.Config{Config: shared, Fresh: *fresh}
	in, out, err := command.Open(stdin, stdout)
	if err != nil {
		return fail(err)
	}
	if *payloads != "" {
		if config.Payloads, err = command.Create(*payloads); err != nil {
			return fail(err)
		}
	}
	counts, err := replay.Run(context.Background(), config, in, out)
	if err = errors.Join(err, command.Close()); err != nil {
		return fail(err)
	}
	print := func(what string, counts map[string]int, statuses ...string) {
		fmt.Fprint(stderr, what, ": ")
		for _, status := range statuses {
			fmt.Fprintf(stderr, " %s %d ", status, counts[status])
		}
		fmt.Fprintln(stderr)
	}
	print("turns", counts.Turns, replay.Replayed, replay.Mismatch, replay.Missing, replay.Unsupported, replay.Failed)
	print("requests", counts.Requests, replay.Built, request.Sent, request.Refused, request.Missing, request.Unsupported, request.Failed)
	return counts.Code()
}
