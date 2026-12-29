// Package s3test is an object store in this process, for tests. It answers like
// S3, or like R2 with its limits.
package s3test

import (
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// Object is a stored object.
type Object struct {
	Body []byte
	ETag string
	Meta map[string]string
	at   time.Time
}

// Request is what a test can decide about.
type Request struct {
	// Op is Get, Head, Put, Delete, DeleteMany, List, CreateUpload, UploadPart,
	// Complete or Abort.
	Op, Key string
	Part    int
}

// Fault is how a request goes wrong.
type Fault struct {
	// Status is the answer, and nothing happens.
	Status        int
	Code, Message string
	// Lose drops the connection after the request was carried out.
	Lose bool
	// Wait holds the request until the channel is closed.
	Wait <-chan struct{}
}

type upload struct {
	key   string
	parts map[int][]byte
}

// Server is one bucket.
type Server struct {
	URL, Bucket string
	// R2 refuses what R2 refuses: parts of different sizes, checksum headers, a
	// body without Content-MD5, and more than one write per Spacing to a key.
	// Whoever lists or deletes fails the test, because the bucket has files of
	// users.
	R2      bool
	Spacing time.Duration

	t       testing.TB
	mu      sync.Mutex
	objects map[string]*Object
	uploads map[string]*upload
	next    int
	log     []Request
	fault   func(Request) *Fault
}

// New starts a store that lives as long as the test.
func New(t testing.TB, bucket string) *Server {
	s := &Server{Bucket: bucket, t: t, objects: map[string]*Object{}, uploads: map[string]*upload{}}
	server := httptest.NewServer(s)
	t.Cleanup(func() {
		server.CloseClientConnections()
		server.Close()
	})
	s.URL = server.URL
	return s
}

// Break decides about every request from now on. nil lets all of them pass.
func (s *Server) Break(fault func(Request) *Fault) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fault = fault
}

// Keys returns the names that begin with a prefix, in order.
func (s *Server) Keys(prefix string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.keys(prefix)
}

func (s *Server) keys(prefix string) []string {
	var out []string
	for key := range s.objects {
		if strings.HasPrefix(key, prefix) {
			out = append(out, key)
		}
	}
	slices.Sort(out)
	return out
}

// Body returns an object, or nil.
func (s *Server) Body(key string) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	if o := s.objects[key]; o != nil {
		return o.Body
	}
	return nil
}

// Remove deletes objects behind the back of the program.
func (s *Server) Remove(keys ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, key := range keys {
		delete(s.objects, key)
	}
}

// Store puts an object there behind the back of the program.
func (s *Server) Store(key string, body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.put(key, body, tag(body), nil)
}

// Count returns how many requests of a kind came for keys with a prefix.
func (s *Server) Count(op, prefix string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, r := range s.log {
		if r.Op == op && strings.HasPrefix(r.Key, prefix) {
			n++
		}
	}
	return n
}

// Uploads returns how many uploads were neither completed nor aborted.
func (s *Server) Uploads() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.uploads)
}

func tag(body []byte) string {
	digest := md5.Sum(body)
	return `"` + hex.EncodeToString(digest[:]) + `"`
}

func (s *Server) put(key string, body []byte, etag string, meta map[string]string) {
	s.objects[key] = &Object{Body: body, ETag: etag, Meta: meta, at: time.Now()}
}

func describe(r *http.Request, key string) Request {
	q := r.URL.Query()
	out := Request{Key: key}
	switch {
	case r.Method == http.MethodPost && q.Has("delete"):
		out.Op = "DeleteMany"
	case r.Method == http.MethodPost && q.Has("uploads"):
		out.Op = "CreateUpload"
	case r.Method == http.MethodPost:
		out.Op = "Complete"
	case r.Method == http.MethodPut && q.Has("partNumber"):
		out.Op = "UploadPart"
		out.Part, _ = strconv.Atoi(q.Get("partNumber"))
	case r.Method == http.MethodPut:
		out.Op = "Put"
	case r.Method == http.MethodDelete && q.Has("uploadId"):
		out.Op = "Abort"
	case r.Method == http.MethodDelete:
		out.Op = "Delete"
	case r.Method == http.MethodHead:
		out.Op = "Head"
	case key == "":
		out.Op = "List"
	default:
		out.Op = "Get"
	}
	return out
}

func fail(w http.ResponseWriter, status int, code string, message ...string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, "<Error><Code>%s</Code><Message>%s</Message></Error>", code, strings.Join(message, ""))
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key, ok := strings.CutPrefix(r.URL.Path, "/"+s.Bucket)
	if !ok {
		fail(w, 404, "NoSuchBucket")
		return
	}
	key = strings.TrimPrefix(key, "/")
	request := describe(r, key)
	// What holds when it arrives decides, also when its sender is gone by the time
	// that the store carries it out.
	s.mu.Lock()
	fault := s.fault
	s.mu.Unlock()
	var broken *Fault
	if fault != nil {
		broken = fault(request)
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.log = append(s.log, request)
	s.mu.Unlock()
	if broken != nil {
		if broken.Wait != nil {
			<-broken.Wait
		}
		if broken.Status != 0 {
			fail(w, broken.Status, broken.Code, broken.Message)
			return
		}
	}
	answer := httptest.NewRecorder()
	s.mu.Lock()
	s.serve(answer, r, request, body)
	s.mu.Unlock()
	if broken != nil && broken.Lose {
		if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
			_ = conn.Close()
		}
		return
	}
	for name, values := range answer.Header() {
		w.Header()[name] = values
	}
	w.WriteHeader(answer.Code)
	if r.Method != http.MethodHead {
		_, _ = w.Write(answer.Body.Bytes())
	}
}

func (s *Server) serve(w http.ResponseWriter, r *http.Request, request Request, body []byte) {
	key := request.Key
	if s.R2 && !s.allowed(w, r, request, body) {
		return
	}
	if sent := r.Header.Get("Content-MD5"); sent != "" {
		if digest := md5.Sum(body); base64.StdEncoding.EncodeToString(digest[:]) != sent {
			fail(w, 400, "BadDigest")
			return
		}
	}
	current := s.objects[key]
	switch request.Op {
	case "Get", "Head":
		if current == nil {
			fail(w, 404, "NoSuchKey")
			return
		}
		w.Header().Set("ETag", current.ETag)
		w.Header().Set("Content-Length", strconv.Itoa(len(current.Body)))
		for name, value := range current.Meta {
			w.Header().Set("x-amz-meta-"+name, value)
		}
		_, _ = w.Write(current.Body)
	case "Put":
		if !s.condition(w, r, current) {
			return
		}
		if sent := r.Header.Get("x-amz-checksum-sha256"); sent != "" {
			digest := sha256.Sum256(body)
			if base64.StdEncoding.EncodeToString(digest[:]) != sent {
				fail(w, 400, "BadDigest")
				return
			}
			w.Header().Set("x-amz-checksum-sha256", sent)
		}
		meta := map[string]string{}
		for name := range r.Header {
			if short, ok := strings.CutPrefix(strings.ToLower(name), "x-amz-meta-"); ok {
				meta[short] = r.Header.Get(name)
			}
		}
		s.put(key, body, tag(body), meta)
		w.Header().Set("ETag", tag(body))
	case "Delete":
		delete(s.objects, key)
		w.WriteHeader(204)
	case "DeleteMany":
		var list struct {
			Object []struct{ Key string }
		}
		_ = xml.Unmarshal(body, &list)
		for _, one := range list.Object {
			delete(s.objects, one.Key)
		}
		_, _ = io.WriteString(w, "<DeleteResult></DeleteResult>")
	case "List":
		s.list(w, r)
	case "CreateUpload":
		s.next++
		id := "upload-" + strconv.Itoa(s.next)
		s.uploads[id] = &upload{key: key, parts: map[int][]byte{}}
		_, _ = fmt.Fprintf(w, "<InitiateMultipartUploadResult><UploadId>%s</UploadId></InitiateMultipartUploadResult>", id)
	case "UploadPart":
		u := s.uploads[r.URL.Query().Get("uploadId")]
		if u == nil {
			fail(w, 404, "NoSuchUpload")
			return
		}
		u.parts[request.Part] = body
		w.Header().Set("ETag", tag(body))
	case "Abort":
		delete(s.uploads, r.URL.Query().Get("uploadId"))
		w.WriteHeader(204)
	case "Complete":
		s.complete(w, r, current, body)
	}
}

func (s *Server) allowed(w http.ResponseWriter, r *http.Request, request Request, body []byte) bool {
	switch request.Op {
	case "List", "Delete", "DeleteMany":
		s.t.Errorf("%s %q in a bucket with files of users", request.Op, request.Key)
		fail(w, 403, "AccessDenied")
		return false
	}
	for name := range r.Header {
		if strings.HasPrefix(strings.ToLower(name), "x-amz-checksum-") || strings.EqualFold(name, "x-amz-sdk-checksum-algorithm") {
			fail(w, 501, "NotImplemented")
			return false
		}
	}
	if (request.Op == "Put" || request.Op == "UploadPart") && r.Header.Get("Content-MD5") == "" {
		s.t.Errorf("%s %q has no Content-MD5", request.Op, request.Key)
	}
	if current := s.objects[request.Key]; current != nil && (request.Op == "Put" || request.Op == "Complete") && time.Since(current.at) < s.Spacing {
		fail(w, 429, "TooManyRequests")
		return false
	}
	return true
}

func (s *Server) condition(w http.ResponseWriter, r *http.Request, current *Object) bool {
	if r.Header.Get("If-None-Match") == "*" && current != nil {
		fail(w, 412, "PreconditionFailed")
		return false
	}
	if want := r.Header.Get("If-Match"); want != "" && (current == nil || strings.Trim(want, `"`) != strings.Trim(current.ETag, `"`)) {
		fail(w, 412, "PreconditionFailed")
		return false
	}
	return true
}

func (s *Server) complete(w http.ResponseWriter, r *http.Request, current *Object, body []byte) {
	id := r.URL.Query().Get("uploadId")
	u := s.uploads[id]
	if u == nil {
		fail(w, 404, "NoSuchUpload")
		return
	}
	if !s.condition(w, r, current) {
		return
	}
	var order struct {
		Part []struct {
			PartNumber int
			ETag       string
		}
	}
	_ = xml.Unmarshal(body, &order)
	var all, digests []byte
	for i, part := range order.Part {
		data, ok := u.parts[part.PartNumber]
		last := i == len(order.Part)-1
		switch {
		case !ok || strings.Trim(part.ETag, `"`) != strings.Trim(tag(data), `"`):
			fail(w, 400, "InvalidPart")
			return
		case !last && len(data) < 5<<20, s.R2 && !last && len(data) != len(u.parts[order.Part[0].PartNumber]), s.R2 && last && len(data) > len(u.parts[order.Part[0].PartNumber]):
			fail(w, 400, "InvalidPart")
			return
		}
		digest := md5.Sum(data)
		digests = append(digests, digest[:]...)
		all = append(all, data...)
	}
	digest := md5.Sum(digests)
	etag := fmt.Sprintf(`"%x-%d"`, digest, len(order.Part))
	s.put(u.key, all, etag, nil)
	delete(s.uploads, id)
	_, _ = fmt.Fprintf(w, "<CompleteMultipartUploadResult><ETag>%s</ETag></CompleteMultipartUploadResult>", strings.ReplaceAll(etag, `"`, "&quot;"))
}

func (s *Server) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	keys := s.keys(q.Get("prefix"))
	most, _ := strconv.Atoi(q.Get("max-keys"))
	if after := q.Get("continuation-token"); after != "" {
		keys = slices.DeleteFunc(keys, func(key string) bool { return key <= after })
	}
	more := most > 0 && len(keys) > most
	if more {
		keys = keys[:most]
	}
	var out strings.Builder
	fmt.Fprintf(&out, "<ListBucketResult><IsTruncated>%t</IsTruncated>", more)
	if more {
		fmt.Fprintf(&out, "<NextContinuationToken>%s</NextContinuationToken>", keys[len(keys)-1])
	}
	for _, key := range keys {
		fmt.Fprintf(&out, "<Contents><Key>%s</Key></Contents>", key)
	}
	out.WriteString("</ListBucketResult>")
	_, _ = io.WriteString(w, out.String())
}
