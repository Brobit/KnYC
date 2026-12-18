package shop

import (
	"errors"
	"fmt"
)

// ErrNotFound is returned for a product or an order that doesn't exist.
var ErrNotFound = errors.New("not found")

// StockError says a product doesn't have enough items left.
type StockError struct {
	ProductID int
	Left      int
}

func (e *StockError) Error() string {
	return fmt.Sprintf("product %d has only %d left", e.ProductID, e.Left)
}
