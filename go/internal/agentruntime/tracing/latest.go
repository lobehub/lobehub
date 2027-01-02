package tracing

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

// Readers never ask a worker where a recording is. The host knows the turn from
// the database, and finds the newest revision under one fixed name.
const latestName = "latest.json"

type latest struct {
	Format        int     `json:"format"`
	Revision      uint64  `json:"revision"`
	PublishedAt   string  `json:"publishedAt"`
	State         string  `json:"state"`
	Cause         *string `json:"cause"`
	MissingReason *string `json:"missingReason"`
	Covered       uint64  `json:"coveredSeq"`
	Received      uint64  `json:"receivedSeq"`
	Expected      *uint64 `json:"expectedSeq"`
	ManifestKey   string  `json:"manifestKey"`
	// Stage is a download of a turn that has not ended. It may be older than
	// the revision.
	Stage *written `json:"stage"`
	// Snapshot is the finished trace. It is missing until it is written.
	Snapshot *written `json:"snapshot"`
}

type written struct {
	Key       string `json:"key"`
	Revision  uint64 `json:"revision"`
	WrittenAt string `json:"writtenAt,omitempty"`
}

func dateOf(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z") }

func stageKey(root string, revision uint64) string {
	return root + "snapshot-" + strconv.FormatUint(revision, 10) + ".json.zst"
}

// updateLatest changes the document that was read, and nothing written since.
func updateLatest(ctx context.Context, objects *segments, root string, change func(*latest) bool) error {
	for range 8 {
		body, tag, err := objects.Latest(ctx, root)
		if err != nil && !errors.Is(err, errMissing) {
			return err
		}
		var doc latest
		if err != nil || json.Unmarshal(body, &doc) != nil {
			doc = latest{}
		}
		if !change(&doc) {
			return nil
		}
		if body, err = json.Marshal(doc); err != nil {
			return err
		}
		if err = objects.PutLatest(ctx, root, body, tag); !errors.Is(err, errConflict) {
			return err
		}
	}
	return errUnavailable
}

// announce runs before Redis accepts the revision. A worker that dies between
// the two repeats the batch and arrives at the same number.
func announce(ctx context.Context, objects *segments, p *publication) error {
	key := directoryKey(p.Root, p.Ref)
	return updateLatest(ctx, objects, p.Root, func(doc *latest) bool {
		if doc.Revision > p.Revision || doc.Revision == p.Revision && doc.ManifestKey == key {
			return false
		}
		*doc = latest{
			Format: 1, Revision: p.Revision, PublishedAt: dateOf(time.Now().UnixMilli()), State: p.State, Cause: optional(p.Cause),
			MissingReason: optional(p.Missing), Covered: p.Covered, Received: p.Received, Expected: p.Expected, ManifestKey: key,
			Stage: doc.Stage, Snapshot: doc.Snapshot,
		}
		return true
	})
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
