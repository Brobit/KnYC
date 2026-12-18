package shop

import (
	"errors"
	"testing"
)

func TestAddAndListProducts(t *testing.T) {
	c := NewMemoryCatalog()
	c.Add(ProductInput{Name: "Mug", PriceCents: 900, Stock: 3})
	c.Add(ProductInput{Name: "Tea", PriceCents: 450, Stock: 10})
	got := c.List()
	if len(got) != 2 || got[0].Name != "Mug" || got[1].ID != 2 {
		t.Fatalf("got %+v", got)
	}
}

func TestGetUnknownProduct(t *testing.T) {
	if _, err := NewMemoryCatalog().Get(7); !errors.Is(err, ErrNotFound) {
		t.Fatalf("got %v, want ErrNotFound", err)
	}
}

func TestTakeChecksTheStock(t *testing.T) {
	c := NewMemoryCatalog()
	mug := c.Add(ProductInput{Name: "Mug", PriceCents: 900, Stock: 2})
	if p, err := c.Take(mug.ID, 2); err != nil || p.Stock != 0 {
		t.Fatalf("got %+v, %v", p, err)
	}
	var stock *StockError
	if _, err := c.Take(mug.ID, 1); !errors.As(err, &stock) || stock.Left != 0 {
		t.Fatalf("got %v, want a StockError", err)
	}
}
