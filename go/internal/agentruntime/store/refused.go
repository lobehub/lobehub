package store

import (
	"errors"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

// Refusal is what the database said to a change that it did not make, and that it
// refuses again however often it is asked. It leaves out the texts of the
// database: they can quote the row.
type Refusal struct {
	// Code is the SQLSTATE.
	Code, Severity            string
	Table, Column, Constraint string
}

// Refused returns why the database refused a change for good. It is nil for any
// other error, also for one that can pass.
func Refused(err error) *Refusal {
	var pg *pgconn.PgError
	if Temporary(err) || !errors.As(err, &pg) || errors.Is(err, ErrGone) {
		return nil
	}
	return &Refusal{Code: pg.Code, Severity: pg.Severity, Table: pg.TableName, Column: pg.ColumnName, Constraint: pg.ConstraintName}
}

// ForData reports a refusal of what the row says: a value, a constraint, or a
// limit of the database. Any other one is about the deployment, such as a missing
// right or column, and somebody may repair that.
func (r *Refusal) ForData() bool {
	switch class(r.Code) {
	case "22", "23", "54":
		return true
	}
	return false
}

// Kind is the type of the error for people and logs, the same as in LobeHub.
func (r *Refusal) Kind() string { return "pg_" + r.Code }

// Error has the form of formatPgError in LobeHub.
func (r *Refusal) Error() string {
	parts := []string{"PG " + r.Code, r.Severity, "The database refused to store a part of this run"}
	for _, field := range [][2]string{{"table", r.Table}, {"column", r.Column}, {"constraint", r.Constraint}} {
		if field[1] != "" {
			parts = append(parts, field[0]+"="+field[1])
		}
	}
	return strings.Join(parts, " · ")
}

// Loggable is an error without what the database says about it, which can quote
// the row.
func Loggable(err error) error {
	var pg *pgconn.PgError
	if errors.Is(err, ErrGone) || !errors.As(err, &pg) {
		return err
	}
	return errors.New("the database answered " + pg.Code)
}

func class(code string) string {
	if len(code) != 5 {
		return ""
	}
	return code[:2]
}

// Temporary reports whether a failed write can succeed when it is repeated:
// the database did not answer, or gave up for reasons of its own.
func Temporary(err error) bool {
	if err == nil || errors.Is(err, ErrFenced) || errors.Is(err, ErrGone) {
		return false
	}
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		var ended *EndedError
		return !errors.As(err, &ended)
	}
	switch class(pg.Code) {
	case "08", "40", "53", "55", "57", "58":
		return true
	}
	return false
}

// Internal reports an error inside of the database. One of two writers of a row
// gets it, and so does everybody who meets a broken index or a row that an
// extension cannot handle. So it is worth a few more tries, but not any number.
func Internal(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && class(pg.Code) == "XX"
}

const (
	invalidValue = "22023"
	invalidJSON  = "22P02"
	notSupported = "0A000"
)

// refuse is the error of a change that the database is not even asked to make.
// Without a code it would look like a database that does not answer, and be
// repeated without end.
func refuse(code, message string) error {
	return &pgconn.PgError{Severity: "ERROR", Code: code, Message: message}
}

// ErrUnknownChange is a change that a newer version saved.
var ErrUnknownChange = refuse(notSupported, "unknown change of the database")
