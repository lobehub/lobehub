package store

import (
	"context"
	"encoding/json"
	"sort"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

type toolUsage struct {
	Calls       float64 `json:"calls"`
	Errors      float64 `json:"errors"`
	Name        string  `json:"name"`
	TotalTimeMs float64 `json:"totalTimeMs"`
}

type toolCost struct {
	Calls     float64 `json:"calls"`
	Currency  string  `json:"currency"`
	Name      string  `json:"name"`
	TotalCost float64 `json:"totalCost"`
}

type toolsUsage struct {
	ByTool      []toolUsage `json:"byTool"`
	TotalCalls  float64     `json:"totalCalls"`
	TotalTimeMs float64     `json:"totalTimeMs"`
}

type toolsCost struct {
	ByTool   []toolCost `json:"byTool"`
	Currency string     `json:"currency"`
	Total    float64    `json:"total"`
}

type humanUsage struct {
	ApprovalRequests   float64 `json:"approvalRequests"`
	PromptRequests     float64 `json:"promptRequests"`
	SelectRequests     float64 `json:"selectRequests"`
	TotalWaitingTimeMs float64 `json:"totalWaitingTimeMs"`
}

type modelCost struct {
	ID        string             `json:"id"`
	Model     *string            `json:"model"`
	Provider  *string            `json:"provider"`
	TotalCost float64            `json:"totalCost"`
	Usage     map[string]float64 `json:"usage"`
}

type topicUsage struct {
	Human humanUsage `json:"humanInteraction"`
	LLM   struct {
		APICalls         int64   `json:"apiCalls"`
		ProcessingTimeMs float64 `json:"processingTimeMs"`
		Tokens           struct {
			Input  float64 `json:"input"`
			Output float64 `json:"output"`
			Total  float64 `json:"total"`
		} `json:"tokens"`
	} `json:"llm"`
	Tools toolsUsage `json:"tools"`
}

type topicCost struct {
	Currency string `json:"currency"`
	LLM      struct {
		ByModel  []modelCost `json:"byModel"`
		Currency string      `json:"currency"`
		Total    float64     `json:"total"`
	} `json:"llm"`
	Total float64   `json:"total"`
	Tools toolsCost `json:"tools"`
}

type modelKey struct{ provider, model string }

func keyOf(provider, model *string) modelKey { return modelKey{value(provider), value(model)} }

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func orUnknown(s *string) string {
	if s == nil {
		return "unknown"
	}
	return *s
}

// refreshTopicUsage derives the usage columns of the topic from its answers
// and operations, the same as recomputeTopicUsage of LobeHub. The caller holds
// the topic lock, so a slower reader cannot store older totals.
func refreshTopicUsage(ctx context.Context, q *db.Queries, t Turn) error {
	row, err := readTopicUsage(ctx, q, t)
	if err != nil {
		return err
	}
	return q.SaveTopicUsage(ctx, row)
}

func readTopicUsage(ctx context.Context, q *db.Queries, t Turn) (row db.SaveTopicUsageParams, err error) {
	answers, err := q.TopicAnswerUsage(ctx, db.TopicAnswerUsageParams{TopicID: &t.TopicID, UserID: t.UserID, WorkspaceID: t.WorkspaceID})
	if err != nil {
		return row, err
	}
	operations, err := q.TopicOperationUsage(ctx, db.TopicOperationUsageParams{TopicID: &t.TopicID, UserID: t.UserID, WorkspaceID: t.WorkspaceID})
	if err != nil {
		return row, err
	}
	row, err = topicTotals(answers, operations)
	row.ID = t.TopicID
	return row, err
}

func topicTotals(answers []db.TopicAnswerUsageRow, operations []db.TopicOperationUsageRow) (row db.SaveTopicUsageParams, err error) {
	var usage topicUsage
	var cost topicCost
	cost.Currency, cost.LLM.Currency, cost.Tools.Currency = "USD", "USD", "USD"
	used, spent := map[string]*toolUsage{}, map[string]*toolCost{}
	lumps, lumpOrder := map[modelKey]*modelCost{}, []modelKey{}
	for _, o := range operations {
		var u *toolsUsage
		var h *humanUsage
		var c *toolsCost
		for _, x := range []struct {
			raw []byte
			out any
		}{{o.ToolsUsage, &u}, {o.HumanInteraction, &h}, {o.ToolsCost, &c}} {
			if json.Unmarshal(x.raw, x.out) != nil {
				return row, refuse(invalidJSON, "unexpected usage of an operation")
			}
		}
		if u != nil {
			usage.Tools.TotalCalls += u.TotalCalls
			usage.Tools.TotalTimeMs += u.TotalTimeMs
			for _, e := range u.ByTool {
				if e.Name == "" {
					continue
				}
				m := used[e.Name]
				if m == nil {
					m = &toolUsage{Name: e.Name}
					used[e.Name] = m
				}
				m.Calls += e.Calls
				m.Errors += e.Errors
				m.TotalTimeMs += e.TotalTimeMs
			}
		}
		if h != nil {
			usage.Human.ApprovalRequests += h.ApprovalRequests
			usage.Human.PromptRequests += h.PromptRequests
			usage.Human.SelectRequests += h.SelectRequests
			usage.Human.TotalWaitingTimeMs += h.TotalWaitingTimeMs
		}
		tools := 0.0
		if c != nil {
			tools = c.Total
			cost.Tools.Total += c.Total
			for _, e := range c.ByTool {
				if e.Name == "" {
					continue
				}
				m := spent[e.Name]
				if m == nil {
					m = &toolCost{Name: e.Name, Currency: "USD"}
					spent[e.Name] = m
				}
				m.Calls += e.Calls
				m.TotalCost += e.TotalCost
			}
		}
		// An external agent reports only a total. Its answers carry no cost.
		if llm := o.CostTotal - tools; o.LumpSum && llm > 0 {
			k := keyOf(o.Provider, o.Model)
			if lumps[k] == nil {
				lumps[k] = &modelCost{Provider: o.Provider, Model: o.Model}
				lumpOrder = append(lumpOrder, k)
			}
			lumps[k].TotalCost += llm
		}
	}
	usage.Tools.ByTool, cost.Tools.ByTool = []toolUsage{}, []toolCost{}
	for _, name := range sortedNames(used) {
		usage.Tools.ByTool = append(usage.Tools.ByTool, *used[name])
	}
	for _, name := range sortedNames(spent) {
		cost.Tools.ByTool = append(cost.Tools.ByTool, *spent[name])
	}
	measured := len(used) > 0 || len(spent) > 0 || len(lumps) > 0 || cost.Tools.Total > 0 ||
		usage.Tools.TotalCalls > 0 || usage.Tools.TotalTimeMs > 0 || usage.Human != (humanUsage{})
	if len(answers) == 0 && !measured {
		return row, nil
	}

	totals := map[modelKey]map[string]float64{}
	itemized := map[string]bool{}
	hasCost := false
	add := func(provider, model *string, amount float64, group map[string]float64) {
		fields := map[string]float64{}
		for k, v := range group {
			fields[k] = v
		}
		fields["cost"] = amount
		cost.LLM.ByModel = append(cost.LLM.ByModel, modelCost{
			ID: orUnknown(provider) + "/" + orUnknown(model), Model: model, Provider: provider, TotalCost: amount, Usage: fields,
		})
		cost.LLM.Total += amount
		hasCost = true
	}
	cost.LLM.ByModel = []modelCost{}
	for _, a := range answers {
		group := map[string]float64{}
		if json.Unmarshal(a.Totals, &group) != nil {
			return row, refuse(invalidJSON, "unexpected usage of an answer")
		}
		totals[keyOf(a.Provider, a.Model)] = group
		usage.LLM.APICalls += a.Answers
		usage.LLM.ProcessingTimeMs += a.DurationMs
		usage.LLM.Tokens.Input += group["totalInputTokens"]
		usage.LLM.Tokens.Output += group["totalOutputTokens"]
		usage.LLM.Tokens.Total += group["totalTokens"]
		if amount, ok := group["cost"]; ok {
			itemized[value(a.Provider)] = true
			add(a.Provider, a.Model, amount, group)
		}
	}
	for _, k := range lumpOrder {
		if !itemized[k.provider] {
			add(lumps[k].Provider, lumps[k].Model, lumps[k].TotalCost, totals[k])
		}
	}

	if row.Usage, err = json.Marshal(usage); err != nil {
		return row, err
	}
	if hasCost || cost.Tools.Total > 0 {
		cost.Total = cost.LLM.Total + cost.Tools.Total
		row.TotalCost = &cost.Total
		if row.Cost, err = json.Marshal(cost); err != nil {
			return row, err
		}
	}
	if len(answers) > 0 {
		in, out, total := int64(usage.LLM.Tokens.Input), int64(usage.LLM.Tokens.Output), int64(usage.LLM.Tokens.Total)
		row.TotalInputTokens, row.TotalOutputTokens, row.TotalTokens = &in, &out, &total
	}
	return row, nil
}

func sortedNames[V any](m map[string]V) []string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	collate.New(language.Und).SortStrings(names)
	return names
}
