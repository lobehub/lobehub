package modelruntime

import "github.com/lobehub/lobehub/go/pkg/js"

// Relayed is a reply that a device of the user got from its model. The device
// normalized, measured and priced it, so its events count as they are.
type Relayed struct {
	reading reading
	options ReadOptions
	reply   *Completion
}

func NewRelayed(model string, options ReadOptions) *Relayed {
	return &Relayed{reading: reading{model: model}, options: options, reply: &Completion{ReportedCost: js.Undefined}}
}

// Add takes the next event.
func (r *Relayed) Add(event Event) error {
	return r.broken(try(func() { r.reply.add(event) }))
}

// Completion is what arrived so far.
func (r *Relayed) Completion() *Completion { return r.reply }

// Close follows the last event. The error is a *Failure when what arrived is no
// answer.
func (r *Relayed) Close(usageEstimated bool) error {
	r.reply.UsageEstimated = usageEstimated
	if err := r.broken(try(func() { r.reply.close(&r.reading) })); err != nil {
		return err
	}
	if failure := r.reply.settle(&r.reading, r.options); failure != nil {
		return failure
	}
	return nil
}

func (r *Relayed) broken(thrown *ModelError) error {
	if thrown == nil {
		return nil
	}
	return &Failure{Name: thrown.Name, Message: thrown.Message, Detail: thrown.object(), Cause: thrown.behind()}
}
