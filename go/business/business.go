// Package business holds the Business Slots of the Go services: what a
// deployment may replace. The open-source build passes Default to server.Run.
// LobeHub Cloud has a main package of its own that starts from Default and
// sets the fields it implements itself.
//
// Code that fills a slot lives in another module, so nothing it needs may be
// in an internal package.
package business

import (
	"context"
	"errors"
	"fmt"
	"reflect"
)

// Slots are the parts a deployment can replace. Every field must be set.
type Slots struct {
	// Greeting is the message of the example service.
	Greeting func(ctx context.Context, name string) (string, error)
}

// Default returns the slots of the open-source build.
func Default() Slots {
	return Slots{
		Greeting: func(_ context.Context, name string) (string, error) {
			return "Hello, " + name + "!", nil
		},
	}
}

// Validate names every slot that is not set, so that a deployment which does
// not start from Default fails when it starts and not on a request.
func (s Slots) Validate() error {
	var errs []error
	v := reflect.ValueOf(s)
	for i := range v.NumField() {
		if v.Field(i).IsZero() {
			errs = append(errs, fmt.Errorf("business slot %s is not set", v.Type().Field(i).Name))
		}
	}
	return errors.Join(errs...)
}
