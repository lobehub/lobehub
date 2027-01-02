package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestWhatTheDatabaseRefuses(t *testing.T) {
	const temporary, internal, data, deployment = "temporary", "internal", "data", "deployment"
	for code, want := range map[string]string{
		"08006": temporary, "40001": temporary, "53300": temporary, "55P03": temporary, "57P01": temporary, "58030": temporary,
		"XX000": internal, "XX002": internal,
		"22021": data, "22P02": data, "23514": data, "54000": data,
		"42501": deployment, "42703": deployment, "0A000": deployment, "P0001": deployment, "": deployment,
	} {
		err := fmt.Errorf("begin: %w", &pgconn.PgError{Code: code, Message: "quotes the row", Detail: "quotes the row"})
		got := deployment
		switch refused := Refused(err); {
		case Temporary(err):
			got = temporary
		case Internal(err):
			got = internal
		case refused.ForData():
			got = data
		}
		if got != want {
			t.Errorf("%s is %s, want %s", code, got, want)
		}
		if refused := Refused(err); (refused == nil) != (want == temporary) {
			t.Errorf("%s: refused %v", code, refused)
		} else if refused != nil && strings.Contains(refused.Error(), "quotes") {
			t.Errorf("%s: %v", code, refused)
		}
		if text := Loggable(err).Error(); strings.Contains(text, "quotes") || !strings.Contains(text, code) {
			t.Errorf("%s: %s", code, text)
		}
	}
	for _, err := range []error{nil, ErrGone, ErrFenced, &EndedError{}, errors.New("connection reset")} {
		if Refused(err) != nil {
			t.Errorf("%v is refused", err)
		}
	}
}

// It would be repeated without end otherwise: it does not come from the database.
func TestBrokenJSONIsRefused(t *testing.T) {
	_, err := cleanJSON(json.RawMessage(`{"a":"\u0000`))
	if refused := Refused(err); refused == nil || refused.Kind() != "pg_22P02" {
		t.Fatal(err)
	}
}

func TestABareEndSaysWhichErrorItWas(t *testing.T) {
	for stored, want := range map[string]string{
		`{"type":"pg_23514","message":"long"}`: "pg_23514", `{"type":"a b"}`: "AgentRuntimeError", `{"type":500}`: "AgentRuntimeError", `{`: "AgentRuntimeError",
	} {
		var got struct{ Type, Message string }
		bare := End{Status: "error", Error: json.RawMessage(stored), Model: "m"}.Bare()
		if err := json.Unmarshal(bare.Error, &got); err != nil || got.Type != want || strings.Contains(got.Message, "long") || bare.Model != "" {
			t.Errorf("%s: %s %v", stored, bare.Error, err)
		}
	}
	if bare := (End{Status: "done"}).Bare(); bare.Error != nil {
		t.Errorf("%s", bare.Error)
	}
}
