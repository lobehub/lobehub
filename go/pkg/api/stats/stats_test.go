package stats_test

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/stats"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

// The test of the same numbers in TypeScript reads this file too:
// message.stats.bothLanguages.test.ts beside it.
const fixture = "../../../../packages/database/src/models/__tests__/messages/bothLanguages/stats.json"

type model struct {
	ID    string
	Count int64
}

type day struct {
	Count int64
	Level int32
}

func TestTheUsagePageInBothLanguages(t *testing.T) {
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Rows  map[string][]map[string]any
		Cases []struct {
			Name, User, Workspace, First, Last string
			Now                                time.Time
			Length                             int
			Models                             []model
			Messages, Tokens                   map[string]day
		}
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) == 0 {
		t.Fatal("no cases")
	}
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	for _, table := range []string{"users", "workspaces", "topics", "messages"} {
		for _, row := range file.Rows[table] {
			insert(t, database, table, row)
		}
		delete(file.Rows, table)
	}
	if len(file.Rows) > 0 {
		t.Fatalf("rows of a table that this test does not know: %v", slices.Collect(maps.Keys(file.Rows)))
	}

	pool := database.Service(t)
	for _, it := range file.Cases {
		t.Run(it.Name, func(t *testing.T) {
			service := stats.New(pool, func() time.Time { return it.Now })
			ctx := identity.With(t.Context(), identity.Identity{UserID: it.User, WorkspaceID: it.Workspace})

			ranked, err := service.RankModels(ctx, &apiv1.RankModelsRequest{})
			if err != nil {
				t.Fatal(err)
			}
			models := []model{}
			for _, it := range ranked.Models {
				models = append(models, model{it.Model, it.Count})
			}
			if !reflect.DeepEqual(it.Models, models) {
				t.Errorf("models: got %v, want %v", models, it.Models)
			}

			messages, err := service.GetMessageHeatmap(ctx, &apiv1.GetMessageHeatmapRequest{})
			if err != nil {
				t.Fatal(err)
			}
			tokens, err := service.GetTokenHeatmap(ctx, &apiv1.GetTokenHeatmapRequest{})
			if err != nil {
				t.Fatal(err)
			}
			for _, each := range []struct {
				name string
				want map[string]day
				got  []*apiv1.HeatmapDay
			}{{"messages", it.Messages, messages.Days}, {"tokens", it.Tokens, tokens.Days}} {
				if first, last := each.got[0].Date, each.got[len(each.got)-1].Date; first != it.First || last != it.Last || len(each.got) != it.Length {
					t.Errorf("%s: %d days from %s to %s, want %d from %s to %s", each.name, len(each.got), first, last, it.Length, it.First, it.Last)
				}
				// Only the days with something: the others are all the same.
				busy := map[string]day{}
				for _, it := range each.got {
					if it.Count != 0 || it.Level != 0 {
						busy[it.Date] = day{it.Count, it.Level}
					}
				}
				if !reflect.DeepEqual(each.want, busy) {
					t.Errorf("%s: got %v, want %v", each.name, busy, each.want)
				}
			}
		})
	}
}

func insert(t *testing.T, database testdb.DB, table string, row map[string]any) {
	t.Helper()
	repeat := 1
	if times, ok := row["repeat"].(float64); ok {
		repeat = int(times)
		delete(row, "repeat")
	}
	id, names := row["id"], []string{}
	for name := range row {
		names = append(names, pgx.Identifier{name}.Sanitize())
	}
	columns := strings.Join(names, ", ")
	for i := range repeat {
		if repeat > 1 {
			row["id"] = fmt.Sprintf("%s-%d", id, i)
		}
		if _, err := database.Owner.Exec(t.Context(), fmt.Sprintf(
			"INSERT INTO %[1]s (%[2]s) SELECT %[2]s FROM jsonb_populate_record(NULL::%[1]s, $1)", table, columns), row); err != nil {
			t.Fatalf("%s %v: %v", table, id, err)
		}
	}
}
