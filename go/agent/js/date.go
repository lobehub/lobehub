package js

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	isoDate = regexp.MustCompile(`^([+-]\d{6}|\d{4})(?:-(\d\d)(?:-(\d\d))?)?(?:[Tt](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?([Zz]|[+-]\d\d:?\d\d)?)?$`)
	// The fallback parser also takes unpadded dates and the form databases print.
	looseDate  = regexp.MustCompile(`^(\d{4})[-/](\d\d?)[-/](\d\d?)(?:\s+(\d\d?):(\d\d)(?::(\d\d)(?:\.(\d+))?)?\s*([Zz]|UTC|GMT|[+-]\d\d:?\d\d|[+-]\d\d)?)?$`)
	dateRemark = regexp.MustCompile(`\([^()]*\)`)
)

// ParseDate is Date.parse in milliseconds for ISO 8601 text and for the form
// with a space that databases print, where a remark in parentheses does not
// count. A time without a zone is UTC, the zone of the servers. Other forms JavaScript engines guess at are NaN.
func ParseDate(text string) float64 {
	m := isoDate.FindStringSubmatch(text)
	iso := m != nil
	if !iso {
		for dateRemark.MatchString(text) {
			text = dateRemark.ReplaceAllString(text, " ")
		}
		m = looseDate.FindStringSubmatch(Trim(text))
	}
	if m == nil || m[1] == "-000000" {
		return math.NaN()
	}
	field := func(i, missing int) int {
		if m[i] == "" {
			return missing
		}
		n, _ := strconv.Atoi(m[i])
		return n
	}
	year, month, day := field(1, 0), field(2, 1), field(3, 1)
	hour, minute, second := field(4, 0), field(5, 0), field(6, 0)
	if month < 1 || month > 12 || day < 1 || day > 31 || minute > 59 || second > 59 ||
		hour > 24 || hour == 24 && (minute > 0 || second > 0 || strings.Trim(m[7], "0") != "") {
		return math.NaN()
	}
	millis := 0
	if m[7] != "" {
		millis, _ = strconv.Atoi((m[7] + "00")[:3])
	}
	at := time.Date(year, time.Month(month), day, hour, minute, second, 0, time.UTC)
	offset := 0
	if zone := strings.ReplaceAll(m[8], ":", ""); len(zone) >= 3 && zone[0] < 'A' {
		h, _ := strconv.Atoi(zone[1:3])
		extra := 0
		if len(zone) == 5 {
			extra, _ = strconv.Atoi(zone[3:])
		}
		// The fallback parser takes any hour, and any minute without a colon.
		if iso && h > 23 || extra > 59 && (iso || zone != m[8]) {
			return math.NaN()
		}
		n := h*60 + extra
		if zone[0] == '-' {
			n = -n
		}
		offset = n
	}
	return float64(at.UnixMilli() + int64(millis) - int64(offset)*60_000)
}

// ISOString is Date.prototype.toISOString.
func ISOString(millis float64) string {
	at := time.UnixMilli(int64(millis)).UTC()
	if year := at.Year(); year < 0 || year > 9999 {
		return fmt.Sprintf("%+07d", year) + at.Format("-01-02T15:04:05.000Z")
	}
	return at.Format("2006-01-02T15:04:05.000Z")
}
