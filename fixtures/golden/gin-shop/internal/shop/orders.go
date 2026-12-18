package shop

import "sync"

// Line is one product of an order, with how many.
type Line struct {
	ProductID int `json:"productId" binding:"required"`
	Quantity  int `json:"quantity" binding:"required,gt=0"`
}

// Order is what a customer bought. Amounts are in cents.
type Order struct {
	ID            int    `json:"id"`
	Lines         []Line `json:"lines"`
	SubtotalCents int    `json:"subtotalCents"`
	TaxCents      int    `json:"taxCents"`
	TotalCents    int    `json:"totalCents"`
}

// OrderService places orders against a catalog.
type OrderService struct {
	mu         sync.Mutex
	catalog    Catalog
	taxPercent int
	orders     map[int]Order
}

// NewOrderService returns a service that adds taxPercent to every order.
func NewOrderService(catalog Catalog, taxPercent int) *OrderService {
	return &OrderService{catalog: catalog, taxPercent: taxPercent, orders: map[int]Order{}}
}

// Place checks every line, takes the items from the stock and records the order.
func (s *OrderService) Place(lines []Line) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Check everything first, so a failing line takes nothing from the stock.
	for _, line := range lines {
		p, err := s.catalog.Get(line.ProductID)
		if err != nil {
			return Order{}, err
		}
		if !p.InStock(line.Quantity) {
			return Order{}, &StockError{ProductID: p.ID, Left: p.Stock}
		}
	}
	subtotal := 0
	for _, line := range lines {
		p, err := s.catalog.Take(line.ProductID, line.Quantity)
		if err != nil {
			return Order{}, err
		}
		subtotal += p.PriceCents * line.Quantity
	}
	order := Order{ID: len(s.orders) + 1, Lines: lines, SubtotalCents: subtotal, TaxCents: Tax(subtotal, s.taxPercent)}
	order.TotalCents = order.SubtotalCents + order.TaxCents
	s.orders[order.ID] = order
	return order, nil
}

// Get returns one order, or ErrNotFound.
func (s *OrderService) Get(id int) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	order, ok := s.orders[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	return order, nil
}

// Tax is percent of cents, rounded to the nearest cent.
func Tax(cents, percent int) int {
	return (cents*percent + 50) / 100
}
