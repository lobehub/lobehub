package tracing

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const (
	// partSize is the size of every part but the last: R2 wants them equal, and
	// at least 5 MiB. A snapshot has at most 10,000.
	partSize  = 8 << 20
	partTries = 3
)

var errReplaced = errors.New("another writer replaced the snapshot")

// snapshots writes finished traces where the previous engine put them. That
// bucket holds files of users as well, and its credentials cannot be limited to
// a directory. So nothing here can list or delete, or name another path.
type snapshots struct {
	client *s3.Client
	bucket *string
}

var (
	pathPart   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,200}$`)
	legacyPath = regexp.MustCompile(`^agent-traces/([A-Za-z0-9_-]{1,200})/[A-Za-z0-9_-]{1,200}/[A-Za-z0-9_-]{1,200}\.json\.zst$`)
)

// snapshotPath is S3SnapshotStore.buildFinalSnapshotKey of LobeHub Server, or
// empty when that would leave the directory of the agent.
func snapshotPath(agent, topic, operation string) string {
	if agent == "" {
		agent = "unknown"
	}
	if topic == "" {
		topic = "unknown"
	}
	path := "agent-traces/" + agent + "/" + topic + "/" + operation + ".json.zst"
	if !pathPart.MatchString(agent) || !pathPart.MatchString(topic) || !pathPart.MatchString(operation) || !validPath(path) {
		return ""
	}
	return path
}

func validPath(path string) bool {
	m := legacyPath.FindStringSubmatch(path)
	// These directories belong to recordings that go on.
	return m != nil && m[1] != "v1" && m[1] != "_partial"
}

// Open reads the snapshot at a path and returns the tag to replace it.
func (s *snapshots) Open(ctx context.Context, path string) (io.ReadCloser, string, error) {
	if !validPath(path) {
		return nil, "", errInvalid
	}
	reading, cancel := context.WithCancel(ctx)
	output, err := s.client.GetObject(reading, &s3.GetObjectInput{Bucket: s.bucket, Key: &path})
	if err != nil {
		cancel()
		if statusOf(err) == http.StatusNotFound {
			return nil, "", errMissing
		}
		return nil, "", unavailable(ctx)
	}
	return &download{body: output.Body, cancel: cancel}, aws.ToString(output.ETag), nil
}

// download gives up when the store sends nothing for a while. Reading all of it
// can take long, because it is written again at the same time.
type download struct {
	body   io.ReadCloser
	cancel context.CancelFunc
}

func (d *download) Read(p []byte) (int, error) {
	stuck := time.AfterFunc(requestTime, d.cancel)
	defer stuck.Stop()
	return d.body.Read(p)
}

func (d *download) Close() error {
	d.cancel()
	return d.body.Close()
}

// Create replaces the snapshot that is there now, or none. A writer that lost
// its lease can still have a request under way: that one must not land later.
func (s *snapshots) Create(ctx context.Context, path string) (*upload, error) {
	if !validPath(path) {
		return nil, errInvalid
	}
	u := &upload{ctx: ctx, client: s.client, bucket: s.bucket, key: path}
	head, err := u.head()
	switch {
	case errors.Is(err, errMissing):
		u.absent = aws.String("*")
	case err != nil:
		return nil, err
	default:
		u.prior = head.ETag
	}
	return u, nil
}

// Replace replaces the snapshot with this tag.
func (s *snapshots) Replace(ctx context.Context, path, tag string) (*upload, error) {
	if !validPath(path) || tag == "" {
		return nil, errInvalid
	}
	return &upload{ctx: ctx, client: s.client, bucket: s.bucket, key: path, prior: &tag}, nil
}

// Stage stores a snapshot of a recording that goes on. A revision has only one,
// so it does not matter who writes it.
func (s *segments) Stage(ctx context.Context, key string) (*upload, error) {
	i := strings.LastIndexByte(key, '/') + 1
	if !rootPath.MatchString(key[:i]) || !stageName.MatchString(key[i:]) {
		return nil, errInvalid
	}
	return &upload{ctx: ctx, client: s.client, bucket: s.bucket, key: key}, nil
}

// upload writes an object whose size is not known when it begins. Nobody sees
// it before Commit.
type upload struct {
	ctx    context.Context
	client *s3.Client
	bucket *string
	key    string
	// prior and absent are the condition of the write.
	prior, absent *string
	id            *string
	part          []byte
	parts         []types.CompletedPart
	digests       []byte
	size          int64
	done          bool
}

func (u *upload) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		if len(u.part) == partSize {
			if err := u.flush(); err != nil {
				return 0, err
			}
		}
		if u.part == nil {
			u.part = make([]byte, 0, partSize)
		}
		k := min(len(p), partSize-len(u.part))
		u.part, p = append(u.part, p[:k]...), p[k:]
	}
	u.size += int64(n)
	return n, nil
}

func contentMD5(body []byte) ([]byte, *string) {
	digest := md5.Sum(body)
	return digest[:], aws.String(base64.StdEncoding.EncodeToString(digest[:]))
}

// attempt repeats a request that may be repeated. One lost connection must not
// waste thousands of parts.
func (u *upload) attempt(send func(context.Context) error) error {
	for try := 1; ; try++ {
		limited, cancel := context.WithTimeout(u.ctx, requestTime)
		err := send(limited)
		cancel()
		status := statusOf(err)
		if err == nil || try == partTries || status >= 400 && status < 500 && status != http.StatusTooManyRequests && status != http.StatusRequestTimeout {
			return err
		}
		select {
		case <-u.ctx.Done():
			return u.ctx.Err()
		case <-time.After(time.Duration(try*try) * 500 * time.Millisecond):
		}
	}
}

func (u *upload) flush() error {
	if u.id == nil {
		var created *s3.CreateMultipartUploadOutput
		err := u.attempt(func(ctx context.Context) (err error) {
			created, err = u.client.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: u.bucket, Key: &u.key, ContentType: aws.String("application/zstd")})
			return err
		})
		if err != nil || aws.ToString(created.UploadId) == "" {
			return unavailable(u.ctx)
		}
		u.id = created.UploadId
	}
	digest, checksum := contentMD5(u.part)
	number := aws.Int32(int32(len(u.parts) + 1))
	var stored *s3.UploadPartOutput
	err := u.attempt(func(ctx context.Context) (err error) {
		stored, err = u.client.UploadPart(ctx, &s3.UploadPartInput{Bucket: u.bucket, Key: &u.key, UploadId: u.id, PartNumber: number,
			Body: bytes.NewReader(u.part), ContentLength: aws.Int64(int64(len(u.part))), ContentMD5: checksum})
		return err
	})
	if err != nil {
		return unavailable(u.ctx)
	}
	u.parts = append(u.parts, types.CompletedPart{ETag: stored.ETag, PartNumber: number})
	u.digests = append(u.digests, digest...)
	u.part = u.part[:0]
	return nil
}

func (u *upload) head() (*s3.HeadObjectOutput, error) {
	var head *s3.HeadObjectOutput
	err := u.attempt(func(ctx context.Context) (err error) {
		head, err = u.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: u.bucket, Key: &u.key})
		return err
	})
	if statusOf(err) == http.StatusNotFound {
		return nil, errMissing
	}
	if err != nil {
		return nil, unavailable(u.ctx)
	}
	return head, nil
}

// Commit makes the object visible. The store compared each body with its
// Content-MD5. What is left to check is that the key names this object now, in
// full length, which also settles a write whose answer was lost.
func (u *upload) Commit() error {
	var tag, expected *string
	var err error
	if u.id == nil {
		digest, checksum := contentMD5(u.part)
		expected = aws.String(hex.EncodeToString(digest))
		var stored *s3.PutObjectOutput
		stored, err = once(u, func(ctx context.Context) (*s3.PutObjectOutput, error) {
			return u.client.PutObject(ctx, &s3.PutObjectInput{Bucket: u.bucket, Key: &u.key, Body: bytes.NewReader(u.part),
				ContentLength: aws.Int64(int64(len(u.part))), ContentMD5: checksum, ContentType: aws.String("application/zstd"),
				IfMatch: u.prior, IfNoneMatch: u.absent})
		})
		if err == nil {
			tag = stored.ETag
		}
	} else {
		if err = u.flush(); err != nil {
			return err
		}
		digest := md5.Sum(u.digests)
		expected = aws.String(fmt.Sprintf("%x-%d", digest, len(u.parts)))
		var stored *s3.CompleteMultipartUploadOutput
		stored, err = once(u, func(ctx context.Context) (*s3.CompleteMultipartUploadOutput, error) {
			return u.client.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: u.bucket, Key: &u.key, UploadId: u.id,
				MultipartUpload: &types.CompletedMultipartUpload{Parts: u.parts}, IfMatch: u.prior, IfNoneMatch: u.absent})
		})
		if err == nil {
			tag = stored.ETag
		}
	}
	if err != nil {
		if u.ctx.Err() != nil {
			return u.ctx.Err()
		}
		tag = expected
	}
	head, check := u.head()
	if check == nil && sameTag(head.ETag, tag) && aws.ToInt64(head.ContentLength) == u.size {
		u.done = true
		return nil
	}
	if statusOf(err) == http.StatusPreconditionFailed || err == nil && check == nil {
		return errReplaced
	}
	return unavailable(u.ctx)
}

// once sends a request that must not be repeated blindly.
func once[T any](u *upload, send func(context.Context) (T, error)) (T, error) {
	limited, cancel := context.WithTimeout(u.ctx, requestTime)
	defer cancel()
	return send(limited)
}

func sameTag(a, b *string) bool {
	return aws.ToString(a) != "" && strings.Trim(aws.ToString(a), `"`) == strings.Trim(aws.ToString(b), `"`)
}

// Abort discards an upload that was not committed.
func (u *upload) Abort() {
	if u.done || u.id == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(u.ctx), 10*time.Second)
	defer cancel()
	_, _ = u.client.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: u.bucket, Key: &u.key, UploadId: u.id})
}
