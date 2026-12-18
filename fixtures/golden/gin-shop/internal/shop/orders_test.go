package shop

import (
	"errors"
	"testing"
)

func TestPlaceAddsTheTax(t *testing.T) {
	c := NewMemoryCatalog()
	mug := c.Add(ProductInput{Name: "Mug", PriceCents: 900, Stock: 5})
	tea := c.Add(ProductInput{Name: "Tea", PriceCents: 450, Stock: 5})
	order, err := NewOrderService(c, 20).Place([]Line{{ProductID: mug.ID, Quantity: 2}, {ProductID: tea.ID, Quantity: 1}})
	if err != nil {
		t.Fatal(err)
	}
	if order.SubtotalCents != 2250 || order.TaxCents != 450 || order.TotalCents != 2700 {
		t.Fatalf("got %+v", order)
	}
	if p, _ := c.Get(mug.ID); p.Stock != 3 {
		t.Fatalf("stock %d, want 3", p.Stock)
	}
}

func TestPlaceTakesNothingWhenALineFails(t *testing.T) {
	c := NewMemoryCatalog()
	mug := c.Add(ProductInput{Name: "Mug", PriceCents: 900, Stock: 5})
	tea := c.Add(ProductInput{Name: "Tea", PriceCents: 450, Stock: 1})
	_, err := NewOrderService(c, 20).Place([]Line{{ProductID: mug.ID, Quantity: 2}, {ProductID: tea.ID, Quantity: 2}})
	var stock *StockError
	if !errors.As(err, &stock) || stock.ProductID != tea.ID {
		t.Fatalf("got %v", err)
	}
	if p, _ := c.Get(mug.ID); p.Stock != 5 {
		t.Fatalf("stock %d, want 5", p.Stock)
	}
}

func TestTaxRounds(t *testing.T) {
	for _, tc := range []struct{ cents, percent, want int }{{999, 20, 200}, {1000, 5, 50}, {1, 20, 0}, {3, 20, 1}} {
		if got := Tax(tc.cents, tc.percent); got != tc.want {
			t.Errorf("Tax(%d, %d) = %d, want %d", tc.cents, tc.percent, got, tc.want)
		}
	}
}
