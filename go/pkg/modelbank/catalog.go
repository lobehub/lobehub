// Package modelbank is the list of models that LobeHub knows, as far as a model
// request depends on it.
package modelbank

import (
	_ "embed"
	"slices"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Model is what a conversion needs to know about one model card.
type Model struct {
	Provider      string
	ID            string
	MaxOutput     any // Undefined when the card does not say
	ContextWindow float64
	Pricing       *js.Object
}

// Catalog is LobeHub's model list in its own order.
type Catalog struct{ models []Model }

//go:embed catalog.json
var embeddedCatalog string

// DefaultCatalog is the open-source model bank at the pinned OSS revision.
var DefaultCatalog = sync.OnceValue(func() *Catalog {
	catalog, err := ParseCatalog(embeddedCatalog)
	if err != nil {
		panic(err)
	}
	return catalog
})

// ParseCatalog reads the output of scripts/export-model-catalog.mts.
func ParseCatalog(text string) (*Catalog, error) {
	value, err := js.Parse(text)
	if err != nil {
		return nil, err
	}
	catalog := &Catalog{}
	items, _ := js.AsArray(value)
	for _, item := range items {
		card := js.AsObject(item)
		window, _ := card.Get("contextWindowTokens").(float64)
		catalog.models = append(catalog.models, Model{
			Provider: js.AsString(card.Get("providerId")), ID: js.AsString(card.Get("id")),
			MaxOutput: card.Get("maxOutput"), ContextWindow: window, Pricing: js.AsObject(card.Get("pricing")),
		})
	}
	return catalog, nil
}

func (c *Catalog) Find(provider, id string) *Model {
	for i := range c.models {
		if m := &c.models[i]; m.ID == id && m.Provider == provider {
			return m
		}
	}
	return nil
}

// Pricing is getModelPricing: the provider's own card if it has a price, then
// the first card with that id.
func (c *Catalog) Pricing(provider, id string) *js.Object {
	if m := c.Find(provider, id); m != nil && m.Pricing != nil {
		return m.Pricing
	}
	for i := range c.models {
		if c.models[i].ID == id {
			return c.models[i].Pricing
		}
	}
	return nil
}

func (c *Catalog) MaxOutput(provider, id string) any {
	if m := c.Find(provider, id); m != nil {
		return m.MaxOutput
	}
	return js.Undefined
}

// AnyMaxOutput is getModelPropertyWithFallback: the provider's own card first,
// then the first card with that id.
func (c *Catalog) AnyMaxOutput(provider, id string) any {
	if value := c.MaxOutput(provider, id); !js.IsUndefined(value) {
		return value
	}
	for i := range c.models {
		if c.models[i].ID == id {
			return c.models[i].MaxOutput
		}
	}
	return js.Undefined
}

func (c *Catalog) Lists(id string) bool {
	return slices.ContainsFunc(c.models, func(m Model) bool { return m.ID == id })
}
