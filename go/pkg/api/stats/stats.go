// Package stats has the numbers of the usage page. MessageStatsQueries in
// packages/database/src/models/message/stats.ts answers the same over tRPC.
// Both read the cases in testdata.
package stats

import (
	"context"
	"math"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/store/db"
)

const (
	rankedModels = 10
	// messagesPerLevel is how many messages a day needs for each level of the
	// heatmap.
	messagesPerLevel = 5
	maxLevel         = 4
	dateLayout       = "2006-01-02"
)

// Service implements StatsService.
type Service struct {
	queries *db.Queries
	now     func() time.Time
}

func New(pool *pgxpool.Pool, now func() time.Time) *Service {
	return &Service{queries: db.New(pool), now: now}
}

func (s *Service) RankModels(ctx context.Context, _ *apiv1.RankModelsRequest) (*apiv1.RankModelsResponse, error) {
	who := identity.Of(ctx)
	rows, err := s.queries.RankModels(ctx, db.RankModelsParams{WorkspaceID: who.Workspace(), UserID: who.UserID, MaxRows: rankedModels})
	if err != nil {
		return nil, err
	}
	out := &apiv1.RankModelsResponse{}
	for _, it := range rows {
		out.Models = append(out.Models, &apiv1.ModelRank{Model: it.Model, Count: it.Count})
	}
	return out, nil
}

func (s *Service) GetMessageHeatmap(ctx context.Context, _ *apiv1.GetMessageHeatmapRequest) (*apiv1.GetMessageHeatmapResponse, error) {
	who, year := identity.Of(ctx), lastYear(s.now())
	rows, err := s.queries.CountMessagesByDay(ctx, db.CountMessagesByDayParams{
		WorkspaceID: who.Workspace(), UserID: who.UserID, Since: year.since, Until: year.until,
	})
	if err != nil {
		return nil, err
	}
	counts := map[string]int64{}
	for _, it := range rows {
		counts[it.Day] = it.Count
	}
	return &apiv1.GetMessageHeatmapResponse{Days: year.heatmap(counts, func(count int64) float64 {
		return float64(count) / messagesPerLevel
	})}, nil
}

func (s *Service) GetTokenHeatmap(ctx context.Context, _ *apiv1.GetTokenHeatmapRequest) (*apiv1.GetTokenHeatmapResponse, error) {
	who, year := identity.Of(ctx), lastYear(s.now())
	rows, err := s.queries.SumTokensByDay(ctx, db.SumTokensByDayParams{
		WorkspaceID: who.Workspace(), UserID: who.UserID, Since: year.since, Until: year.until,
	})
	if err != nil {
		return nil, err
	}
	tokens, most := map[string]int64{}, int64(0)
	for _, it := range rows {
		tokens[it.Day] = it.Tokens
		most = max(most, it.Tokens)
	}
	// The busiest day has the highest level, however many tokens that are.
	return &apiv1.GetTokenHeatmapResponse{Days: year.heatmap(tokens, func(count int64) float64 {
		return float64(count) / float64(most) * maxLevel
	})}, nil
}

// span is the year until today.
type span struct {
	first, last time.Time
	// The rows that are read. The bounds are wider than the days, as in
	// TypeScript, where they are the starts of days in UTC.
	since, until time.Time
}

func lastYear(now time.Time) span {
	year, month, day := now.In(time.Local).Date()
	last := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	first := last.AddDate(-1, 0, 0)
	if first.Month() != month {
		// A year before February 29 is February 28.
		first = first.AddDate(0, 0, -first.Day())
	}
	return span{first: first, last: last, since: first, until: last.AddDate(0, 0, 1).In(time.Local).AddDate(0, 0, 1)}
}

// heatmap has an entry for each day. The level of a day with something is
// rounded up, so it is never 0.
func (s span) heatmap(counts map[string]int64, level func(count int64) float64) []*apiv1.HeatmapDay {
	var out []*apiv1.HeatmapDay
	for day := s.first; !day.After(s.last); day = day.AddDate(0, 0, 1) {
		it := &apiv1.HeatmapDay{Date: day.Format(dateLayout)}
		if it.Count = counts[it.Date]; it.Count > 0 {
			it.Level = int32(min(maxLevel, max(1, math.Ceil(level(it.Count)))))
		}
		out = append(out, it)
	}
	return out
}
