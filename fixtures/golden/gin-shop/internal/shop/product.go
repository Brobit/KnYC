// Package shop holds the catalog and the orders.
package shop

// Product is an item of the catalog. Prices are in cents.
type Product struct {
	ID         int    `json:"id"`
	Name       string `json:"name"`
	PriceCents int    `json:"priceCents"`
	Stock      int    `json:"stock"`
}

// ProductInput is what a new product needs.
type ProductInput struct {
	Name       string `json:"name" binding:"required"`
	PriceCents int    `json:"priceCents" binding:"required,gt=0"`
	Stock      int    `json:"stock" binding:"gte=0"`
}

// InStock tells whether quantity items can be sold.
func (p Product) InStock(quantity int) bool {
	return quantity > 0 && p.Stock >= quantity
}
