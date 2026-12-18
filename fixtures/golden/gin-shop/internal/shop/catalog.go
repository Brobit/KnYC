package shop

import (
	"sort"
	"sync"
)

// Catalog stores the products.
type Catalog interface {
	List() []Product
	Get(id int) (Product, error)
	Add(in ProductInput) Product
	Take(id, quantity int) (Product, error)
}

// MemoryCatalog keeps the products in memory.
type MemoryCatalog struct {
	mu       sync.Mutex
	nextID   int
	products map[int]Product
}

// NewMemoryCatalog returns an empty catalog.
func NewMemoryCatalog() *MemoryCatalog {
	return &MemoryCatalog{nextID: 1, products: map[int]Product{}}
}

// List returns the products by id.
func (c *MemoryCatalog) List() []Product {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]Product, 0, len(c.products))
	for _, p := range c.products {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// Get returns one product, or ErrNotFound.
func (c *MemoryCatalog) Get(id int) (Product, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.products[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	return p, nil
}

// Add stores a new product.
func (c *MemoryCatalog) Add(in ProductInput) Product {
	c.mu.Lock()
	defer c.mu.Unlock()
	p := Product{ID: c.nextID, Name: in.Name, PriceCents: in.PriceCents, Stock: in.Stock}
	c.products[p.ID] = p
	c.nextID++
	return p
}

// Take removes quantity items from the stock, or returns a *StockError when there aren't enough.
func (c *MemoryCatalog) Take(id, quantity int) (Product, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.products[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	if !p.InStock(quantity) {
		return Product{}, &StockError{ProductID: id, Left: p.Stock}
	}
	p.Stock -= quantity
	c.products[id] = p
	return p, nil
}
