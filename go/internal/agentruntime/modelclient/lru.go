package modelclient

import (
	"container/list"
	"strings"
	"sync"
)

// lru keeps the values used last, up to a total weight.
type lru[V any] struct {
	most int

	mu    sync.Mutex
	used  int
	items map[string]*list.Element
	order list.List
}

type lruItem[V any] struct {
	key    string
	value  V
	weight int
}

func newLRU[V any](most int) *lru[V] { return &lru[V]{most: most, items: map[string]*list.Element{}} }

func (l *lru[V]) get(key string) (V, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if at, ok := l.items[key]; ok {
		l.order.MoveToFront(at)
		return at.Value.(lruItem[V]).value, true
	}
	var none V
	return none, false
}

// getOr returns the value of key, storing what create makes when there is none.
func (l *lru[V]) getOr(key string, create func() V) V {
	l.mu.Lock()
	defer l.mu.Unlock()
	if at, ok := l.items[key]; ok {
		l.order.MoveToFront(at)
		return at.Value.(lruItem[V]).value
	}
	value := create()
	l.add(key, value, 1)
	return value
}

func (l *lru[V]) put(key string, value V, weight int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if at, ok := l.items[key]; ok {
		l.drop(at)
	}
	l.add(key, value, weight)
}

func (l *lru[V]) add(key string, value V, weight int) {
	if weight > l.most {
		return
	}
	// A key is often a piece of a whole conversation, which must not stay with it.
	key = strings.Clone(key)
	l.items[key] = l.order.PushFront(lruItem[V]{key, value, weight})
	for l.used += weight; l.used > l.most; {
		l.drop(l.order.Back())
	}
}

func (l *lru[V]) drop(at *list.Element) {
	item := l.order.Remove(at).(lruItem[V])
	delete(l.items, item.key)
	l.used -= item.weight
}
