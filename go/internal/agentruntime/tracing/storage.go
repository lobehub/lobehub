package tracing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"github.com/aws/smithy-go/logging"
)

// Bucket is where objects go and who may put them there.
type Bucket struct {
	Endpoint, Region, Name       string
	AccessKeyID, SecretAccessKey string
	PathStyle                    bool
}

const (
	// requestTime limits every request except the download of a snapshot.
	requestTime = 45 * time.Second
	latestLimit = 64 << 10
	// objectLimit is more than a turn can begin with, however little that
	// compresses, and more than Redis holds of a trace.
	objectLimit = 160 << 20
	// defaultRegion is that of LobeHub Server, see modules/S3.
	defaultRegion = "us-east-1"
)

var (
	errInvalid     = errors.New("invalid trace object path, size or format")
	errConflict    = errors.New("trace object already has different content")
	errCorrupt     = errors.New("trace object integrity check failed")
	errUnavailable = errors.New("trace storage request failed")
	errMissing     = errors.New("trace object does not exist")

	bucketName = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	regionName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$`)
	rootPath   = regexp.MustCompile(`^agent-traces/v1/[0-9a-f]{64}/[0-9a-f]{64}/$`)
	// contentPath is that of ledger.Objects.
	contentPath = regexp.MustCompile(`^agent-content/v1/[A-Za-z0-9._~%+-]+/[A-Za-z0-9._~%+-]+/$`)
	objectName  = regexp.MustCompile(`^(directory-[0-9a-f]{64}\.json|[0-9a-f]{64})\.zst$`)
	stageName   = regexp.MustCompile(`^snapshot-[0-9]+\.json\.zst$`)
)

func (b Bucket) valid() bool {
	for _, v := range []string{b.Endpoint, b.Region, b.Name, b.AccessKeyID, b.SecretAccessKey} {
		if v == "" || strings.TrimSpace(v) != v || strings.ContainsAny(v, "\r\n\t\x00") {
			return false
		}
	}
	u, err := url.Parse(b.Endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Scheme != "https" && u.Scheme != "http" {
		return false
	}
	return bucketName.MatchString(b.Name) && net.ParseIP(b.Name) == nil &&
		!strings.Contains(b.Name, "..") && !strings.Contains(b.Name, ".-") && !strings.Contains(b.Name, "-.") && regionName.MatchString(b.Region)
}

// private is what the bucket of recordings needs beyond that. LobeHub's own files
// go wherever it sends them.
func (b Bucket) private() bool {
	u, err := url.Parse(b.Endpoint)
	if err != nil || strings.Trim(u.EscapedPath(), "/") != "" {
		return false
	}
	return u.Scheme == "https" || u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()
}

// store is the same for all addresses of a service. A name is unique in AWS.
func (b Bucket) store() string {
	u, err := url.Parse(strings.ToLower(b.Endpoint))
	if err != nil {
		return ""
	}
	if strings.HasSuffix(u.Hostname(), ".amazonaws.com") {
		return "aws"
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[u.Scheme]
	}
	return u.Hostname() + ":" + port + strings.TrimRight(u.Path, "/")
}

func (b Bucket) open() *s3.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = requestTime
	// Neither the credentials of the machine nor a redirect may lead to another
	// store. The queue repeats what failed.
	return s3.New(s3.Options{
		BaseEndpoint: aws.String(strings.TrimSuffix(b.Endpoint, "/")), Region: b.Region, UsePathStyle: b.PathStyle,
		Credentials:                    credentials.NewStaticCredentialsProvider(b.AccessKeyID, b.SecretAccessKey, ""),
		DisableMultiRegionAccessPoints: true, Retryer: aws.NopRetryer{}, Logger: logging.Nop{},
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
		HTTPClient: &http.Client{Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	})
}

func statusOf(err error) int {
	var response interface{ HTTPStatusCode() int }
	if errors.As(err, &response) {
		return response.HTTPStatusCode()
	}
	return 0
}

// unavailable hides the error of the client, which can name paths and
// credentials.
func unavailable(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return errUnavailable
}

// segments is the bucket of recordings. It holds nothing else and is cleaned
// up. Objects are compressed, never change, and are named after their content,
// except for one: latest.json tells readers where the newest revision is.
type segments struct {
	client *s3.Client
	bucket *string
	// held is asked before a write whether the writer still has its lease.
	held func(context.Context) error
}

func newSegments(b Bucket) *segments {
	return &segments{client: b.open(), bucket: aws.String(b.Name)}
}

func (s *segments) leased(held func(context.Context) error) *segments {
	return &segments{client: s.client, bucket: s.bucket, held: held}
}

func (s *segments) mayWrite(ctx context.Context) error {
	if s.held == nil {
		return nil
	}
	return s.held(ctx)
}

func validObject(key string) bool {
	i := strings.LastIndexByte(key, '/') + 1
	return (rootPath.MatchString(key[:i]) || contentPath.MatchString(key[:i])) && objectName.MatchString(key[i:])
}

// checksumRefused reports a store that does not know the checksum header. No
// other error may lead to a write without it.
func checksumRefused(err error) bool {
	var api smithy.APIError
	if status := statusOf(err); !errors.As(err, &api) || status != http.StatusBadRequest && status != http.StatusNotImplemented {
		return false
	}
	switch api.ErrorCode() {
	case "NotImplemented", "InvalidArgument", "UnsupportedHeader", "InvalidRequest":
		return strings.Contains(strings.ToLower(api.ErrorMessage()), "checksum")
	}
	return false
}

// Put stores an object once. It returns after the store or a second look at the
// object confirmed the content. Another version of this program may have compressed
// the same content to other bytes: what it wrote stays.
func (s *segments) Put(ctx context.Context, key string, body []byte) error {
	if !validObject(key) || len(body) > objectLimit {
		return errInvalid
	}
	if err := s.mayWrite(ctx); err != nil {
		return err
	}
	digest := sha256.Sum256(body)
	checksum := base64.StdEncoding.EncodeToString(digest[:])
	input := &s3.PutObjectInput{
		Bucket: s.bucket, Key: &key, ContentLength: aws.Int64(int64(len(body))), ContentType: aws.String("application/zstd"),
		IfNoneMatch: aws.String("*"), ChecksumSHA256: &checksum, Metadata: map[string]string{"sha256": hex.EncodeToString(digest[:])},
	}
	put := func() (*s3.PutObjectOutput, error) {
		limited, cancel := context.WithTimeout(ctx, requestTime)
		defer cancel()
		input.Body = bytes.NewReader(body)
		return s.client.PutObject(limited, input)
	}
	output, err := put()
	if checksumRefused(err) {
		input.ChecksumSHA256 = nil
		output, err = put()
	}
	if err != nil {
		if status := statusOf(err); status != http.StatusPreconditionFailed && status != http.StatusConflict {
			return unavailable(ctx)
		}
	} else if input.ChecksumSHA256 != nil && output.ChecksumSHA256 != nil {
		if *output.ChecksumSHA256 != checksum {
			return errCorrupt
		}
		return nil
	}
	stored, err := s.Get(ctx, key)
	if err != nil {
		return err
	}
	if bytes.Equal(stored, body) {
		return nil
	}
	theirs, err := decompress(stored)
	if err != nil {
		return errConflict
	}
	if ours, err := decompress(body); err != nil || !bytes.Equal(theirs, ours) {
		return errConflict
	}
	return nil
}

// has reports whether an object with this content is there. Without an answer it
// is not.
func (s *segments) has(ctx context.Context, key string, body []byte) bool {
	if !validObject(key) {
		return false
	}
	limited, cancel := context.WithTimeout(ctx, requestTime)
	defer cancel()
	head, err := s.client.HeadObject(limited, &s3.HeadObjectInput{Bucket: s.bucket, Key: &key})
	if err != nil || aws.ToInt64(head.ContentLength) != int64(len(body)) {
		return false
	}
	digest := sha256.Sum256(body)
	return head.Metadata["sha256"] == hex.EncodeToString(digest[:])
}

func (s *segments) Get(ctx context.Context, key string) ([]byte, error) {
	if !validObject(key) {
		return nil, errInvalid
	}
	body, output, err := s.read(ctx, key, objectLimit)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(body)
	if output.Metadata["sha256"] != hex.EncodeToString(digest[:]) {
		return nil, errCorrupt
	}
	return body, nil
}

func (s *segments) read(ctx context.Context, key string, limit int64) ([]byte, *s3.GetObjectOutput, error) {
	limited, cancel := context.WithTimeout(ctx, requestTime)
	defer cancel()
	output, err := s.client.GetObject(limited, &s3.GetObjectInput{Bucket: s.bucket, Key: &key})
	if statusOf(err) == http.StatusNotFound {
		return nil, nil, errMissing
	}
	if err != nil {
		return nil, nil, unavailable(ctx)
	}
	defer func() { _ = output.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(output.Body, limit+1))
	if err != nil {
		return nil, nil, unavailable(ctx)
	}
	if int64(len(body)) > limit || output.ContentLength != nil && *output.ContentLength != int64(len(body)) {
		return nil, nil, errCorrupt
	}
	return body, output, nil
}

// Latest reads latest.json and the tag that a change of it has to name.
func (s *segments) Latest(ctx context.Context, root string) (body []byte, tag string, err error) {
	if !rootPath.MatchString(root) {
		return nil, "", errInvalid
	}
	body, output, err := s.read(ctx, root+latestName, latestLimit)
	if err != nil {
		return nil, "", err
	}
	if aws.ToString(output.ETag) == "" {
		return nil, "", errCorrupt
	}
	return body, *output.ETag, nil
}

// PutLatest replaces the version with this tag, or creates latest.json when
// there is no tag. In any other case it fails with errConflict.
func (s *segments) PutLatest(ctx context.Context, root string, body []byte, tag string) error {
	if !rootPath.MatchString(root) || len(body) > latestLimit {
		return errInvalid
	}
	if err := s.mayWrite(ctx); err != nil {
		return err
	}
	input := &s3.PutObjectInput{Bucket: s.bucket, Key: aws.String(root + latestName), Body: bytes.NewReader(body),
		ContentLength: aws.Int64(int64(len(body))), ContentType: aws.String("application/json"), CacheControl: aws.String("no-store")}
	if tag == "" {
		input.IfNoneMatch = aws.String("*")
	} else {
		input.IfMatch = &tag
	}
	limited, cancel := context.WithTimeout(ctx, requestTime)
	defer cancel()
	_, err := s.client.PutObject(limited, input)
	switch statusOf(err) {
	case http.StatusPreconditionFailed, http.StatusConflict, http.StatusNotFound:
		return errConflict
	}
	if err != nil {
		return unavailable(ctx)
	}
	return nil
}

func (s *segments) remove(ctx context.Context, key string) error {
	limited, cancel := context.WithTimeout(ctx, requestTime)
	defer cancel()
	if _, err := s.client.DeleteObject(limited, &s3.DeleteObjectInput{Bucket: s.bucket, Key: &key}); err != nil && statusOf(err) != http.StatusNotFound {
		return unavailable(ctx)
	}
	return nil
}

// Delete removes a recording. latest.json goes first: from then on readers use
// the finished snapshot.
func (s *segments) Delete(ctx context.Context, root string) error {
	switch {
	case contentPath.MatchString(root):
	case !rootPath.MatchString(root):
		return errInvalid
	default:
		if err := s.remove(ctx, root+latestName); err != nil {
			return err
		}
	}
	input := &s3.ListObjectsV2Input{Bucket: s.bucket, Prefix: &root, MaxKeys: aws.Int32(1000)}
	for {
		next, err := s.deletePage(ctx, root, input)
		if err != nil || next == nil {
			return err
		}
		if *next == "" || *next == aws.ToString(input.ContinuationToken) {
			return errCorrupt
		}
		input.ContinuationToken = next
	}
}

// deletePage returns where the next page begins, or nil.
func (s *segments) deletePage(ctx context.Context, root string, input *s3.ListObjectsV2Input) (*string, error) {
	limited, cancel := context.WithTimeout(ctx, requestTime)
	defer cancel()
	page, err := s.client.ListObjectsV2(limited, input)
	if err != nil {
		return nil, unavailable(ctx)
	}
	objects := make([]types.ObjectIdentifier, 0, len(page.Contents))
	for _, item := range page.Contents {
		name, ours := strings.CutPrefix(aws.ToString(item.Key), root)
		if !ours || !objectName.MatchString(name) && !stageName.MatchString(name) && name != latestName {
			return nil, errInvalid
		}
		objects = append(objects, types.ObjectIdentifier{Key: item.Key})
	}
	if len(objects) > 0 {
		result, err := s.client.DeleteObjects(limited, &s3.DeleteObjectsInput{Bucket: s.bucket, Delete: &types.Delete{Objects: objects, Quiet: aws.Bool(true)}})
		if err != nil || len(result.Errors) > 0 {
			return nil, unavailable(ctx)
		}
	}
	if !aws.ToBool(page.IsTruncated) {
		return nil, nil
	}
	return aws.String(aws.ToString(page.NextContinuationToken)), nil
}

// FromEnv reads the bucket of recordings, and with it the one of LobeHub's files,
// where finished traces go. Without the first nothing is recorded, and nobody
// looks at the second. That one has the names and defaults of LobeHub Server, see
// packages/env/src/file.ts.
func FromEnv(env func(string) string) (recordings, snapshots *Bucket, err error) {
	read := func(prefix string) (b *Bucket, missing []string) {
		b = &Bucket{}
		for _, one := range []struct {
			name string
			into *string
		}{{"ENDPOINT", &b.Endpoint}, {"REGION", &b.Region}, {"BUCKET", &b.Name}, {"ACCESS_KEY_ID", &b.AccessKeyID}, {"SECRET_ACCESS_KEY", &b.SecretAccessKey}} {
			if *one.into = env(prefix + one.name); *one.into == "" {
				missing = append(missing, prefix+one.name)
			}
		}
		return b, missing
	}
	recordings, missing := read("AGENT_RUNTIME_S3_")
	if *recordings == (Bucket{}) {
		return nil, nil, nil
	}
	snapshots, others := read("S3_")
	if snapshots.Region == "" {
		snapshots.Region = defaultRegion
		others = slices.DeleteFunc(others, func(name string) bool { return name == "S3_REGION" })
	}
	if missing = append(missing, others...); len(missing) > 0 {
		return nil, nil, fmt.Errorf("recording traces needs the buckets of AGENT_RUNTIME_S3_* and S3_*, and these are missing: %s", strings.Join(missing, ", "))
	}
	if style := env("AGENT_RUNTIME_S3_ENABLE_PATH_STYLE"); style != "" {
		if recordings.PathStyle, err = strconv.ParseBool(style); err != nil {
			return nil, nil, errors.New("AGENT_RUNTIME_S3_ENABLE_PATH_STYLE is not a boolean")
		}
	}
	snapshots.PathStyle = env("S3_ENABLE_PATH_STYLE") == "1"
	if err := checkPair(recordings, snapshots); err != nil {
		return nil, nil, err
	}
	// Services reach the store through this one, and browsers through the other.
	if inside := env("S3_INTERNAL_ENDPOINT"); inside != "" {
		snapshots.Endpoint = inside
	}
	return recordings, snapshots, checkPair(recordings, snapshots)
}

// checkPair refuses a pair that would lose traces: recordings are deleted, the
// snapshots must stay.
func checkPair(recordings, snapshots *Bucket) error {
	switch {
	case !recordings.valid() || !recordings.private():
		return errors.New("invalid AGENT_RUNTIME_S3_* configuration")
	case !snapshots.valid():
		return errors.New("invalid S3_* configuration")
	case recordings.Name == snapshots.Name && recordings.store() == snapshots.store():
		return errors.New("AGENT_RUNTIME_S3_* and S3_* must name different buckets")
	}
	return nil
}
